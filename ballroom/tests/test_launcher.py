"""Portable launcher tests. No editor, headset, download or package install."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch, AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import launcher


class LauncherTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = self.home = Path(tmp.name).resolve()
        self.here = home / "path with spaces/ballroom"
        self.project = home / "Unity"
        self.unity = home / "Programs/Unity/Hub/Editor" / launcher.bootstrap.VERSION / "Editor/Unity.exe"
        self.git = self.here / "tools/PortableGit/cmd/git.exe"
        for path in [self.git, self.unity]:
            path.parent.mkdir(parents=True)
            path.touch()
        patches = [
            patch.dict(os.environ, {"PATH": ""}, clear=True),
            patch.multiple(launcher, HERE=self.here, PROGRAMS=home / "Programs",
                           LOCAL=home / "Local", PROJECT=self.project),
            patch.object(launcher.shutil, "which", return_value=None),
            patch.object(Path, "home", return_value=home),
        ]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def test_existing_tar_order_and_reuse(self):
        beside = self.here / launcher.bootstrap.ARCHIVE
        downloads = self.home / "Downloads" / launcher.bootstrap.ARCHIVE
        downloads.parent.mkdir()
        downloads.touch()
        beside.touch()
        with patch.object(launcher.subprocess, "run") as run, patch.object(launcher, "download_python") as env:
            run.return_value.returncode = 0
            self.assertEqual(launcher.start(""), 0)
            self.assertEqual(run.call_args.args[0][-2:], ["--archive", str(beside)])
            self.assertIn(str(self.unity), run.call_args.args[0])
            self.assertTrue(os.environ["PATH"].startswith(str(self.git.parent)))
            self.assertEqual(launcher.start(str(downloads)), 0)
            self.assertEqual(run.call_args.args[0][-2:], ["--archive", str(downloads)])
            beside.unlink()
            self.assertEqual(launcher.start(""), 0)
            self.assertEqual(run.call_args.args[0][-2:], ["--archive", str(downloads)])
            (self.project / launcher.bootstrap.DEMOS / "Assets").mkdir(parents=True)
            self.assertEqual(launcher.start(""), 0)
            self.assertNotIn("--archive", run.call_args.args[0])
            env.assert_not_called()

    def test_missing_tar_uses_venv(self):
        with patch.object(launcher, "download_python", return_value=Path("isolated-python")), \
                patch.object(launcher.subprocess, "run") as run:
            launcher.start("")
            self.assertEqual(run.call_args.args[0][0], "isolated-python")
            self.assertEqual(run.call_args.args[0][-1], "--download")

    def test_foreign_environment_not_touched(self):
        directory = launcher.LOCAL / "DancingPoints/download-venv"
        directory.mkdir(parents=True)
        with self.assertRaisesRegex(ValueError, "Fremder"):
            launcher.download_python()
        self.assertEqual(list(directory.iterdir()), [])

    def test_usb_uses_hub_sdk(self):
        adb = self.unity.parent / "Data/PlaybackEngines/AndroidPlayer/SDK/platform-tools/adb.exe"
        adb.parent.mkdir(parents=True)
        adb.touch()
        with patch.object(launcher.serve, "run", new_callable=AsyncMock) as serve:
            self.assertEqual(launcher.usb(), 0)
            self.assertTrue(os.environ["PATH"].startswith(str(adb.parent)))
            serve.assert_awaited_once_with(True)


if __name__ == "__main__":
    unittest.main()
