#!/bin/sh
# Linux / macOS. Run with sh Start-Walzer.sh or pass a local demo TAR.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
editor=${DP_UNITY:-"$HOME/Unity/Hub/Editor/2022.3.54f1/Editor/Unity"}
if [ ! -e "$editor" ] && [ -z "${DP_UNITY:-}" ]; then
    editor=/Applications/Unity/Hub/Editor/2022.3.54f1/Unity.app
fi
if [ ! -e "$editor" ]; then
    echo "Unity 2022.3.54f1 fehlt. Bitte DP_UNITY auf das Editor-Programm setzen." >&2
    exit 1
fi
command -v git >/dev/null || { echo "Bitte Git installieren." >&2; exit 1; }
python=${DP_PYTHON:-python3}
"$python" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else "Bitte Python ab 3.10 installieren.")'
name=DancingPoints-Demos-Assets.tar
archive=${1:-"$HOME/Downloads/$name"}
if [ $# -eq 0 ] && [ -f "$here/$name" ]; then archive=$here/$name; fi
if [ $# -gt 0 ] || [ -f "$archive" ] || [ -d "$HOME/DancingPoints-Unity/Assets/Projects/DancingPoints/Demos/Assets" ]; then
    exec "$python" "$here/bootstrap.py" --unity "$editor" --archive "$archive"
fi
echo 'Erster Start benötigt etwa 18 GB plus Speicher für den Unity-Import.'
envdir=${XDG_CACHE_HOME:-"$HOME/.cache"}/dancing-points/download-venv
if [ ! -e "$envdir" ]; then
    mkdir -p "$(dirname "$envdir")"
    mkdir "$envdir"
    touch "$envdir/.dancing-points"
fi
if [ -L "$envdir" ] || [ ! -f "$envdir/.dancing-points" ]; then
    echo "Fremder Ordner bleibt unverändert. $envdir" >&2
    exit 1
fi
if [ ! -x "$envdir/bin/python" ]; then "$python" -m venv "$envdir"; fi
"$envdir/bin/python" -I -c 'import gdown' 2>/dev/null || "$envdir/bin/python" -I -m pip --isolated install 'gdown>=5,<7'
exec "$envdir/bin/python" "$here/bootstrap.py" --unity "$editor" --download
