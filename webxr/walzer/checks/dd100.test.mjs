// All sample positions and bytes are synthetic. No network or dance data required.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {takeSensors, encodeDD100, decodeDD100, parseDD100} from '../dd100.js';
import {sampleClip} from '../viewer-math.js';

const near = (x, y) => assert.ok(Math.abs(x-y) < 1e-6, `Expected ${y}, received ${x}`);
const vector = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  expected.forEach((v, i) => near(actual[i], v));
};
const bones = [.22,.24].map(length => Array(21).fill(length));

function quest() {
  const q = [0,0,0,1];
  return {format:'dancing-points-quest/1', units:'m', space:'local-floor',
    frames:Array.from({length:37}, (_, i) => {
      const t=i/72, x=2+t, z=3-2*t;
      return {t, head:[x,1.65,z,...q], left:[x-.3,1.4,z-.2,...q], right:[x+.4,1.2,z-.1,...q]};
    })};
}

test('72 Hz Quest poses become 30 Hz head, left and right in Z-up DD100 coordinates', () => {
  const sensors=takeSensors(quest());
  assert.equal(sensors.length,16);
  sensors.forEach(([head,left,right],i) => {
    const t=i/30;
    vector(head,[t,2*t,1.65]);
    vector(left,[t-.3,2*t+.2,1.4]);
    vector(right,[t+.4,2*t+.1,1.2]);
  });
});

test('missing grips, a collapsed horizontal hand axis and too little history are rejected', () => {
  for (const key of ['left','right']) {
    const take=quest();
    delete take.frames[6][key];
    assert.throws(() => takeSensors(take), /Controller/);
  }
  const sensors=takeSensors(quest());
  assert.throws(() => encodeDD100(sensors.slice(1)), /halbe Sekunde/);
  sensors[7][2]=[...sensors[7][1].slice(0,2),1.1];
  const {axes}=encodeDD100(sensors);
  assert.deepEqual([axes[7].c,axes[7].s],[axes[6].c,axes[6].s]);
  for(const frame of sensors) frame[2]=frame[1].slice();
  assert.throws(() => encodeDD100(sensors), /Tanzhaltung/);
});

test('25 temporal samples use one local frame, edge replication and scale-independent hand axes', () => {
  const track=Array.from({length:79},(_,i) => {
    const x=i*.01, y=i*.02;
    return [[x,y,1.61],[x-.4,y+.2,1.3],[x+.3,y+.2,1.4]];
  });
  const {input}=encodeDD100(track);
  assert.equal(input.length,79*225);
  const row=(i,d) => input.subarray(i*225+d*9,i*225+d*9+9);
  vector(row(39,12),[0,0,1.61,-.4,.2,1.3,.3,.2,1.4]);
  vector(row(39,11).slice(0,3),[-.03,-.06,1.61]);
  vector(row(39,24).slice(0,3),[.36,.72,1.61]);
  vector(row(0,0),row(0,12));
  vector(row(78,24),row(78,12));
  const transformed=track.map(frame => frame.map(([x,y,z]) => [2-1.1*y,3+1.1*x,1.1*z]));
  const rotated=encodeDD100(transformed);
  near(rotated.scale,1/1.1);
  vector(rotated.input,input);
});

test('decoding restores both role lengths, inverts yaw and scale, and reflects forward once for WebXR', () => {
  const sensors=Array.from({length:16},()=>[[2,3,.805],[1.8,2.7,.6],[1.8,3.3,.7]]);
  const encoded=encodeDD100(sensors);
  const body=(x,y,z) => Array.from({length:22},(_,j) => [x+.1*j,y,z]).flat();
  const frame=[...body(.2,-.4,1.8),...body(-.4,.4,1.6)];
  const output=new Float32Array(Array(16).fill(frame).flat());
  const clip=decodeDD100(output,encoded,bones);
  assert.equal(clip.leader[0].length,34);
  vector(clip.leader[0][0],[2.2,.9,3.1]);
  vector(clip.follower[0][0],[1.8,.8,2.8]);
  vector(clip.leader[0][1],[2.2,.9,3.21]);
  vector(clip.follower[0][1],[1.8,.8,2.92]);
  const l=new Float32Array(102), f=new Float32Array(102);
  sampleClip(clip,0,l,f);
  vector(l.slice(0,3),[2.2,.9,-3.1]);
  vector(f.slice(0,3),[1.8,.8,-2.8]);
  assert.throws(() => decodeDD100(output.slice(1),encoded,bones), /Ausgabe/);
  output[0]=NaN;
  assert.throws(() => decodeDD100(output,encoded,bones), /Ausgabe/);
});

test('a minimal package separates leader sensors from paired bodies and checks both byte ranges', async () => {
  const info = bytes => ({bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  const network=Buffer.from([1,2,3]), positions=Buffer.alloc(16*132*4);
  const mark=(role,joint,point) => point.forEach((v,k) => positions.writeFloatLE(v,4*(66*role+3*joint+k)));
  mark(0,15,[1,2,1.6]); mark(0,20,[.7,2.1,1.3]); mark(0,21,[1.4,2.2,1.2]);
  mark(1,15,[3,4,1.5]);
  const header=Buffer.from(JSON.stringify({format:'DPDD1001',version:1,style:'Waltz',fps:30,
    license:'S-Lab License 1.0',source:'Duolando DD100 pos3d',start:300,id:'Waltz_005_002',
    frames:16,bones,network:info(network),reference:info(positions)}));
  const prefix=Buffer.alloc(12);
  prefix.write('DPDD1001');
  prefix.writeUInt32LE(header.length,8);
  const bytes=Buffer.concat([prefix,header,network,positions]);
  const pack=await parseDD100(new Blob([bytes]));
  vector(pack.sensors[0].flat(),[1,2,1.6,.7,2.1,1.3,1.4,2.2,1.2]);
  vector(pack.reference.leader[0][25],[.7,1.3,2.1]);
  vector(pack.reference.leader[0][33],[1.4,1.2,2.2]);
  vector(pack.reference.follower[0][27],[3,1.5,4]);
  for (const i of [12+header.length,bytes.length-1]) {
    const damaged=Buffer.from(bytes);
    damaged[i]^=1;
    await assert.rejects(parseDD100(new Blob([damaged])),/Prüfsumme/);
  }
});
