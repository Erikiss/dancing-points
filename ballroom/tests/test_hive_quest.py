"""Loopback HTTP tests. The synthetic bytes need no ONNX runtime or private data."""
import hashlib
from http.client import HTTPConnection
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import hive_quest as hive

LOGIN = ("Tailscale-User-Login", "member@example.test")
PRIVATE = "/walzer/private/"


def fixture(change=None):
    pose = dict(positions=[0] * 102, rotations=[0] * 306, velocities=[0] * 102, contacts=[0] * 4)
    seed = dict(pose=pose, rm=[1, 0, 0, 0])
    payload = [name.encode() for name in hive.MODELS]
    models = [dict(name=name, bytes=len(b), sha256=hashlib.sha256(b).hexdigest())
              for name, b in zip(hive.MODELS, payload)]
    header = dict(format="DPWALTZ1", models=models, seed=dict(leader=seed, follower=seed))
    if change:
        change(header)
    raw = json.dumps(header).encode()
    return struct.pack("<8sI", b"DPWALTZ1", len(raw)) + raw + b"".join(payload)


def dd_fixture(change=None):
    payload = (b"network", b"reference")
    header = dict(format="DPDD1001", style="Waltz")
    for key, data in zip(("network", "reference"), payload):
        header[key] = dict(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
    if change:
        change(header)
    raw = json.dumps(header).encode()
    return struct.pack("<8sI", b"DPDD1001", len(raw)) + raw + b"".join(payload)


class PackTest(unittest.TestCase):
    def test_dd100_integrity_and_limits(self):
        valid = dd_fixture()
        cases = [
            b"", b"bad" + valid[3:], valid[:-1], valid + b"!", valid[:-1] + b"!",
            dd_fixture(lambda h: h.update(format="DPWALTZ1")),
            dd_fixture(lambda h: h.update(style="Tango")),
            dd_fixture(lambda h: h.pop("reference")),
            dd_fixture(lambda h: h["network"].update(bytes=True)),
            dd_fixture(lambda h: h["network"].update(bytes=0)),
            dd_fixture(lambda h: h["network"].update(sha256="0" * 64)),
            dd_fixture(lambda h: h["reference"].update(bytes=2**40)),
            dd_fixture(lambda h: h.update(padding=" " * hive.MIB)),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / hive.DD100_NAME
            for index, data in enumerate(cases):
                with self.subTest(case=index):
                    path.write_bytes(data)
                    with self.assertRaises(ValueError):
                        hive.DD100Package(path)
            path.write_bytes(valid)
            with path.open("ab") as stream:
                stream.truncate(64 * hive.MIB + 1)
            with self.assertRaises(ValueError):
                hive.DD100Package(path)
            path.unlink()
            path.symlink_to("missing")
            with self.assertRaises(ValueError):
                hive.optional_dd100(Path(tmp) / "pack.dpw")

    def test_refuse_corrupt_data(self):
        valid = fixture()
        cases = [
            b"", b"bad" + valid[3:], valid[:-1], valid + b"!", valid[:-1] + b"!",
            struct.pack("<8sI", b"DPWALTZ1", 3 * hive.MIB) + valid,
            fixture(lambda h: h.pop("seed")),
            fixture(lambda h: h["models"].reverse()),
            fixture(lambda h: h["models"][0].update(bytes=True)),
            fixture(lambda h: h["seed"]["leader"]["pose"].update(contacts=[None] * 4)),
            fixture(lambda h: h.update(exampleTake={})),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pack"
            for index, data in enumerate(cases):
                with self.subTest(case=index):
                    path.write_bytes(data)
                    with self.assertRaises(ValueError):
                        hive.Package(path)


class EndpointTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.data = fixture()
        self.pack = root / "pack.dpw"
        self.pack.write_bytes(self.data)
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.pin = ("X-Walzer-SHA256", self.digest)
        (root / "walzer").mkdir()
        (root / "walzer/index.html").write_bytes(b"<head></head>")
        (root / "walzer/auto.js").write_bytes(b"// auto")
        (root / "walzer/unlisted.js").write_bytes(b"// hidden")
        self.server = hive.Server(hive.Package(self.pack), LOGIN[1], port=0, web=root)
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever, args=(.01,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, target, status=200, *extra, identity=True, method="GET"):
        conn = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            conn.putrequest(method, target)
            if identity:
                conn.putheader(*LOGIN)
            for pair in extra:
                conn.putheader(*pair)
            conn.endheaders()
            result = conn.getresponse()
            body = result.read()
            self.assertEqual(result.status, status, target)
            self.assertIsNone(result.getheader("Access-Control-Allow-Origin"))
            self.assertEqual(result.getheader("Cache-Control"), "no-store")
            self.assertEqual(result.getheader("Cross-Origin-Resource-Policy"), "same-origin")
            if method == "GET":
                self.assertEqual(len(body), int(result.getheader("Content-Length")))
            return body, result.headers
        finally:
            conn.close()

    def test_identity_required_everywhere(self):
        for path in ("/", "/walzer/", "/walzer/auto.js", PRIVATE + "manifest", PRIVATE + "bundle",
                     PRIVATE + "dd100/manifest", PRIVATE + "dd100/bundle"):
            self.request(path, 403, identity=False)
            self.request(path, 403, ("Tailscale-User-Login", "other@example.test"), identity=False)
            self.request(path, 403, LOGIN)
        for login in ("", "user,guest", "\n"):
            with self.assertRaises(ValueError):
                hive.Server(None, login, port=0)

    def test_read_only(self):
        self.request(PRIVATE + "bundle", 403, identity=False, method="POST")
        for method in ("PUT", "DELETE", "OPTIONS", "POST"):
            self.request(PRIVATE + "bundle", 405, method=method)

    def test_allowlist(self):
        _, headers = self.request("/", 302)
        self.assertEqual(headers["Location"], "/walzer/")
        for route in ("/walzer/", "/walzer/index.html?version=1"):
            self.assertEqual(self.request(route)[0], b"<head>" + hive.MARKER + b"</head>")
        self.assertEqual(self.request("/walzer/auto.js")[0], b"// auto")
        for filename in ("dd100.js", "dd100-worker.js"):
            (self.server.web / "walzer" / filename).write_bytes(b"// dd100")
            self.assertEqual(self.request("/walzer/" + filename)[0], b"// dd100")
        for path in ("/pack.dpw", "/walzer/unlisted.js", "/walzer/../pack.dpw", "/walzer/private/",
                     "/DD100_Waltz.dpdd", "/walzer/DD100_Waltz.dpdd", PRIVATE + "dd100/manifest",
                     PRIVATE + "dd100/bundle"):
            self.request(path, 404)

    def test_dd100_pin_and_stream(self):
        path = self.pack.with_name(hive.DD100_NAME)
        data = dd_fixture()
        path.write_bytes(data)
        self.server.pack = hive.Package(self.pack)
        digest = hashlib.sha256(data).hexdigest()
        manifest = PRIVATE + "dd100/manifest"
        bundle = PRIVATE + "dd100/bundle"
        pin = ("X-Walzer-SHA256", digest)
        self.assertEqual(json.loads(self.request(manifest)[0]),
                         dict(format="DPDD1001", bytes=len(data), sha256=digest))
        self.request(bundle, 412, self.pin)
        self.request(bundle, 412, pin, pin)
        self.request(bundle, 403, pin, ("Origin", "https://other.invalid"))
        self.request(manifest, 403, ("Sec-Fetch-Site", "cross-site"))
        self.assertEqual(self.request(bundle, 200, pin)[0], data)
        path.write_bytes(b"changed")
        self.request(bundle, 503, pin)
        self.request(manifest, 503)
        self.assertEqual(self.request(PRIVATE + "bundle", 200, self.pin)[0], self.data)

    def test_pin_and_stream(self):
        body, _ = self.request(PRIVATE + "manifest", 200, ("Sec-Fetch-Site", "same-origin"))
        self.assertEqual(json.loads(body), {"format": "DPWALTZ1", "bytes": len(self.data), "sha256": self.digest})
        route = PRIVATE + "bundle"
        self.request(route, 412)
        self.request(route, 412, (self.pin[0], "0" * 64))
        self.request(route, 412, self.pin, self.pin)
        self.assertEqual(self.request(route, 200, self.pin, method="HEAD")[0], b"")
        raw, headers = self.request(route, 200, self.pin)
        self.assertEqual(raw, self.data)
        self.assertEqual(headers["Content-Type"], "application/octet-stream")

    def test_changed_file(self):
        replacement = self.pack.with_suffix(".new")
        replacement.write_bytes(self.data)
        replacement.replace(self.pack)
        self.request(PRIVATE + "manifest", 503)
        self.request(PRIVATE + "bundle", 503, self.pin)

    def test_origin(self):
        for route in (PRIVATE + "manifest", PRIVATE + "bundle"):
            for site in ("none", "same-site", "cross-site"):
                self.request(route, 403, self.pin, ("Sec-Fetch-Site", site))
            self.request(route, 403, self.pin, ("Origin", "https://other.invalid"))


if __name__ == "__main__":
    unittest.main()
