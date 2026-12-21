"""Two isolated local listeners. Test only with synthetic bytes and identities."""
from http.client import HTTPConnection
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from test_hive_quest import hive, fixture, dd_fixture, LOGIN, PRIVATE

USER = {LOGIN[0]:LOGIN[1]}
FORM = {"Sec-Fetch-Site":"same-origin", "Content-Type":"application/x-www-form-urlencoded"}


class PairTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        path = base / "private.dpw"
        self.data = fixture()
        path.write_bytes(self.data)
        (base / "walzer").mkdir()
        (base / "walzer/index.html").write_text("<head></head>")
        self.dd100 = dd_fixture()
        path.with_name(hive.DD100_NAME).write_bytes(self.dd100)
        pack = self.pack = hive.Package(path)
        self.sha = pack.manifest["sha256"]
        self.pairs = hive.pairing.Pairings()
        self.ports = []
        for device in [False, True]:
            service = hive.Server(pack, LOGIN[1], 0, base, pairings=self.pairs, device=device)
            self.ports.append(service.server_port)
            threading.Thread(target=service.serve_forever,args=(.01,),daemon=True).start()
            self.addCleanup(service.server_close)
            self.addCleanup(service.shutdown)

    def call(self, device, route, expected, headers=None, body=None, head=False):
        client = HTTPConnection("127.0.0.1",self.ports[int(device)],timeout=3)
        try:
            method = "POST" if body is not None else "HEAD" if head else "GET"
            client.request(method,route,body,headers or {})
            response = client.getresponse()
            self.assertEqual(response.status,expected)
            self.assertEqual(response.headers["Cache-Control"],"no-store")
            self.assertIsNone(response.headers.get("Access-Control-Allow-Origin"))
            return response.read()
        finally:
            client.close()

    def test_isolation_and_single_use(self):
        self.assertIn(b'content="pair"',self.call(True,"/walzer/",200))
        self.call(False,"/koppeln/",403)
        self.call(True,"/koppeln/",404,USER)
        self.call(True,PRIVATE+"manifest",403,USER)
        self.call(True,PRIVATE+"start",403,{},"")
        self.call(False,PRIVATE+"start",404,{**USER,**FORM},"")
        credentials=json.loads(self.call(True,PRIVATE+"start",200,FORM,""))
        code, token = credentials["code"], credentials["token"]
        post = "code="+code
        auth = {"X-Walzer-Session":token}
        self.call(True,"/koppeln/",400,{**USER,**FORM},post)
        self.call(False,"/koppeln/",403,FORM,post)
        self.call(False,"/koppeln/",403,{**USER,**FORM,"Sec-Fetch-Site":"same-site"},post)
        self.call(True,PRIVATE+"manifest",403,auth)
        self.assertEqual(self.pairs.state(token),"waiting")
        self.assertIn(b"Freigegeben",self.call(False,"/koppeln/",200,{**FORM,**USER},post))
        self.call(True,PRIVATE+"manifest",403,{"X-Walzer-Session":code})
        self.call(True,PRIVATE+"manifest",200,auth)
        self.call(True,PRIVATE+"bundle",412,auth)
        download={**auth,"X-Walzer-SHA256":self.sha}
        self.assertEqual(self.call(True,PRIVATE+"bundle",200,download),self.data)
        self.call(True,PRIVATE+"bundle",403,download)
        self.assertFalse(self.pairs.approve(code))

    def approve(self):
        data = json.loads(self.call(True, PRIVATE + "start", 200, FORM, ""))
        self.assertIn(b"Freigegeben", self.call(False, "/koppeln/", 200, {**FORM, **USER}, "code=" + data["code"]))
        return {"X-Walzer-Session": data["token"]}

    def test_dd100_shares_one_transfer_with_wiener_walzer(self):
        routes = [PRIVATE, PRIVATE + "dd100/"]
        bodies = [self.data, self.dd100]
        for path in routes:
            self.call(True, path + "manifest", 403, USER)
            self.call(True, path + "bundle", 403, USER)
        for i in [0, 1]:
            auth = self.approve()
            pins = [json.loads(self.call(True, path + "manifest", 200, auth))["sha256"] for path in routes]
            headers = [{**auth, "X-Walzer-SHA256": pin} for pin in pins]
            bundle = routes[i] + "bundle"
            self.call(True, bundle, 412, headers[1-i])
            self.assertEqual(self.call(True, bundle, 200, headers[i], head=True), b"")
            self.assertEqual(self.call(True, bundle, 200, headers[i]), bodies[i])
            for path, h in zip(routes, headers):
                self.call(True, path + "bundle", 403, h)
                self.call(True, path + "manifest", 403, auth)

    def test_dd100_absence_is_private_and_does_not_consume_approval(self):
        self.pack.dd100 = None
        auth = self.approve()
        for endpoint in ["manifest", "bundle"]:
            path = PRIVATE + "dd100/" + endpoint
            self.call(True, path, 403, USER)
            self.call(True, path, 404, auth)
        self.assertEqual(self.call(True, PRIVATE + "bundle", 200, {**auth, "X-Walzer-SHA256":self.sha}),
                         self.data)

    def test_expiry_and_limits(self):
        with patch.object(hive.pairing,"monotonic",return_value=1):
            values=[self.pairs.begin() for _ in range(32)]
            self.assertIsNone(self.pairs.begin())
            self.assertTrue(self.pairs.approve(values[0]["code"]))
        with patch.object(hive.pairing,"monotonic",return_value=400):
            self.assertEqual(self.pairs.state(values[0]["token"]),"expired")
            self.assertFalse(self.pairs.approve(values[1]["code"]))
            self.assertIsNotNone(self.pairs.begin())


if __name__ == "__main__":
    unittest.main()
