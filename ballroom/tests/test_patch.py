"""Verify the reversible hook and its rejection of unknown code."""
from hashlib import sha256
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import patch_upstream as hook


class PatchTests(unittest.TestCase):
    def setUp(self):
        self.code = "// sample\n" + hook.READ + "\n" + hook.TICK + "            SolveIK();\n        }\n"
        pin = patch.object(hook, "SOURCE", sha256(self.code.encode()).hexdigest())
        pin.start()
        self.addCleanup(pin.stop)

    def test_patch_preserves_normal_path(self):
        updated = hook.transform(self.code.replace("\n", "\r\n"))
        self.assertEqual(updated.count("GetWindowWithDeltaTime"), 1)
        self.assertEqual(updated.count("SolveIK();"), 1)
        self.assertIn("if (BallroomInput != null) return;", updated)
        self.assertEqual(hook.transform(updated, True), updated)
        self.assertEqual(hook.transform(updated), updated)

    def test_modified_or_incomplete_sources(self):
        with self.assertRaises(ValueError):
            hook.transform(self.code, True)
        with self.assertRaises(ValueError):
            hook.transform(self.code + " ")
        with self.assertRaises(ValueError):
            hook.transform(hook.transform(self.code).replace("BallroomStep();", ""))
