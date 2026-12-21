"""One transfer per approval. Only the private Serve listener can approve.
The device's random credential exists only in RAM, never in the code or URL.
"""
import re
import secrets
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, quote

TTL = 300


class Pairings:
    def __init__(self):
        self.lock = Lock()
        self.pending = {}

    def begin(self):
        with self.lock:
            now = monotonic()
            self.pending = {k:v for k,v in self.pending.items() if v[1] > now}
            if len(self.pending) >= 32:
                return None
            token = secrets.token_urlsafe(32)
            occupied = {v[0] for v in self.pending.values()}
            while True:
                code = f"{secrets.randbelow(100_000_000):08d}"
                if code not in occupied:
                    break
            self.pending[token] = (code, now + TTL, False)
            return {"token": token, "code": code}

    def approve(self, code):
        with self.lock:
            for token,(expected,until,ready) in self.pending.items():
                if expected == code and not ready and monotonic() < until:
                    self.pending[token] = (expected, until, True)
                    return True
            return False

    def state(self, token, consume=False):
        with self.lock:
            row = self.pending.get(token)
            if row is None or monotonic() >= row[1]:
                return "expired"
            if not row[2]:
                return "waiting"
            if consume:
                del self.pending[token]
            return "ready"


def tablet(handler, pairings):
    """Serve-only form, outside the WebXR service-worker scope."""
    ok = False
    feedback = ""
    if handler.command == "POST":
        size = handler.headers.get_all("Content-Length", [])
        if (len(size) != 1 or not size[0].isdigit() or len(size[0]) > 2
                or handler.headers.get("Content-Type") != "application/x-www-form-urlencoded"):
            return handler.reply(400)
        form = parse_qs(handler.rfile.read(int(size[0])).decode("ascii", "ignore"))
        code = form.get("code", [""])[0].replace(" ", "")
        ok = pairings.approve(code)
        feedback = ("Freigegeben. Die Brille lädt das Modell jetzt automatisch." if ok else
                    "Der Code ist falsch, abgelaufen oder bereits verwendet.")
    html = """<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self'">
<link rel="stylesheet" href="/walzer/style.css"><title>Quest koppeln · Dancing Points</title></head>
<body><main><p class="overline">Dancing Points · Wiener Walzer</p>
<h1>Quest koppeln</h1><p class="description" role="status">""" + feedback + "</p>"
    if not ok:
        host = handler.server.device_host or ""
        if re.fullmatch(r"[a-z0-9.-]+\.ts\.net",host):
            launch = quote(f"https://{host}:10000/walzer/", safe="")
            html += (f'<p><a class="questLaunch" rel="noopener noreferrer" target="_blank" '
                     f'href="https://www.oculus.com/open_url/?url={launch}">An Meta Quest senden</a></p>')
        html += """<p class="hint">Gib nur den Code ein, den du gerade in deiner eigenen Brille siehst.
Er erlaubt diesem Gerät, dein privates Walzerpaket einmal zu laden. Der Code gilt fünf Minuten.</p>
<form class="row" method="post" autocomplete="off">
<label>Code der Brille <input class="pairInput" name="code" inputmode="numeric" pattern="[0-9]{4} ?[0-9]{4}" maxlength="9" required></label>
<button class="primary">Quest freigeben</button></form>"""
    handler.reply(200, (html+"</main></body></html>").encode(), "text/html; charset=utf-8")
