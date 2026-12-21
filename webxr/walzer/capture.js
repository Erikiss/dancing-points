// Local WebXR capture. Raw right-handed metres, +Y up, -Z forward. No pose inference here.
const MAX_GAP = 100;      // ms of real time between consecutive valid samples
const MAX_DURATION = 30000;
const COUNTDOWN = 3000;
const MIN_VALID = 300;
const HOLD_MS = 1200;

// Keep navigation independent of tracking, even when only one hand is present.
// Quest Touch reports X (left) and A (right) at xr-standard button 4.
export class VRReturn {
  constructor(session, leave) {
    this.session = session;
    this.leave = leave;
    this.pressed = new Set();
    this.held = new Map();
    this.done = false;
    this.progress = 0;
    this.hand = false;
    const reset = () => {
      this.held.clear();
      this.pressed.clear();
      this.progress = 0;
    };
    session.addEventListener('selectstart', ({inputSource}) => {
      if (!this.done && this.visible() && !this.held.has(inputSource))
        this.held.set(inputSource, performance.now());
    });
    session.addEventListener('selectend', ({inputSource}) => this.held.delete(inputSource));
    session.addEventListener('inputsourceschange', ({removed}) => {
      for (const source of removed) {
        this.held.delete(source);
        this.pressed.delete(source);
      }
    });
    session.addEventListener('visibilitychange', reset);
    session.addEventListener('end', () => { this.done = true; reset(); }, {once:true});
  }

  visible() {
    return !this.session.visibilityState || this.session.visibilityState === 'visible';
  }

  update(now = performance.now()) {
    if (this.done || !this.visible()) return this.done;
    this.progress = 0;
    this.hand = false;
    let exit = false;
    for (const input of this.session.inputSources) {
      if (input.hand) this.hand = true;
      const pad = input.gamepad;
      const down = !input.hand && (!pad?.mapping || pad.mapping === 'xr-standard') && pad?.buttons?.[4]?.pressed;
      if (down && !this.pressed.has(input)) exit = true;
      if (down) this.pressed.add(input);
      else this.pressed.delete(input);
      if (this.held.has(input))
        this.progress = Math.max(this.progress, (now - this.held.get(input)) / HOLD_MS);
    }
    if (exit || this.progress >= 1) {
      this.done = true;
      this.held.clear();
      Promise.resolve(this.leave()).catch(() => { this.done = false; });
    }
    return this.done;
  }

  get key() {
    return Math.floor(this.progress * 30) + (this.hand ? 100 : 0);
  }

  draw(ctx, top = 0) {
    ctx.fillStyle = 'rgba(12,17,29,.92)';
    ctx.beginPath();
    ctx.roundRect(8, top+5, 1008, 102, 48);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '500 42px sans-serif';
    ctx.fillStyle = '#eef5ff';
    ctx.fillText(this.hand ? 'Zur App   ·   Fingerspitzen zusammenhalten' :
      'Zur App   ·   X / A drücken oder Trigger halten',512,top+55,935);
    if (this.progress > 0) {
      ctx.fillStyle = '#7ce0ed';
      ctx.fillRect(82,top+96,860*Math.min(this.progress,1),8);
    }
  }
}
export const reasons = {
  manual: 'Aufnahme beendet.',
  limit: '30 Sekunden erreicht.',
  reset: 'Koordinatensystem neu ausgerichtet. Aufnahme beendet.',
  tracking: 'Tracking unterbrochen. Nur der durchgängige Teil wurde gespeichert.',
  hidden: 'VR wurde unterbrochen. Aufnahme beendet.',
  ended: 'VR wurde geschlossen.',
  error: 'Fehler in der VR-Sitzung.'
};

export function poseArray(pose) {
  if (!pose?.transform || pose.emulatedPosition) return null;
  const { position: p, orientation: q } = pose.transform;
  if (!p || !q) return null;
  const values = [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
  if (!values.every(Number.isFinite) || Math.abs(Math.hypot(q.x,q.y,q.z,q.w) - 1) > 0.001) return null;
  return values.map(x => Math.round(x * 1e6) / 1e6);
}

export function sampleFrame(viewer, frame, space, sources) {
  const head = poseArray(viewer);
  if (!head) return null;
  let left = null, right = null;
  for (const source of sources) {
    if (source.hand || !source.gripSpace || source.targetRayMode !== 'tracked-pointer') continue;
    if (source.handedness === 'left') left = poseArray(frame.getPose(source.gripSpace, space));
    if (source.handedness === 'right') right = poseArray(frame.getPose(source.gripSpace, space));
  }
  return left && right ? { head, left, right } : null;
}

// t is seconds relative to the first complete frame. Never invent or pad missing poses.
// A reset or gap closes the segment to avoid interpolating through a discontinuity.
export class Take {
  state = 'idle';
  frames = [];
  last = null;
  validSince = null;
  latest = null;

  trigger() {
    if (this.state === 'recording') return this.finish('manual');
    if (this.state !== 'idle' || this.validSince === null || this.last - this.validSince < MIN_VALID) return;
    this.state = 'countdown';
    this.beginAt = this.last + COUNTDOWN;
  }

  update(ms, pose) {
    if (this.state === 'ended' || !Number.isFinite(ms) || (this.last !== null && ms <= this.last)) return;
    this.latest = ms;
    if (this.last !== null && ms - this.last > MAX_GAP) {
      if (this.state === 'recording') return this.finish('tracking');
      this.validSince = null;
      this.state = 'idle';
    }
    this.badHeight = !!pose && this.state !== 'recording' && !(pose.head[1] > .5 && pose.head[1] < 2.6);
    if (!pose || this.badHeight) {
      if (this.state !== 'recording') {
        this.state = 'idle';
        this.validSince = null;
      }
      return;
    }
    if (this.validSince === null) this.validSince = ms;
    this.last = ms;
    if (this.state === 'countdown' && ms >= this.beginAt) {
      this.state = 'recording';
      this.started = ms;
      this.createdAt = new Date().toISOString();
    }
    if (this.state === 'recording') {
      if (ms - this.started > MAX_DURATION) return this.finish('limit');
      this.frames.push({ t: (ms - this.started) / 1000, ...pose });
    }
  }

  finish(reason) {
    if (this.state !== 'ended') {
      this.state = 'ended';
      this.endReason = reason;
    }
  }

  export() {
    if (this.state !== 'ended' || this.frames.length < 2 || this.frames[this.frames.length-1].t < .5) return null;
    return {
      format: 'dancing-points-quest/1', space: 'local-floor', units: 'm',
      createdAt: this.createdAt, frames: this.frames, endReason: this.endReason
    };
  }

  message() {
    if (this.state === 'recording') {
      const elapsed = this.last - this.started;
      return '●   ' + clock(elapsed / 1000) + '     ·     Trigger beendet';
    }
    if (this.state === 'countdown') return String(Math.ceil((this.beginAt - this.latest) / 1000));
    if (this.badHeight) return 'Aufrecht stehen  ·  Bodenhöhe prüfen';
    if (this.validSince === null || this.last - this.validSince < MIN_VALID) return 'Beide Controller ins Blickfeld halten';
    return 'Aufrecht stehen  ·  Trigger startet';
  }
}

function clock(seconds) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map(x => String(x).padStart(2, '0')).join(':');
}

// A world-fixed metre grid and a small stereo status display. No tracking scores or avatars.
function makeRenderer(gl, layer) {
  const prog = gl.createProgram();
  function shader(type, source) {
    const obj = gl.createShader(type);
    gl.shaderSource(obj, source);
    gl.compileShader(obj);
    if (!gl.getShaderParameter(obj, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(obj));
    gl.attachShader(prog, obj);
    gl.deleteShader(obj);
  }
  shader(gl.VERTEX_SHADER, `
    attribute vec3 vertex;
    uniform mat4 projection, view, head;
    uniform bool hud;
    varying vec2 uv;
    varying float shade;
    void main() {
      uv = vec2(0.5+vertex.x*0.5, 0.5-vertex.y*0.5);
      vec4 world = hud ? head * vec4(vertex.x*0.86, vertex.y*0.20 + 0.57, -2., 1.) : vec4(vertex,1.);
      gl_Position = projection * view * world;
      shade = 1.0 - smoothstep(1.,8.,length(world.xz-head[3].xz));
    }`);
  shader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    uniform sampler2D label;
    uniform bool hud;
    varying vec2 uv;
    varying float shade;
    void main() {
      gl_FragColor = hud ? texture2D(label, uv) : vec4(.32,.43,.58,.68*shade);
    }`);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const u = name => gl.getUniformLocation(prog, name);
  const projection = u('projection'), view = u('view'), head = u('head'), hud = u('hud');
  const points = [];
  for (let i = -16; i <= 16; ++i) points.push(i,0,-16, i,0,16, -16,0,i, 16,0,i);
  const n = points.length / 3;
  points.push(-1,-1,0, 1,-1,0, -1,1,0, 1,1,0);
  const position = gl.getAttribLocation(prog, 'vertex');
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
  gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const label = document.createElement('canvas');
  label.width = 1024;
  label.height = 240;
  const ctx = label.getContext('2d');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let previous;
  let exitKey;
  return (pose, text, recording, navigation) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.colorMask(true,true,true,true);
    gl.clearColor(.055, .068, .093, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(position);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,texture);
    if (previous !== text || exitKey !== navigation.key) {
      previous = text;
      exitKey = navigation.key;
      ctx.clearRect(0,0,label.width,label.height);
      navigation.draw(ctx);
      ctx.font = text.length > 1 ? '500 46px sans-serif' : '600 90px sans-serif';
      ctx.fillStyle = recording ? '#ffb9ab' : '#f0f3f8';
      ctx.fillText(text,512,180,990);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,label);
    }
    gl.uniformMatrix4fv(head,false,pose.transform.matrix);
    for (const eye of pose.views) {
      const vp = layer.getViewport(eye);
      gl.viewport(vp.x,vp.y,vp.width,vp.height);
      gl.uniformMatrix4fv(projection,false,eye.projectionMatrix);
      gl.uniformMatrix4fv(view,false,eye.transform.inverse.matrix);
      {
        gl.uniform1i(hud,0);
        gl.drawArrays(gl.LINES,0,n);
      }
      gl.uniform1i(hud,1);
      gl.drawArrays(gl.TRIANGLE_STRIP,n,4);
    }
    gl.disable(gl.BLEND);
    gl.disableVertexAttribArray(position);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D,null);
    gl.useProgram(null);
  };
}

export async function record() {
  const session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'] });
  const take = new Take();
  const closed = new Promise(resolve => session.addEventListener('end', resolve, { once: true }));
  let gl, closing = false, returning = false;
  function stop(reason) {
    if (closing) return;
    closing = true;
    take.finish(reason);
    session.end().catch(() => {}); // The platform may already be ending this session.
  }
  try {
    const canvas = document.createElement('canvas');
    gl = canvas.getContext('webgl', { xrCompatible: true, antialias: false, depth: true });
    if (!gl) throw Error('WebGL fehlt.');
    canvas.addEventListener('webglcontextlost', () => stop('error'));
    await gl.makeXRCompatible();
    const layer = new XRWebGLLayer(session, gl, { framebufferScaleFactor: 0.8, depth: true });
    session.updateRenderState({ baseLayer: layer });
    const space = await session.requestReferenceSpace('local-floor');
    const render = makeRenderer(gl, layer);
    const navigation = new VRReturn(session, () => {
      if (take.state === 'recording') return stop('manual');
      returning = closing = true;
      return session.end().catch(error => {
        returning = closing = false;
        session.requestAnimationFrame(onFrame);
        throw error;
      });
    });
    space.addEventListener('reset', () => stop('reset'));
    session.addEventListener('visibilitychange', () => {
      if (session.visibilityState !== 'visible') stop('hidden');
    });
    session.addEventListener('selectstart', ({inputSource}) => {
      if (!inputSource.gripSpace || inputSource.hand || inputSource.targetRayMode !== 'tracked-pointer') return;
      take.trigger();
      if (take.state === 'ended') stop(take.endReason);
    });
    const onFrame = (ms, frame) => {
      if (closing) return;
      try {
        if (navigation.update()) return;
        const viewer = frame.getViewerPose(space);
        take.update(ms, sampleFrame(viewer, frame, space, session.inputSources));
        if (take.state === 'ended') return stop(take.endReason);
        if (viewer) render(viewer, take.message(), take.state === 'recording', navigation);
        session.requestAnimationFrame(onFrame);
      } catch (error) {
        console.error(error);
        stop('error');
      }
    };
    session.requestAnimationFrame(onFrame);
    await closed;
    take.finish(returning ? 'return' : 'ended');
    return take;
  } finally {
    if (take.state !== 'ended') stop('error');
    closing = true;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

