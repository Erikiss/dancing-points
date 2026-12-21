// Run with the static webxr directory on localhost. No headset, pack or recording required.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:' + Number(process.env.WALZER_PORT || 8765);
const role = x => Array.from({length: 90}, (_, t) =>
  Array.from({length: 34}, (_, i) => [x + .08 * Math.sin(i + t/10), .05*i, .1 * Math.cos(i)]));
const clip = {fps: 30, parents: Array.from({length: 34}, (_, i) => i-1),
  joints: Array(34).fill('joint'), leader: role(-.23), follower: role(.23)};

function installXR() {
  const transform = (x, y) => ({
    position: {x, y, z: 0}, orientation: {x: 0, y: 0, z: 0, w: 1},
    matrix: new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,0,1]),
    inverse: {matrix: new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, -x,-y,0,1])}
  });
  const projectionMatrix = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1.000534,-1, 0,0,-.0800213,0]);
  const views = ['left','right'].map((eye,i) =>
    ({eye, projectionMatrix, transform: transform(i ? .032 : -.032, 1.6)}));
  const viewer = {views, transform: transform(0, 1.6)};
  window.sessions = [];
  class Session extends EventTarget {
    visibilityState = 'visible';
    environmentBlendMode = 'opaque';
    renderState = {};
    ends = 0;
    eyes = [0, 0];
    inputSources = [{handedness: 'left', targetRayMode: 'tracked-pointer', gripSpace: {},
      gamepad: {mapping: 'xr-standard', axes: [0,0,0,0],
        buttons: Array.from({length: 6}, () => ({pressed: false, value: 0}))}}];
    frame = {session: this, getViewerPose: () => viewer,
      getPose: () => ({transform: transform(-.23, 1.1)})};
    async requestReferenceSpace(type) {
      if (type !== 'local-floor') throw Error(type);
      return new EventTarget();
    }
    updateRenderState(state) { Object.assign(this.renderState, state); }
    requestAnimationFrame(fn) {
      return requestAnimationFrame(ms => { if (!this.ends) fn(ms, this.frame); });
    }
    cancelAnimationFrame(id) { cancelAnimationFrame(id); }
    press(index, pressed) {
      const inputSource = this.inputSources[0];
      Object.assign(inputSource.gamepad.buttons[index], {pressed, value: Number(pressed)});
      if (index !== 0) return;
      const emit = type => this.dispatchEvent(Object.assign(new Event(type), {inputSource, frame:this.frame}));
      if (pressed) emit('selectstart');
      else { emit('select'); emit('selectend'); }
    }
    async end() {
      this.ends++;
      this.dispatchEvent(new Event('end'));
    }
  }
  for (const gl of [WebGLRenderingContext, WebGL2RenderingContext]) gl.prototype.makeXRCompatible = async () => {};
  window.XRWebGLLayer = class {
    constructor(session) { this.session = session; }
    framebuffer = null;
    framebufferWidth = 640;
    framebufferHeight = 320;
    getViewport(view) {
      const i = view.eye === 'left' ? 0 : 1;
      this.session.eyes[i]++;
      return {x: i*320, y: 0, width: 320, height: 320};
    }
  };
  Object.defineProperty(navigator, 'xr', {value: {
    isSessionSupported: async mode => mode === 'immersive-vr',
    requestSession: async (mode, options) => {
      if (mode !== 'immersive-vr' || !options.requiredFeatures.includes('local-floor')) throw Error(mode);
      const session = new Session();
      window.sessions.push(session);
      return session;
    }
  }});
}

const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
  headless: true, args: ['--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage({serviceWorkers: 'block'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(installXR);
  page.setDefaultTimeout(10000);
  await page.goto(origin + '/walzer/');
  await page.waitForSelector('#pick:enabled');
  await page.setInputFiles('#motionFile', {name:'fixture.json', mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(clip))});
  await page.waitForSelector('#enter:visible');
  assert.equal(await page.textContent('#play'), 'Pause');

  async function enter(button) {
    const n = await page.evaluate(() => window.sessions.length);
    await page.click(button);
    await page.waitForFunction(i => window.sessions[i]?.eyes.every(count => count >= 4), n);
  }
  async function returnToApp(index) {
    // Keep the trigger or X down until the app itself ends the session.
    await page.evaluate(i => window.sessions.at(-1).press(i, true), index);
    await page.waitForFunction(() => window.sessions.at(-1).ends > 0);
    await page.waitForSelector('#enter:visible');
    assert.equal(await page.evaluate(() => window.sessions.at(-1).ends), 1);
    assert.equal(await page.locator('#notice[data-error]').count(), 0);
  }

  await enter('#enter');
  await page.evaluate(() => {
    const s = window.sessions.at(-1);
    s.press(0, true);
    s.press(0, false);
  });
  await page.waitForFunction(() => window.sessions.at(-1).eyes[0] >= 7);
  assert.equal(await page.evaluate(() => window.sessions.at(-1).ends), 0);
  await returnToApp(0);
  assert.equal(await page.textContent('#play'), 'Start');
  const paused = await page.inputValue('#position');
  await enter('#enter');
  await returnToApp(4);
  assert.equal(await page.inputValue('#position'), paused);

  for (const button of [0, 4]) {
    await enter('#new');
    await returnToApp(button);
    assert.equal(await page.inputValue('#position'), paused);
    assert.ok(await page.isHidden('#raw'));
  }
  const stored = await page.evaluate(async () => {
    const {get} = await import('./store.js');
    return [await get('clip'), await get('take')];
  });
  assert.deepEqual(stored, [{data:clip, kind:'file'}, undefined]);
  assert.deepEqual(errors, []);
  console.log('Left controller only: pause, hold, X, re-entry and cancelling capture preserved the clip.');
} finally {
  await browser.close();
}
