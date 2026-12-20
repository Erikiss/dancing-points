import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawPartner } from '../quest/partner.js';

// A recording GL double checks XR transforms and state transitions without needing a headset.
function fixture(version) {
  const calls = [], uploads = [];
  let buffers = 0, programs = 0;
  const saved = { framebuffer: 'app', viewport: [1,2,3,4], program: 'hud', buffer: 'hud vertices',
    depth: false, cull: true, scissor: true, blend: true, mask: false, vao: 'hud layout' };
  const state = { ...saved };
  const bind = a => { state.vao = a; };
  const gl = {
    DEPTH_TEST: 'depth', CULL_FACE: 'cull', SCISSOR_TEST: 'scissor', BLEND: 'blend',
    DEPTH_WRITEMASK: 'mask', FRAMEBUFFER_BINDING: 'framebuffer', VIEWPORT: 'viewport',
    CURRENT_PROGRAM: 'program', ARRAY_BUFFER_BINDING: 'buffer', TRIANGLES: 'bones', LINES: 'floor',
    isContextLost: () => false, isEnabled: key => state[key], getParameter: key => state[key],
    createProgram: () => ++programs, createShader: () => ({}), shaderSource() {}, compileShader() {},
    attachShader() {}, deleteShader() {}, getShaderParameter: () => true, bindAttribLocation() {},
    linkProgram() {}, getProgramParameter: () => true, getUniformLocation: (_, name) => name,
    createBuffer: () => ++buffers, bindBuffer: (_, id) => { state.buffer = id; },
    bufferData() {}, bufferSubData: (_, offset, values) => uploads.push([offset, values.slice()]),
    getExtension: () => version === 1 ? {
      VERTEX_ARRAY_BINDING_OES: 'vao', createVertexArrayOES: () => ({}), bindVertexArrayOES: bind
    } : null,
    getVertexAttrib: () => null, getVertexAttribOffset: () => 0,
    vertexAttribPointer() {}, enableVertexAttribArray() {}, disableVertexAttribArray() {},
    useProgram: id => { state.program = id; }, bindFramebuffer: (_, id) => { state.framebuffer = id; },
    enable: key => { state[key] = true; }, disable: key => { state[key] = false; },
    depthMask: value => { state.mask = value; }, viewport: (...rect) => { state.viewport = rect; },
    uniformMatrix4fv: (name, transpose, m) => { assert.equal(transpose, false); calls.push([name,m]); },
    drawArrays: (kind, first, count) => {
      assert.equal(state.framebuffer, 'XR');
      assert.ok(state.depth && state.mask && !state.cull && !state.scissor && !state.blend);
      calls.push([kind, state.viewport, count]);
    }
  };
  if (version === 2) Object.assign(gl, {
    VERTEX_ARRAY_BINDING: 'vao', createVertexArray: () => ({}), bindVertexArray: bind,
    DRAW_FRAMEBUFFER_BINDING: 'framebuffer', DRAW_FRAMEBUFFER: 1
  });
  const viewer = { views: [0,1].map(i => ({
    x:i*512, y:0, width:512, height:512, transform: { inverse: { matrix: 'V'+i } }, projectionMatrix:'P'+i
  })) };
  const frame = { session: { renderState: { baseLayer: { framebuffer: 'XR', getViewport: eye => eye } } } };
  function render(pose) {
    calls.length = 0;
    const ok = drawPartner(gl, frame, {}, viewer, pose);
    assert.deepEqual(state, saved);
    assert.equal(buffers, 1);
    assert.equal(programs, 1);
    return ok;
  }
  return { render, uploads, calls };
}

for (const version of [0,1,2]) {
  const path = ['WebGL 1 without VAO', 'WebGL 1 with OES VAO', 'WebGL 2'][version];
  test(path + ' – stereo transforms, fixed floor, reusable buffers and state restore', () => {
    const { render, uploads, calls } = fixture(version);
    const pose = { xyz:[0,1,-1, 0,1.3,-1, .2,1.3,-1, .2,1.3,-.6], parents:[-1,0,1,2] };
    assert.equal(render(pose), true);
    assert.deepEqual(calls, [
      ['projection','P0'], ['view','V0'], ['floor',[0,0,512,512],324], ['bones',[0,0,512,512],72],
      ['projection','P1'], ['view','V1'], ['floor',[512,0,512,512],324], ['bones',[512,0,512,512],72]
    ]);
    assert.ok(uploads[1][1].every(Number.isFinite));
    assert.deepEqual(Array.from(uploads[1][1].slice(0,3)), [0,1,-1]);
    assert.equal(render(pose), true);
    assert.equal(uploads.length, 2);
    assert.equal(render(null), false);
    assert.equal(calls.filter(([kind]) => kind === 'floor').length, 2);
    assert.equal(calls.filter(([kind]) => kind === 'bones').length, 0);
  });
}

test('bad packets, collapsed joints and implausible lengths cannot leave a stale dancer', () => {
  const { render, calls } = fixture(2);
  const good = { xyz:[0,1,-1, 0,1.2,-1], parents:[-1,0] };
  assert.equal(render(good), true);
  for (const pose of [{}, { ...good, parents:[-1,42] }, { ...good, xyz:[0,0,0, 0,0,0] },
                      { ...good, xyz:[0,0,0, 0,0,9] }, { ...good, xyz:[0,1,-1, NaN,1,-1] }]) {
    assert.equal(render(pose), false);
    assert.equal(calls.filter(([kind]) => kind === 'bones').length, 0);
  }
});
