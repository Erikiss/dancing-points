"""Private installer tests with local fixtures and mocked host commands."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch, call
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import install_hive_quest as app
from test_hive_quest import dd_fixture


class Installer(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.source = base / "source"
        self.pack = self.source / app.PACK
        for path in app.hive.ASSETS | {"/walzer/index.html"}:
            f = self.source / "webxr" / path.lstrip("/")
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"test")
        scripts = self.source / "ballroom"
        scripts.mkdir()
        (scripts / "hive_quest.py").write_text("--pair-port")
        (scripts / "pairing.py").write_text("# pairing")
        (scripts / "walzer_hive_agent.py").write_text("# agent")
        self.pack.write_bytes(b"example")
        patches = [
            patch.object(app, "SOURCE", self.source),
            patch.object(app, "HOME", base / "home"),
            patch.object(app, "UNIT", base / "walzer-quest.service"),
            patch.object(app.hive, "Package", return_value=SimpleNamespace(manifest={"bytes":7})),
        ]
        for stub in patches:
            stub.start()
            self.addCleanup(stub.stop)

    def test_check_only(self):
        with patch.object(app, "install") as install, patch.object(app, "run") as run, \
                patch.object(sys, "argv", ["install", "--check-only", "--pairing"]), patch("builtins.print"):
            app.main()
            install.assert_not_called()
            run.assert_not_called()
            app.hive.Package.assert_called_once_with(self.pack)
            (self.source / "ballroom/pairing.py").unlink()
            with self.assertRaises(SystemExit):
                app.main()

    def test_route_isolation(self):
        with patch.object(app, "run") as run:
            run.return_value = '{"Web":{"node:443":{"Handlers":{"/mcp":{}}}}}'
            app.free_routes(True)
            for state in ('{"TCP":{"8443":{}}}', '{"AllowFunnel":{"node:8443":true}}',
                          '{"TCP":{"443":{"TCPForward":"127.0.0.1:8794"}}}', 'null'):
                run.return_value = state
                with self.assertRaises(ValueError):
                    app.free_routes(True)

    def test_separate_funnel(self):
        with patch.object(app.http.client, "HTTPConnection") as listener, patch.object(app, "run") as run:
            listener.return_value.getresponse.return_value.status = 200
            with self.assertRaises(ValueError):
                app.publish_device()
            run.assert_not_called()
            listener.return_value.getresponse.return_value.status = 403
            run.return_value = '{"Web":{"node:10000":{}}}'
            with self.assertRaises(ValueError):
                app.publish_device()
            run.return_value = '{"Web":{"node:8443":{}}}'
            app.publish_device()
            self.assertEqual(run.call_args, call("tailscale","funnel","--bg","--https=10000","http://127.0.0.1:8794"))

    def test_private_deployment(self):
        self.deploy()
        self.assertFalse((app.HOME / app.hive.DD100_NAME).exists())

    def test_dd100_private_deployment(self):
        sidecar = self.pack.with_name(app.hive.DD100_NAME)
        sidecar.write_bytes(dd_fixture())
        app.hive.Package.return_value.dd100 = app.hive.DD100Package(sidecar)
        self.deploy()
        copy = app.HOME / app.hive.DD100_NAME
        self.assertEqual(copy.read_bytes(), sidecar.read_bytes())
        self.assertEqual(copy.stat().st_mode & 0o777, 0o640)
        self.assertFalse(list((app.HOME / "webxr").rglob("*.dpdd")))

    def deploy(self):
        def command(*args, **kwargs):
            if args[:2] == ("tailscale", "status"):
                return json.dumps({"Self":{"DNSName":"ec2.test.ts.net."},"BackendState":"Running"})
            return "not-found" if args[:2] == ("systemctl", "show") else "{}"
        assets, manifest = app.check_input(self.source, self.pack, True)
        with patch.object(app, "run", side_effect=command) as run, patch.object(app, "ready"), \
                patch.object(app.os, "geteuid", return_value=0), patch.object(app.os, "chown"), \
                patch.object(app.pwd,"getpwnam",side_effect=KeyError), patch.object(app.socket, "socket"), \
                patch.object(app.grp,"getgrnam",side_effect=[KeyError(),SimpleNamespace(gr_gid=123)]), \
                patch("builtins.print"):
            app.install("a@example.test", self.pack, True, assets, manifest)
            self.assertEqual((app.HOME / app.PACK).read_bytes(), self.pack.read_bytes())
            self.assertEqual((app.HOME / app.PACK).stat().st_mode & 0o777, 0o640)
            self.assertTrue((app.HOME / "ballroom/pairing.py").exists())
            self.assertIn("--pair-port 8794", app.UNIT.read_text())
            self.assertNotIn("--pair-port", app.unit_text(False))
            self.assertEqual(run.call_args, call("tailscale","serve","--bg","--https=8443",app.TARGET))
            self.assertNotIn("funnel", str(run.call_args_list))
            with self.assertRaises(ValueError):
                app.install("a@example.test", self.pack, True, assets, manifest)


if __name__ == "__main__":
    unittest.main()
