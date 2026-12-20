#!/usr/bin/env python3
"""Install the pinned Dancing Points Unity demo and its optional Quest input.

python ballroom/bootstrap.py --download
python ballroom/bootstrap.py --archive /path/to/DancingPoints-Demos-Assets.tar
python ballroom/bootstrap.py --check

Use --sha256 only for an independently verified repack of the same upstream assets.
The official Drive archive is checked against its size and SHA-256 by default.
"""

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

UPSTREAM = "https://github.com/PeizhuoLi/dancing-points-unity.git"
REVISION = "dc493af92b2e9bce3ce7b617adaa4daed4285e95"
VERSION = "2022.3.54f1"
FILE_ID = "1foaYyk1_v_kizXwhWPjSIadlZfCIYQYc"
DRIVE_URL = f"https://drive.google.com/file/d/{FILE_ID}/view"
ARCHIVE = "DancingPoints-Demos-Assets.tar"
ARCHIVE_BYTES = 8_946_444_800
ARCHIVE_SHA256 = "1ac8188689cc17b87e78fc489a3337cbaa01db0b2abdc7e61f5fa921ec67b29a"
DEMOS = Path("Assets/Projects/DancingPoints/Demos")
SCENE = DEMOS / "Release-scenes/waltz-release.unity"
SCENE_BLOB = "cdcad41866fe7c74ccf7a568c88e50e5045d4c1d"
OVERLAY = Path(__file__).resolve().parent / "UnityOverlay/Assets"

# Pinned binary scene. The two ONNXMappingAndTracking components reference
# external file IDs 13, 14 and 17, 18. The two MotionEditors store the selected
# clip GUIDs as strings. Match .meta GUIDs, not filenames inferred from the style.
REFERENCES = {
    "9d71eb370110347c6b6bfb4677575751": "Mapping Leader",
    "a1fef110d08a04c9384bef1209db5c59": "Tracking Leader",
    "3d72473e6d44d44089032b1901b348bc": "Mapping Follower",
    "2565d280cf7e443399498efdad54353a": "Tracking Follower",
    "2a850655247454a75958fa716a7b4eaf": "VWaltz / 0",
    "96013bd4e41ac417cb0b06ee9e4eaa63": "VWaltz / 1",
}


def git(root, *args):
    return subprocess.check_output(
        ["git", "-C", str(root), *args], text=True, encoding="utf-8"
    ).strip()


def check_project(root):
    if not (root / ".git").exists() or git(root, "rev-parse", "HEAD") != REVISION:
        raise ValueError(f"{root} ist kein Checkout von {REVISION}. Bitte einen neuen Zielordner wählen.")
    if (root / DEMOS).resolve() != root.resolve() / DEMOS:
        raise ValueError(f"Unerwartete Verknüpfung im Demo-Verzeichnis: {root / DEMOS}")
    version = (root / "ProjectSettings/ProjectVersion.txt").read_text(encoding="utf-8-sig")
    packages = json.loads((root / "Packages/manifest.json").read_text(encoding="utf-8-sig"))
    if f"m_EditorVersion: {VERSION}" not in version.splitlines() or \
            packages["dependencies"].get("com.unity.sentis") != "2.0.0":
        raise ValueError(f"Unity {VERSION} und Sentis 2.0.0 erwartet.")
    if git(root, "hash-object", "--no-filters", "--", SCENE.as_posix()) != SCENE_BLOB:
        raise ValueError(f"Die Originalszene wurde geändert: {SCENE}")
    print(f"Unity {VERSION}, {REVISION[:12]}, originale VWaltz-Szene geprüft.")


def checkout(root):
    if not root.exists() or (root.is_dir() and not any(root.iterdir())):
        root.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
            git(tmp, "init", "--quiet")
            git(tmp, "config", "core.autocrlf", "false")
            if sys.platform == "win32":
                git(tmp, "config", "core.longpaths", "true")
            git(tmp, "remote", "add", "origin", UPSTREAM)
            git(tmp, "fetch", "--depth=1", "--no-tags", "origin", REVISION)
            git(tmp, "checkout", "--detach", REVISION)
            # Do not replace an existing directory containing user data.
            if root.exists():
                root.rmdir()  # succeeds only if still empty
            Path(tmp).rename(root)
    check_project(root)


def verify_archive(path, digest):
    if not path.is_file():
        raise ValueError(f"{path} fehlt. --download verwenden oder --archive mit Datei von {DRIVE_URL}.")
    if digest == ARCHIVE_SHA256 and path.stat().st_size != ARCHIVE_BYTES:
        raise ValueError(f"{path}: {ARCHIVE_BYTES} Bytes erwartet, {path.stat().st_size} gefunden.")
    print(f"Prüfe SHA-256 von {path} ...", flush=True)
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            hasher.update(chunk)
    if hasher.hexdigest() != digest:
        raise ValueError(f"Falsche SHA-256 ({hasher.hexdigest()}). Archiv wird nicht entpackt.")


def download(path):
    if path.exists():
        return
    try:
        import gdown
    except ImportError as exc:
        raise RuntimeError(
            f'Für --download bitte "{sys.executable}" -m pip install gdown ausführen. '
            f"Alternativ {DRIVE_URL} im Browser laden und mit --archive angeben."
        ) from exc
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"Lade {ARCHIVE} von Google Drive nach {path} ...", flush=True)
    try:
        saved = gdown.download(id=FILE_ID, output=str(path), resume=True, use_cookies=False)
        if not saved or Path(saved).resolve() != path.resolve():
            raise RuntimeError("Kein vollständiger Download.")
    except Exception as exc:
        raise RuntimeError(f"Download fehlgeschlagen: {exc}\nManuell: {DRIVE_URL}, dann --archive.") from exc


def unpack(path, staging):
    """Stream regular files only. The staging root is a new, private directory."""
    count = 0
    with tarfile.open(path, mode="r|*") as archive:
        for member in archive:
            parts = PurePosixPath(member.name).parts
            if not parts and member.isdir():
                continue
            if not parts or any(p in ("/", "..") or "\\" in p or ":" in p or
                                p.endswith((".", " ")) or
                                re.match(r"(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)", p)
                                for p in parts) or not (member.isdir() or member.isfile()):
                raise ValueError(f"Unsicherer TAR-Eintrag: {member.name!r}")
            if parts[0] in ("Assets.meta", "__MACOSX", ".DS_Store") or parts[-1].startswith("._"):
                # Assets.meta is already tracked in the upstream repository.
                continue
            if parts[0] != "Assets":
                raise ValueError(f"Unerwarteter Archivpfad: {member.name!r}. Demos-Assets.tar benötigt.")
            dest = staging.joinpath(*parts)
            if member.isdir():
                dest.mkdir(parents=True, exist_ok=True)
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as source, dest.open("xb") as target:
                    shutil.copyfileobj(source, target, 1024 * 1024)
                count += 1
    print(f"{count} Demo-Dateien entpackt.")


def inspect_assets(folder):
    """Resolve the four network and two clip GUIDs against the real Unity assets."""
    if not folder.is_dir() or folder.is_symlink():
        raise ValueError(f"Demo-Assets fehlen: {folder}")
    found = {}
    hints = set()
    for path in folder.rglob("*"):
        rel = path.relative_to(folder)
        if re.search(r"dd[ _-]?100|duolando", rel.as_posix(), re.I):
            hints.add(rel.as_posix())
        if path.suffix.lower() != ".meta" or not path.is_file():
            continue
        with path.open("rb") as stream:
            match = re.search(rb"(?m)^guid:\s*([0-9a-f]{32})\s*$", stream.read(4096))
        if not match:
            continue
        guid = match.group(1).decode("ascii")
        if guid not in REFERENCES:
            continue
        target = path.with_suffix("")
        if guid in found or target.is_symlink() or not target.is_file() or target.stat().st_size == 0:
            raise ValueError(f"Fehlendes, leeres oder doppeltes Unity-Asset für {REFERENCES[guid]}: {target}")
        with target.open("rb") as stream:
            if stream.read(64).startswith(b"version https://git-lfs.github.com/spec/"):
                raise ValueError(f"Nur ein Git-LFS-Verweis: {target}")
        found[guid] = rel.with_suffix("").as_posix()
    if hints:
        print("DD100/Duolando-Namenshinweise (keine Bestätigung eines Checkpoints):",
              *sorted(hints)[:10], sep="\n  ")
    else:
        print("Keine DD100/Duolando-Namenshinweise in den Demo-Assets.")
    missing = [label for guid, label in REFERENCES.items() if guid not in found]
    if missing:
        raise ValueError("VWaltz-Referenzen fehlen: " + ", ".join(missing))
    for guid, label in REFERENCES.items():
        print(f"  {label}: {found[guid]}")
    return found


def install_assets(root, path, digest):
    dest = root / DEMOS / "Assets"
    if dest.exists() or dest.is_symlink():
        print("Vorhandene Demo-Dateien werden geprüft und unverändert weiterverwendet.")
        return inspect_assets(dest)
    verify_archive(path, digest)
    if digest == ARCHIVE_SHA256 and shutil.disk_usage(root).free < ARCHIVE_BYTES:
        raise OSError("Zu wenig Speicher zum Entpacken. Etwa 9 GB plus Platz für Unity-Import freigeben.")
    # Stage outside Assets so a partial package cannot be imported.
    with tempfile.TemporaryDirectory(dir=root, prefix=".demo-") as tmp:
        stage = Path(tmp)
        unpack(path, stage)
        found = inspect_assets(stage / "Assets")
        (stage / "Assets").rename(dest)
    return found


def copy_overlay(root, check=False):
    if not OVERLAY.is_dir():
        raise ValueError(f"UnityOverlay fehlt: {OVERLAY}")
    pending = []
    sources = sorted(OVERLAY.rglob("*"))
    if not any(path.suffix == ".cs" and path.is_file() for path in sources):
        raise ValueError("Keine C#-Dateien im UnityOverlay.")
    for src in sources:
        if not src.is_file():
            continue
        dest = root / "Assets" / src.relative_to(OVERLAY)
        if dest.is_symlink() or not dest.resolve().is_relative_to(root.resolve() / "Assets"):
            raise ValueError(f"Ungültiger Zielpfad: {dest}")
        if dest.exists():
            if dest.read_bytes() != src.read_bytes():
                raise ValueError(f"Geänderte Datei wird nicht überschrieben: {dest}")
        else:
            pending.append((src, dest))
    if check and pending:
        raise ValueError(f"Overlay-Datei fehlt: {pending[0][1]}")
    for src, dest in pending:
        dest.parent.mkdir(parents=True, exist_ok=True)
        with src.open("rb") as source, dest.open("xb") as target:
            shutil.copyfileobj(source, target)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--project", type=Path, default=Path.home() / "DancingPoints-Unity")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--archive", type=Path, help="Lokale TAR-Datei der Unity-Demo")
    source.add_argument("--download", action="store_true", help="Fehlendes Archiv mit gdown herunterladen")
    source.add_argument("--prepare-only", action="store_true", help="Nur Checkout, Overlay und Patch installieren")
    source.add_argument("--check", action="store_true", help="Lokales Projekt und Demo-Referenzen nur prüfen")
    parser.add_argument("--sha256", type=str.lower, help="Eigener, unabhängig geprüfter Archiv-Hash")
    parser.add_argument("--unity", type=Path, help="Unity-Editor-Programm zum Öffnen der Walzer-Szene")
    args = parser.parse_args(argv)
    if args.unity and (args.check or args.prepare_only):
        parser.error("--unity erst nach vollständiger Installation verwenden.")
    if args.sha256 and (not args.archive or not re.fullmatch("[0-9a-f]{64}", args.sha256)):
        parser.error("--sha256 benötigt --archive und einen vollständigen SHA-256-Wert.")
    if __package__:
        from .patch_upstream import patch_project
    else:
        from patch_upstream import patch_project
    root = args.project.expanduser().resolve()
    if args.check:
        check_project(root)
        copy_overlay(root, check=True)
        patch_project(root, check=True)
        inspect_assets(root / DEMOS / "Assets")
        return
    checkout(root)
    if not args.prepare_only:
        path = (args.archive or (Path.home() / "Downloads" / ARCHIVE)).expanduser().resolve()
        if args.download and not (root / DEMOS / "Assets").exists():
            download(path)
        install_assets(root, path, args.sha256 or ARCHIVE_SHA256)
    copy_overlay(root)
    patch_project(root)
    print(f"Projekt: {root}")
    if args.prepare_only:
        print("Quellcode vorbereitet. Vor dem Öffnen --download oder --archive ausführen.")
        return
    print(f"Wiener Walzer: {SCENE.as_posix()}. Keine Zuordnung zum DD100-Video vorausgesetzt.")
    if args.unity:
        exe = args.unity.expanduser().resolve()
        if exe.suffix == ".app":
            exe = exe / "Contents/MacOS/Unity"
        if not exe.is_file():
            raise ValueError(f"Unity-Editor nicht gefunden: {exe}")
        subprocess.Popen([str(exe), "-openfile", str(root / SCENE)])


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, RuntimeError, tarfile.TarError, subprocess.CalledProcessError) as error:
        sys.exit(f"Setup: {error}")
