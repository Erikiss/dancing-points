"""Loopback-only Quest → Unity → Quest bridge. No files written, no LAN listener."""
import argparse
import asyncio
import base64
import hashlib
import json
import math
from pathlib import Path
import socket
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parent / "quest"
FILES = {"index.html", "capture.js", "live.js", "partner.js"}
LOOPBACK = "127.0.0.1"
HTTP_PORT, UNITY_PORT = 8765, 8766
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
FAILURES = (ValueError, KeyError, TypeError, RecursionError, OverflowError, OSError,
            asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError)


def number(n):
    return type(n) in (float, int) and math.isfinite(n)


def sample(data, previous):
    obj = json.loads(data)
    if not isinstance(obj, dict) or set(obj) != {"t", "head", "left", "right"}:
        raise ValueError("frame")
    t = obj["t"]
    if not number(t) or not 0 <= t <= 180 or (
            t != 0 if previous is None else not 0 < t - previous <= 0.100001):
        raise ValueError("time")
    for key in ("head", "left", "right"):
        v = obj[key]
        if (not isinstance(v, list) or len(v) != 7 or not all(map(number, v))
                or max(map(abs, v[:3])) > 100 or abs(math.hypot(*v[3:]) - 1) > .005):
            raise ValueError("tracker")
    # Canonical single line even if a client used pretty-printed JSON.
    return t, (json.dumps(obj, separators=(",", ":")) + "\n").encode()


def output(data):
    pose = json.loads(data)
    if not isinstance(pose, dict) or not number(pose["t"]):
        raise ValueError("pose")
    p, xyz = pose["parents"], pose["xyz"]
    if (not isinstance(p, list) or not isinstance(xyz, list) or not 1 <= len(p) <= 128
            or len(xyz) != 3 * len(p) or not all(map(number, xyz))
            or not all(type(i) is int and -1 <= i < len(p) for i in p)):
        raise ValueError("bones")
    return pose["t"]


# Small RFC 6455 subset: complete, masked text messages only; no extensions.
async def receive_ws(reader):
    read = reader.readexactly
    head, size = await read(2)
    if head not in (0x81, 0x88, 0x89, 0x8A) or not (size & 128):
        raise ValueError("frame type")
    size &= 127
    if size == 127 or (head != 0x81 and size > 125):
        raise ValueError("frame length")
    if size == 126:
        size = int.from_bytes(await read(2), "big")
        if not 126 <= size <= 4096:
            raise ValueError("frame length")
    mask = await read(4)
    return head, bytes(b ^ mask[j % 4] for j, b in enumerate(await read(size)))


async def send(writer, payload):
    if writer.is_closing() or writer.transport.get_write_buffer_size() > 32768:
        raise ConnectionError("slow receiver")
    writer.write(payload)
    await asyncio.wait_for(writer.drain(), .5)


async def send_ws(writer, data, head=0x81):
    prefix = bytes([head, len(data)]) if len(data) < 126 else struct.pack("!BBH", head, 126, len(data))
    await send(writer, prefix + data)


async def end_ws(writer, code, reason):
    try:
        await send_ws(writer, struct.pack("!H", code) + reason.encode(), 0x88)
    except FAILURES:
        pass
    writer.close()


async def http(writer, status, body=b"", mime="text/plain"):
    headers = (f"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: {mime}; charset=utf-8\r\n"
               f"Content-Length: {len(body)}\r\nCache-Control: no-store\r\n"
               "X-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n\r\n")
    await send(writer, headers.encode() + body)


class Bridge:
    def __init__(self):
        self.unity = self.browser = None
        self.last = None

    async def accept_unity(self, reader, writer):
        try:
            writer.get_extra_info("socket").setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            hello = await asyncio.wait_for(reader.readline(), 5)
            if json.loads(hello) != {"hello": "dp-quest/1"} or self.unity is not None:
                return
            self.unity = writer
            print("Unity verbunden. Live-Aufnahme im Quest-Browser starten.", flush=True)
            last_pose = -1
            while True:
                data = await reader.readline()
                if not data:
                    break
                if self.unity is not writer:
                    # Final inferences may still be in flight while Unity drains the
                    # input preceding "end". Consume them without forwarding.
                    continue
                if self.browser is None or self.last is None:
                    break
                t = output(data)
                if t <= last_pose or t > self.last + .1:
                    break
                last_pose = t
                await send_ws(self.browser, data.strip())
        except FAILURES:
            pass
        finally:
            writer.close()
            if self.unity is writer:
                self.unity = None
                browser, self.browser = self.browser, None
                if browser:
                    await end_ws(browser, 1011, "Unity getrennt")

    async def stream(self, reader, writer, key):
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest())
        await send(writer, b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                   b"Connection: Upgrade\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n")
        unity = self.unity
        if unity is None:
            return await end_ws(writer, 1013, "Unity Live zuerst starten")
        if self.browser is not None:
            return await end_ws(writer, 1013, "Live-Verbindung belegt")
        self.browser, self.last = writer, None
        code, reason = 1000, ""
        try:
            await send_ws(writer, b'{"ready":true}')
            while self.browser is writer:
                kind, data = await asyncio.wait_for(receive_ws(reader), 5 if self.last is not None else 90)
                if self.browser is not writer:
                    return
                if kind == 0x88:
                    break
                if kind == 0x89:
                    await send_ws(writer, data, 0x8A)
                elif kind == 0x81:
                    self.last, payload = sample(data, self.last)
                    await send(unity, payload)
        except FAILURES:
            code, reason = 1008, "Live-Daten unterbrochen"
        finally:
            if self.browser is writer:
                self.browser = self.unity = None
                # Give the peer time to consume "end" and send pending predictions.
                asyncio.get_running_loop().call_later(5, unity.close)
                await send(unity, b'{"end":true}\n')
                await end_ws(writer, code, reason)
                print("Aufnahme beendet. Für eine neue Aufnahme Unity Live erneut starten.", flush=True)

    async def accept_http(self, reader, writer):
        try:
            port = writer.get_extra_info("sockname")[1]
            raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 5)
            request, *lines = raw.decode("latin-1").split("\r\n")
            method, path, version = request.split()
            headers = {}
            for line in filter(None, lines):
                key, value = line.split(":", 1)
                key = key.strip().lower()
                if key in headers and key in ("host", "origin", "sec-websocket-key"):
                    raise ValueError("duplicate header")
                headers[key] = value.strip()
            host = headers.get("host")
            if (method != "GET" or version != "HTTP/1.1" or
                    host not in (f"localhost:{port}", f"{LOOPBACK}:{port}") or
                    ("origin" in headers and headers["origin"] != "http://" + host)):
                return await http(writer, "403 Forbidden")
            if path == "/live":
                key = headers.get("sec-websocket-key", "")
                if ("origin" not in headers or headers.get("upgrade", "").lower() != "websocket"
                        or "upgrade" not in headers.get("connection", "").lower().replace(" ", "").split(",")
                        or headers.get("sec-websocket-version") != "13"
                        or len(base64.b64decode(key, validate=True)) != 16):
                    return await http(writer, "403 Forbidden")
                return await self.stream(reader, writer, key)
            name = "index.html" if path == "/" else path[1:]
            if not path.startswith("/") or name not in FILES or (ROOT / name).is_symlink():
                return await http(writer, "404 Not Found")
            mime = "text/html" if name.endswith(".html") else "text/javascript"
            await http(writer, "200 OK", (ROOT / name).read_bytes(), mime)
        except FAILURES:
            pass
        finally:
            writer.close()


async def run(usb):
    bridge = Bridge()
    http_server = await asyncio.start_server(bridge.accept_http, LOOPBACK, HTTP_PORT, limit=8192)
    async with http_server, await asyncio.start_server(bridge.accept_unity, LOOPBACK, UNITY_PORT, limit=32768):
        reverse = ["adb", "reverse"]
        port = f"tcp:{HTTP_PORT}"
        if usb:
            subprocess.run(reverse + ["--no-rebind", port, port], check=True)
        try:
            print(f"http://localhost:{HTTP_PORT}/ · Unity Live in Play starten · Strg+C beendet", flush=True)
            while True:
                await asyncio.sleep(.5)  # let Ctrl+C work even during idle periods on Windows
        finally:
            for writer in (bridge.browser, bridge.unity):
                if writer:
                    writer.close()
            if usb:
                subprocess.run(reverse + ["--remove", port], check=False, timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--usb", action="store_true", help="Quest per adb reverse verbinden")
    try:
        asyncio.run(run(parser.parse_args().usb))
    except KeyboardInterrupt:
        pass
    except (OSError, subprocess.SubprocessError) as error:
        sys.exit(f"Start fehlgeschlagen: {error}. Ports 8765/8766 und ggf. adb devices prüfen.")
