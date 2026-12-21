"""Both transports are replaced before any call. No live Hive or network."""
from contextlib import redirect_stdout
from email.message import Message
import hashlib
from io import BytesIO, StringIO
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import walzer_hive_agent as agent

HOST = "node.test.ts.net"
DATA = b"fixture" * 200000
VERSION = hashlib.sha256(DATA).hexdigest()


class Response(BytesIO):
    def __init__(self, data, mime="application/json", status=200):
        super().__init__(data)
        self.status = status
        self.headers = Message()
        self.headers["Content-Type"] = mime
        self.headers["Content-Length"] = str(len(data))
        self.getheader = self.headers.get


class AgentTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "token"
        self.path.write_bytes(b"synthetic-token\n")
        self.path.chmod(0o600)
        self.args = SimpleNamespace(endpoint=f"https://{HOST}/mcp", token_file=self.path,
                                    agent_id="a_test", swarm="test", login="test@example.test", check=False)
        self.goals = [dict(id="g_1", status="open", claimed_by=None, title=agent.STATUS)]
        self.results = {
            "hive_whoami": dict(id="a_test", name="test", swarm={"name": "test"}),
            "hive_goals": dict(goals=self.goals),
            "hive_goal_claim": dict(id="g_1", status="claimed", claimed_by="a_test"),
            "hive_goal_result": dict(id="g_1", status="done"),
        }
        self.calls = []
        self.local = []
        self.data = DATA
        self.rpc_status = 200
        self.bad_id = False
        for name, effect in [("HTTPSConnection", self.remote), ("HTTPConnection", self.loopback)]:
            p = patch.object(agent.http, name, side_effect=effect)
            p.start()
            self.addCleanup(p.stop)

    def remote(self, host, timeout):
        self.assertEqual(host, HOST)
        conn = SimpleNamespace(close=lambda: None)

        def post(method, path, body, headers):
            self.assertEqual((method, path), ("POST", "/mcp"))
            self.assertEqual(headers["Authorization"], "Bearer synthetic-token")
            self.assertEqual(headers["MCP-Protocol-Version"], "2025-06-18")
            rpc = json.loads(body)
            self.assertEqual(rpc["method"], "tools/call")
            tool = rpc["params"]["name"]
            self.calls.append((tool, rpc["params"]["arguments"]))
            msg = json.dumps(dict(id=None if self.bad_id else rpc["id"], jsonrpc="2.0",
                                  result=dict(structuredContent=self.results[tool]))).encode()
            if tool == "hive_goals":
                conn.getresponse = lambda: Response(b": ping\n\nevent: message\ndata: " + msg + b"\n\n",
                                                    "text/event-stream; charset=utf-8")
            else:
                conn.getresponse = lambda: Response(msg, status=self.rpc_status)
        conn.request = post
        return conn

    def loopback(self, host, port, timeout):
        self.assertEqual((host, port), ("127.0.0.1", 8793))
        conn = SimpleNamespace(close=lambda: None)

        def get(method, path, headers):
            self.assertEqual(method, "GET")
            self.local.append(path)
            expected = {"Tailscale-User-Login": self.args.login}
            if path == "/koppeln/":
                conn.getresponse = lambda: Response(b"www.oculus.com/open_url/", "text/html")
            elif path == "/walzer/private/manifest":
                manifest = dict(format="DPWALTZ1", bytes=len(DATA), sha256=VERSION)
                conn.getresponse = lambda: Response(json.dumps(manifest).encode())
            else:
                self.assertEqual(path, "/walzer/private/bundle")
                expected["X-Walzer-SHA256"] = VERSION
                conn.getresponse = lambda: Response(self.data, "application/octet-stream")
            self.assertEqual(headers, expected)
        conn.request = get
        return conn

    def poll(self):
        with redirect_stdout(StringIO()) as out:
            agent.run(self.args)
        return out.getvalue()

    def test_check_never_claims(self):
        self.args.check = True
        self.assertIn(VERSION[:12], self.poll())
        self.assertEqual(self.calls, [("hive_whoami", {})])
        self.assertEqual(self.local, ["/walzer/private/manifest"])

    def test_status(self):
        self.goals.append(dict(self.goals[0], id="g_2"))
        self.poll()
        self.assertEqual(self.calls, [
            ("hive_whoami", {}), ("hive_goals", {"status": "open"}),
            ("hive_goal_claim", {"goal_id": "g_1"}),
            ("hive_goal_result", {"goal_id": "g_1", "status": "done",
                                  "result": f"Verfügbar · {len(DATA)} Byte · Version {VERSION[:12]}"})])
        self.assertEqual(len(self.local), 1)

    def test_pair_returns_only_fixed_tablet_link(self):
        self.goals[0]["title"] = agent.PAIR
        self.assertIn(f"https://{HOST}:8443/koppeln/",self.poll())
        self.assertEqual(self.local,["/walzer/private/manifest","/koppeln/"])

    def test_verify(self):
        self.goals[0]["title"] = agent.VERIFY
        self.assertIn("Verfügbar", self.poll())
        self.assertEqual(len(self.local), 2)
        self.data = b"!" + DATA[1:]
        self.poll()
        self.assertEqual(self.calls[-1][1]["result"], "Nicht verfügbar")

    def test_other_titles_and_assigned_work_ignored(self):
        self.goals[:] = [dict(self.goals[0], title=t) for t in (agent.STATUS + " ", "WALZER | Start", "status")]
        self.goals.append(dict(self.goals[0], title=agent.VERIFY, claimed_by="other"))
        self.assertEqual(self.poll(), "")
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.local, [])

    def test_unexpected_identity_or_claim(self):
        for tool, key, value in [("hive_whoami", "swarm", {"name": "other"}), ("hive_whoami", "id", "other"),
                                 ("hive_goal_claim", "claimed_by", "other"), ("hive_goal_claim", "id", "g_2"),
                                 ("hive_goal_claim", "status", "done")]:
            with patch.dict(self.results[tool], {key: value}), self.assertRaises(ValueError):
                self.poll()
        self.assertEqual(self.local, [])

    def test_no_redirect_or_invalid_rpc(self):
        self.rpc_status = 302
        with self.assertRaises(ValueError):
            self.poll()
        self.rpc_status, self.bad_id = 200, True
        with self.assertRaises(ValueError):
            self.poll()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.local, [])

    def test_no_unsafe_endpoint_or_token(self):
        for endpoint in ("http://node.test.ts.net/mcp", "https://node.test.ts.net.invalid/mcp",
                         "https://user@node.test.ts.net/mcp", "https://node.test.ts.net/mcp?token=bad"):
            with self.assertRaises(ValueError):
                agent.Hive(endpoint, self.path)
        self.path.chmod(0o644)
        with self.assertRaises(ValueError):
            self.poll()
        self.path.chmod(0o600)
        link = self.path.with_name("link")
        link.symlink_to(self.path)
        with self.assertRaises(OSError):
            agent.load_token(link)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
