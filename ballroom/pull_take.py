"""Zuletzt exportierte Quest-Aufnahme per ADB auf diesen PC kopieren."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

DOWNLOAD = "/sdcard/Download/"
NAME = re.compile(r"DancingPoints-([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z)(?: ?\([0-9]+\))?\.json")


def pull_latest(out, serial=None):
    adb = ["adb", "-s", serial] if serial else ["adb", "-d"]
    # Android's ls orders by download time, which can differ from recording time.
    listing = subprocess.run(adb + ["shell", "ls", "-1td", DOWNLOAD + "DancingPoints-*.json"],
                             capture_output=True, timeout=15)
    if listing.returncode:
        reason = (listing.stderr or listing.stdout).decode("utf-8", "replace").strip()
        if "No such file" not in reason:
            raise OSError(reason or "ADB-Verbindung prüfen.")
    for path in listing.stdout.decode("utf-8", "replace").splitlines():
        match = NAME.fullmatch(path[len(DOWNLOAD):]) if path.startswith(DOWNLOAD) else None
        if match:
            break
    else:
        raise ValueError("Keine Aufnahme im Download-Ordner. In der Quest „JSON speichern“ wählen.")

    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "take.json"
        subprocess.run(adb + ["pull", path, str(target)], check=True, timeout=90)
        if not target.is_file() or target.stat().st_size > 32 * 1024 * 1024:
            raise ValueError("Datei ist keine gültige Quest-Aufnahme.")
        raw = target.read_bytes()
    take = json.loads(raw)
    if (not isinstance(take, dict) or take.get("format") != "dancing-points-quest/1"
            or take.get("space") != "local-floor" or take.get("units") != "m"
            or str(take.get("createdAt")).replace(":", "-").replace(".", "-") != match[1]
            or not isinstance(take.get("frames"), list) or not 2 <= len(take["frames"]) <= 30000):
        raise ValueError("Datei passt nicht zum Aufnahmeformat der Quest.")
    out.mkdir(parents=True, exist_ok=True)
    name = Path(match[0])
    for n in range(1000):
        dest = out / (name.name if not n else f"{name.stem}-{n}.json")
        try:
            with dest.open("xb") as f:
                f.write(raw)
            return dest.resolve()
        except FileExistsError:
            continue
    raise FileExistsError("Bitte einen anderen Ausgabeordner mit --out wählen.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path.home() / "DancingPoints" / "Aufnahmen")
    parser.add_argument("--serial", help="ADB-Seriennummer bei mehreren verbundenen Geräten")
    args = parser.parse_args()
    try:
        print(pull_latest(args.out, args.serial))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Kopie fehlgeschlagen: {error}")
