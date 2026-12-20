"""Small Windows entry point for the .cmd launchers. No global installation."""
import asyncio
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import venv

if __package__:
    from . import bootstrap, serve
else:
    import bootstrap
    import serve

HERE = Path(__file__).resolve().parent
PROJECT = Path.home() / "DancingPoints-Unity"
LOCAL = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
PROGRAMS = Path(os.environ.get("ProgramW6432") or os.environ.get("ProgramFiles", "C:/Program Files"))


def executable(variable, candidates):
    if os.environ.get(variable):
        path = Path(os.environ[variable].strip('"')).expanduser()
        if not path.is_file():
            raise ValueError(f"{variable} ist ungültig. Bitte vollständigen Dateipfad angeben: {path}")
        return path.resolve()
    return next((Path(p).resolve() for p in candidates if p and Path(p).is_file()), None)


def unity_path():
    return executable("DP_UNITY", [
        PROGRAMS / "Unity/Hub/Editor" / bootstrap.VERSION / "Editor/Unity.exe",
        LOCAL / "Programs/Unity/Hub/Editor" / bootstrap.VERSION / "Editor/Unity.exe",
        shutil.which("Unity.exe"),
    ])


def add_tool(name, paths, hint):
    variable = "DP_" + name.upper()
    exe = executable(variable, [shutil.which(name + ".exe"), *paths])
    if not exe or exe.name.lower() != name + ".exe":
        raise ValueError(f"{name}.exe fehlt. {hint}\nAlternativ {variable} auf die .exe setzen.")
    os.environ["PATH"] = str(exe.parent) + os.pathsep + os.environ.get("PATH", "")


def download_python():
    directory = LOCAL / "DancingPoints" / "download-venv"
    marker = directory / ".dancing-points"
    python = directory / "Scripts/python.exe"
    if not directory.exists():
        directory.mkdir(parents=True)
        marker.touch(exist_ok=False)
    if directory.is_symlink() or not marker.is_file():
        raise ValueError(f"Fremder Ordner bleibt unverändert: {directory}")
    if not python.is_file():
        print(f"Erstelle lokale Download-Umgebung in {directory} ...", flush=True)
        venv.EnvBuilder(with_pip=True).create(directory)
    if subprocess.run([str(python), "-I", "-c", "import gdown"], stderr=subprocess.DEVNULL).returncode:
        subprocess.run([str(python), "-I", "-m", "pip", "--isolated", "install", "gdown>=5,<7"], check=True)
    return python


def start(arg):
    unity = unity_path()
    if not unity:
        raise ValueError(f"Unity {bootstrap.VERSION} fehlt. Mit Unity Hub installieren oder DP_UNITY "
                         "auf den Pfad zur Unity.exe setzen.")
    add_tool("git", [PROGRAMS / "Git/cmd/git.exe", LOCAL / "Programs/Git/cmd/git.exe",
                     HERE / "tools/PortableGit/cmd/git.exe", HERE / "PortableGit/cmd/git.exe"],
             "Git für Windows installieren oder PortableGit unter tools entpacken.")
    flags = ["--project", str(PROJECT), "--unity", str(unity)]
    python = Path(sys.executable)
    if not (PROJECT / bootstrap.DEMOS / "Assets").exists():
        candidates = [Path(arg)] if arg else [HERE / bootstrap.ARCHIVE,
                                              HERE.parent / bootstrap.ARCHIVE,
                                              Path.home() / "Downloads" / bootstrap.ARCHIVE]
        archive = next((p for p in candidates if p.is_file()), None)
        if archive:
            flags += ["--archive", str(archive.resolve())]
        elif arg:
            raise ValueError(f"Archiv nicht gefunden: {arg}")
        else:
            print("Erster Start: Download und Entpacken benötigen etwa 18 GB plus Unity-Import.", flush=True)
            python = download_python()
            flags += ["--download"]
    return subprocess.run([str(python), str(HERE / "bootstrap.py"), *flags]).returncode


def usb(pull=False):
    paths = [HERE / "tools/platform-tools/adb.exe", HERE / "platform-tools/adb.exe",
             LOCAL / "Android/Sdk/platform-tools/adb.exe"]
    for env in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        if os.environ.get(env):
            paths.append(Path(os.environ[env]) / "platform-tools/adb.exe")
    unity = unity_path()
    if unity:
        paths.append(unity.parent / "Data/PlaybackEngines/AndroidPlayer/SDK/platform-tools/adb.exe")
    add_tool("adb", paths, "Android SDK Platform-Tools unter tools entpacken.")
    print("Quest per USB verbinden und USB-Debugging für diesen PC auf der Brille erlauben.", flush=True)
    if pull:
        if __package__:
            from .pull_take import pull_latest
        else:
            from pull_take import pull_latest
        print(pull_latest(Path.home() / "DancingPoints/Aufnahmen"))
        return 0
    asyncio.run(serve.run(True))
    return 0


if __name__ == "__main__":
    try:
        arg = sys.argv[1] if len(sys.argv) > 1 else ""
        if arg.lower() in ("--usb", "--pull"):
            sys.exit(usb(pull=arg.lower() == "--pull"))
        sys.exit(start(arg))
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError, tarfile.TarError) as error:
        sys.exit(f"Start fehlgeschlagen: {error}")
