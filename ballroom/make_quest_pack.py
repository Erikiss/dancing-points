#!/usr/bin/env python3
"""Build a private DPWALTZ1 file in Colab or locally. No upload or publishing.

python -m pip install gdown numpy onnx onnxruntime
python ballroom/make_quest_pack.py --output ~/Wiener_Walzer.dpw

The two original archives are downloaded one at a time (15.8 GB in total).
Use --demo and --dataset for local copies. Keep .dpw and --reference files
private. Only the four quantized networks, the two synchronized start poses
and optionally a short three-point example go into the .dpw file.
"""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import shutil
import struct
import sys
import tarfile
import tempfile

if __package__:
    from . import audit_archives, bootstrap
else:
    import audit_archives
    import bootstrap

FORMAT = "DPWALTZ1"
ORDER = ("mapping_leader", "tracking_leader", "mapping_follower", "tracking_follower")
CHUNK = 4 * 1024**2
START = 60


@contextmanager
def archive(local, temp, name, file_id, size):
    """Delete only the temporary download; leave a local source untouched."""
    if local is not None:
        yield local.expanduser()
        return
    import gdown
    path = temp / name
    if shutil.disk_usage(temp).free < size + 1024**3:
        raise OSError("Für den Download werden mindestens 10 GB freier Speicher benötigt.")
    print(f"Lade {name} ({size / 1e9:.2f} GB) ...", flush=True)
    try:
        if not gdown.download(id=file_id, output=str(path), quiet=True, use_cookies=False):
            raise OSError(f"{name} konnte nicht geladen werden. Alternativ lokal angeben.")
        yield path
    finally:
        path.unlink(missing_ok=True)


def quantize(src, dest, name):
    """Same dynamic int8 weight conversion as tools/prepare_models.py."""
    import onnxruntime as ort
    from onnxruntime.quantization import QuantType, quantize_dynamic
    quantize_dynamic(str(src), str(dest), weight_type=QuantType.QInt8,
                     op_types_to_quantize=["Gemm", "MatMul"])
    # Loading from bytes confirms the file does not depend on external weights.
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    sess = ort.InferenceSession(dest.read_bytes(), opts, providers=["CPUExecutionProvider"])
    if sess.get_modelmeta().custom_metadata_map.get("input_joints") != "b_head,b_r_wrist,b_l_wrist":
        raise ValueError(f"{name} hat eine abweichende Gelenkreihenfolge.")
    audit_archives.smoke_model(sess, name)


def convert_models(path, temp):
    bootstrap.verify_archive(path, bootstrap.ARCHIVE_SHA256)
    converted = {}
    with tarfile.open(path, "r:*") as tar:
        _, targets = audit_archives.inventory(tar)
        if set(targets) != set(ORDER):
            raise ValueError("Die vier VWaltz-Netze der Unity-Szene fehlen oder sind unvollständig.")
        for name in ORDER:
            entry = targets[name]
            if not 0 < entry.size <= audit_archives.MAX_MODEL:
                raise ValueError(f"Unplausible Modellgröße für {name}.")
            print(f"Konvertiere und prüfe {name} ...", flush=True)
            # Never use member-provided paths and only keep one FP32 network at a time.
            src, dst = temp / "input.onnx", temp / f"{name}.int8.onnx"
            with tar.extractfile(entry) as source, src.open("xb") as out:
                shutil.copyfileobj(source, out, CHUNK)
            quantize(src, dst, name)
            src.unlink()
            converted[name] = dst
    return converted


def motion(clips, dp):
    import numpy as np
    seed = {}
    for role in ("leader", "follower"):
        actor = clips[role]
        seed[role] = {
            "pose": {k: v.tolist() for k, v in dp.clip_pose(actor, START).items()},
            "rm": actor["rm"][START].tolist(),
        }
    # Four samples at 120 Hz per model step. First 15 observations end at START.
    raw = dp.clip_three_point_frames(clips["leader"], np.arange(4, 1020, 4))
    xr = dp.frame_dp_to_s(raw)
    example = {"calibrationFrame": 14, "format": "dancing-points-quest/1", "space": "local-floor", "units": "m",
               "frames": [{"t": i / 30, "head": row[:7].tolist(),
                           "right": row[7:10].tolist() + [0, 0, 0, 1],
                           "left": row[10:13].tolist() + [0, 0, 0, 1]}
                          for i, row in enumerate(xr)]}
    return seed, raw.tolist(), example


def info(name, path):
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(CHUNK), b""):
            digest.update(chunk)
    return {"name": name, "bytes": path.stat().st_size, "sha256": digest.hexdigest()}


def write_pack(output, models, seed, example=None):
    meta = {"format": FORMAT, "seed": seed,
            "models": [info(name, models[name]) for name in ORDER]}
    if example is not None:
        meta["exampleTake"] = example
    header = json.dumps(meta, separators=(",", ":"), allow_nan=False).encode("utf-8")
    output.parent.mkdir(exist_ok=True, parents=True)
    f = output.open("xb")
    try:
        with f:
            f.write(struct.pack("<8sI", FORMAT.encode("ascii"), len(header)))
            f.write(header)
            for name in ORDER:
                with models[name].open("rb") as source:
                    shutil.copyfileobj(source, f, CHUNK)
    except BaseException:
        output.unlink(missing_ok=True)
        raise


def main(args=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--demo", type=Path, help="DancingPoints-Demos-Assets.tar")
    p.add_argument("--dataset", type=Path, help="datasets.tar")
    p.add_argument("--output", type=Path, default=Path.home() / "Wiener_Walzer.dpw")
    p.add_argument("--reference", type=Path, help="Dreipunktdaten für einen lokalen Vergleichstest")
    p.add_argument("--no-example", action="store_true", help="Beispielaufnahme weglassen")
    opt = p.parse_args(args)
    output = opt.output.expanduser().resolve()
    reference = opt.reference.expanduser().resolve() if opt.reference else None
    if output == reference or output.exists() or (reference and reference.exists()):
        p.error("Bitte für jede Ausgabedatei einen eigenen, noch freien Pfad wählen.")
    for src in (opt.demo, opt.dataset):
        if src and not src.expanduser().is_file():
            p.error(f"Datei fehlt: {src}")
    sys.path.insert(0, str(Path(__file__).resolve().parent / "tests"))
    import real_pair
    with tempfile.TemporaryDirectory(prefix="vwaltz-") as directory:
        temp = Path(directory)
        with archive(opt.demo, temp, bootstrap.ARCHIVE, bootstrap.FILE_ID, bootstrap.ARCHIVE_BYTES) as path:
            models = convert_models(path, temp)
        with archive(opt.dataset, temp, "datasets.tar", real_pair.DRIVE_ID, real_pair.SIZE) as path:
            clips = real_pair.pair(path)  # checks the pinned byte count and SHA-256 first
            seed, raw, example = motion(clips, real_pair.dp)
        write_pack(output, models, seed, None if opt.no_example else example)
        if reference:
            reference.parent.mkdir(exist_ok=True, parents=True)
            with reference.open("x", encoding="utf-8") as f:
                json.dump(raw, f, separators=(",", ":"), allow_nan=False)
    print(f"Privates Modellpaket fertig. {output} ({output.stat().st_size / 1e6:.1f} MB)")
    return output


if __name__ == "__main__":
    main()
