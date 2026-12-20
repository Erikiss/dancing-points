using System.Text.Json;
using QuestBallroom;

var joints = new[] { "b_head", "b_r_wrist", "b_l_wrist" };
const string Positions = "input_leader_Positions", Root = "input_leader_RootMotion";
int checks = 0;
void Approx(double a, double b)
{
    if (!(Math.Abs(a - b) < 1e-5)) throw new Exception($"Expected {b}, got {a}");
    checks++;
}
void Invalid(Action f)
{
    try { f(); } catch (InvalidDataException) { checks++; return; }
    throw new Exception("Invalid input accepted");
}
QuestFrame Frame(double t, float yaw = 0) => new QuestFrame {
    t=t,
    head = new[] {2+(float)t,1.6f,3-(float)t,0,MathF.Sin(yaw/2),0,MathF.Cos(yaw/2)},
    right = new[] {2.2f+(float)t,1.2f,2.7f-(float)t,0,0,0,1},
    left = new[] {1.8f+(float)t,1f,2.6f-(float)t,0,0,0,1}
};

var take = new QuestTake {
    format="dancing-points-quest/1", space="local-floor", units="m",
    frames = Enumerable.Range(0,73).Select(i => Frame(i/72.0)).ToArray()
};
take.Validate();
var w = new LeaderWindow(3, 5, 0, 2);
var p = new float[135];
var r = new float[60];
Invalid(() => w.Fill(Positions,p,joints));
int calls=0;
foreach(var frame in take.frames)
{
    w.Push(frame, () => {
        Approx(w.Time, (14 + calls)/30.0);
        w.Fill(Positions,p,joints);
        w.Fill(Root,r,joints);
        for(int i=0;i<15;i++)
        {
            Approx(r[4*i],1); Approx(r[4*i+1],0);
            Approx(r[4*i+2],3 + (calls+i)/30.0*1.25);
            Approx(r[4*i+3],5 + (calls+i)/30.0*1.25);
            Approx(p[9*i],0); Approx(p[9*i+1],2); Approx(p[9*i+2],0);
            Approx(p[9*i+3],.25); Approx(p[9*i+4],1.5); Approx(p[9*i+5],.375);
            Approx(p[9*i+6],-.25); Approx(p[9*i+7],1.25); Approx(p[9*i+8],.5);
        }
        calls++;
    });
}
Approx(calls,17);
w.Fill(Positions,p,joints.Reverse().ToArray());
Approx(p[0],-.25);
Invalid(() => w.Fill("unknown",p,joints));
Invalid(() => w.Fill(Root,new float[59],joints));
Invalid(() => w.Fill(Positions,p,new[] {"b_head","b_l_wrist","wrong"}));
var rotated = new LeaderWindow(4,5,MathF.PI/2,1.6f);
foreach (var frame in take.frames) rotated.Push(frame, () => {});
rotated.Fill(Root,r,joints);
Approx(r[56],0); Approx(r[57],-1);
Approx(r[58],5); Approx(r[59],4);
var xyz = new float[6];
rotated.ToWebXR(5,1.6f,4,xyz,3);
Approx(xyz[3],3); Approx(xyz[4],1.6); Approx(xyz[5],2);
var turn = new LeaderWindow(0,0,0,1.6f);
for(int i=0;i<=30;i++) turn.Push(Frame(i/30.0, i*MathF.PI/60), () => {});
turn.Fill(Root,r,joints);
Approx(r[56],0); Approx(r[57],1);
Invalid(() => Frame(.02).Validate(-1));
Invalid(() => Frame(.5).Validate(.39));
Invalid(() => Frame(.5).Validate(.5));
var invalid=Frame(0);
invalid.head[6]=0;
Invalid(() => invalid.Validate(-1));
invalid=Frame(0);
invalid.left[0]=float.NaN;
Invalid(() => invalid.Validate(-1));
invalid=Frame(0);
invalid.right=null;
Invalid(() => invalid.Validate(-1));
take.space="local";
Invalid(() => take.Validate());
// A real 15-frame WebXR fixture from the existing repository. Its *motion*
// tests coordinate conversion and order independently of its freestyle model.
if (args.Length != 0)
{
    using var file = JsonDocument.Parse(File.ReadAllBytes(args[0]));
    var json = file.RootElement;
    var frames = json.GetProperty("framesS").Deserialize<float[][]>();
    var roots = json.GetProperty("roots").GetProperty("rm").Deserialize<float[][]>();
    var yaw = json.GetProperty("roots").GetProperty("yaw")[0].GetSingle();
    var positions = json.GetProperty("inputs").GetProperty(Positions).Deserialize<float[]>();
    var reference = new LeaderWindow(roots[0][2],roots[0][3],yaw,frames[0][1]);
    for(int i=0;i<frames.Length;i++)
    {
        var f=frames[i];
        reference.Push(new QuestFrame {
            t=i/30.0, head=f[..7], right=f[7..10].Concat(new float[]{0,0,0,1}).ToArray(),
            left=f[10..13].Concat(new float[]{0,0,0,1}).ToArray()
        }, () => {});
    }
    reference.Fill(Positions,p,joints);
    reference.Fill(Root,r,joints);
    for(int t=0;t<15;t++)
    {
        for(int k=0;k<4;k++) Approx(r[t*4+k], roots[t][k]);
        for(int k=0;k<9;k++) Approx(p[t*9+k], positions[k*15+t]);
    }
    Console.WriteLine("All 195 reference values agree to within 1e-5.");
}
Console.WriteLine($"Passed {checks} input, timing, joint, rotation and inverse-transform checks.");
