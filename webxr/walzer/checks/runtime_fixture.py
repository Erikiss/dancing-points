"""Private, temporary browser fixture. Exercise all four passes using two same-shape
leader networks twice. This checks execution and storage only, never dance quality."""
import json
import math
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root))
from ballroom.make_quest_pack import write_pack, ORDER

src = root / "webxr/models/free"
networks = {key: src / (key.split("_")[0] + "_leader.int8.onnx") for key in ORDER}
pose = json.loads((src / "init_pose.json").read_text())
seed = {k: {"pose": pose, "rm": [1, 0, 0, 0]} for k in ("leader", "follower")}
sample = {"format": "dancing-points-quest/1", "space": "local-floor", "units": "m",
          "calibrationFrame": 14, "frames": []}
for i in range(254):
    t = i / 30
    x = .2 * math.sin(3*t)
    z = -.15 * t
    sample["frames"].append(dict(t=t, head=[x, 1.7+.05*math.cos(3*t), z, 0, 0, 0, 1],
                                 left=[x-.45, 1.5, z-.23, 0, 0, 0, 1],
                                 right=[x+.32, 1.4, z-.33, 0, 0, 0, 1]))
write_pack(Path(sys.argv[1]), networks, seed, sample)
