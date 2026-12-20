// Geometry in metres. Unity's positive Z points forward, WebXR's negative Z points forward.
const joints = 34;
const roles = ['leader', 'follower'];
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function analyseClip(clip) {
  function require(ok) { if (!ok) throw new Error('Das Bewegungsformat passt nicht zur Walzeransicht.'); }
  require(clip && clip.fps === 30 && Array.isArray(clip.leader) && Array.isArray(clip.follower));
  const n = clip.leader.length;
  require(n > 0 && n <= 181*30 && n === clip.follower.length);
  require(Array.isArray(clip.parents) && clip.parents.length === joints &&
    clip.parents.every((p,i) => Number.isInteger(p) && (i === 0 ? p === -1 : p >= 0 && p < i)));
  require(Array.isArray(clip.joints) && clip.joints.length === joints && clip.joints.every(v => typeof v === 'string'));
  let x0=Infinity, x1=-Infinity, z0=Infinity, z1=-Infinity, low=0, high=0;
  // Symmetric camera smoothing affects the flat preview only. Never filter the joints.
  const focus = new Float32Array(2*n);
  for (let i=0; i<n; i++) {
    for (const role of roles) {
      const row = clip[role][i];
      require(Array.isArray(row) && row.length === joints);
      for (let j=0; j<joints; j++) {
        const a = row[j];
        require(a && a.length === 3);
        const [x,y,z] = a;
        require(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
          Math.abs(x) < 200 && Math.abs(y) < 10 && Math.abs(z) < 200);
        x0 = Math.min(x0,x); x1 = Math.max(x1,x);
        z0 = Math.min(z0,-z); z1 = Math.max(z1,-z);
        low = Math.min(low,y); high = Math.max(high,y);
      }
    }
  }
  for (let i=0; i<n; i++) {
    let sx=0, sz=0, sw=0;
    for (let d=-7; d<=7; d++) {
      const k = clamp(i+d,0,n-1), w = 8-Math.abs(d);
      sx += (clip.leader[k][0][0] + clip.follower[k][0][0]) * w;
      sz -= (clip.leader[k][0][2] + clip.follower[k][0][2]) * w;
      sw += 2*w;
    }
    focus[2*i]=sx/sw; focus[2*i+1]=sz/sw;
  }
  const cx=(x0+x1)/2, cz=(z0+z1)/2;
  let radius=0, orbit=0;
  for (let i=0; i<n; i++) for (const role of roles) for (const [x,,z] of clip[role][i]) {
    radius = Math.max(radius,(x-cx)**2+(z+cz)**2);
    orbit = Math.max(orbit,(x-focus[2*i])**2+(z+focus[2*i+1])**2);
  }
  return { duration:n/clip.fps, focus, cx, cz, cy:(low+high)/2,
    halfHeight:Math.max(.5, (high-low)/2+.05), radius:Math.sqrt(radius), orbit:Math.sqrt(orbit)+.05 };
}

// Fill two caller-owned flat buffers. Hold the last frame for one tick before looping.
export function sampleClip(clip, seconds, leader, follower) {
  const pos = clamp(seconds*clip.fps,0,clip.leader.length-1);
  const a = Math.floor(pos), b=Math.min(a+1,clip.leader.length-1), f = pos-a;
  for (let k=0; k<2; k++) {
    const src = k===0 ? clip.leader : clip.follower;
    const out = k===0 ? leader : follower;
    for (let j=0; j<joints; j++) {
      const p=src[a][j], q=src[b][j], offset=3*j;
      out[offset]   = p[0]+(q[0]-p[0])*f;
      out[offset+1] = p[1]+(q[1]-p[1])*f;
      out[offset+2] = -(p[2]+(q[2]-p[2])*f);
    }
  }
  return pos;
}

// Fit a vertical cylinder around the bodies for any horizontal camera angle.
export function orbitDistance(bounds, pitch, aspect, fov) {
  const c=Math.cos(pitch), s=Math.sin(pitch), r=bounds.orbit, h=bounds.halfHeight;
  const u = 1/(Math.tan(fov/2)*.87);
  return Math.max(
    h*Math.abs(s)+r*Math.hypot(c,u/aspect),
    h*Math.abs(s+c*u)+r*Math.abs(c-s*u),
    h*Math.abs(s-c*u)+r*Math.abs(c+s*u)
  );
}
