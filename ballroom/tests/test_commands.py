"""Exercise the platform launcher, without opening the real Unity Editor."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class WrapperTest(unittest.TestCase):
    def test_native_entry_point_passes_paths_to_bootstrap(self):
        src = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp) / 'Tanz Test'
            stage.mkdir()
            for name in ['launcher.py','Start-Walzer.sh','Start-Walzer.cmd','serve.py']:
                shutil.copyfile(src / name, stage / name)
            # Fake entry point captures invocation; no actual Unity, git clone or venv.
            (stage/'bootstrap.py').write_text("""
import sys
from pathlib import Path
VERSION='2022.3.54f1'
ARCHIVE='DancingPoints-Demos-Assets.tar'
DEMOS=Path('demo')
if __name__ == '__main__':
    Path(__file__).with_suffix('.log').write_text('\\n'.join(sys.argv[1:]), encoding='utf-8')
""")
            archive = stage / 'Local demo.tar'
            archive.touch()
            env = dict(os.environ, DP_UNITY=sys.executable, DP_PYTHON=sys.executable,
                       HOME=tmp, USERPROFILE=tmp)
            if sys.platform == 'win32':
                cmd = ['cmd.exe','/d','/c','Start-Walzer.cmd',str(archive)]
            else:
                cmd = ['sh', 'Start-Walzer.sh', str(archive)]
            subprocess.run(cmd, check=True, env=env, cwd=stage, timeout=30, stdin=subprocess.DEVNULL)
            args = (stage/'bootstrap.log').read_text(encoding='utf-8').splitlines()
            self.assertTrue(Path(args[args.index('--unity')+1]).samefile(sys.executable))
            self.assertTrue(Path(args[args.index('--archive')+1]).samefile(archive))
