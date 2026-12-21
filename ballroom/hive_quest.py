"""Private WebXR origin behind Tailscale Serve on the Hive host.

Use a dedicated Serve port. Only the local Serve proxy and other trusted
processes on this host may set the identity header. Never expose that port.
The optional second listener does not trust identity headers and requires pairing.
An optional DD100_Waltz.dpdd next to the .dpw shares its access controls.
Replace each pack atomically and restart this service to publish a new version.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import shutil
import signal
import struct
import sys
import threading
from contextlib import ExitStack
import pairing

WEB = Path(__file__).resolve().parents[1] / "webxr"
MIB = 1024 ** 2
DD100_NAME = "DD100_Waltz.dpdd"
MODELS = ("mapping_leader", "tracking_leader", "mapping_follower", "tracking_follower")
ASSETS = {"/walzer/" + name for name in (
    "style.css", "app.js", "auto.js", "capture.js", "viewer.js", "viewer-math.js",
    "engine.js", "inference.js", "dd100.js", "dd100-worker.js", "store.js", "sw.js", "manifest.webmanifest",
    "icon.svg", "icon-192.png", "icon-512.png", "cover.svg", "ort-license.txt",
)} | {
    "/vendor/three.LICENSE", "/src/net/pipeline.js", "/vendor/three.module.js",
    "/vendor/ort/ort.wasm.min.mjs", "/vendor/ort/ort-wasm-simd-threaded.mjs",
    "/vendor/ort/ort-wasm-simd-threaded.wasm",
}
MIME = {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
        ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json"}
MARKER = b'<meta name="walzer-source" content="tailnet">'


def require(condition):
    if not condition:
        raise ValueError("Invalid private dance package")


def vector(values, size):
    require(isinstance(values, list))
    for _ in range(2):
        values = [n for row in values for n in (row if isinstance(row, list) else [row])]
    require(len(values) == size and all(type(n) in (float, int) and math.isfinite(n) for n in values))


def validate_header(header):
    require(header["format"] == "DPWALTZ1")
    require(isinstance(header["models"], list) and len(header["models"]) == 4)
    for role in ("leader", "follower"):
        seed = header["seed"][role]
        vector(seed["rm"], 4)
        require(abs(math.hypot(*seed["rm"][:2]) - 1) < .001)
        for key, width in (("positions", 102), ("rotations", 306), ("velocities", 102), ("contacts", 4)):
            vector(seed["pose"][key], width)
    if "exampleTake" in header:
        take = header["exampleTake"]
        require(take["space"] == "local-floor" and take["units"] == "m"
                and take["format"] == "dancing-points-quest/1")
        frames = take["frames"]
        require(isinstance(frames, list) and 2 <= len(frames) <= 30000)
        last = None
        for frame in frames:
            t = frame["t"]
            require(type(t) in (int, float) and not frame.get("end")
                    and (t == 0 if last is None else 0 < t - last <= .100001))
            last = t
            for key in ("head", "right", "left"):
                a = frame[key]
                vector(a, 7)
                require(max(map(abs, a)) < 1000 and abs(math.hypot(*a[3:]) - 1) < .01)
        anchor = take.get("calibrationFrame", 0)
        require(.5 <= last <= 180.00001 and anchor in (0, 14)
                and abs(frames[anchor]["t"] - anchor / 30) < .000001
                and .5 < frames[anchor]["head"][1] < 2.6)


def version(stream):
    stat = os.fstat(stream.fileno())
    return stat.st_dev, stat.st_ino, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size


class _VerifiedPackage:
    """Verify once in bounded memory, then reject changed files until restart."""

    def __init__(self, path):
        self.path = Path(path)
        require(self.path.is_file())
        with self.path.open("rb") as stream:
            self.version = version(stream)
            size = self.version[-1]
            require(12 < size <= self.max_bytes)
            prefix = stream.read(12)
            require(len(prefix) == 12)
            magic, length = struct.unpack("<8sI", prefix)
            require(magic == self.magic and 0 < length <= self.max_header and length + 12 < size)
            raw = stream.read(length)
            digest = hashlib.sha256(prefix + raw)
            try:
                header = json.loads(raw.decode("utf-8"))
                for item in self.parts(header):
                    left = item["bytes"]
                    require(type(left) is int and 0 < left <= min(size - stream.tell(), self.max_part))
                    model = hashlib.sha256()
                    while left:
                        chunk = stream.read(min(left, MIB))
                        require(chunk)
                        digest.update(chunk)
                        model.update(chunk)
                        left -= len(chunk)
                    require(model.hexdigest() == item["sha256"])
            except (ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError, OverflowError):
                raise ValueError("Invalid header or model checksum") from None
            require(stream.tell() == size and version(stream) == self.version)
        self.manifest = dict(format=magic.decode("ascii"), bytes=size, sha256=digest.hexdigest())


class DD100Package(_VerifiedPackage):
    magic = b"DPDD1001"
    max_header = MIB
    max_part = max_bytes = 64 * MIB

    @staticmethod
    def parts(header):
        require(header["format"] == "DPDD1001" and header["style"] == "Waltz")
        yield header["network"]
        yield header["reference"]
        if "video" in header:
            yield header["video"]


def optional_dd100(pack):
    path = Path(pack).with_name(DD100_NAME)
    require(not path.is_symlink())
    return DD100Package(path) if path.exists() else None


class Package(_VerifiedPackage):
    magic = b"DPWALTZ1"
    max_header = 2 * MIB
    max_bytes = 512 * MIB
    max_part = 192 * MIB

    @staticmethod
    def parts(header):
        validate_header(header)
        for name, item in zip(MODELS, header["models"]):
            require(item["name"] == name)
            yield item

    def __init__(self, path):
        super().__init__(path)
        self.dd100 = optional_dd100(self.path)


class Handler(BaseHTTPRequestHandler):
    timeout = 60

    def log_message(self, *args):
        pass  # No request targets, browser metadata or logins in the service log.

    def start_response(self, status, size, mime, location=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        if location:
            self.send_header("Location", location)
        self.end_headers()

    def reply(self, status, body=b"", mime="text/plain", location=None):
        self.start_response(status, len(body), mime, location)
        if self.command != "HEAD":
            self.wfile.write(body)

    def private(self, route, pack):
        sites = self.headers.get_all("Sec-Fetch-Site")
        origins = self.headers.get_all("Origin")
        if sites not in (None, ["same-origin"]) or origins not in (None, ["https://" + self.headers.get("Host", "")]):
            return self.reply(403)
        if self.server.device and self.server.pairings.state(self.device_token()) != "ready":
            return self.reply(403)
        if pack is None:
            return self.reply(404)
        if route.endswith("/bundle") and self.headers.get_all("X-Walzer-SHA256") != [pack.manifest["sha256"]]:
            return self.reply(412)
        with pack.path.open("rb") as stream:
            if version(stream) != pack.version:
                return self.reply(503)
            if route.endswith("/manifest"):
                return self.reply(200, json.dumps(pack.manifest).encode(), "application/json")
            if self.server.device and self.command == "GET":
                if self.server.pairings.state(self.device_token(), consume=True) != "ready":
                    return self.reply(403)
            self.start_response(200, pack.manifest["bytes"], "application/octet-stream")
            if self.command != "HEAD":
                shutil.copyfileobj(stream, self.wfile, MIB)

    def do_POST(self):
        # No cross-origin posts or cookie-based access. Never share approval
        # and public requests on one port, even if an identity header is sent.
        if (self.headers.get_all("Sec-Fetch-Site") != ["same-origin"]
                or self.headers.get("Transfer-Encoding") is not None):
            return self.reply(403)
        if not self.server.device:
            if self.path == "/koppeln/":
                return pairing.tablet(self,self.server.pairings)
            return self.reply(404)
        if self.headers.get("Content-Length","0") != "0":
            return self.reply(400)
        if self.path == "/walzer/private/start":
            data = self.server.pairings.begin()
            if data is None:
                return self.reply(429)
        elif self.path == "/walzer/private/poll":
            data = {"state": self.server.pairings.state(self.device_token())}
        else:
            return self.reply(404)
        return self.reply(200, json.dumps(data).encode(), "application/json")

    def device_token(self):
        values = self.headers.get_all("X-Walzer-Session",[])
        return values[0] if len(values) == 1 else ""

    def parse_request(self):
        if not super().parse_request():
            return False
        if not self.server.device and self.headers.get_all("Tailscale-User-Login") != [self.server.login]:
            self.reply(403)
            return False
        if self.command == "POST" and self.server.pairings:
            return True
        if self.command not in ("GET", "HEAD"):
            self.reply(405)
            return False
        return True

    def do_GET(self):
        route = self.path.partition("?")[0]
        try:
            if route == "/koppeln/" and self.server.pairings and not self.server.device:
                return pairing.tablet(self,self.server.pairings)
            if route in ("/", "/walzer"):
                return self.reply(302, location="/walzer/")
            if route in ("/walzer/", "/walzer/index.html"):
                html = (self.server.web / "walzer/index.html").read_bytes()
                if html.count(b"</head>") != 1:
                    return self.reply(503)
                marker = MARKER.replace(b"tailnet", b"pair") if self.server.device else MARKER
                return self.reply(200, html.replace(b"</head>", marker + b"</head>"), "text/html; charset=utf-8")
            if route in ("/walzer/private/manifest", "/walzer/private/bundle"):
                return self.private(route, self.server.pack)
            if route in ("/walzer/private/dd100/manifest", "/walzer/private/dd100/bundle"):
                return self.private(route, self.server.pack.dd100)
            if route not in ASSETS:
                return self.reply(404)
            asset = self.server.web / route[1:]
            return self.reply(200, asset.read_bytes(), MIME.get(asset.suffix, "text/plain"))
        except (ConnectionError, TimeoutError):
            return  # Headset went offline or stopped the transfer.
        except OSError:
            return self.reply(503)

    do_HEAD = do_GET


class Server(ThreadingHTTPServer):
    def __init__(self, pack, login, port=8793, web=WEB, *, pairings=None, device=False):
        if device and pairings is None:
            raise ValueError("Missing approval service")
        self.pairings, self.device, self.device_host = pairings, device, None
        if not login or not login.isascii() or not login.isprintable() or "," in login or " " in login:
            raise ValueError("Expected one Tailscale user login")
        self.login, self.pack, self.web = login, pack, web
        super().__init__(("127.0.0.1", port), Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack", type=Path, required=True)
    parser.add_argument("--login")
    parser.add_argument("--port", type=int, default=8793)
    parser.add_argument("--device-host", help="Public device hostname for the Meta launch link")
    parser.add_argument("--pair-port", type=int, help="Optional second loopback listener for untrusted devices")
    parser.add_argument("--check", action="store_true", help="Validate the package offline and print its manifest")
    args = parser.parse_args()
    if not args.check and (not args.login or not 1 <= args.port <= 65535):
        parser.error("Provide --login and a port in 1..65535")
    try:
        pack = Package(args.pack)
        if args.check:
            print(json.dumps(pack.manifest))
            return
        with ExitStack() as stack:
            pairs = pairing.Pairings() if args.pair_port else None
            server = stack.enter_context(Server(pack, args.login, args.port, pairings=pairs))
            server.device_host = args.device_host
            if pairs:
                if not 1 <= args.pair_port <= 65535 or args.pair_port == args.port:
                    parser.error("Use a separate pairing port")
                devices = stack.enter_context(Server(pack, args.login, args.pair_port, pairings=pairs, device=True))
                threading.Thread(target=devices.serve_forever, daemon=True).start()
                stack.callback(devices.shutdown)
            signal.signal(signal.SIGTERM, signal.default_int_handler)
            server.serve_forever()
    except KeyboardInterrupt:
        return
    except (OSError, ValueError, struct.error):
        sys.exit("Unable to validate the private package or start the loopback service.")


if __name__ == "__main__":
    main()
