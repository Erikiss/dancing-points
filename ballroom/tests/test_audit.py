import hashlib
import io
from pathlib import Path
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import audit_archives as audit


class AuditTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "fixture.tar"

    def make_archive(self, records):
        with tarfile.open(self.path, "w") as tar:
            for name, data in records:
                info = tarfile.TarInfo(name)
                if data is None:
                    info.type = tarfile.SYMTYPE
                    info.linkname = "/etc/passwd"
                    tar.addfile(info)
                else:
                    info.size = len(data)
                    tar.addfile(info, io.BytesIO(data))

    def test_inventory_and_hints(self):
        entries = [(f"./dancing/vwaltz/{role}/model.onnx", b"fixture") for role in audit.ROLES]
        self.make_archive(entries + [
            ("dancing/other/args.txt", b"data_name_filter=DD_100\nprivate-text"),
            ("dancing/dd100/waltz/args.txt", b"DD100"),
            ("dancing/dd100/waltz/weights.pt", b"unsafe pickle"),
            ("Assets/Duolando.prefab", b"ambiguous"),
            ("dancing/big/args.txt", b"x" * (audit.MAX_ARGS + 1)),
            ("dancing/other/DD100.onnx", None),
            ("../args.txt", b"plain data"),
        ])
        result = audit.audit(self.path)
        self.assertIsNone(result["original"])
        self.assertEqual(result["vwaltz_missing"], [])
        self.assertEqual(result["dd100_model_or_config_hint_count"], 3)
        self.assertEqual(result["dd100_other_file_count"], 1)
        self.assertEqual(result["skipped_large_args"], ["dancing/big/args.txt"])
        self.assertNotIn("private-text", str(result))
        self.assertEqual([self.path], list(self.path.parent.iterdir()))

    def test_unity_guids(self):
        entries = []
        for guid, role in audit.GUID_ROLES.items():
            name = f"Assets/ONNX/{role}.onnx"
            entries.append((name + ".meta", f"fileFormatVersion: 2\nguid: {guid}\n".encode()))
            entries.append((name, b"fixture"))
        self.make_archive(entries)
        result = audit.audit(self.path)
        self.assertEqual(len(result["vwaltz_targets"]), 4)
        self.assertEqual(result["vwaltz_missing"], [])

    def test_smoke_failure_keeps_inventory(self):
        self.make_archive([("dancing/vwaltz/tracking_leader/model.onnx", b"fixture"),
                           ("dd100/args.txt", b"DD100")])
        data = self.path.read_bytes()
        pin = ("id", len(data), hashlib.sha256(data).hexdigest())
        with mock.patch.dict(audit.ARCHIVES, {"checkpoints": pin}), \
                mock.patch.object(audit, "run_model", side_effect=ValueError("test error")):
            result = audit.audit(self.path, smoke=True)
        self.assertFalse(result["smoke_passed"])
        self.assertEqual(len(result["vwaltz_missing"]), 3)
        self.assertEqual(result["dd100_model_or_config_hint_count"], 1)
        self.assertEqual(result["smoke"]["tracking_leader"]["error"], "test error")

    def test_unknown_tar_cannot_execute(self):
        self.make_archive([("model.onnx", b"bad")])
        with self.assertRaisesRegex(ValueError, "verified original"):
            audit.audit(self.path, smoke=True)

    def test_download_verification_and_cleanup(self):
        self.make_archive([("a.txt", b"a")])
        data = self.path.read_bytes()
        dests = []

        def download(**opts):
            dest = Path(opts["output"])
            dest.write_bytes(data)
            dests.append(dest)
            return dest

        with mock.patch.dict(sys.modules, {"gdown": SimpleNamespace(download=download)}):
            for bad in [True, False]:
                digest = "f"*64 if bad else hashlib.sha256(data).hexdigest()
                with mock.patch.dict(audit.ARCHIVES, {"demo": ("id", len(data), digest)}):
                    if bad:
                        with self.assertRaisesRegex(ValueError, "verified original"):
                            audit.download_and_audit("demo", False)
                    else:
                        self.assertEqual(audit.download_and_audit("demo", False)["original"], "demo")
                self.assertFalse(dests[-1].exists())

    def test_smoke_refuses_invalid_output(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("numpy optional")
        for role in audit.ROLES:
            ins, outs = audit.signatures(role)
            meta = {"input_joints": "b_head,b_r_wrist,b_l_wrist", "fps": "30"}
            values = [np.zeros((1, n), dtype=np.float32) for n in outs.values()]
            session = SimpleNamespace(
                get_modelmeta=lambda: SimpleNamespace(custom_metadata_map=meta),
                get_inputs=lambda: [SimpleNamespace(name=k, type="tensor(float)", shape=[None, n])
                                    for k, n in ins.items()],
                get_outputs=lambda: [SimpleNamespace(name=k) for k in outs],
                run=lambda names, feed: values,
            )
            self.assertTrue(audit.smoke_model(session, role)["finite_zero_input_test"])
            values[0][0, 0] = np.nan
            with self.assertRaisesRegex(ValueError, "non-finite"):
                audit.smoke_model(session, role)
            meta["input_joints"] = "head"
            with self.assertRaisesRegex(ValueError, "joints"):
                audit.smoke_model(session, role)


if __name__ == "__main__":
    unittest.main()
