// The server already converted the predicted follower to WebXR local-floor metres.
// Both eyes use the same world pose. Only the view and projection change per eye.
const states = new WeakMap();
const MAX_JOINTS = 128;
const FLOATS_PER_BONE = 8 * 3 * 4; // eight triangle faces, xyz + flat shading
const VERTEX = `
  attribute vec4 vertex;
  uniform mat4 projection, view;
  varying mediump vec2 floorOffset;
  varying lowp float shade;
  void main() {
    vec4 eye = view * vec4(vertex.xyz, 1.);
    gl_Position = projection * eye;
    floorOffset = eye.xz;
    shade = vertex.w;
  }`;
const FRAGMENT = `
  precision mediump float;
  varying mediump vec2 floorOffset;
  varying lowp float shade;
  void main() {
    if (shade < 0.) {
      // Evaluate after interpolation. Both endpoints of each long grid line are far away.
      float fade = 1. - smoothstep(1.5, 8., length(floorOffset));
      gl_FragColor = vec4(vec3(.055,.068,.093) + vec3(.13,.16,.22) * fade * (-shade), 1.);
    } else {
      gl_FragColor = vec4(vec3(.42,.025,.055) + vec3(.58,.36,.25) * shade, 1.);
    }
  }`;

function programFor(gl) {
  const program = gl.createProgram();
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    }
    gl.bindAttribLocation(program, 0, 'vertex');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

function createState(gl) {
  const program = programFor(gl);
  const buffer = gl.createBuffer();
  const vertices = new Float32Array(MAX_JOINTS * FLOATS_PER_BONE);
  const floor = [];
  for (let i = -40; i <= 40; ++i) {
    const d = i * .5, shade = i % 2 ? -.43 : -.86;
    floor.push(d,0,-20,shade, d,0,20,shade, -20,0,d,shade, 20,0,d,shade);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, floor.length * 4 + vertices.byteLength, gl.DYNAMIC_DRAW);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(floor));
  const vao = gl.createVertexArray ? {
    bind: a => gl.bindVertexArray(a), id: gl.createVertexArray(), key: gl.VERTEX_ARRAY_BINDING
  } : null;
  let array = vao;
  if (!vao) {
    const ext = gl.getExtension('OES_vertex_array_object');
    if (ext) array = {
      bind: a => ext.bindVertexArrayOES(a), id: ext.createVertexArrayOES(), key: ext.VERTEX_ARRAY_BINDING_OES
    };
  }
  return {
    program, buffer, vertices, array, floorCount: floor.length / 4,
    projection: gl.getUniformLocation(program, 'projection'), view: gl.getUniformLocation(program, 'view'),
    ring: new Float32Array(12), axes: new Float32Array(MAX_JOINTS * 3), count: 0, lastPose: null
  };
}

// A pyramid on each side of the broad end of a bone. Leave tiny/duplicate joints out.
// The weights encode fixed world-space light from above and slightly to one side.
function bake(state, pose) {
  const { xyz, parents } = pose;
  if (!parents || !xyz || parents.length > MAX_JOINTS || parents.length < 2 ||
      xyz.length !== parents.length * 3) return 0;
  let offset = 0;
  const ring = state.ring, v = state.vertices;
  for (let i = 0; i < parents.length; ++i) {
    const p = parents[i];
    if (p === -1) continue;
    if (!Number.isInteger(p) || p < 0 || p >= parents.length) return 0;
    const a = 3 * p, b = 3 * i;
    const x = xyz[a], y = xyz[a + 1], z = xyz[a + 2];
    let dx = xyz[b] - x, dy = xyz[b + 1] - y, dz = xyz[b + 2] - z;
    const len = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(len) || len > 2.5) return 0;
    if (len < .002) continue;
    const cx = x + dx * .32, cy = y + dy * .32, cz = z + dz * .32;
    dx /= len; dy /= len; dz /= len;
    const radius = Math.max(.005, Math.min(.045, len * .105));
    // Transport each transverse axis between packets, avoiding visible flips when
    // e.g. a rotating arm crosses a world coordinate plane.
    const axes = state.axes;
    const dot = dx*axes[b] + dy*axes[b+1] + dz*axes[b+2];
    let ux = axes[b] - dx*dot, uy = axes[b+1] - dy*dot, uz = axes[b+2] - dz*dot;
    if (ux*ux + uy*uy + uz*uz < .001) {
      if (Math.abs(dy) < .9) { ux = dz; uy = 0; uz = -dx; }
      else { ux = 0; uy = -dz; uz = dy; }
    }
    const scale = 1 / Math.hypot(ux, uy, uz);
    axes[b] = ux *= scale; axes[b+1] = uy *= scale; axes[b+2] = uz *= scale;
    ux *= radius; uy *= radius; uz *= radius;
    const vx = dy*uz - dz*uy, vy = dz*ux - dx*uz, vz = dx*uy - dy*ux;
    ring[0]=cx+ux; ring[1]=cy+uy; ring[2]=cz+uz;
    ring[3]=cx+vx; ring[4]=cy+vy; ring[5]=cz+vz;
    ring[6]=cx-ux; ring[7]=cy-uy; ring[8]=cz-uz;
    ring[9]=cx-vx; ring[10]=cy-vy; ring[11]=cz-vz;
    for (let j = 0; j < 12; j += 3) {
      const k = (j + 3) % 12;
      const light = (-.43 * (ring[j]+ring[k]-2*cx) + .75 * (ring[j+1]+ring[k+1]-2*cy) +
                     .50 * (ring[j+2]+ring[k+2]-2*cz)) / (radius * Math.SQRT2);
      for (let end = 0; end < 2; ++end) {
        const joint = end ? b : a;
        const shade = Math.min(1, Math.max(.04, .41 + light * .51 + (end ? 0 : .12)));
        v[offset++]=xyz[joint]; v[offset++]=xyz[joint+1]; v[offset++]=xyz[joint+2]; v[offset++]=shade;
        v[offset++]=ring[j]; v[offset++]=ring[j+1]; v[offset++]=ring[j+2]; v[offset++]=shade;
        v[offset++]=ring[k]; v[offset++]=ring[k+1]; v[offset++]=ring[k+2]; v[offset++]=shade;
      }
    }
  }
  return offset;
}

// In WebGL 1 without OES_vertex_array_object the capture HUD owns attribute 0.
function bindLayout(gl, array) {
  if (array) {
    const old = gl.getParameter(array.key);
    array.bind(array.id);
    return () => array.bind(old);
  }
  const get = x => gl.getVertexAttrib(0, x);
  const buffer = get(gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING), enabled = get(gl.VERTEX_ATTRIB_ARRAY_ENABLED);
  const size = get(gl.VERTEX_ATTRIB_ARRAY_SIZE), type = get(gl.VERTEX_ATTRIB_ARRAY_TYPE);
  const normalized = get(gl.VERTEX_ATTRIB_ARRAY_NORMALIZED), stride = get(gl.VERTEX_ATTRIB_ARRAY_STRIDE);
  const offset = gl.getVertexAttribOffset(0, gl.VERTEX_ATTRIB_ARRAY_POINTER);
  return () => {
    if (buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(0, size, type, normalized, stride, offset);
    }
    if (!enabled) gl.disableVertexAttribArray(0);
  };
}

export function drawPartner(gl, frame, referenceSpace, viewerPose, pose) {
  const layer = frame.session.renderState.baseLayer;
  const viewer = viewerPose || frame.getViewerPose(referenceSpace);
  if (!layer || !viewer || gl.isContextLost()) return false;
  const target = gl.DRAW_FRAMEBUFFER ?? gl.FRAMEBUFFER;
  const framebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING ?? gl.FRAMEBUFFER_BINDING);
  const viewport = gl.getParameter(gl.VIEWPORT), program = gl.getParameter(gl.CURRENT_PROGRAM);
  const buffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING), mask = gl.getParameter(gl.DEPTH_WRITEMASK);
  const depth = gl.isEnabled(gl.DEPTH_TEST), cull = gl.isEnabled(gl.CULL_FACE);
  const scissor = gl.isEnabled(gl.SCISSOR_TEST), blend = gl.isEnabled(gl.BLEND);
  let restore;
  try {
    let state = states.get(gl);
    if (!state) {
      state = createState(gl);
      states.set(gl, state);
    }
    restore = bindLayout(gl, state.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
    // Each incoming network packet is immutable, typically shared by 2–3 XR frames.
    if (pose !== state.lastPose) {
      const size = pose ? bake(state, pose) : 0;
      if (size) gl.bufferSubData(gl.ARRAY_BUFFER, state.floorCount * 16, state.vertices.subarray(0, size));
      state.count = size / 4;
      state.lastPose = pose;
    }
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.useProgram(state.program);
    gl.bindFramebuffer(target, layer.framebuffer);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    for (const eye of viewer.views) {
      const vp = layer.getViewport(eye);
      if (!vp) continue;
      gl.viewport(vp.x, vp.y, vp.width, vp.height);
      gl.uniformMatrix4fv(state.projection, false, eye.projectionMatrix);
      gl.uniformMatrix4fv(state.view, false, eye.transform.inverse.matrix);
      gl.drawArrays(gl.LINES, 0, state.floorCount);
      if (state.count) gl.drawArrays(gl.TRIANGLES, state.floorCount, state.count);
    }
    return state.count > 0;
  } finally {
    if (restore) restore();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.useProgram(program);
    gl.bindFramebuffer(target, framebuffer);
    gl.viewport(...viewport);
    if (!depth) gl.disable(gl.DEPTH_TEST);
    gl.depthMask(mask);
    if (cull) gl.enable(gl.CULL_FACE);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    if (blend) gl.enable(gl.BLEND);
  }
}
