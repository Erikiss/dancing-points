"""Install the private Quest app once on a Linux host running Tailscale and systemd.

Use --check-only to validate the input offline. The installation refuses to
replace any existing service, system account, Serve route or model directory.
"""
import argparse
from contextlib import ExitStack
import grp
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import socket
import subprocess
import sys
import time

import hive_quest as hive

SOURCE = Path(__file__).resolve().parents[1]
NAME = "walzer-quest"
HOME = Path("/opt") / NAME
UNIT = Path("/etc/systemd/system") / (NAME + ".service")
PACK = "Wiener_Walzer.dpw"
TARGET = "http://127.0.0.1:8793"


def run(*args, check=True):
    return subprocess.run(args, check=check, stdout=subprocess.PIPE, text=True,
                          stdin=subprocess.DEVNULL, timeout=60).stdout.strip()


def check_input(source, pack, pairing):
    assets = [Path("ballroom/hive_quest.py"), Path("ballroom/pairing.py"), Path("ballroom/walzer_hive_agent.py")]
    assets.extend(Path("webxr") / p[1:] for p in sorted(hive.ASSETS | {"/walzer/index.html"}))
    for rel in assets:
        path = source / rel
        if not path.is_file() or path.resolve() != path or not path.stat().st_size:
            raise ValueError(f"Quelldatei fehlt oder ist verlinkt: {rel}")
    if pairing and "--pair-port" not in (source / assets[0]).read_text(encoding="utf-8"):
        raise ValueError("Diese Serverversion unterstützt keine Kopplung.")
    if pack.is_symlink():
        raise ValueError("Das Paket muss eine reguläre Datei sein.")
    return assets, hive.Package(pack).manifest


def free_routes(pairing, funnel=False):
    # Also refuse stale proxies to the loopback ports, even on other HTTPS ports.
    routes = json.loads(run("tailscale", "serve", "status", "--json"))
    if not isinstance(routes, dict):
        raise ValueError("Unbekannte Tailscale-Konfiguration.")
    ports = "8443|8793" + ("|8794" if pairing else "")
    if funnel:
        ports += "|10000"
    if re.search(rf'(?<![0-9])({ports})(?![0-9])', json.dumps(routes)):
        raise ValueError("Ein benötigter Port wird bereits von Tailscale verwendet.")


def unit_text(pairing, hostname=None):
    extra = " --pair-port 8794" if pairing else ""
    if pairing and hostname:
        extra += f" --device-host {hostname}"
    return f"""[Unit]
Description=Privater Wiener Walzer für die Quest
After=network.target tailscaled.service

[Service]
User={NAME}
Group={NAME}
EnvironmentFile={HOME}/login.env
ExecStart=/usr/bin/python3 -EsB {HOME}/ballroom/hive_quest.py --login=${{LOGIN}} --pack {HOME}/{PACK}{extra}
Restart=on-failure
UMask=0077
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
NoNewPrivileges=true
RestrictAddressFamilies=AF_INET AF_UNIX
IPAddressDeny=any
IPAddressAllow=localhost

[Install]
WantedBy=multi-user.target
"""


def ready(login, manifest, route="/walzer/private/manifest"):
    for _ in range(60):
        conn = http.client.HTTPConnection("127.0.0.1", 8793, timeout=2)
        try:
            conn.request("GET", route, headers={"Tailscale-User-Login": login})
            result = conn.getresponse()
            if result.status == 200 and json.loads(result.read(2048)) == manifest:
                return
            break
        except ConnectionRefusedError:
            time.sleep(.25)
        finally:
            conn.close()
    raise ValueError("Lokaler Modelltest fehlgeschlagen.")


def publish_device():
    # The untrusted listener must require a session even if a proxy header is present.
    for route in ("/walzer/private/manifest", "/walzer/private/dd100/manifest"):
        conn = http.client.HTTPConnection("127.0.0.1", 8794, timeout=4)
        try:
            conn.request("GET", route)
            if conn.getresponse().status != 403:
                raise ValueError("Kopplungsschutz nicht aktiv.")
        finally:
            conn.close()
    routes=json.loads(run("tailscale","serve","status","--json"))
    if not isinstance(routes,dict) or re.search(r"(?<![0-9])(10000|8794)(?![0-9])", json.dumps(routes)):
        raise ValueError("Kopplungsport bereits belegt.")
    run("tailscale","funnel","--bg","--https=10000","http://127.0.0.1:8794")


def install(login, pack, pairing, assets, manifest, funnel=False):
    if os.geteuid() != 0:
        raise ValueError("Installation auf dem Server benötigt root.")
    if os.path.lexists(HOME) or os.path.lexists(UNIT) or run(
            "systemctl", "show", "--property=LoadState", "--value", UNIT.name) != "not-found":
        raise ValueError("Ziel oder Dienst bereits vorhanden.")
    for lookup in (pwd.getpwnam, grp.getgrnam):
        try:
            lookup(NAME)
        except KeyError:
            continue
        raise ValueError("Dienstkonto oder Gruppe bereits vorhanden.")
    for port in ([8793, 8794] if pairing else [8793]):
        with socket.socket() as test:
            test.bind(("127.0.0.1", port))
    state = json.loads(run("tailscale", "status", "--json"))
    dns = state["Self"]["DNSName"].rstrip(".")
    if state["BackendState"] != "Running" or not re.fullmatch(r"[a-z0-9.-]+\.ts\.net", dns):
        raise ValueError("Tailscale und MagicDNS auf dem Server prüfen.")
    free_routes(pairing, funnel)
    dd100 = hive.optional_dd100(pack)
    with ExitStack() as rollback:
        run("useradd", "--system", "--user-group", "--no-create-home", "--home-dir",
            "/nonexistent", "--shell", shutil.which("nologin") or "/sbin/nologin", NAME)
        rollback.callback(run, "userdel", NAME, check=False)
        gid = grp.getgrnam(NAME).gr_gid
        HOME.mkdir(mode=0o700)
        rollback.callback(shutil.rmtree, HOME)
        for rel in assets:
            dst = HOME / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            for directory in rel.parents:
                if directory.parts:
                    (HOME / directory).chmod(0o755)
            shutil.copyfile(SOURCE / rel, dst)
            dst.chmod(0o644)
        packages = [(pack, HOME / PACK)]
        if dd100:
            packages.append((dd100.path, HOME / hive.DD100_NAME))
        for src, dst in packages:
            shutil.copyfile(src, dst, follow_symlinks=False)
            if dst.is_symlink():
                raise ValueError("Verlinktes Paket abgelehnt.")
            dst.chmod(0o640)
            os.chown(dst, 0, gid)
        installed = hive.Package(HOME / PACK)
        if installed.manifest != manifest or (dd100 and installed.dd100.manifest != dd100.manifest):
            raise ValueError("Paket hat sich beim Kopieren geändert.")
        (HOME / "login.env").write_text(f"LOGIN={login}\n", encoding="ascii")
        (HOME / "login.env").chmod(0o600)
        os.chown(HOME, 0, gid)
        HOME.chmod(0o750)
        rollback.callback(run, "systemctl", "daemon-reload", check=False)
        with UNIT.open("x", encoding="utf-8") as file:
            rollback.callback(UNIT.unlink)
            file.write(unit_text(pairing,dns if funnel else None))
        run("systemctl", "daemon-reload")
        rollback.callback(run, "systemctl", "disable", "--now", UNIT.name, check=False)
        run("systemctl", "enable", "--now", UNIT.name)
        ready(login, manifest)
        if dd100:
            ready(login, dd100.manifest, "/walzer/private/dd100/manifest")
        free_routes(pairing, funnel)
        run("tailscale", "serve", "--bg", "--https=8443", TARGET)
        rollback.pop_all()
    print(f"Privater Dienst eingerichtet. https://{dns}:8443/walzer/")
    if pairing:
        print(f"Freigabe auf dem Tablet unter https://{dns}:8443/koppeln/")
        if funnel:
            try:
                publish_device()
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                sys.exit(f"Privater Dienst installiert. Funnel bitte prüfen. {error}")
            print(f"Quest-Link ohne Zugangsdaten https://{dns}:10000/walzer/")
        else:
            print("Kopplung lokal auf 127.0.0.1:8794 vorbereitet. Kein öffentlicher Zugang aktiviert.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--login", help="Tailscale login name allowed to use the service")
    parser.add_argument("--pack", type=Path, default=SOURCE / PACK)
    parser.add_argument("--pairing", action="store_true", help="Add the local pairing listener only")
    parser.add_argument("--funnel", action="store_true", help="Opt in to the public pairing page on HTTPS 10000 (implies --pairing)")
    parser.add_argument("--check-only", action="store_true", help="Offline check without system changes")
    args = parser.parse_args()
    args.pairing = args.pairing or args.funnel
    if not args.check_only and not args.login:
        parser.error("--login is required for installation")
    if args.login and not re.fullmatch(r"[a-zA-Z0-9_.+@-]{1,254}", args.login):
        parser.error("Invalid login")
    try:
        assets, manifest = check_input(SOURCE, args.pack, args.pairing)
        if args.check_only:
            print(json.dumps(manifest))
            return
        install(args.login, args.pack, args.pairing, assets, manifest, args.funnel)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(f"Installation gestoppt. {error}")


if __name__ == "__main__":
    main()
