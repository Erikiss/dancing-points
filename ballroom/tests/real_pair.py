#!/usr/bin/env python3
"""CPU check with original paired VWaltz data and installed Unity ONNXs.

python ballroom/tests/real_pair.py [--dataset /path/to/datasets.tar] [--project /path/to/Unity]
12 independent one-step probes plus eight seconds of autoregressive output.
No held-out claim, Unity rendering, foot IK or DD100 claim.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import tarfile
import tempfile

import numpy as np
import onnxruntime as ort

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import dp_pipeline as dp

DRIVE_ID = "1Kx1uK9pQ3h3veSlN_EolNIBHDxuUewpM"
SIZE = 6_850_744_320
SHA = "59b1f5876f507391c74aedc9dfa9311399b7a98e6aad06ad834a0c2b81c34ada"
DEMOS = "Assets/Projects/DancingPoints/Demos/Assets/ONNXs"
ROLES = {"leader": "Dance-All-2-3pt", "follower": "Dance-All-1"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def member(tar, folder, name):
    hits = [m for m in tar if m.isfile() and PurePosixPath(m.name).parts[-2:] == (folder, name)]
    require(len(hits) == 1, f"Expected one {folder}/{name}, got {len(hits)}")
    return hits[0]


def sequences(tar, folder):
    """Same fields as Library.Utility.LoadFilteredSequence; retain original row offsets."""
    found = {}
    seen = set()
    with tar.extractfile(member(tar, folder, "Sequences.txt")) as lines:
        for i, line in enumerate(lines):
            fields = line.split()
            if len(fields) < 4:
                raise ValueError(f"{folder}: malformed Sequences.txt at row {i}")
            name = fields[3].decode("utf-8", "replace")
            if "waltz" not in name.lower():
                continue
            seen.add(name)
            if b"mirrored" in fields[2].lower():
                continue
            key = re.sub(r"_(?:fe)?male_", "_pair_", name.lower())
            if key not in found:
                found[key] = [i, 0, name, fields[0], fields[1]]
            rec = found[key]
            require(i == rec[0] + rec[1] and rec[3] == fields[0],
                    f"{folder}: non-contiguous or duplicate take {name}")
            rec[1] += 1
    print(folder, "Waltz entries", sorted(seen)[:12], flush=True)
    return found


def read_clip(tar, folder, first, count):
    with tar.extractfile(member(tar, folder, "Description.txt")) as f:
        lines = f.read(65536).decode("utf-8-sig").splitlines()
    print(folder, "layout", lines[:3], lines[5:6], flush=True)
    names = [name.strip() for name in lines[0].split(",")]
    widths = list(map(int, lines[1].split(",")))
    rows = int(lines[2])
    joints = [name.strip() for name in lines[3].split(",")]
    numbers = list(map(int, lines[4].split(",")))
    require(len(joints) == len(numbers) == dp.N_JOINTS and sorted(numbers) == list(range(dp.N_JOINTS)),
            f"Unsupported joint layout {joints} / {numbers}")
    require(len(lines) > 5 and int(lines[5]) == dp.DATASET_FPS, "Expected 120 Hz data")
    require(joints == dp.JOINT_NAMES, f"Joint order differs from dp_pipeline: {joints}")
    stride = sum(widths) * 4
    data = member(tar, folder, "Data.bin")
    require(rows * stride == data.size and first >= 0 and first + count <= rows,
            f"{folder}: Data.bin bounds mismatch")
    with tar.extractfile(data) as f:
        f.seek(first * stride)
        raw = np.frombuffer(f.read(count * stride), dtype="<f4").reshape(count, -1)
    parts = dict(zip(names, np.split(raw, np.cumsum(widths)[:-1], axis=1)))
    blocks = [parts[k].reshape(count, dp.N_JOINTS, dim)[:, numbers].reshape(count, -1)
              for k, dim in (("VelocitiesV2", 3), ("Positions", 3), ("Rotations", 9))]
    block = np.concatenate(blocks + [parts["RootMotion"][:, :4], parts["FootContactLabels"]], axis=1)
    require(np.isfinite(block).all(), "Invalid motion data")
    buf = io.BytesIO()
    np.save(buf, block, allow_pickle=False)
    buf.seek(0)
    return dp.load_clip(buf)


def pair(path):
    require(path.stat().st_size == SIZE, "Unexpected datasets.tar size")
    with path.open("rb") as stream:
        hasher = hashlib.sha256()
        for chunk in iter(lambda: stream.read(8 * 1024**2), b""):
            hasher.update(chunk)
        require(hasher.hexdigest() == SHA, "Original datasets.tar checksum mismatch")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:*") as tar:
            print("Verified datasets.tar", SHA, "entries", len(tar.getmembers()),
                  "descriptions", [m.name for m in tar if m.name.endswith("Description.txt")][:20], flush=True)
            leader, follower = (sequences(tar, folder) for folder in ROLES.values())
            candidates = [k for k in sorted(leader.keys() & follower.keys())
                          if leader[k][1] == follower[k][1] and leader[k][4] == follower[k][4]
                          and leader[k][1] >= 1200]
            require(candidates, "No synchronized non-mirrored VWaltz take found")
            key = next((k for k in candidates if "vwaltz_04_001" in k), candidates[0])
            offset = min(int(leader[key][1] * 0.85), leader[key][1] - 1200)
            print("Selected", leader[key][2], follower[key][2], "take offset", offset, flush=True)
            return {role: read_clip(tar, folder, seq[key][0] + offset, 1200)
                    for (role, folder), seq in zip(ROLES.items(), (leader, follower))}


def run(session, feeds):
    outputs = dp.OnnxModels._run(session, feeds)
    require(all(np.isfinite(x).all() for x in outputs.values()), "Non-finite ONNX output")
    return outputs


def rollout(clips, role, mapping, tracking):
    """No teacher forcing after a single real start pose. Only the leader's three points drive both characters."""
    clip = clips[role]
    start = 60
    current = dp.avatar_from_pose(dp.clip_pose(clip, start), clip["rm"][start])
    lengths = [np.linalg.norm(current.world[j] - current.world[parent]) if parent >= 0 else 0.
               for j, parent in enumerate(dp.PARENTS)]
    skeleton = {"parents": dp.PARENTS, "boneLengths": lengths}
    window = np.maximum(0, np.arange(dp.N_LEADER_TRACKING) - 1)
    first = current.world.copy()
    poses, errors, persistence = [], [], []
    for step in range(240):
        pivot = start + step * dp.SAMPLE_STEP
        # The target body is not consulted again until scoring.
        idx = np.arange(pivot - 14 * dp.SAMPLE_STEP, pivot + 1, dp.SAMPLE_STEP)
        observed = dp.clip_three_point_frames(clips["leader"], idx)
        x, info = dp.mapping_inputs(observed)
        mapped = dp.decode_mapping(run(mapping, x), info["rm_ref"])
        norm = np.linalg.norm(mapped["rm"][:, :2], axis=1, keepdims=True)
        require(np.all(norm > 1e-6), "Invalid mapping rotation")
        mapped["rm"][:, :2] /= norm
        feeds = dp.tracking_inputs(mapped["rm"][window], mapped["local"][window], current)
        pred = dp.decode_tracking(run(tracking, feeds))
        # Unity converts each root to a rotation matrix, which discards its magnitude.
        norm = np.linalg.norm(pred["rm"][:2])
        require(norm > 1e-6, "Invalid rotation")
        pred["rm"] = pred["rm"].astype(np.float64)
        pred["rm"][:2] /= norm
        current = dp.post_process(current, pred, None, skeleton, root_correction=0, euler_ratio=.5)
        require(np.isfinite(current.world).all(), "Nonfinite rollout")
        poses.append(current.world.copy())
        truth = dp.clip_world_positions(clip, np.array([pivot + dp.SAMPLE_STEP]))[0]
        errors.append(np.mean(np.linalg.norm(current.world - truth, axis=1)))
        persistence.append(np.mean(np.linalg.norm(first - truth, axis=1)))
    report = {"role": role, "seconds": 8, "frames": len(poses),
              "mean_world_joint_error_cm": round(float(np.mean(errors))*100, 3),
              "per_second_world_error_cm": np.round(np.mean(np.reshape(errors, (8,30)),axis=1)*100, 2).tolist(),
              "hold_initial_pose_cm": round(float(np.mean(persistence))*100, 3)}
    print(json.dumps(report, allow_nan=False), flush=True)
    return np.round(poses, 6).tolist()


def probe(clips, role, paths):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    mapping, tracking = (ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
                         for path in paths)
    for session in (mapping, tracking):
        meta = session.get_modelmeta().custom_metadata_map
        require(meta.get("input_joints") == "b_head,b_r_wrist,b_l_wrist" and float(meta["fps"]) == 30,
                f"Unexpected {role} model metadata")
    clip = clips[role]
    predictions, errors, persistence, parity = [], [], [], []
    for pivot in range(60, 420, 30):
        ref, history = dp.official_mapping_inputs(clips["leader"], pivot)
        frames = dp.clip_three_point_frames(clips["leader"], history["idx"])
        feeds, _ = dp.mapping_inputs(frames)
        parity.append(max(float(np.max(np.abs(feeds[k] - ref[k]))) for k in ref))
        require(np.any(ref["input_leader_Positions"]), "Empty input")
        mapped = dp.decode_mapping(run(mapping, ref), history["rm_ref"])
        predictions.append(mapped["world"])
        current = dp.avatar_from_pose(dp.clip_pose(clip, pivot), clip["rm"][pivot])
        # Authors' Unity RunMappingNetwork clamps f-1 to 0 at the first two indices.
        window = np.maximum(0, np.arange(dp.N_LEADER_TRACKING) - 1)
        feeds = dp.tracking_inputs(mapped["rm"][window], mapped["local"][window], current)
        pred = dp.decode_tracking(run(tracking, feeds))
        root = dp.rm_apply(current.rm, pred["rm"])
        world = dp.to_world(dp.rm_to_matrix(root), pred["positions"])
        truth = dp.clip_world_positions(clip, np.array([pivot + dp.SAMPLE_STEP]))[0]
        errors.append(np.linalg.norm(world - truth, axis=1).mean())
        persistence.append(np.linalg.norm(current.world - truth, axis=1).mean())
    require(np.isfinite(errors).all() and np.max(np.ptp(predictions, axis=0)) > 1e-6,
            f"{role}: invalid output or no predicted movement")
    report = {"role": role, "probes": len(errors), "one_step_mean_joint_error_cm": round(float(np.mean(errors))*100, 4),
            "hold_current_pose_cm": round(float(np.mean(persistence))*100, 4),
            "reconstructed_vs_official_max_input_delta": max(parity)}


    print(json.dumps(report, allow_nan=False), flush=True)
    return rollout(clips, role, mapping, tracking)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path)
    parser.add_argument("--prediction", type=Path, help="Write only model output, no original frames")
    parser.add_argument("--project", type=Path, default=Path.home() / "DancingPoints-Unity")
    args = parser.parse_args()
    base = args.project.expanduser() / DEMOS
    paths = {role: [base / f"vwaltz-{role}-{kind}.onnx" for kind in ("mapping", "tracking")] for role in ROLES}
    require(all(p.is_file() for group in paths.values() for p in group),
            f"Expected installed VWaltz models in {base}. Found {[x.name for x in base.glob('*.onnx')][:30]}")
    if args.dataset:
        clips = pair(args.dataset.expanduser())
    else:
        import gdown
        with tempfile.TemporaryDirectory() as tmp:
            require(shutil.disk_usage(tmp).free > SIZE, "Need 6.86 GB for datasets.tar")
            path = Path(tmp) / "datasets.tar"
            print("Downloading verified original motion data ...", flush=True)
            require(gdown.download(id=DRIVE_ID, output=str(path), quiet=True, use_cookies=False),
                    "Download failed. Use --dataset /path/to/datasets.tar")
            clips = pair(path)
    print("Paired VWaltz, CPU, one-step probes using true current poses. No DD100, holdout or VR claim.")
    print("Then 240 autoregressive frames from a single initial pose per role, without Unity IK.")
    output = {"fps": 30, "parents": dp.PARENTS, "joints": dp.JOINT_NAMES}
    for role in ROLES:
        output[role] = probe(clips, role, paths[role])
    if args.prediction:
        with args.prediction.open("x", encoding="utf-8") as f:
            json.dump(output, f, separators=(",", ":"), allow_nan=False)


if __name__ == "__main__":
    main()
