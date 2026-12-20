import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pull_take

DATE = "2026-12-20T14:03:00.123Z"
NAME = "DancingPoints-2026-12-20T14-03-00-123Z (1).json"
POSITION = [0, 1.65, 0, 0, 0, 0, 1]
TAKE = json.dumps(dict(format="dancing-points-quest/1", space="local-floor", units="m",
                       createdAt=DATE, frames=[dict(t=i*.1, head=POSITION, left=POSITION, right=POSITION)
                                               for i in range(7)])).encode()


class PullTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name) / "out"
        self.names = ["foreign.json", "../" + NAME, NAME + ".crdownload", NAME,
                      "DancingPoints-2026-12-22T00-00-00-000Z.json"]
        self.raw = TAKE

    def adb(self, cmd, **kwargs):
        if "shell" in cmd:
            listing = "\r\n".join(pull_take.DOWNLOAD + n for n in self.names)
            return subprocess.CompletedProcess(cmd, 0, stdout=listing.encode())
        self.assertEqual(cmd[-3:-1], ["pull", pull_take.DOWNLOAD + NAME])
        Path(cmd[-1]).write_bytes(self.raw)
        return subprocess.CompletedProcess(cmd, 0)

    def test_pull_single_latest_export_without_overwrite(self):
        self.out.mkdir()
        (self.out / NAME).write_bytes(b"untouched")
        with patch("pull_take.subprocess.run", side_effect=self.adb) as run:
            saved = pull_take.pull_latest(self.out, "QUEST")
            self.assertEqual(run.call_count, 2)
            for call in run.call_args_list:
                self.assertEqual(call.args[0][:3], ["adb", "-s", "QUEST"])
        self.assertEqual(saved.read_bytes(), TAKE)
        self.assertEqual((self.out / NAME).read_bytes(), b"untouched")

    def test_ignores_nonmatching_and_incomplete_names(self):
        self.names = self.names[:3]
        with patch("pull_take.subprocess.run", side_effect=self.adb) as run:
            with self.assertRaisesRegex(ValueError, "Keine Aufnahme"):
                pull_take.pull_latest(self.out)
            self.assertEqual(run.call_count, 1)
        self.assertFalse(self.out.exists())

    def test_rejects_bad_json_or_wrong_schema(self):
        for self.raw in [b"{}", TAKE.replace(b"/1", b"/2"), TAKE[:-1]]:
            with patch("pull_take.subprocess.run", side_effect=self.adb):
                with self.assertRaises(ValueError):
                    pull_take.pull_latest(self.out)
            self.assertFalse(self.out.exists())

    def test_unauthorized_device_stops_before_pull(self):
        failure = subprocess.CompletedProcess([], 1, stdout=b"", stderr=b"device unauthorized")
        with patch("pull_take.subprocess.run", return_value=failure) as run:
            with self.assertRaisesRegex(OSError,"unauthorized"):
                pull_take.pull_latest(self.out)
            self.assertEqual(run.call_count, 1)
