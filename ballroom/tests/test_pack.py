"""Small offline fixtures for DPWALTZ1. No weights, GPU, downloads or Unity."""
import hashlib
import io
import json
from pathlib import Path
import struct
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import make_quest_pack as pack


class PackTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "example.dpw"

    def test_exact_packing_and_no_overwrite(self):
        ordered = ["mapping_leader", "tracking_leader", "mapping_follower", "tracking_follower"]
        files = {}
        for name in reversed(ordered):
            files[name] = self.root / name
            files[name].write_bytes(name.encode() + b"\x00")
        seed = {"leader": {"rm": [1, 0, 0, 0]}}
        example = {"frames": []}
        pack.write_pack(self.output, files, seed, example)
        raw = self.output.read_bytes()
        magic, size = struct.unpack_from("<8sI", raw)
        self.assertEqual(magic, b"DPWALTZ1")
        header = json.loads(raw[12:12+size])
        self.assertEqual(header["format"], "DPWALTZ1")
        self.assertEqual(header["seed"], seed)
        self.assertEqual(header["exampleTake"], example)
        index = 12 + size
        self.assertEqual([x["name"] for x in header["models"]], ordered)
        for item in header["models"]:
            blob = raw[index:index+item["bytes"]]
            self.assertEqual(blob, files[item["name"]].read_bytes())
            self.assertEqual(item["sha256"], hashlib.sha256(blob).hexdigest())
            index += len(blob)
        self.assertEqual(index, len(raw))
        with self.assertRaises(FileExistsError):
            pack.write_pack(self.output, files, seed)
        self.assertEqual(self.output.read_bytes(), raw)

    def test_temporary_download_and_local_archive(self):
        local = self.root / "user-file"
        local.write_bytes(b"keep")
        with pack.archive(local, self.root, "download", "id", 1) as src:
            self.assertEqual(src, local)
        self.assertEqual(local.read_bytes(), b"keep")

        def fake(**kwargs):
            path = Path(kwargs["output"])
            path.write_bytes(b"model")
            return str(path)

        with patch.dict(sys.modules, {"gdown": SimpleNamespace(download=fake)}), \
                patch.object(pack.shutil, "disk_usage", return_value=SimpleNamespace(free=2**32)):
            with pack.archive(None, self.root, "download", "id", 5) as src:
                self.assertEqual(src.read_bytes(), b"model")
            self.assertFalse(src.exists())

    def test_verified_tar_with_no_unrequested_extraction(self):
        archive = self.root / "demo.tar"
        with tarfile.open(archive, "w") as tar:
            def add(name, data):
                info = tarfile.TarInfo(name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
            for guid, role in pack.audit_archives.GUID_ROLES.items():
                path = "Assets/ONNXs/" + role + ".onnx"
                add(path, role.encode())
                add(path + ".meta", f"guid: {guid}\n".encode())
            add("Assets/unrelated.onnx", b"unrelated")
        with self.assertRaises(ValueError):
            pack.convert_models(archive, self.root)

        def fake(src, dst, name):
            self.assertEqual(src.read_text(), name)
            dst.write_text(name + "-converted")

        with patch.multiple(pack.bootstrap, ARCHIVE_BYTES=archive.stat().st_size,
                            ARCHIVE_SHA256=hashlib.sha256(archive.read_bytes()).hexdigest()), \
                patch.object(pack, "quantize", side_effect=fake):
            files = pack.convert_models(archive, self.root)
        self.assertEqual(tuple(files.keys()), pack.ORDER)
        self.assertEqual(set(self.root.iterdir()), {archive, *files.values()})

    def test_seed_and_wrist_order(self):
        import numpy as np
        frames = np.tile([0, 1.65, 1, 0, 0, 0, 1, .2, 1, 2, -.3, 1, 3], (254, 1))
        clips = {"leader": {"rm": np.zeros((1200, 4))}, "follower": {"rm": np.ones((1200, 4))}}

        def sample(clip, indices):
            self.assertIs(clip, clips["leader"])
            np.testing.assert_array_equal(indices, np.arange(4, 1020, 4))
            return frames

        dp = SimpleNamespace(clip_pose=lambda clip, i: {"positions": np.array([i])},
                             clip_three_point_frames=sample,
                             frame_dp_to_s=lambda x: x * [1,1,-1,-1,-1,1,1,1,1,-1,1,1,-1])
        seed, raw, example = pack.motion(clips, dp)
        self.assertEqual(seed["follower"]["rm"], [1, 1, 1, 1])
        self.assertEqual(seed["leader"]["pose"]["positions"], [60])
        self.assertEqual(len(raw), 254)
        self.assertEqual(len(example["frames"]), 254)
        first = example["frames"][0]
        self.assertEqual(first["right"], [.2, 1, -2, 0, 0, 0, 1])
        self.assertEqual(first["left"], [-.3, 1, -3, 0, 0, 0, 1])
        self.assertEqual(example["frames"][14]["t"], 14 / 30)
        self.assertEqual(example["frames"][-1]["t"], 253 / 30)


if __name__ == "__main__":
    unittest.main()
