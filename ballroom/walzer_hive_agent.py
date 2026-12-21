"""One fixed-purpose OmegaHive poll. Run periodically with a dedicated identity."""
import argparse
from contextlib import closing
import hashlib
import http.client as http
import json
import os
import re
import stat
import uuid

STATUS, VERIFY, PAIR = "WALZER | Status", "WALZER | Prüfen", "WALZER | Koppeln"
LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
LIMIT = 1024 * 1024
FAILURES = (OSError, http.HTTPException, ValueError, TypeError, KeyError, AttributeError, RecursionError)


def require(ok):
    if not ok:
        raise ValueError("Invalid configuration or unexpected response")


def load_token(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600
                and info.st_uid == os.geteuid() and info.st_size <= 8192)
        token = f.read(8193).decode("ascii").removesuffix("\n").removesuffix("\r")
        require(re.fullmatch(r"[!-~]{1,8192}", token))
        return token


def json_body(response):
    body = response.read(LIMIT + 1)
    require(len(body) <= LIMIT)
    return json.loads(body)


def first_event(response):
    # A stream may stay open after the JSON-RPC response.
    lines, left = [], LIMIT
    while left:
        line = response.readline(left + 1)
        require(line and len(line) <= left)
        left -= len(line)
        line = line.rstrip(b"\r\n")
        if not line and lines:
            return json.loads(b"\n".join(lines))
        if line.startswith(b"data:"):
            lines.append(line[5:].lstrip())
    raise ValueError("Event too large")


class Hive:
    def __init__(self, endpoint, token_file):
        match = re.fullmatch(rf"https://((?:{LABEL}\.)+ts\.net)/mcp", endpoint)
        require(match and len(match[1]) <= 253)
        self.host = match[1]
        self.token = load_token(token_file)

    def call(self, name, **args):
        rid = uuid.uuid4().hex
        body = json.dumps(dict(jsonrpc="2.0", id=rid, method="tools/call",
                               params=dict(name=name, arguments=args))).encode()
        headers = {"Authorization": "Bearer " + self.token, "Content-Type": "application/json",
                   "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"}
        # http.client never follows redirects. Only this HTTPS request gets a token.
        with closing(http.HTTPSConnection(self.host, timeout=20)) as conn:
            conn.request("POST", "/mcp", body, headers)
            with conn.getresponse() as response:
                mime = response.headers.get_content_type()
                require(response.status == 200 and mime in ("application/json", "text/event-stream"))
                reply = json_body(response) if mime == "application/json" else first_event(response)
        require(reply["jsonrpc"] == "2.0" and reply["id"] == rid and "error" not in reply)
        result = reply["result"]
        require(result.get("isError", False) is False and isinstance(result["structuredContent"], dict))
        return result["structuredContent"]


def local_status(login, verify=False):
    """The only local input from a goal is the choice between two fixed checks."""
    headers = {"Tailscale-User-Login": login}
    with closing(http.HTTPConnection("127.0.0.1", 8793, timeout=15)) as conn:
        conn.request("GET", "/walzer/private/manifest", headers=headers)
        with conn.getresponse() as response:
            require(response.status == 200 and response.headers.get_content_type() == "application/json")
            manifest = json_body(response)
    size, version = manifest["bytes"], manifest["sha256"]
    require(manifest["format"] == "DPWALTZ1" and type(size) is int and 12 < size <= 512 * LIMIT
            and re.fullmatch("[0-9a-f]{64}", version))
    if verify:
        digest = hashlib.sha256()
        with closing(http.HTTPConnection("127.0.0.1", 8793, timeout=30)) as conn:
            conn.request("GET", "/walzer/private/bundle", headers={**headers, "X-Walzer-SHA256": version})
            with conn.getresponse() as response:
                require(response.status == 200 and response.headers.get_content_type() == "application/octet-stream"
                        and response.getheader("Content-Length") == str(size))
                count = 0
                while data := response.read(LIMIT):
                    count += len(data)
                    require(count <= size)
                    digest.update(data)
                require(count == size and digest.hexdigest() == version)
    return f"Verfügbar · {size} Byte · Version {version[:12]}"


def run(args):
    require(args.agent_id.strip() and args.swarm.strip() and args.login.isascii()
            and args.login.isprintable() and args.login and " " not in args.login and "," not in args.login)
    hive = Hive(args.endpoint, args.token_file)
    who = hive.call("hive_whoami")
    require(who["id"] == args.agent_id and who["swarm"]["name"] == args.swarm)
    if args.check:
        print(local_status(args.login))
        return
    goals = hive.call("hive_goals", status="open")["goals"]
    require(isinstance(goals, list))
    for goal in goals:
        if goal["title"] not in (STATUS, VERIFY, PAIR):
            continue
        gid = goal["id"]
        require(re.fullmatch(r"g_[a-zA-Z0-9_-]{1,128}", gid))
        if goal["status"] != "open" or goal.get("claimed_by") not in (None, ""):
            continue
        claim = hive.call("hive_goal_claim", goal_id=gid)
        require(claim["id"] == gid and claim["status"] == "claimed" and claim["claimed_by"] == args.agent_id)
        try:
            message = local_status(args.login, goal["title"] == VERIFY)
            if goal["title"] == PAIR:
                # The tablet must still authenticate through Tailscale and
                # enter the headset code. A Hive goal cannot grant access.
                with closing(http.HTTPConnection("127.0.0.1",8793,timeout=10)) as conn:
                    conn.request("GET","/koppeln/",headers={"Tailscale-User-Login":args.login})
                    with conn.getresponse() as response:
                        require(response.status == 200 and b"www.oculus.com/open_url/" in response.read(8192))
                message = f"Auf dem Tablet öffnen und nur den Code der eigenen Brille bestätigen. https://{hive.host}:8443/koppeln/"
        except FAILURES:
            message = "Nicht verfügbar"
        done = hive.call("hive_goal_result", goal_id=gid, status="done", result=message)
        require(done["id"] == gid and done["status"] == "done")
        print(message)
        return


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for name in ("endpoint", "agent-id", "swarm", "token-file", "login"):
        parser.add_argument("--" + name, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Check identity and local availability without taking a goal")
    mode.add_argument("--run-once", action="store_true", help="Process at most one matching goal")
    try:
        run(parser.parse_args())
    except FAILURES:
        parser.exit(1, "Walzer check failed. Verify configuration, service and Hive identity.\n")


if __name__ == "__main__":
    main()
