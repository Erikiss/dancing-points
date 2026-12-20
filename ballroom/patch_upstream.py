"""Install a reversible, version-locked input seam. No scene edits."""
from hashlib import sha256
from pathlib import Path
import os
import tempfile

TARGET = Path("Assets/Projects/DancingPoints/Scripts/ONNXMappingAndTracking.cs")
SOURCE = "d0e245de45fb245a8c197cc85cabab0c129b2f6825b26a5a1108169e9a26cb1d"
MARKER = "        // QuestBallroom: paired external tick"
INJECTION = """        // QuestBallroom: paired external tick
        [NonSerialized] public Action<string, float[], string[]> BallroomInput;

"""
READ = """                FeatureExtractor.GetWindowWithDeltaTime(asset, EditorLeader.Mirror,
                    FeatureExtractor.String2ChannelType(key),
                    timeStart, MappingNetwork.Config.NumFrameLeaderInput, MappingNetwork.Config.ModelDeltaTime, input,
                    MappingNetwork.Config.InputJointMapping);"""
OVERRIDE = """                if (BallroomInput != null)
                    BallroomInput(key, input, MappingNetwork.Config.InputJointNames);
                else
""" + "\n".join("    " + line for line in READ.splitlines())
TICK = """        void LateUpdate()
        {
"""
GATED = TICK + """            if (BallroomInput != null) return;
            BallroomStep();
        }

        public void BallroomStep()
        {
"""
EDITS = [(READ, OVERRIDE), (TICK, INJECTION + GATED)]


def transform(source, check=False):
    """Check idempotence by undoing the exact edits and hashing all upstream bytes."""
    s = source.replace("\r\n", "\n")
    installed = MARKER in s
    if installed:
        for old, new in EDITS:
            if s.count(new) != 1:
                raise ValueError("Unvollständiger Unity-Patch. Bitte einen neuen Projektordner verwenden.")
            s = s.replace(new, old)
    if sha256(s.encode()).hexdigest() != SOURCE:
        raise ValueError("Unerwartete Version von ONNXMappingAndTracking.cs. Kein Überschreiben.")
    if check and not installed:
        raise ValueError("Die Quest-Eingabe fehlt noch. Bitte Setup ausführen.")
    for old, new in EDITS:
        if s.count(old) != 1:
            raise ValueError("Die erwartete Unity-Schnittstelle fehlt.")
        s = s.replace(old, new)
    return s


def patch_project(project, check=False):
    target = Path(project) / TARGET
    if target.is_symlink() or not target.resolve().is_relative_to(Path(project).resolve()):
        raise ValueError(f"Unzulässiges Patch-Ziel {target}")
    old = target.read_bytes()
    result = transform(old.decode("utf-8"), check)
    if check or old.decode("utf-8").replace("\r\n", "\n") == result:
        return
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        tmp.write(result.encode("utf-8"))
    try:
        os.replace(tmp.name, target)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
