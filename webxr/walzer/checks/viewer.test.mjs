import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyseClip, sampleClip, orbitDistance} from '../viewer-math.js';

function example() {
  const role=(x)=>[0,.05,.1].map(t=>Array.from({length:34},(_,i)=>[x+t,i*.05,1+2*t]));
  return {fps:30, parents:Array.from({length:34},(_,i)=>i-1), joints:Array.from({length:34},(_,i)=>'j'+i),
    leader:role(-.25), follower:role(.25)};
}

test('world-space interpolation preserves both actors, reflects Z once and clamps boundaries',()=>{
  const clip=example(), a=new Float64Array(102), b=new Float64Array(102);
  assert.equal(sampleClip(clip,1/60,a,b),.5);
  assert.deepEqual([...a.slice(0,3)],[-.225,0,-1.05]);
  assert.deepEqual([...b.slice(0,3)],[.275,0,-1.05]);
  assert.equal(sampleClip(clip,-1,a,b),0);
  assert.equal(a[2],-1);
  assert.equal(sampleClip(clip,.1,a,b),2);
  assert.equal(a[101],-1.2);
  assert.equal(clip.leader[2][33][2],1.2);
});

test('rejects broken hierarchies, time bases, lengths and nonfinite coordinates',()=>{
  for (const breakIt of [
    c=>{c.parents[9]=10;},c=>{c.parents[0]=0;},c=>{c.joints.pop();},
    c=>{c.fps=0;},c=>{c.leader[0][0][0]=NaN;},c=>{c.follower[1][12][1]=Infinity;},
    c=>{c.leader[2][0]=null;},c=>{c.follower.pop();},c=>{c.leader[0].pop();}
  ]) {
    const data=example();
    breakIt(data);
    assert.throws(()=>analyseClip(data),/Bewegungsformat/);
  }
  assert.throws(()=>analyseClip(null));
});

test('fixed spectator anchor encompasses both trajectories including an offset in world space',()=>{
  const clip=example(), b=analyseClip(clip);
  assert.equal(b.duration,.1);
  assert.ok(Math.abs(b.cx-.05)<1e-6);
  assert.ok(Math.abs(b.cz+1.1)<1e-6);
  for (const role of [clip.leader,clip.follower]) for (const frame of role) for (const [x,,z] of frame) {
    assert.ok(Math.hypot(x-b.cx,-z-b.cz)<=b.radius+1e-6);
  }
});

test('automatic framing keeps the entire orbit inside portrait and landscape viewports',()=>{
  const b={orbit:1.04,halfHeight:.95},fov=29*Math.PI/180;
  for (const pitch of [.01,.2,.6,1.35]) for (const aspect of [.44,1,1.78,2.4]) {
    const d=orbitDistance(b,pitch,aspect,fov);
    for (let i=0;i<180;i++) for (const y of [-b.halfHeight,b.halfHeight]) {
      const t=i*Math.PI/90, x=b.orbit*Math.cos(t), z=b.orbit*Math.sin(t);
      const depth=d-y*Math.sin(pitch)-z*Math.cos(pitch);
      const vertical=y*Math.cos(pitch)-z*Math.sin(pitch);
      const height=depth*Math.tan(fov/2);
      assert.ok(Math.abs(vertical)<height*.88);
      assert.ok(Math.abs(x)<height*aspect*.88);
    }
  }
});
