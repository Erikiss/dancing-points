import test from 'node:test';
import assert from 'node:assert/strict';
import { resample, reconstruct, reconstructFrames } from '../engine.js';
import {
  MAPPING_INPUT_DIMS, MAPPING_OUTPUT_DIMS, TRACKING_INPUT_DIMS, TRACKING_OUTPUT_DIMS,
  HEAD, PARENTS
} from '../../src/net/pipeline.js';

const near = (x,y) => assert.ok(Math.abs(x-y) < 1e-6, 'Expected ' + y + ', received ' + x);
const identity = [0,0,0,1];
const rotation = theta => [0,Math.sin(theta/2),0,Math.cos(theta/2)];

function initial(rm = [1,0,0,0], height = 1.6) {
  return {rm, pose:{
    positions:PARENTS.map((_,j) => [0, j === HEAD ? height : 0, 0]),
    velocities:PARENTS.map(() => [0,0,0]),
    contacts:[1,0,1,0],
    rotations:PARENTS.map(() => [[1,0,0],[0,1,0],[0,0,1]])
  }};
}
function take(hz=72) {
  return {
    format:'dancing-points-quest/1', units:'m', space:'local-floor',
    frames:Array.from({length:hz+1},(_,i) => {
      const t=i/hz;
      return { t, head:[2+t,1.6,4-t,...identity], right:[2.2+t,1.3,3.8-t,...identity],
        left:[1.6+t,1.2,3.7-t,...identity] };
    })
  };
}
const keys = ['mapping_leader','tracking_leader','mapping_follower','tracking_follower'];
function job() {
  const models = Object.fromEntries(keys.map(k => [k,new Blob([k])]));
  return {take:take(), seed:{leader:initial(), follower:initial([-1,0,3,-4])}, models};
}

test('72 Hz poses become chronological 30 Hz DP frames with distinct wrists and calibrated floor', () => {
  const frames = resample(take(), initial([1,0,3,-4],2));
  assert.equal(frames.length,31);
  frames.forEach((f,i) => {
    const x=3+i/30*1.25, z=-4+i/30*1.25;
    const expected = [x,2,z, ...identity, x+.25,1.625,z+.25, x-.5,1.5,z+.375];
    expected.forEach((value,k) => near(f[k],value));
  });
});

test('the 30 Hz demo calibrates at the seed, preserving its 14 earlier context frames', () => {
  const input = take(30);
  input.calibrationFrame = 14;
  for (const f of input.frames) f.head.splice(3,4,...rotation(14/30-f.t));
  const result = resample(input,initial([1,0,3,-4]));
  near(result[14][0],3);
  near(result[14][2],-4);
  near(result[14][4],0);
  near(result[0][0],3-14/30);
  near(result[0][2],-4-14/30);
  input.calibrationFrame=15;
  assert.throws(() => resample(input,initial()));
  assert.throws(() => resample({...take(72),calibrationFrame:14},initial()));
});

test('quarter-turn calibration and shortest quaternion arc preserve gaze and turn direction', () => {
  const input = take(10);
  input.frames.forEach((f,i) => {
    const q=rotation(Math.PI/4 - Math.PI*f.t/2);
    f.head.splice(3,4,...q.map(x => i % 2 ? -x : x));
  });
  const result = resample(input,initial([0,-1,3,5]));
  result.forEach((f,i) => {
    const t=i/30;
    near(f[0],3);
    near(f[2],5-Math.SQRT2*t);
    const yaw = Math.PI/2 + t*Math.PI/2;
    near(2*f[4]*f[6],Math.sin(yaw));
    near(1-2*f[4]*f[4],Math.cos(yaw));
  });
});

test('tracking resets, gaps, implausible calibration and missing sensors cannot be silently bridged', () => {
  for (const change of [
    t=>{ t.format='invalid'; }, t=>{ t.units='cm'; }, t=>{ t.space='viewer'; },
    t=>{ t.frames[0].t=.001; }, t=>{ t.frames[7].t=t.frames[6].t; },
    t=>{ t.frames.splice(1,8); }, t=>{ t.frames.splice(7); },
    t=>{ t.frames[0].head[1]=0; }, t=>{ t.frames[1].head[6]=0; },
    t=>{ t.frames[1].right[0]=NaN; }, t=>{ t.frames[1].left=null; }
  ]) {
    const t=take();
    change(t);
    assert.throws(() => resample(t,initial()));
  }
});

// Inject ORT at the tensor boundary, while running the production DP math. Expose
// the first two samples in each tracking input to detect a wrong Unity offset.
function runtime(fault) {
  let active=0, tensors=0;
  const order=[], mapping=[], tracking=[];
  class Tensor {
    constructor(type,data,dims) {
      this.dims=dims; this.data=data;
      assert.equal(type,'float32');
      assert.ok(data instanceof Float32Array);
      tensors++;
    }
    dispose() { tensors--; }
  }
  async function create(bytes) {
    const key=new TextDecoder().decode(bytes);
    order.push(key);
    assert.equal(++active,1);
    const isMap=key.startsWith('mapping');
    const inputs=isMap ? MAPPING_INPUT_DIMS : TRACKING_INPUT_DIMS;
    const outputs=isMap ? MAPPING_OUTPUT_DIMS : TRACKING_OUTPUT_DIMS;
    let tick=0;
    return {
      inputNames:Object.keys(inputs), outputNames:Object.keys(outputs),
      async run(feeds) {
        assert.deepEqual(Object.keys(feeds),Object.keys(inputs));
        for (const [k,n] of Object.entries(inputs)) assert.deepEqual(feeds[k].dims,[1,n]);
        const out={};
        for (const [k,n] of Object.entries(outputs)) out[k]=new Tensor('float32',new Float32Array(n),[1,n]);
        // Model outputs are channel-major. Rotations intentionally non-unit.
        out.RootMotion.data.fill(2,0,30);
        if (isMap) {
          mapping.push([...feeds.input_leader_Positions.data]);
          for (let j=0;j<30;j++) out.Positions.data[j]=tick+j/100;
        } else {
          tracking.push({
            first:[...feeds.input_leader_Positions.data.slice(0,3)],
            rot:feeds.input_leader_RootMotion.data[0],
            lastRoot:feeds.input_follower_Positions.data[0]
          });
          out.Positions.data[(HEAD*3+1)*30]=1.6;
          out.RootMotion.data[60]=.1;
        }
        if (fault) fault(key,out);
        tick++;
        return out;
      },
      async release() { active--; }
    };
  }
  return { ort:{Tensor,InferenceSession:{create}}, order, mapping, tracking,
    checkReleased(){assert.equal(active,0); assert.equal(tensors,0);} };
}

test('pair inference uses one session, two independent offset bodies, all real windows and no teacher forcing', async () => {
  const mock=runtime(), events=[];
  const clip=await reconstruct(job(),mock.ort,e => events.push(e));
  assert.deepEqual(mock.order,keys);
  mock.checkReleased();
  assert.equal(clip.fps,30);
  assert.deepEqual(clip.parents,PARENTS);
  assert.equal(clip.joints[HEAD],'b_head');
  assert.equal(clip.leader.length,17);
  assert.equal(clip.follower.length,17);
  assert.equal(clip.leader[0].length,34);
  assert.deepEqual(mock.mapping.slice(0,17),mock.mapping.slice(17));
  for (let i=0;i<34;i++) {
    const t=mock.tracking[i], j=i%17;
    near(t.first[0],j); near(t.first[1],j); near(t.first[2],j+.01);
    near(t.rot,i < 17 ? 1 : -1);
  }
  near(mock.tracking[0].lastRoot,0);
  near(mock.tracking[1].lastRoot,-.05);
  near(clip.leader[0][0][0],.05);
  near(clip.leader[1][0][0],.125);
  near(clip.follower[0][0][0],3-.05);
  near(clip.follower[1][0][0],3-.125);
  near(clip.follower.at(-1)[0][2],-4);
  for (const role of ['leader','follower']) {
    const series=events.filter(e => e.role === role);
    assert.equal(series[0].done,0);
    assert.deepEqual(series.at(-1),{type:'progress',role,done:34,total:34});
  }
});

test('the first 15 frames generate one prediction and later input cannot change it', async () => {
  const request=job(), frames=resample(request.take,request.seed.leader);
  const a=await reconstructFrames(frames.slice(0,15),request,runtime().ort);
  const b=await reconstructFrames(frames,request,runtime().ort);
  assert.equal(a.leader.length,1);
  assert.deepEqual(a.leader[0],b.leader[0]);
  assert.deepEqual(a.follower[0],b.follower[0]);
  await assert.rejects(reconstructFrames(frames.slice(0,14),request,runtime().ort));
});

test('missing follower assets or malformed starts fail before loading a model', async () => {
  for (const change of [
    r=>{delete r.models.mapping_follower;}, r=>{r.seed.leader.rm=[0,0,0,0];},
    r=>{r.seed.follower.pose.rotations.pop();}
  ]) {
    const request=job(), mock=runtime();
    change(request);
    await assert.rejects(reconstruct(request,mock.ort));
    assert.deepEqual(mock.order,[]);
  }
});

test('invalid inference output releases both tensors and session without a placeholder', async () => {
  for (const fault of [
    (k,out)=>{out.RootMotion.data[0]=0;},
    (k,out)=>{if (k==='tracking_leader') out.Positions.data[0]=NaN;},
    (k,out)=>{if (k==='tracking_follower') out.Positions.dims=[1,1];}
  ]) {
    const mock=runtime(fault);
    await assert.rejects(reconstruct(job(),mock.ort));
    mock.checkReleased();
  }
});

test('a take can be validated before the private weights are installed', () => {
  const raw=take(72);
  assert.equal(resample(raw).length,31);
  raw.frames[7].left[0]=NaN;
  assert.throws(()=>resample(raw), /Controller/);
});
