import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Take, sampleFrame, poseArray, record } from '../quest/capture.js';

const pose = (x, y = 1.65) => ({transform:{position:{x,y,z:-0.3},orientation:{x:0,y:0,z:0,w:1}}});
const frame = {getPose(grip, space) { assert.equal(space, 'floor'); return grip; }};
const controller = (handedness, x) => ({handedness, gripSpace:pose(x,1), targetRayMode:'tracked-pointer'});
const left = controller('left',-0.25), right = controller('right',0.25);
const sample = sampleFrame(pose(0),frame,'floor',[right,left]);

function prepare() {
  const t = new Take();
  for (let ms = 0; ms <= 300; ms += 10) t.update(ms, sample);
  t.trigger();
  assert.equal(t.state, 'countdown');
  assert.equal(t.message(), '3');
  for (let ms = 310; ms <= 3300; ms += 10) t.update(ms,sample);
  assert.equal(t.state, 'recording');
  return t;
}

test('world-space grip, headset and handedness are preserved', () => {
  assert.deepEqual(sample.head,[0,1.65,-0.3,0,0,0,1]);
  assert.deepEqual(sample.left,[-0.25,1,-0.3,0,0,0,1]);
  assert.deepEqual(sample.right,[0.25,1,-0.3,0,0,0,1]);
});

test('missing, emulated, malformed or hand-tracking poses are rejected', () => {
  assert.equal(sampleFrame(null,frame,'floor',[left,right]),null);
  assert.equal(sampleFrame(pose(0),frame,'floor',[left]),null);
  assert.equal(sampleFrame(pose(0),frame,'floor',[left,{...right,hand:{}}]),null);
  assert.equal(poseArray({...pose(0), emulatedPosition:true}),null);
  assert.equal(poseArray(pose(NaN)),null);
  const bad = pose(0);
  bad.transform.orientation.w = 0;
  assert.equal(poseArray(bad),null);
});

test('countdown requires stable tracking and cancels when a pose disappears', () => {
  const t = new Take();
  t.update(20,sample);
  t.trigger();
  assert.equal(t.state,'idle');
  for (let ms = 30; ms <= 340; ms += 10) t.update(ms,sample);
  t.trigger();
  t.update(350,null);
  assert.equal(t.state,'idle');
  t.trigger();
  assert.equal(t.state,'idle');
  t.finish('ended');
  assert.equal(t.export(),null);
});

test('absolute time becomes monotonic seconds, with no synthetic intermediate frames', () => {
  const t = prepare();
  t.update(3310,sample);
  t.update(3310,sample);
  t.update(3301,sample);
  t.update(3320,null);
  t.update(3340,sample);
  for(let i=3440; i<=3840; i+=100) t.update(i,sample);
  t.trigger();
  t.finish('ended');
  const data = JSON.parse(JSON.stringify(t.export()));
  assert.equal(data.format,'dancing-points-quest/1');
  assert.equal(data.space,'local-floor');
  assert.equal(data.units,'m');
  assert.equal(data.endReason,'manual');
  assert.deepEqual(data.frames.map(f=>f.t),[0,0.01,0.04,0.14,0.24,0.34,0.44,0.54]);
});

test('tracking loss, timing gaps, a recenter or suspension never splice two takes', () => {
  for (const reason of ['reset','hidden','tracking','ended']) {
    const t = prepare();
    for (let ms=3400; ms<=3800; ms+=100) t.update(ms,sample);
    if (reason === 'tracking') t.update(3901,null);
    else t.finish(reason);
    t.update(3940,sample);
    assert.equal(t.export().frames.length,6);
    assert.equal(t.export().endReason,reason);
  }
  const jump = prepare();
  for (let ms=3400; ms<=3800; ms+=100) jump.update(ms,sample);
  jump.update(3920,sample);
  assert.equal(jump.export().endReason,'tracking');
});

test('session has a three-minute upper bound', () => {
  const t = prepare();
  for (let ms = 3350; ms <= 183350; ms += 50) t.update(ms,sample);
  assert.equal(t.export().endReason,'limit');
  assert.equal(t.export().frames.at(-1).t,180);
});

test('Unity import preconditions exclude invalid starting height and sub-half-second takes', () => {
  const t = new Take();
  for (let ms = 0; ms <= 400; ms += 10) t.update(ms,{...sample,head:[0,0,0,0,0,0,1]});
  t.trigger();
  assert.equal(t.state,'idle');
  assert.match(t.message(),/Boden/);
  const tiny = prepare();
  tiny.update(3310,sample);
  tiny.finish('manual');
  assert.equal(tiny.export(),null);
});

for (const live of [false,true]) test((live ? 'USB' : 'local') + ' simulated XR session, stereo views, countdown and stop trigger', async t => {
  const space = new EventTarget();
  let eyes = 0, bones = 0, opened = 0, closed = 0;
  const packets = [];
  class Socket {
    bufferedAmount = 0;
    constructor() {
      ++opened;
      queueMicrotask(() => this.onmessage({data:JSON.stringify({ready:true})}));
    }
    send(text) {
      const f = JSON.parse(text);
      packets.push(f);
      this.onmessage({data:JSON.stringify({t:f.t,xyz:[0,1,-1, 0,1.3,-1],parents:[-1,0]})});
    }
    close() { ++closed; }
  }
  const layer = class {
    getViewport() { ++eyes; return {x:0,y:0,width:500,height:500}; }
  };
  const ctx = new Proxy({
    makeXRCompatible:async()=>{},
    getShaderParameter:()=>true, getProgramParameter:()=>true,
    getExtension:()=>null, getParameter:()=>[0,0,500,500], TRIANGLES:'bones',
    drawArrays:mode=>{if(mode==='bones') ++bones;}
  }, { get:(obj,key)=>obj[key] ?? (()=>{}) });
  const canvas = new EventTarget();
  canvas.getContext=()=>ctx;
  const session = new EventTarget();
  session.inputSources=[left,right];
  session.updateRenderState=state=>{ session.renderState=state; };
  session.requestReferenceSpace=async key=>{assert.equal(key,'local-floor'); return space;};
  session.end=async()=>{session.dispatchEvent(new Event('end'));};
  const viewer = {...pose(0), views:[{transform:{inverse:{}}},{transform:{inverse:{}}}]};
  const xrFrame = {session, getPose:grip=>grip, getViewerPose:()=>viewer};
  let i=0;
  session.requestAnimationFrame = fn => {
    const ms = i++*50;
    if (ms===400 || ms===5000) {
      const evt = new Event('selectstart');
      evt.inputSource = left;
      session.dispatchEvent(evt);
      if (ms===5000) return;
    }
    if(ms>5500) return session.end();
    queueMicrotask(()=>fn(ms,xrFrame));
  };
  const xr = {requestSession:async mode=>{assert.equal(mode,'immersive-vr');return session;}};
  for (const [k,v] of Object.entries({document:{createElement:()=>canvas},navigator:{xr},
      XRWebGLLayer:layer,location:new URL('http://localhost:8765/'),WebSocket:Socket})) {
    const old = Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{if(old) Object.defineProperty(globalThis,k,old); else delete globalThis[k];});
  }
  const take = await record(live);
  assert.equal(take.export().endReason,'manual');
  assert.equal(take.export().frames.length,33);
  assert.equal(eyes, live ? 400 : 200);
  assert.equal(opened, Number(live));
  assert.equal(closed, Number(live));
  assert.equal(bones, live ? 66 : 0);
  assert.deepEqual(packets, live ? take.export().frames : []);
});
