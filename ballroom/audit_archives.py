#!/usr/bin/env python3
"""Read-only inventory of either original Dancing Points tarball (JSON stdout).

Examples:
  python ballroom/audit_archives.py /path/to/checkpoints.tar
  python ballroom/audit_archives.py --download checkpoints --smoke
  python ballroom/audit_archives.py --download demo --smoke

Install gdown for downloads, numpy and onnxruntime for --smoke. No pickle
loading or TAR extraction. Only the two pinned originals may run inference.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import tarfile
import tempfile

if __package__:
    from . import bootstrap
else:
    import bootstrap

ARCHIVES = {
    "demo": (bootstrap.FILE_ID, bootstrap.ARCHIVE_BYTES, bootstrap.ARCHIVE_SHA256),
    "checkpoints": ("1l8pY825MRyPjIqVu025L07C1I_2uLlQP", 10_808_115_200,
                    "5c725eaddf4b9c9141d138ff7e34ee53735837bdfe7af294960f028f55de610d"),
}
DD = re.compile(r"dd[ _-]?100|duolando", re.I)
WALTZ = re.compile(r"waltz|walzer", re.I)
MODEL = re.compile(r"(?:^|/)vwaltz/(mapping_leader|tracking_leader|mapping_follower|tracking_follower)/model\.onnx$", re.I)
ROLES = {"mapping_leader", "mapping_follower", "tracking_leader", "tracking_follower"}
GUID_ROLES = {g: label.lower().replace(" ", "_") for g, label in bootstrap.REFERENCES.items()
              if label.lower().replace(" ", "_") in ROLES}
MAX_ARGS = 512 * 1024
MAX_MODEL = 512 * 1024**2


def inventory(tar):
    """Match checkpoint folder names or resolve the Unity scene's four GUIDs."""
    folders = Counter()
    configs, skipped, models, targets, metas = [], [], {}, {}, {}
    samples, hints, waltz, named_models = [], set(), set(), set()
    counts = Counter()
    for entry in tar:
        if not entry.isfile():
            continue
        path = PurePosixPath(entry.name)
        if path.name.startswith("._") or "__MACOSX" in path.parts:
            continue
        name, ext = path.as_posix(), path.suffix.lower()
        counts["files"] += 1
        folders["/".join(path.parts[:2]) if len(path.parts) > 2 else str(path.parent)] += 1
        args = path.name.lower() == "args.txt"
        model = ext in (".onnx", ".pt", ".pth", ".ckpt", ".sentis")
        if WALTZ.search(name):
            # One entry per style folder (or filename for flat model collections).
            waltz.add(next(x for x in path.parts if WALTZ.search(x)))
        if DD.search(name):
            if model or args:
                hints.add(name)
            else:
                counts["ambiguous"] += 1
                if len(samples) < 20:
                    samples.append(name)
        if args:
            configs.append(name)
            if entry.size <= MAX_ARGS:
                with tar.extractfile(entry) as stream:
                    if DD.search(stream.read(MAX_ARGS).decode("utf-8", "replace")):
                        hints.add(name)
            else:
                skipped.append(name)
        elif ext == ".meta":
            with tar.extractfile(entry) as stream:
                match = re.search(rb"(?m)^guid:\s*([0-9a-f]{32})\s*$", stream.read(4096))
            if match:
                role = GUID_ROLES.get(match[1].decode("ascii"))
                if role:
                    if role in metas:
                        raise ValueError(f"Duplicate Unity GUID for {role}")
                    metas[role] = name[:-5]
        elif model:
            if name in models:
                raise ValueError(f"Duplicate model name: {name}")
            models[name] = entry
            if WALTZ.search(name):
                named_models.add(name)
            match = MODEL.search(name)
            if match:
                role = match[1].lower()
                if role in targets:
                    raise ValueError(f"Duplicate checkpoint for {role}")
                targets[role] = name
    for role, name in metas.items():
        if role in targets and targets[role] != name:
            raise ValueError(f"Ambiguous source for {role}")
        targets[role] = name
    resolved = {role: models[path] for role, path in targets.items() if path in models}
    return {
        "files": counts["files"], "folder_counts": dict(sorted(folders.items())),
        "model_files": len(models), "configs": sorted(configs), "skipped_large_args": skipped,
        "dd100_model_or_config_hint_count": len(hints), "dd100_model_or_config_hints": sorted(hints),
        "dd100_other_file_count": counts["ambiguous"], "dd100_other_examples": samples,
        "waltz_names": sorted(waltz)[:100], "waltz_model_files": sorted(named_models),
        "vwaltz_targets": targets, "vwaltz_missing": sorted(ROLES - resolved.keys()),
        "scope": "Names and small args.txt only. A hint does not prove which weights produced the video. "
                 "No hint does not exclude DD100 training.",
    }, resolved


def signatures(role):
    if role.startswith("mapping_"):
        return ({"input_leader_Positions": 135, "input_leader_RootMotion": 60},
                {"Positions": 270, "RootMotion": 120})
    frame = {"VelocitiesV2": 102, "Positions": 102, "Rotations": 306,
             "FootContactLabels": 4, "RootMotion": 4}
    inputs = {"input_leader_Positions": 279, "input_leader_RootMotion": 124}
    inputs.update({"input_follower_" + k: v for k, v in frame.items()})
    return inputs, {k: v * 30 for k, v in frame.items()}


def smoke_model(session, role):
    import numpy as np
    ins, outs = signatures(role)
    meta = session.get_modelmeta().custom_metadata_map
    joints = meta.get("input_joints", "").split(",")
    if float(meta.get("fps", "0")) != 30 or sorted(joints) != ["b_head", "b_l_wrist", "b_r_wrist"]:
        raise ValueError(f"{role}: unexpected joints or frame rate")
    specs = {x.name: x for x in session.get_inputs()}
    if specs.keys() != ins.keys() or {x.name for x in session.get_outputs()} != outs.keys():
        raise ValueError(f"{role}: unexpected tensor names")
    feed = {}
    for key, width in ins.items():
        x = specs[key]
        if x.type != "tensor(float)" or len(x.shape) != 2 or x.shape[1] != width:
            raise ValueError(f"{role}: unexpected {key} {x.shape} {x.type}")
        feed[key] = np.zeros((1, width), dtype=np.float32)
    output = session.run(list(outs), feed)
    if len(output) != len(outs):
        raise ValueError(f"{role}: missing outputs")
    for (key, width), values in zip(outs.items(), output):
        if values.shape != (1, width) or not np.isfinite(values).all():
            raise ValueError(f"{role}: invalid shape or non-finite result for {key} {values.shape}")
    return {"input_joints": joints, "fps": 30, "input_widths": ins, "output_widths": outs,
            "finite_zero_input_test": True}


def run_model(tar, entry, role):
    import onnxruntime as ort
    if not 0 < entry.size <= MAX_MODEL:
        raise ValueError(f"{role}: unexpected model size")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    with tar.extractfile(entry) as stream:
        session = ort.InferenceSession(stream.read(), sess_options=opts, providers=["CPUExecutionProvider"])
    return smoke_model(session, role)


def audit(path, expected=None, smoke=False):
    size = path.stat().st_size
    if expected and size != ARCHIVES[expected][1]:
        raise ValueError(f"Unexpected size for {expected}: {size} bytes")
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024**2), b""):
            hasher.update(chunk)
        digest = hasher.hexdigest()
        source = next((name for name, (_, n, sha) in ARCHIVES.items() if n == size and sha == digest), None)
        if (expected and source != expected) or (smoke and not source):
            raise ValueError("This file is not a verified original archive. Refusing to run models.")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:*") as tar:
            report, targets = inventory(tar)
            report.update(original=source, sha256=digest, size_bytes=size)
            if smoke:
                report["smoke_scope"] = "One CPU call per model with zeros. No dance quality or VR test."
                report["smoke"] = {}
                for role in sorted(targets):
                    try:
                        result = run_model(tar, targets[role], role)
                    except Exception as exc:
                        # Keep the DD100 inventory available even if a model needs a different runtime.
                        result = {"finite_zero_input_test": False, "error": str(exc)[:512]}
                    report["smoke"][role] = result
                report["smoke_passed"] = not report["vwaltz_missing"] and all(
                    result["finite_zero_input_test"] for result in report["smoke"].values()
                )
    return report


def download_and_audit(name, smoke):
    import gdown
    file_id, size, _ = ARCHIVES[name]
    with tempfile.TemporaryDirectory(prefix="dancing-points-") as directory:
        if shutil.disk_usage(directory).free < size:
            raise OSError(f"{size} free bytes required in temporary directory")
        path = Path(directory) / (name + ".tar")
        print(f"Downloading {name} ({size} bytes) ...", file=sys.stderr, flush=True)
        result = gdown.download(id=file_id, output=str(path), quiet=True, use_cookies=False)
        if not result:
            raise RuntimeError("Drive download failed. Use a local archive path instead.")
        return audit(path, expected=name, smoke=smoke)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("archive", nargs="?", type=Path)
    parser.add_argument("--download", choices=ARCHIVES)
    parser.add_argument("--smoke", action="store_true", help="Run the four original VWaltz ONNX networks on CPU")
    args = parser.parse_args()
    if bool(args.archive) == bool(args.download):
        parser.error("Choose either local ARCHIVE or --download")
    result = (download_and_audit(args.download, args.smoke) if args.download else
              audit(args.archive, smoke=args.smoke))
    print(json.dumps(result, indent=2, sort_keys=True))
    if args.smoke and not result["smoke_passed"]:
        sys.exit("VWaltz smoke test incomplete. See the JSON inventory and per-model status.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.exit(f"Archive audit: {exc}")
