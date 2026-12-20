// Portable input transform for the pinned Unity scene. No Unity or model dependency.
using System;
using System.IO;
using System.Numerics;

namespace QuestBallroom
{
    [Serializable]
    public sealed class QuestFrame
    {
        public double t;
        public float[] head, left, right;
        public bool end;

        public void Validate(double previous)
        {
            if (end || !(t >= 0 && t <= 181) || (previous < 0 ? t != 0 : t <= previous || t - previous > .101))
                throw new InvalidDataException("Ungültige Zeitfolge oder Trackinglücke über 100 ms.");
            ValidatePose(head);
            ValidatePose(left);
            ValidatePose(right);
        }

        static void ValidatePose(float[] a)
        {
            if (a == null || a.Length != 7) throw new InvalidDataException("Kopf oder Controller fehlt.");
            foreach (float f in a)
                if (!(Math.Abs(f) < 1000)) throw new InvalidDataException("Ungültige Pose.");
            float norm = a[3]*a[3] + a[4]*a[4] + a[5]*a[5] + a[6]*a[6];
            if (Math.Abs(norm - 1) > .02f) throw new InvalidDataException("Ungültige Rotation.");
        }
    }

    [Serializable]
    public sealed class QuestTake
    {
        public string format, space, units;
        public QuestFrame[] frames;

        public void Validate()
        {
            if (format != "dancing-points-quest/1" || space != "local-floor" || units != "m" ||
                frames == null || frames.Length < 2 || frames.Length > 30000)
                throw new InvalidDataException("Quest-Aufnahme im Format dancing-points-quest/1 benötigt.");
            double last = -1;
            foreach (var f in frames)
            {
                if (f == null) throw new InvalidDataException("Leerer Frame.");
                f.Validate(last);
                last = f.t;
            }
            if (last < .5) throw new InvalidDataException("Aufnahme kürzer als eine halbe Sekunde.");
        }
    }

    // One shared ring per pair. Chronological frames, oldest at cursor once full.
    public sealed class LeaderWindow
    {
        public const int N = 15, FPS = 30;
        struct Sample
        {
            public float sin, cos;
            public Vector3 origin, head, right, left;
        }
        readonly Sample[] ring = new Sample[N];
        readonly Vector3 seed;
        readonly float seedYaw, modelHeight;
        Vector3 floor;
        Quaternion alignment;
        float scale, yaw;
        int cursor, ticks;
        QuestFrame previous;
        public double Time { get; private set; }
        public bool Ready => ticks >= N;

        public LeaderWindow(float x, float z, float angleRadians, float height)
        {
            if (!(height > .5f && height < 3f)) throw new InvalidDataException("Kopfhöhe der Startpose ungültig.");
            seed = new Vector3(x, 0, z);
            seedYaw = angleRadians;
            modelHeight = height;
        }

        static Vector3 Point(float[] a) => new Vector3(a[0], a[1], -a[2]);
        static Quaternion Rotation(float[] a) =>
            Quaternion.Normalize(new Quaternion(-a[3], -a[4], a[5], a[6]));
        static Quaternion Turn(float radians) => Quaternion.CreateFromAxisAngle(Vector3.UnitY, radians);
        static float Heading(Quaternion q, float fallback)
        {
            var f = Vector3.Transform(Vector3.UnitZ, q);
            return f.X*f.X + f.Z*f.Z < 1e-6f ? fallback : (float)Math.Atan2(f.X, f.Z);
        }

        public void Push(QuestFrame f, Action onTick)
        {
            f.Validate(previous == null ? -1 : previous.t);
            if (previous == null)
            {
                floor = Point(f.head);
                if (!(floor.Y > .5f && floor.Y < 2.6f))
                    throw new InvalidDataException("Bitte Bodenhöhe der Quest prüfen und aufrecht starten.");
                scale = modelHeight / floor.Y;
                floor.Y = 0;
                alignment = Turn(seedYaw - Heading(Rotation(f.head), 0));
                yaw = seedYaw;
                previous = f;
            }

            // Only interpolate between already observed samples. Never pad with test-set frames.
            while ((double)ticks / FPS <= f.t + 1e-8)
            {
                Time = (double)ticks / FPS;
                float alpha = previous == f ? 0 : (float)((Time - previous.t) / (f.t - previous.t));
                alpha = Math.Max(0, Math.Min(1, alpha));
                Vector3 World(float[] a, float[] b) =>
                    seed + Vector3.Transform((Vector3.Lerp(Point(a), Point(b), alpha) - floor) * scale, alignment);
                var h = World(previous.head, f.head);
                var root = new Vector3(h.X, 0, h.Z);
                yaw = Heading(alignment * Quaternion.Slerp(Rotation(previous.head), Rotation(f.head), alpha), yaw);
                var inverse = Turn(-yaw);
                ring[cursor] = new Sample {
                    origin = root, sin = (float)Math.Sin(yaw), cos = (float)Math.Cos(yaw),
                    head = h - root,
                    right = Vector3.Transform(World(previous.right, f.right) - root, inverse),
                    left = Vector3.Transform(World(previous.left, f.left) - root, inverse)
                };
                cursor = (cursor + 1) % N;
                ticks++;
                if (Ready) onTick();
            }
            previous = f;
        }

        // Output is absolute (before the authors' relative-root and transpose steps).
        public void Fill(string key, float[] output, string[] joints)
        {
            bool roots = key == "input_leader_RootMotion";
            if (!Ready || (!roots && key != "input_leader_Positions") ||
                output.Length != N * (roots ? 4 : 9) || joints.Length != 3)
                throw new InvalidDataException("Inkompatibles Mapping-Fenster: " + key);
            int k = 0;
            for (int i = 0; i < N; i++)
            {
                var s = ring[(cursor + i) % N];
                if (roots)
                {
                    output[k++] = s.cos; output[k++] = -s.sin;
                    output[k++] = s.origin.X; output[k++] = s.origin.Z;
                    continue;
                }
                foreach (string joint in joints)
                {
                    Vector3 p;
                    switch (joint)
                    {
                        case "b_head": p = s.head; break;
                        case "b_r_wrist": p = s.right; break;
                        case "b_l_wrist": p = s.left; break;
                        default: throw new InvalidDataException("Unbekanntes Gelenk: " + joint);
                    }
                    output[k++] = p.X; output[k++] = p.Y; output[k++] = p.Z;
                }
            }
        }

        // Undo the calibration and Unity handedness for the Quest's local-floor space.
        public void ToWebXR(float x, float y, float z, float[] xyz, int offset)
        {
            var p = floor + Vector3.Transform(new Vector3(x, y, z) - seed, Quaternion.Inverse(alignment)) / scale;
            xyz[offset] = p.X; xyz[offset+1] = p.Y; xyz[offset+2] = -p.Z;
        }
    }
}
