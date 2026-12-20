"""Loopback-only wire tests using real TCP with a simulated headset and Unity client."""
import asyncio
import json
from pathlib import Path
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import serve

TRACKER = [0, 1.65, 0, 0, 0, 0, 1]
SAMPLE = dict(t=0, head=TRACKER, left=TRACKER, right=TRACKER)
POSE = dict(t=0, xyz=[0, 1, 0, 0, 1.6, 0], parents=[-1, 0])


def masked(obj, op=0x81):
    data = json.dumps(obj).encode() if isinstance(obj, dict) else obj
    mask = b"abcd"
    prefix = bytes([op, 128 + len(data)]) if len(data) < 126 else struct.pack("!BBH", op, 254, len(data))
    return prefix + mask + bytes(x ^ mask[i % 4] for i, x in enumerate(data))


async def unmask(reader):
    op, n = await asyncio.wait_for(reader.readexactly(2), timeout=1)
    if n == 126:
        n = int.from_bytes(await reader.readexactly(2), "big")
    return op, await reader.readexactly(n)


class WireTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clients = []
        self.bridge = serve.Bridge()
        self.http = await asyncio.start_server(self.bridge.accept_http, "127.0.0.1", 0)
        self.tcp = await asyncio.start_server(self.bridge.accept_unity, "127.0.0.1", 0)
        self.host = "localhost:" + str(self.http.sockets[0].getsockname()[1])

    async def asyncTearDown(self):
        for client in self.clients:
            client.close()
        for server in (self.http, self.tcp):
            server.close()
            await server.wait_closed()

    async def connect(self, server):
        pair = await asyncio.open_connection(*server.sockets[0].getsockname())
        self.clients.append(pair[1])
        return pair

    async def request(self, path, host=None, origin=None):
        reader, writer = await self.connect(self.http)
        headers = f"GET {path} HTTP/1.1\r\nHost: {host or self.host}\r\n"
        if path == "/live":
            headers += ("Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n"
                        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n")
        if origin:
            headers += "Origin: " + origin + "\r\n"
        writer.write((headers + "\r\n").encode())
        head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 1)
        return head, reader, writer

    async def unity(self):
        reader, writer = await self.connect(self.tcp)
        writer.write(b'\xef\xbb\xbf{"hello":"dp-quest/1"}\r\n')
        for _ in range(50):
            if self.bridge.unity is not None:
                return reader, writer
            await asyncio.sleep(.005)
        self.fail("handshake timeout")

    async def browser(self):
        head, reader, writer = await self.request("/live", origin="http://" + self.host)
        self.assertIn(b"101 Switching", head)
        self.assertIn(b"s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", head)
        self.assertEqual(await unmask(reader), (0x81, b'{"ready":true}'))
        return reader, writer

    async def test_roundtrip(self):
        ur, uw = await self.unity()
        br, bw = await self.browser()
        bw.write(masked(SAMPLE) + masked(dict(SAMPLE, t=1 / 72)))
        self.assertEqual(json.loads(await asyncio.wait_for(ur.readline(), 1)), SAMPLE)
        self.assertEqual(json.loads(await asyncio.wait_for(ur.readline(), 1))["t"], 1 / 72)
        large_pose = dict(t=0, xyz=[0]*102, parents=[-1] + list(range(33)))
        uw.write((json.dumps(large_pose) + "\r\n").encode())
        self.assertEqual(json.loads((await unmask(br))[1]), large_pose)
        bw.write(masked(b"hello", 0x89))
        self.assertEqual(await unmask(br), (0x8A, b"hello"))
        bw.write(masked(b"", 0x88))
        self.assertEqual((await unmask(br))[0], 0x88)
        self.assertEqual(await asyncio.wait_for(ur.readline(), 1), b'{"end":true}\n')
        # A late prediction must not break Unity while finishing its replay cache.
        uw.write((json.dumps(POSE) + "\n").encode())
        await uw.drain()
        uw.close()
        await uw.wait_closed()
        self.assertIsNone(self.bridge.browser)
        self.assertIsNone(self.bridge.unity)

    async def test_only_local_page_and_declared_assets(self):
        for path in ["/", "/capture.js", "/partner.js", "/live.js"]:
            head, reader, _ = await self.request(path)
            self.assertIn(b"200 OK", head)
            self.assertGreater(len(await reader.read()), 100)
        self.assertIn(b"403 Forbidden", (await self.request("/", host="evil.example"))[0])
        self.assertIn(b"404 Not Found", (await self.request("/../serve.py"))[0])
        for origin in [None, "null", "http://other.example", "https://" + self.host]:
            self.assertIn(b"403 Forbidden", (await self.request("/live", origin=origin))[0])

    async def test_only_one_headset_per_play_and_no_stale_pose(self):
        await self.unity()
        br, bw = await self.browser()
        _, other, _ = await self.request("/live", origin="http://" + self.host)
        self.assertEqual((await unmask(other))[0], 0x88)
        bw.write(masked(SAMPLE) + masked(SAMPLE))  # duplicate timestamp
        self.assertEqual((await unmask(br))[0], 0x88)

    async def test_refuses_missing_or_wrong_unity(self):
        ur, uw = await self.connect(self.tcp)
        uw.write(b'GET / HTTP/1.1\r\n')
        self.assertEqual(await asyncio.wait_for(ur.readline(), 1), b"")
        _, br, _ = await self.request("/live", origin="http://" + self.host)
        self.assertIn(b"Unity", (await unmask(br))[1])

    async def test_malformed_result_ends_link(self):
        ur, uw = await self.unity()
        br, bw = await self.browser()
        bw.write(masked(SAMPLE))
        await asyncio.wait_for(ur.readline(), 1)
        uw.write((json.dumps(dict(POSE, parents=[4])) + "\n").encode())
        self.assertEqual((await unmask(br))[0], 0x88)

    def test_bad_sensor_data_never_reaches_unity(self):
        for frame in [dict(SAMPLE, t=.01), dict(SAMPLE, head=[0]*7),
                      dict(SAMPLE, right=[0]*6), dict(SAMPLE, left=[float("nan")]*7)]:
            with self.assertRaises(ValueError):
                serve.sample(json.dumps(frame), None)
        with self.assertRaises(ValueError):
            serve.sample(json.dumps(dict(SAMPLE, t=.21)), .1)


if __name__ == "__main__":
    unittest.main()
