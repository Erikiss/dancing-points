// Pipe float32 [frames,2,22,3] through the same WASM and postprocessing used on Quest.
import {openAsBlob} from 'node:fs';
import {readFileSync} from 'node:fs';
import * as ort from '../../vendor/ort/ort.wasm.min.mjs';
import {parseDD100,inferDD100,encodeDD100,decodeDD100} from '../dd100.js';
import assert from 'node:assert/strict';

ort.env.wasm.numThreads=1;
ort.env.wasm.proxy=false;
const pack=await parseDD100(await openAsBlob(process.argv[2]));
const raw=readFileSync(0);
const data=new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4);
const n=data.length/132;
assert.ok(n>15 && Number.isInteger(n));
const sensors=Array.from({length:n},(_,i)=>[15,20,21].map(j=>Array.from(data.subarray(i*132+j*3,i*132+j*3+3))));
const clip=await inferDD100(ort,pack.model,sensors,pack.bones);
const body=[0,1,9,17,2,10,18,4,12,20,8,16,26,21,29,27,22,30,23,31,25,33];
function score(pair) {
  function errors(role,selected) {
    const poses=role?pair.follower:pair.leader;
    let sum=0;
    for(let i=0;i<n;i++) for(const j of selected) {
      const o=132*i+66*role+3*j;
      const [x,z,y]=poses[i][body[j]];
      sum+=Math.hypot(x-data[o],y-data[o+1],z-data[o+2]);
    }
    return 100*sum/(selected.length*n);
  }
  const both=body.map((_,j)=>j), feet=[7,8,10,11];
  return {leader:errors(0,both),follower:errors(1,both),feet:(errors(0,feet)+errors(1,feet))/2};
}
const mean=new Float32Array(data.length);
// Read only the template bytes, even if Node used pooled buffers.
const bytes=readFileSync(process.argv[3]);
const base=new Float32Array(bytes.buffer,bytes.byteOffset,132);
for(let i=0;i<n;i++)mean.set(base,i*132);
const baseline=decodeDD100(mean,encodeDD100(sensors),pack.bones);
console.log(JSON.stringify({frames:n,dd100:score(clip),mean:score(baseline)}));
