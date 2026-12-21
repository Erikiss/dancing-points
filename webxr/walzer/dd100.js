// Local DD100 baseline. The network consumes only 3 positions over time.
// DD100 X/Y is the floor and Z is up. The viewer expects Unity's X/Z floor.
import { JOINT_NAMES, PARENTS } from '../src/net/pipeline.js';
import { resample } from './engine.js';
import { analyseClip } from './viewer-math.js';

const size = 1024*1024;
const invalid = 'Ungültiges DD100-Walzerpaket.';
function check(condition, message = invalid) {
  if (!condition) throw new Error(message);
}

const mix = (a,b,t) => [0,1,2].map(k=>a[k]+(b[k]-a[k])*t);
const xyz = p => [p[0],p[2],p[1]];
const diff = (a,b) => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const shift = (p,v) => [p[0]+v[0],p[1]+v[1],p[2]+v[2]];
const norm = v => Math.hypot(...v);
const median = values => {
  const x = values.slice().sort((a,b)=>a-b);
  return (x[(x.length-1)>>1]+x[x.length>>1])*.5;
};

// The viewer has helper joints. The 22 SMPL-X body landmarks themselves
// retain their measured coordinates. No inferred finger poses are shown.
function displayBody(p) {
  const leg = (hip,knee,ankle,toe) => [hip,knee,mix(knee,ankle,.77),ankle,
    ankle,mix(ankle,toe,.30),mix(ankle,toe,.68),toe];
  const arm = (clav,shoulder,elbow,wrist) =>
    [clav,shoulder,elbow,mix(elbow,wrist,.75),wrist];
  return [p[0],...leg(p[1],p[4],p[7],p[10]),...leg(p[2],p[5],p[8],p[11]),
    p[3],p[6],mix(p[6],p[9],.5),p[9],...arm(p[13],p[16],p[18],p[20]),
    p[12],p[15],mix(p[12],p[15],1.6),...arm(p[14],p[17],p[19],p[21])].map(xyz);
}

function asClip(frames) {
  const clip = {fps:30,joints:[...JOINT_NAMES],parents:[...PARENTS],
    leader:frames.map(p=>displayBody(p[0])),follower:frames.map(p=>displayBody(p[1]))};
  analyseClip(clip);
  return clip;
}

async function hash(data) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',data));
  return Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('');
}

function decodeFrames(data,n) {
  return Array.from({length:n},(_,i)=>[0,1].map(role=>
    Array.from({length:22},(_,j)=>{
      const start = 132*i+66*role+3*j;
      return [data[start],data[start+1],data[start+2]];
    })));
}

export async function parseDD100(file) {
  check(file instanceof Blob && file.size>12 && file.size<=64*size);
  const bytes=await file.arrayBuffer(), view=new DataView(bytes);
  const text=new TextDecoder('utf-8',{fatal:true});
  check(text.decode(new Uint8Array(bytes,0,8))==='DPDD1001');
  const h=view.getUint32(8,true);
  check(h>0 && h<=size && 12+h<file.size);
  const meta=JSON.parse(text.decode(new Uint8Array(bytes,12,h)));
  const {id,frames,network,reference,bones,video}=meta;
  check(meta.source==='Duolando DD100 pos3d' && Number.isInteger(meta.start) && meta.start>=0);
  check(typeof meta.license==='string' && meta.license.startsWith('S-Lab License 1.0'));
  if(video!==undefined) check(video?.id==='Waltz_002_008' && video.start===885 &&
    video.frames===405 && video.bytes===video.frames*132*4);
  check(meta.format==='DPDD1001' && meta.style==='Waltz' && meta.version===1 && meta.fps===30);
  check(typeof id==='string' && /^Waltz_\d{3}_\d{3}$/.test(id));
  check(Number.isInteger(frames) && frames>=16 && frames<=1800 && reference?.bytes===frames*132*4);
  check(Array.isArray(bones) && bones.length===2 && bones.every(row=>Array.isArray(row) &&
    row.length===21 && row.every(v=>Number.isFinite(v) && v>.01 && v<.85)));
  check(Number.isInteger(network?.bytes) && network.bytes>0 && network.bytes+reference.bytes+(video?.bytes||0)+h+12===file.size);
  const start=12+h, end=start+network.bytes;
  const model=bytes.slice(start,end), positions=bytes.slice(end,end+reference.bytes);
  check(await hash(model)===network.sha256 && await hash(positions)===reference.sha256,'DD100-Prüfsumme falsch.');
  const raw=new Float32Array(positions);
  check(raw.every(x=>Number.isFinite(x) && Math.abs(x)<100));
  const pair=decodeFrames(raw,frames);
  const sensors=pair.map(([p])=>[p[15],p[20],p[21]]);
  const pack={id,bones,model,sensors,reference:asClip(pair),license:meta.license};
  if(video) {
    const data=bytes.slice(end+reference.bytes);
    check(await hash(data)===video.sha256,'DD100-Prüfsumme falsch.');
    const values=new Float32Array(data);
    check(values.every(x=>Number.isFinite(x) && Math.abs(x)<100));
    pack.videoReference=asClip(decodeFrames(values,video.frames));
    pack.videoId=video.id;
  }
  return pack;
}

export function takeSensors(take) {
  // resample() handles arbitrary Quest timestamps, height, handedness and yaw.
  return resample(take).map(f=>[0,10,7].map(i=>[f[i],f[i+2],f[i+1]]));
}

export function encodeDD100(sensors) {
  const n=sensors.length;
  check(n>=16 && n<=5401,'Für DD100 ist mindestens eine halbe Sekunde nötig.');
  const height=median(sensors.map(s=>s[0][2]));
  check(height>.5 && height<2.6,'Bitte Bodenhöhe und aufrechte Startposition prüfen.');
  const scale=1.61/height;
  // Briefly bringing the hands together at the start/end should not
  // invalidate an otherwise usable take. Close wrists give no stable yaw.
  const sides=sensors.map(([,left,right])=>{
    const dx=right[0]-left[0], dy=right[1]-left[1], len=Math.hypot(dx,dy);
    return len*scale>.07 ? {c:dx/len,s:dy/len,len:len*scale} : null;
  });
  check(sides.filter(v=>v && v.len>.12).length>=n/2,
    'Bitte beide Hände in Tanzhaltung halten und erneut aufnehmen.');
  let side=sides.find(Boolean);
  const axes=sensors.map(([head],i)=>{
    side=sides[i] || side;
    return {x:head[0],y:head[1],c:side.c,s:side.s};
  });
  const input=new Float32Array(n*225);
  let k=0;
  for(let i=0;i<n;i++) {
    const {x,y,c,s}=axes[i];
    for(let d=-36;d<=36;d+=3) {
      const row=sensors[Math.min(n-1,Math.max(0,i+d))];
      for(const [a,b,z] of row) {
        input[k++]=scale*((a-x)*c+(b-y)*s);
        input[k++]=scale*((b-y)*c-(a-x)*s);
        input[k++]=scale*z;
      }
    }
  }
  return {axes,scale,input};
}

const parents=[-1,0,0,0,1,2,3,4,5,6,7,8,9,9,9,12,13,14,16,17,18,19];
// One forward length pass in the direction of each predicted bone.
// This stabilizes skeletal proportions but cannot measure foot contacts.
function restore(p,lens,scale) {
  const raw=p.slice();
  for(let j=1;j<22;j++) {
    const parent=parents[j], v=diff(raw[j],raw[parent]), len=norm(v);
    if(len>1e-6) p[j]=shift(p[parent],v.map(x=>x*lens[j-1]/(len*scale)));
  }
}

export function decodeDD100(output,{axes,scale},bones) {
  const n=axes.length;
  check(output.length===n*132 && output.every(Number.isFinite),'Ungültige DD100-Ausgabe.');
  const poses=decodeFrames(output,n);
  for(let i=0;i<n;i++) {
    const {x,y,c,s}=axes[i];
    for(const body of poses[i]) for(const p of body) {
      const [u,v,w]=p;
      p[0]=x+(c*u-s*v)/scale;
      p[1]=y+(s*u+c*v)/scale;
      p[2]=w/scale;
    }
  }
  const weights=[1,4,6,4,1];
  const smooth=poses.map((frame,i)=>frame.map((body,r)=>{
    const p=body.map((_,j)=>[0,1,2].map(k=>{
      let value=0;
      for(let d=-2;d<=2;d++) value+=weights[d+2]*poses[Math.max(0,Math.min(n-1,i+d))][r][j][k];
      return value/16;
    }));
    restore(p,bones[r],scale);
    return p;
  }));
  return asClip(smooth);
}

export async function inferDD100(ort,model,sensors,bones) {
  const encoded=encodeDD100(sensors);
  const session=await ort.InferenceSession.create(new Uint8Array(model),{intraOpNumThreads:1,interOpNumThreads:1});
  let tensor,outputs;
  try {
    check(session.inputNames.length===1 && session.inputNames[0]==='sensors' &&
      session.outputNames.length===1 && session.outputNames[0]==='pair');
    tensor=new ort.Tensor('float32',encoded.input,[sensors.length,225]);
    outputs=await session.run({sensors:tensor});
    const result=outputs.pair;
    check(result.dims.length===2 && result.dims[0]===sensors.length && result.dims[1]===132);
    return decodeDD100(result.data,encoded,bones);
  } finally {
    tensor?.dispose?.();
    for(const v of Object.values(outputs||{}))v.dispose?.();
    await session.release();
  }
}
