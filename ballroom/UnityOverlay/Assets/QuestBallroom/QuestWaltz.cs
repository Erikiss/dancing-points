#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using AI4Animation;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace QuestBallroom
{
    // Installed at runtime only. Normal Play keeps the authors' scene and update path.
    [DefaultExecutionOrder(-500)]
    public sealed class QuestWaltz : MonoBehaviour
    {
        const string Scene = "Assets/Projects/DancingPoints/Demos/Release-scenes/waltz-release.unity";
        const string Session = "QuestBallroom.Pending";
        const string Live = "@usb";
        ONNXMappingAndTracking leader, follower;
        LeaderWindow window;
        QuestTake take;
        QuestLink link;
        int nextInput;
        double replayTime;
        bool finished, playing;
        int displayed = -1;
        float speed = 1, angle, distance = 4;
        double position;
        Camera view;
        Partner pose;
        readonly List<Pair> cache = new List<Pair>();
        public static QuestWaltz Active { get; private set; }
        public string Status { get; private set; }
        bool previousBackground;

        [Serializable]
        sealed class Partner
        {
            public double t;
            public float[] xyz;
            public int[] parents;
        }

        // Re-view cached predictions without feeding the scrubbed poses back into the nets.
        sealed class Body
        {
            readonly Vector3 pos;
            readonly Quaternion rot;
            readonly Matrix4x4[] bones;
            public Body(Actor a)
            {
                pos = a.GetRoot().position;
                rot = a.GetRoot().rotation;
                bones = a.GetBoneTransformations();
                foreach (var b in bones)
                    if (!(Mathf.Abs(b.m03) < 1000 && Mathf.Abs(b.m13) < 1000 && Mathf.Abs(b.m23) < 1000))
                        throw new InvalidDataException("Ungültige Modellpose.");
            }
            public void Show(Actor a)
            {
                a.GetRoot().SetPositionAndRotation(pos, rot);
                a.SetBoneTransformations(bones);
            }
        }
        sealed class Pair
        {
            public Body first, second;
        }

        [MenuItem("Ballroom/1  Originaldemo öffnen")]
        static void OpenOriginal() => Open("");
        [MenuItem("Ballroom/2  Quest-Aufnahme abspielen")]
        static void OpenTake()
        {
            string path = EditorUtility.OpenFilePanel("Quest-Aufnahme", "", "json");
            if (path.Length > 0) Open(path);
        }
        [MenuItem("Ballroom/3  Quest Live über USB")]
        static void OpenLive() => Open(Live);

        static void Open(string source)
        {
            if (EditorApplication.isPlayingOrWillChangePlaymode)
            {
                EditorUtility.DisplayDialog("Ballroom", "Zuerst den Play-Modus beenden.", "OK");
                return;
            }
            if (!EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo()) return;
            SessionState.EraseString(Session);
            EditorSceneManager.OpenScene(Scene, OpenSceneMode.Single);
            if (source.Length == 0) return;
            SessionState.SetString(Session, source);
            EditorApplication.isPlaying = true;
        }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Attach()
        {
            string source = SessionState.GetString(Session, "");
            SessionState.EraseString(Session);
            if (source.Length == 0 || SceneManager.GetActiveScene().path != Scene) return;
            var instance = new GameObject("Quest Ballroom").AddComponent<QuestWaltz>();
            try { instance.Begin(source); }
            catch (Exception e) { instance.Fail(e); }
        }

        static ONNXMappingAndTracking FindNet(string id)
        {
            var net = FindObjectsOfType<ONNXMappingAndTracking>().SingleOrDefault(n => n.name == id);
            if (net == null || !net.isActiveAndEnabled || net.MappingNetwork.Config == null ||
                net.TrackingNetwork.Config == null)
                throw new InvalidOperationException("Unity-Szene und Sentis-Import prüfen: " + id);
            var map = net.MappingNetwork.Config;
            var track = net.TrackingNetwork.Config;
            var keys = net.MappingNetwork.InputBuffer;
            if (map.ModelFps != 30 || map.NumFrameLeaderInput != 15 || map.NumFrameFollowerInput != 0 ||
                map.NumFrameFollowerOutput != 30 || map.FollowerOutputOffset != 15 ||
                map.NumJointInput != 3 || !map.UseRelativeRootMotion ||
                !map.InputJointNames.OrderBy(x => x, StringComparer.Ordinal).SequenceEqual(
                    new[] { "b_head", "b_l_wrist", "b_r_wrist" }) ||
                keys.Count != 2 || !keys.ContainsKey("input_leader_Positions") || !keys.ContainsKey("input_leader_RootMotion") ||
                track.ModelFps != 30 || track.NumFrameLeaderInput != 31 || track.NumFrameFollowerInput != 1 ||
                !track.InputJointNames.SequenceEqual(map.InputJointNames) ||
                !net.TrackingNetwork.InputBuffer.ContainsKey("input_follower_RootMotion") ||
                !net.TrackingNetwork.GetSession().OutputNames.Contains("FootContactLabels"))
                throw new InvalidDataException("Abweichende Netz-Signatur: " + id);
            return net;
        }

        void Bind(ONNXMappingAndTracking net)
        {
            net.AutoRegressive = net.UseMappingPrediction = net.ShowTrackingResult = true;
            net.UseGTRoot = net.SolveHandIK = net.ForcedNoContact = false;
            net.SolveFootIK = net.UsePredictedContact = true;
            net.DrawMappingPredition = net.PreviewTrackingMotion = net.DrawPredictedThreePt = false;
            net.SteppingOffset = 0;
            net.GetActor().DrawSkeleton = false;
            net.BallroomInput = window.Fill;
        }

        void Begin(string source)
        {
            previousBackground = Application.runInBackground;
            // OnEnable has already initialized the two original characters, contacts and IK.
            leader = FindNet("ours-leader");
            follower = FindNet("ours-follower");
            var a = leader.GetActor();
            var root = a.GetRoot();
            var at = root.position - Vector3.right * leader.TranslatX;
            window = new LeaderWindow(at.x, at.z, root.eulerAngles.y * Mathf.Deg2Rad,
                                      a.GetBonePosition("b_head").y);
            Bind(leader);
            Bind(follower);
            foreach (var editor in FindObjectsOfType<MotionEditor>())
            {
                editor.Play(false);
                editor.SyncPlayFrom = null;
                editor.AutoPlay = editor.PlayOnEnable = editor.LocalReplay = false;
                editor.GetSession().GetActor().gameObject.SetActive(false);
                editor.enabled = false;
            }
            foreach (var d in FindObjectsOfType<GT3PtDrawer>()) d.enabled = false;
            foreach (var d in FindObjectsOfType<ONNX3PtDrawer>()) d.enabled = false;
            var cameraObject = GameObject.Find("ViewCamera");
            view = cameraObject == null ? null : cameraObject.GetComponent<Camera>();
            if (!view) throw new InvalidOperationException("ViewCamera der Originalszene fehlt.");
            foreach (var cam in FindObjectsOfType<GameCamera>()) cam.enabled = false;
            if (source == Live)
            {
                var bones = follower.GetActor().Bones;
                pose = new Partner { xyz = new float[bones.Length*3],
                    parents = bones.Select(b => b.GetParent()?.GetIndex() ?? -1).ToArray() };
                Status = "Warte auf Quest. Im Browser die Live-Aufnahme starten.";
                link = new QuestLink();
                Application.runInBackground = true;
            }
            else
            {
                if (new FileInfo(source).Length > 32*1024*1024) throw new InvalidDataException("Datei über 32 MiB.");
                take = JsonUtility.FromJson<QuestTake>(File.ReadAllText(source));
                if (take == null) throw new InvalidDataException("Leere Aufnahme.");
                take.Validate();
                Status = "Wiener Walzer · Aufnahme wird rekonstruiert";
            }
            Active = this;
            BallroomMonitor.Open();
        }

        static void ValidateMode(ONNXMappingAndTracking net)
        {
            if (net.SolveHandIK || net.UseGTRoot || !net.AutoRegressive ||
                !net.UseMappingPrediction || !net.ShowTrackingResult || !net.UsePredictedContact ||
                net.ForcedNoContact || !net.SolveFootIK || net.EditorFollower.LocalReplay ||
                net.BallroomInput == null || !net.isActiveAndEnabled)
                throw new InvalidOperationException("Einstellungen während der Aufnahme geändert. Bitte neu starten.");
        }

        void Tick()
        {
            ValidateMode(leader);
            ValidateMode(follower);
            leader.BallroomStep();
            follower.BallroomStep();
            cache.Add(new Pair { first = new Body(leader.GetActor()), second = new Body(follower.GetActor()) });
            if (link == null) return;
            var bones = follower.GetActor().Bones;
            for (int i = 0; i < bones.Length; i++)
            {
                var b = bones[i].GetPosition();
                window.ToWebXR(b.x - follower.TranslatX, b.y, b.z, pose.xyz, 3*i);
            }
            pose.t = window.Time;
            Status = "Wiener Walzer · Live";
        }

        void Receive(QuestFrame frame) => window.Push(frame, Tick);

        void Finish()
        {
            link?.Dispose();
            link = null;
            if (cache.Count == 0) throw new InvalidDataException("Keine vollständige Folge. Bitte Verbindung und Tracking prüfen.");
            take = null;
            finished = true;
            position = cache.Count-1;
            Status = "Wiener Walzer · Wiedergabe bereit";
            Debug.Log("Quest Ballroom: " + cache.Count + " berechnete Paartanz-Posen. Startpose aus der Unity-Szene.");
        }

        void Update()
        {
            if (Active != this) return;
            try
            {
                if (finished)
                {
                    if (playing) position += Time.unscaledDeltaTime * speed * LeaderWindow.FPS;
                    if (position >= cache.Count-1) { playing = false; position = cache.Count-1; }
                    int i = (int)position;
                    if (i != displayed)
                    {
                        cache[i].first.Show(leader.GetActor());
                        cache[i].second.Show(follower.GetActor());
                        displayed = i;
                    }
                }
                else if (link != null)
                {
                    int before = cache.Count;
                    try
                    {
                        link.Poll(Receive);
                        if (link.Ended) Finish();
                        else if (cache.Count > before) link.Send(JsonUtility.ToJson(pose));
                    }
                    catch (Exception e) when (cache.Count > 0 &&
                        (e is IOException || e is System.Net.Sockets.SocketException))
                    {
                        Finish();
                        Status = "USB unterbrochen · Teilaufnahme";
                        Debug.LogWarning(Status + " — " + e.Message);
                    }
                }
                else
                {
                    replayTime += Math.Min(.1, Time.unscaledDeltaTime);
                    while (nextInput < take.frames.Length && take.frames[nextInput].t <= replayTime)
                        Receive(take.frames[nextInput++]);
                    if (nextInput == take.frames.Length) Finish();
                }
            }
            catch (Exception e) { Fail(e); }
        }

        void LateUpdate()
        {
            if (Active != this) return;
            Vector3 center = .5f * (leader.GetActor().GetRoot().position + follower.GetActor().GetRoot().position);
            center.y = 1f;
            view.transform.position = center + Quaternion.Euler(0, angle, 0) * new Vector3(0, .35f, -distance);
            view.transform.LookAt(center);
        }

        public void Controls()
        {
            EditorGUILayout.LabelField(Status, EditorStyles.boldLabel);
            EditorGUILayout.LabelField($"{cache.Count} Bilder · {cache.Count/30f:F1} s");
            angle = EditorGUILayout.Slider("Blickwinkel", angle, -180, 180);
            distance = EditorGUILayout.Slider("Abstand (m)", distance, 2.5f, 9);
            if (!finished) return;
            int frame = EditorGUILayout.IntSlider("Bild", (int)position, 0, cache.Count-1);
            if (frame != (int)position) { position = frame; playing = false; }
            speed = EditorGUILayout.Slider("Tempo", speed, .1f, 1f);
            if (GUILayout.Button(playing ? "Pause" : "Abspielen"))
            {
                if (position >= cache.Count - 1) position = 0;
                playing = !playing;
            }
        }

        void Fail(Exception e)
        {
            Debug.LogError("Quest Ballroom: " + e.Message +
                           "\nBei Live bitte serve.py --usb vor Unity Live starten.\n" + e);
            enabled = false;
            EditorApplication.isPlaying = false;
        }

        void OnDisable()
        {
            link?.Dispose();
            link = null;
            Application.runInBackground = previousBackground;
            if (Active == this) Active = null;
        }
    }
}
#endif
