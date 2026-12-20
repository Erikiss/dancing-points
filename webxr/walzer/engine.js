// Device-only, paired Wiener Walzer. The same leader history drives two distinct models.
// No network access or timing-based frame skipping. Also usable in Node with injected ORT.
import {
  DPPipeline, FPS, HEAD, JOINT_NAMES, N_FUTURE, N_HISTORY, N_JOINTS, PARENTS, FRAME_DIM,
  MAPPING_INPUT_DIMS, MAPPING_OUTPUT_DIMS, TRACKING_INPUT_DIMS, TRACKING_OUTPUT_DIMS
} from '../src/net/pipeline.js';

function requireValid(value, message) {
  if (!value) throw new Error(message);
}

function vector(values, size, name) {
  const x = Array.isArray(values) ? values.flat(2) : values;
  requireValid((Array.isArray(x) || ArrayBuffer.isView(x)) &&
    x.length === size && x.every(Number.isFinite), 'Ungültige Werte für ' + name + '.');
  return x;
}

export function checkSeed({ pose = {}, rm } = {}) {
  const error = 'Startpose';
  vector(rm, 4, error);
  requireValid(Math.abs(Math.hypot(rm[0], rm[1]) - 1) < .001, 'Ungültige Startrichtung.');
  vector(pose.rotations, 9 * N_JOINTS, error);
  vector(pose.velocities, 3 * N_JOINTS, error);
  vector(pose.contacts, 4, error);
  return vector(pose.positions, 3 * N_JOINTS, error);
}

function checkSensor(a) {
  requireValid(a?.length === 7 && a.every(x => Number.isFinite(x) && Math.abs(x) < 1000)
    && Math.abs(Math.hypot(a[3],a[4],a[5],a[6]) - 1) < .01,
  'Kopf und beide Controller müssen vollständig erfasst sein.');
}

function headRotation(head) {
  const n = Math.hypot(head[3], head[4], head[5], head[6]);
  return [-head[3]/n, -head[4]/n, head[5]/n, head[6]/n];
}

// Shortest-path slerp, including antipodal representations of the same rotation.
function slerp(a, b, t) {
  const dot = a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3];
  const sign = dot < 0 ? -1 : 1;
  let u = 1-t, v = t * sign;
  if (Math.abs(dot) < .99999) {
    const theta = Math.acos(Math.abs(dot)), inv = 1 / Math.sin(theta);
    u = Math.sin((1-t)*theta) * inv;
    v = sign * Math.sin(t*theta) * inv;
  }
  const q = a.map((x, i) => u*x + v*b[i]);
  const norm = Math.hypot(...q);
  return q.map(x => x / norm);
}

// Same floor, height, handedness and yaw convention as QuestBallroom.LeaderWindow.
// Work in the model's space, using the leader’s seed for calibration of both roles.
export function resample(take, leader) {
  const frames = take?.frames;
  requireValid(take?.format === 'dancing-points-quest/1' &&
    (take.space === undefined || take.space === 'local-floor') &&
    (take.units === undefined || take.units === 'm') &&
    Array.isArray(frames) && frames.length >= 2 && frames.length <= 30000,
  'Ungültige Quest-Aufnahme.');
  let previous = -1;
  for (const f of frames) {
    requireValid(Number.isFinite(f?.t) && f.t <= 180.00001 && !f.end &&
      (previous < 0 ? f.t === 0 : f.t > previous && f.t - previous <= .100001),
    'Zeitfolge ungültig oder Trackinglücke über 100 ms.');
    checkSensor(f.head); checkSensor(f.left); checkSensor(f.right);
    previous = f.t;
  }
  requireValid(previous >= .5, 'Mindestens eine halbe Sekunde aufzeichnen.');
  // Without a model, validate a take in a neutral frame for local storage only.
  const height = leader === undefined ? 1.65 : checkSeed(leader)[HEAD*3 + 1];
  const rm = leader === undefined ? [1,0,0,0] : leader.rm;
  // The packaged example arrives at 30 Hz and includes 14 samples of context
  // before the acquired start pose. Normal Quest recordings calibrate at t=0.
  const index = take.calibrationFrame === undefined ? 0 : take.calibrationFrame;
  requireValid(index === 0 || (index === N_HISTORY-1 &&
    Math.abs(frames[index]?.t - index/FPS) < 1e-6),
  'Das Kalibrierungsbild muss im ersten Modellfenster liegen.');
  const anchor = frames[index].head;
  const [x0, h, z0] = anchor;
  requireValid(h > .5 && h < 2.6 && height > .5 && height < 3,
    'Bitte aufrecht starten und die Bodenhöhe prüfen.');
  const scale = height / h;
  const [x,y,z,w] = headRotation(anchor);
  const fx = 2*(x*z + y*w), fz = 1 - 2*(x*x + y*y);
  const yaw = fx*fx + fz*fz < 1e-6 ? 0 : Math.atan2(fx, fz);
  const angle = -Math.atan2(rm[1], rm[0]) - yaw;
  const c = Math.cos(angle), s = Math.sin(angle), ch = Math.cos(angle/2), sh = Math.sin(angle/2);
  const samples = [];
  let i = 1;
  for (let tick = 0; tick/FPS <= previous + 1e-8; ++tick) {
    const t = tick / FPS;
    while (i < frames.length - 1 && frames[i].t < t) ++i;
    const a = frames[i-1], b = frames[i];
    const f = Math.max(0, Math.min(1, (t-a.t)/(b.t-a.t)));
    const out = new Float64Array(FRAME_DIM);
    function position(key, start) {
      const first = a[key], last = b[key];
      const px = first[0] + f*(last[0]-first[0]) - x0;
      const pz = z0 - first[2] - f*(last[2]-first[2]);
      out[start] = rm[2] + (c*px+s*pz)*scale;
      out[start+1] = (first[1] + f*(last[1]-first[1])) * scale;
      out[start+2] = rm[3] + (c*pz-s*px)*scale;
    }
    position('head',0); position('right',7); position('left',10);
    const [qx,qy,qz,qw] = slerp(headRotation(a.head), headRotation(b.head), f);
    out[3] = ch*qx + sh*qz; out[4] = ch*qy + sh*qw;
    out[5] = ch*qz - sh*qx; out[6] = ch*qw - sh*qy;
    samples.push(out);
  }
  return samples;
}

function dispose(tensors) {
  for (const tensor of Object.values(tensors)) tensor.dispose?.();
}

// Only one model is resident. File/Blob storage stays outside the WASM heap.
// Release the session on every path including shape errors and cancelled computations.
async function useModel(ort, file, dimensions, outputs, buffers, compute) {
  const session = await ort.InferenceSession.create(new Uint8Array(await file.arrayBuffer()), {
    graphOptimizationLevel: 'all', intraOpNumThreads: 1, interOpNumThreads: 1
  });
  const feeds = {};
  try {
    for (const [names, widths] of [[session.inputNames,dimensions], [session.outputNames,outputs]]) {
      requireValid(names.length === Object.keys(widths).length && names.every(k => Object.hasOwn(widths,k)),
        'Die Netzsignatur passt nicht zum Wiener Walzer.');
    }
    for (const [name,n] of Object.entries(dimensions)) {
      feeds[name] = new ort.Tensor('float32', buffers[name], [1,n]);
    }
    await compute(async consume => {
      const result = await session.run(feeds);
      try {
        const values = {};
        for (const [key,n] of Object.entries(outputs)) {
          const tensor = result[key];
          requireValid(tensor?.dims.length === 2 && tensor.dims[0] === 1 && tensor.dims[1] === n &&
            tensor.data?.length === n, 'Ungültige Netzausgabe für ' + key + '.');
          values[key] = tensor.data;
        }
        consume(values);
      } finally { dispose(result); }
    });
  } finally {
    try { dispose(feeds); } finally { await session.release(); }
  }
}

function normalize(rm, i, j) {
  const n = Math.hypot(rm[i],rm[j]);
  requireValid(Number.isFinite(n) && n > 1e-6, 'Das Modell lieferte eine ungültige Drehung.');
  rm[i] /= n;
  rm[j] /= n;
}

function makePipeline(seed) {
  const p = checkSeed(seed);
  const boneLengths = PARENTS.map((parent, j) => {
    if (parent < 0) return 0;
    const i = parent*3, k = j*3;
    return Math.hypot(p[i]-p[k], p[i+1]-p[k+1], p[i+2]-p[k+2]);
  });
  const pipeline = new DPPipeline({
    skeleton: {parents: PARENTS, boneLengths}, initPose: seed.pose,
    rootCorrection: 0, eulerRatio: .5, useMeasuredFrame: false
  });
  pipeline.setAvatarPose(seed.pose, seed.rm);
  return pipeline;
}

// Separate passes are possible because mapping has no recurrent input. The history
// for output i ends at input i+14; later samples are never visible to this output.
async function runRole(frames, seed, models, role, ort, progress) {
  const p = makePipeline(seed);
  const count = frames.length - N_HISTORY + 1;
  const total = 2 * count;
  function report(done) {
    if (done % 5 === 0 || done === count || done === total)
      progress({type:'progress', role, done, total});
  }
  report(0);
  const stride = N_FUTURE * (4 + 9);
  const mapped = new Float64Array(count * stride);
  await useModel(ort, models['mapping_'+role], MAPPING_INPUT_DIMS, MAPPING_OUTPUT_DIMS,
    p.mappingWork.feeds, async infer => {
      for (let i=0; i<N_HISTORY-1; i++) p.pushFrame(frames[i]);
      for (let i=0; i<count; i++) {
        p.pushFrame(frames[i+N_HISTORY-1]);
        p.buildMappingInputs();
        await infer(values => {
          const {rm,local} = p.applyMappingOutputs(values);
          for (let j=0; j<rm.length; j+=4) normalize(rm,j,j+1);
          requireValid(rm.every(Number.isFinite) && local.every(Number.isFinite),
            'Das Modell lieferte eine ungültige Bewegungsbahn.');
          mapped.set(rm, i*stride);
          mapped.set(local, i*stride + rm.length);
        });
        report(i+1);
      }
    });

  const poses = [];
  const root = new Float64Array(TRACKING_OUTPUT_DIMS.RootMotion);
  await useModel(ort, models['tracking_'+role], TRACKING_INPUT_DIMS, TRACKING_OUTPUT_DIMS,
    p.trackingFeeds, async infer => {
      for (let i=0; i<count; i++) {
        const a = i * stride, b = a + p.mapped.rm.length;
        p.mapped.rm.set(mapped.subarray(a,b));
        p.mapped.local.set(mapped.subarray(b,a+stride));
        // useMeasuredFrame=false duplicates prediction 0 as in Unity's max(0,f-1).
        // The measured root is unused, including for the follower.
        p.buildTrackingInputs();
        await infer(values => {
          root.set(values.RootMotion);
          normalize(root,0,N_FUTURE);
          values.RootMotion = root;
          p.applyTrackingOutputs(values,0);
          const world = p.avatar.world;
          requireValid(world.every(Number.isFinite) && p.avatar.rotations.every(Number.isFinite) &&
            p.avatar.contacts.every(Number.isFinite), 'Das Modell lieferte eine ungültige Körperhaltung.');
          poses.push(JOINT_NAMES.map((_,j) => [world[3*j],world[3*j+1],world[3*j+2]]));
        });
        report(count+i+1);
      }
    });
  return poses;
}

export async function reconstructFrames(frames, {models,seed}, ort, progress = () => {}) {
  requireValid(Array.isArray(frames) && frames.length >= N_HISTORY && frames.length <= 180*FPS+1 &&
    frames.every(f => f?.length === FRAME_DIM && f.every(Number.isFinite)),
  'Mindestens 15 vollständige Modellbilder erforderlich.');
  const roles = ['leader','follower'];
  for (const role of roles) {
    checkSeed(seed?.[role]);
    for (const key of ['mapping_'+role, 'tracking_'+role]) {
      const file = models?.[key];
      requireValid(file?.size > 0 && file.size <= 512*1024**2 && typeof file.arrayBuffer === 'function',
        'Modell fehlt oder ist zu groß. ' + key);
    }
  }
  const clip = {fps:FPS, parents:[...PARENTS], joints:[...JOINT_NAMES]};
  for (const role of roles) clip[role] = await runRole(frames, seed[role], models, role, ort, progress);
  return clip;
}

export async function reconstruct({take,models,seed}, ort, progress) {
  return reconstructFrames(resample(take, seed?.leader), {models,seed}, ort, progress);
}
