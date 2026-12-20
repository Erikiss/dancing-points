"""Offline checks. No external model weights or network access required."""
import contextlib
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import types
import unittest
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bootstrap as setup


def make_archive(path, omit=None, extras=()):
    with tarfile.open(path, "w") as archive:
        def add(name, content, kind=tarfile.REGTYPE):
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.type = kind
            archive.addfile(info, io.BytesIO(content))

        add("./Assets", b"", tarfile.DIRTYPE)
        add("./Assets.meta", b"do not replace")
        for index, guid in enumerate(setup.REFERENCES):
            if index != omit:
                name = "./Assets/" + (f"ONNX/{index}.onnx" if index < 4 else f"VWaltz/{index}.asset")
                add(name, b"fixture")
                add(name + ".meta", f"fileFormatVersion: 2\r\nguid: {guid}\r\n".encode())
        for entry in extras:
            add(*entry)
    return hashlib.sha256(path.read_bytes()).hexdigest()


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.archive = self.root / "demo.tar"
        self.dest = self.root / setup.DEMOS / "Assets"
        self.dest.parent.mkdir(parents=True)
        self.out = io.StringIO()
        redirect = contextlib.redirect_stdout(self.out)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def test_extract_real_reference_layout_and_reuse(self):
        marker = self.dest.with_suffix(".meta")
        marker.write_bytes(b"untouched")
        sha = make_archive(self.archive, extras=[("Assets/other/DD100/Waltz.note", b"hint")])
        found = setup.install_assets(self.root, self.archive, sha)
        self.assertEqual(len(found), 6)
        self.assertIn("Waltz.note", self.out.getvalue())
        self.assertEqual(marker.read_bytes(), b"untouched")
        self.archive.unlink()
        self.assertEqual(setup.install_assets(self.root, self.archive, sha), found)
        (self.dest / "ONNX/0.onnx").write_bytes(b"")
        with self.assertRaises(ValueError):
            setup.install_assets(self.root, self.archive, sha)

    def test_download_only_when_missing(self):
        def fake_download(**kwargs):
            make_archive(Path(kwargs["output"]))
            return kwargs["output"]

        downloader = Mock(side_effect=fake_download)
        with patch.dict(sys.modules, {"gdown": types.SimpleNamespace(download=downloader)}):
            setup.download(self.archive)
            setup.download(self.archive)
            downloader.assert_called_once_with(id=setup.FILE_ID, output=str(self.archive),
                                                 resume=True, use_cookies=False)
        self.assertTrue(self.archive.is_file())

    def test_unrelated_directory_is_untouched(self):
        marker = self.root / "important.txt"
        marker.write_bytes(b"keep")
        with self.assertRaisesRegex(ValueError, "Checkout"):
            setup.checkout(self.root)
        self.assertEqual(marker.read_bytes(), b"keep")
        self.assertFalse((self.root / ".git").exists())

    def test_hash_and_release_size(self):
        make_archive(self.archive)
        for digest in (setup.ARCHIVE_SHA256, "0" * 64):
            with self.assertRaises(ValueError):
                setup.install_assets(self.root, self.archive, digest)
            self.assertFalse(self.dest.exists())

    def test_no_partial_data_on_missing_guid(self):
        for omitted in range(6):
            with self.subTest(omitted=omitted):
                sha = make_archive(self.archive, omit=omitted)
                with self.assertRaisesRegex(ValueError, "VWaltz-Referenzen"):
                    setup.install_assets(self.root, self.archive, sha)
                self.assertFalse(self.dest.exists())
                self.assertFalse(list(self.root.glob(".demo-*")))

    def test_unsafe_archives(self):
        for name, kind in [
            ("../escape", tarfile.REGTYPE), ("Assets/../../escape", tarfile.REGTYPE),
            ("/unsafe", tarfile.REGTYPE), ("Assets/C:evil", tarfile.REGTYPE),
            ("Assets/..\\escape", tarfile.REGTYPE), ("Assets/con.txt", tarfile.REGTYPE),
            ("Assets/symlink", tarfile.SYMTYPE), ("Assets/linked", tarfile.LNKTYPE),
            ("Assets/fifo", tarfile.FIFOTYPE), ("Other/unrelated.file", tarfile.REGTYPE),
            ("Assets/ONNX/0.onnx", tarfile.REGTYPE),
        ]:
            with self.subTest(name=name):
                sha = make_archive(self.archive, extras=[(name, b"", kind)])
                with self.assertRaises((ValueError, FileExistsError)):
                    setup.install_assets(self.root, self.archive, sha)
                self.assertFalse((self.root / "escape").exists())
                self.assertFalse(self.dest.exists())

    def test_overlay_conflict_is_non_destructive(self):
        src = self.root / "overlay"
        src.mkdir()
        (src / "A.cs").write_text("new")
        (src / "B.cs").write_text("new")
        conflict = self.root / "Assets/B.cs"
        conflict.write_text("old")
        with patch.object(setup, "OVERLAY", src):
            with self.assertRaises(ValueError):
                setup.copy_overlay(self.root)
        self.assertEqual(conflict.read_text(), "old")
        self.assertFalse((self.root / "Assets/A.cs").exists())

    def test_local_checkout_cli_prepare_install_open_and_check(self):
        origin = self.root / "origin"
        project = self.root / "new project"
        overlay = self.root / "overlay"
        overlay.mkdir()
        (overlay / "Input.cs").write_text("fixture")
        (origin / setup.SCENE).parent.mkdir(parents=True)
        (origin / setup.SCENE).write_bytes(b"scene")
        (origin / "ProjectSettings").mkdir()
        (origin / "ProjectSettings/ProjectVersion.txt").write_text("m_EditorVersion: " + setup.VERSION)
        (origin / "Packages").mkdir()
        (origin / "Packages/manifest.json").write_text('{"dependencies":{"com.unity.sentis":"2.0.0"}}')
        setup.git(origin, "init", "--quiet")
        setup.git(origin, "add", ".")
        setup.git(origin, "-c", "user.email=fixture@example.org", "-c", "user.name=Fixture",
                  "-c", "commit.gpgsign=false", "commit", "-m", "fixture")
        sha = make_archive(self.archive)
        hook = Mock()
        fake_patch = types.SimpleNamespace(patch_project=hook)
        fake_gdown = types.SimpleNamespace(download=Mock())
        fake_editor = self.root / "Unity"
        fake_editor.touch()
        args = ["--project", str(project)]
        with patch.multiple(setup, UPSTREAM=str(origin), REVISION=setup.git(origin, "rev-parse", "HEAD"),
                            SCENE_BLOB=setup.git(origin, "hash-object", str(setup.SCENE)), OVERLAY=overlay), \
                patch.dict(sys.modules, {"patch_upstream": fake_patch, "gdown": fake_gdown}):
            setup.main(args + ["--prepare-only"])
            hook.assert_called_once_with(project)
            self.assertEqual((project / "Assets/Input.cs").read_text(), "fixture")
            self.assertFalse((project / setup.DEMOS / "Assets").exists())
            # Patch Popen only during the editor launch, preserving Git subprocesses.
            real_popen = subprocess.Popen
            launch = Mock()

            def run(command, *args, **kwargs):
                if command[0] == str(fake_editor):
                    return launch(command)
                return real_popen(command, *args, **kwargs)

            with patch.object(subprocess, "Popen", run):
                setup.main(args + ["--archive", str(self.archive), "--sha256", sha, "--unity", str(fake_editor)])
            launch.assert_called_once_with([str(fake_editor), "-openfile", str(project / setup.SCENE)])
            setup.main(args + ["--download"])
            fake_gdown.download.assert_not_called()
            self.assertEqual(hook.call_count, 3)
            setup.main(args + ["--check"])
            hook.assert_called_with(project, check=True)
            self.assertEqual(hook.call_count, 4)
            self.assertEqual(setup.git(project, "config", "--local", "core.autocrlf"), "false")
            (project / setup.SCENE).write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Originalszene"):
                setup.main(args + ["--check"])


if __name__ == "__main__":
    unittest.main()
