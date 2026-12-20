// Local WebXR capture. Raw right-handed metres, +Y up, -Z forward. No pose inference here.
const MAX_GAP = 100;      // ms of real time between consecutive valid samples
const MAX_DURATION = 180000;
const COUNTDOWN = 3000;
const MIN_VALID = 300;
const reasons = {
  manual: 'Aufnahme beendet.',
  limit: 'Drei Minuten erreicht.',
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
      vec4 world = hud ? head * vec4(vertex.x*0.86, vertex.y*0.10 + 0.47, -2., 1.) : vec4(vertex,1.);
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
  label.height = 120;
  const ctx = label.getContext('2d');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let previous;
  return (pose, text, recording, live, frame, space) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.colorMask(true,true,true,true);
    gl.clearColor(.055, .068, .093, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (live) live.draw(gl, frame, space, pose);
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
    if (recording && live?.status && !live.connected) text = '●  ' + live.status;
    if (previous !== text) {
      previous = text;
      ctx.clearRect(0,0,label.width,label.height);
      ctx.font = text.length > 1 ? '500 46px sans-serif' : '600 90px sans-serif';
      ctx.fillStyle = recording ? '#ffb9ab' : '#f0f3f8';
      ctx.fillText(text,512,60,990);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,label);
    }
    gl.uniformMatrix4fv(head,false,pose.transform.matrix);
    for (const eye of pose.views) {
      const vp = layer.getViewport(eye);
      gl.viewport(vp.x,vp.y,vp.width,vp.height);
      gl.uniformMatrix4fv(projection,false,eye.projectionMatrix);
      gl.uniformMatrix4fv(view,false,eye.transform.inverse.matrix);
      if (!live || live.disabled) {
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

export async function record(sendLive = false) {
  const session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'] });
  const take = new Take();
  const closed = new Promise(resolve => session.addEventListener('end', resolve, { once: true }));
  let gl, live, closing = false;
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
    if (sendLive) {
      const { LiveLink } = await import('./live.js');
      live = new LiveLink();
    }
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
        const viewer = frame.getViewerPose(space);
        const previousCount = take.frames.length;
        take.update(ms, sampleFrame(viewer, frame, space, session.inputSources));
        if (live && take.frames.length > previousCount) live.push(take.frames[previousCount]);
        if (take.state === 'ended') return stop(take.endReason);
        if (viewer) render(viewer, take.message(), take.state === 'recording', live, frame, space);
        session.requestAnimationFrame(onFrame);
      } catch (error) {
        console.error(error);
        stop('error');
      }
    };
    session.requestAnimationFrame(onFrame);
    await closed;
    take.finish('ended');
    return take;
  } finally {
    if (take.state !== 'ended') stop('error');
    closing = true;
    live?.close();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function openTakes() {
  return new Promise((resolve,reject) => {
    const req = indexedDB.open('dancing-points-quest', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('takes', { keyPath: 'createdAt' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(new Error('Kein Zugriff auf Aufnahmen.'));
  });
}

function transact(db, mode, action) {
  return new Promise((resolve,reject) => {
    const tx = db.transaction('takes',mode);
    const req = action(tx.objectStore('takes'));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

function initPage() {
  const button = document.querySelector('#start');
  const status = document.querySelector('#status');
  const list = document.querySelector('#list');
  const empty = document.querySelector('#empty');
  const live = document.querySelector('#live');
  const liveAllowed = location.protocol === 'http:' && ['localhost','127.0.0.1'].includes(location.hostname) && location.port === '8765';
  document.querySelector('#live-option').hidden = !liveAllowed;
  live.checked = false;
  function notify(message, warning = false) {
    status.textContent = message;
    status.toggleAttribute('data-warn', warning);
  }
  function add(row, tag, text, cls = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    row.appendChild(node);
    return node;
  }
  const database = openTakes().catch(() => null);
  const items = new Map();
  function show(entry, saved = true) {
    const { createdAt, file, seconds, count, reason } = entry;
    if (items.has(createdAt)) return;
    items.set(createdAt, entry);
    const row = document.createElement('div');
    row.className = 'take';
    list.prepend(row);
    empty.hidden = true;
    const desc = add(row, 'div', '');
    add(desc,'div', new Date(createdAt).toLocaleString('de-DE'));
    add(desc,'div', clock(seconds) + ' min · ' + count.toLocaleString('de-DE') + ' Frames', 'info');
    if (!saved) add(desc,'div','Nur bis zum Schließen verfügbar. Jetzt exportieren.', 'info warning');
    if (!['manual','limit'].includes(reason)) add(desc,'div', reasons[reason] || 'Aufnahme unterbrochen.', 'info warning');
    const actions = add(row,'div','', 'actions');
    add(actions,'button','JSON speichern').onclick = () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    };
    if (navigator.canShare?.({files:[file]})) {
      add(actions,'button','Teilen').onclick = async () => {
        try { await navigator.share({files:[file]}); }
        catch (e) { if (e.name !== 'AbortError') notify('Teilen fehlgeschlagen. Bitte die JSON-Datei speichern.',true); }
      };
    }
    add(actions,'button','Löschen','remove').onclick = async () => {
      if (!confirm('Diese Aufnahme aus dem Browser löschen?')) return;
      try {
        if (saved) await transact(await database,'readwrite',store => store.delete(createdAt));
        items.delete(createdAt);
        row.remove();
        empty.hidden = items.size > 0;
      } catch { notify('Löschen fehlgeschlagen.',true); }
    };
  }
  database.then(async db => {
    if (!db) return;
    try {
      const entries = await transact(db,'readonly',store => store.getAll());
      entries.forEach(entry => show(entry));
    } catch { empty.textContent = 'Gespeicherte Aufnahmen lassen sich gerade nicht öffnen.'; }
  });
  async function save(take) {
    const data = take.export();
    if (!data) {
      notify('Für die Wiedergabe werden mindestens 0,5 Sekunden mit gültigem Tracking benötigt.',true);
      return;
    }
    const filename = 'DancingPoints-' + data.createdAt.replace(/[:.]/g,'-') + '.json';
    const file = new File([JSON.stringify(data)],filename,{type:'application/json'});
    const entry = { createdAt:data.createdAt, reason:data.endReason,
      file, seconds:data.frames[data.frames.length-1].t, count:data.frames.length };
    let saved = false;
    try {
      await transact(await database,'readwrite',store => store.add(entry));
      saved = true;
    } catch { /* Export is still available in memory if IndexedDB is unavailable. */ }
    show(entry, saved);
    notify(saved ? reasons[data.endReason] : 'Lokales Speichern fehlgeschlagen. Jetzt JSON exportieren.',
      !saved || !['manual','limit'].includes(data.endReason));
  }
  button.onclick = async () => {
    button.disabled = true;
    live.disabled = true;
    notify('Brille aufsetzen und beide Controller bereithalten.');
    try { await save(await record(liveAllowed && live.checked)); }
    catch (e) {
      console.error(e);
      notify('VR konnte nicht gestartet werden. Prüfe WebXR-Zugriff, Spielgrenze und Bodenhöhe.', true);
    } finally { button.disabled = live.disabled = false; }
  };
  if (!window.isSecureContext) {
    notify('Für VR diese Seite über HTTPS oder über localhost auf der Quest öffnen.',true);
    return;
  }
  async function detect() {
    try {
      if (await navigator.xr?.isSessionSupported('immersive-vr')) {
        button.disabled = false;
        notify('');
        return;
      }
    } catch { /* Unsupported browser or WebXR permission denied. */ }
    notify('Öffne diese Seite im Browser der Quest 2, um VR zu starten.');
  }
  detect();
}
if (typeof document !== 'undefined') initPage();
