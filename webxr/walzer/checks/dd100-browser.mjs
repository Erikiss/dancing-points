// Private integration test. Start hive_quest.py with both packs, --login test@example.invalid,
// --pair-port 8794 and --device-host node.test.ts.net. Pass a test sensor JSON as argv[2].
import {chromium} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const file = process.argv[2] || process.env.DD100_SAMPLE;
assert.ok(file, 'Pass the path to a non-personal Quest test take.');
const sample = JSON.parse(await readFile(file, 'utf8'));
assert.equal(sample.format, 'dancing-points-quest/1');
const device = 'http://127.0.0.1:8794';
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH,
  headless: true, args: ['--enable-unsafe-swiftshader']});

try {
  const page = await browser.newPage();
  const tablet = await browser.newPage({extraHTTPHeaders: {'Tailscale-User-Login':'test@example.invalid'}});
  const errors = [], downloads = [];
  let starts = 0;
  for (const tab of [page, tablet]) tab.on('pageerror', e => errors.push(e.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (!url.protocol.startsWith('http')) return;
    if (url.origin !== device || url.search) errors.push('unexpected origin or query');
    if (request.method() === 'POST') {
      if (url.pathname === '/walzer/private/start') starts++;
      else if (url.pathname !== '/walzer/private/poll') errors.push('unexpected POST');
      if (request.postDataBuffer()?.length) errors.push('device uploaded data');
    } else if (request.method() !== 'GET') errors.push('unexpected method');
    if (url.pathname.endsWith('/bundle')) downloads.push(url.pathname);
  });

  async function approve(index) {
    const code = page.locator('#pairCode:not([hidden])');
    await code.waitFor();
    assert.equal(starts, index);
    assert.equal(downloads.length, index - 1);
    const digits = await code.textContent();
    assert.ok(/^\d{4} \d{4}$/.test(digits), 'Expected an eight-digit device code');
    assert.equal((await tablet.goto('http://127.0.0.1:8793/koppeln/')).status(), 200);
    await tablet.fill('input[name=code]', digits);
    await tablet.click('button');
    assert.match(await tablet.textContent('[role=status]'), /Freigegeben/);
    await code.waitFor({state:'hidden'});
  }

  async function playback(kind) {
    await page.waitForFunction(() => document.querySelector('#manage:enabled') &&
      (document.querySelector('#stage:not([hidden])') || document.querySelector('#notice[data-error]')),
      null, {timeout:240000});
    const status = await page.textContent('#notice');
    assert.equal(await page.locator('#notice[data-error]').count(), 0, status);
    assert.ok(await page.isVisible('#stage'), status);
    assert.ok(await page.isHidden('#pairCode'));
    const dd = kind.startsWith('dd');
    assert.equal(await page.getAttribute(dd ? '#ddMode' : '#vwMode', 'aria-pressed'), 'true');
    const info = await page.evaluate(async () => {
      const {get} = await import('./store.js');
      const {data, kind, mode} = await get('clip');
      const {analyseClip} = await import('./viewer-math.js');
      analyseClip(data);
      const roots = role => data[role].map(pose => pose[0]);
      const digest = async value => {
        const bytes = new TextEncoder().encode(JSON.stringify(value));
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-');
      };
      return {kind, mode, leader:roots('leader'), follower:roots('follower'),
        clipHash:await digest([data.leader, data.follower]), takeHash:await digest(await get('take') || null)};
    });
    assert.equal(info.kind, kind, status);
    if (dd) assert.equal(info.mode, 'dd100');
    assert.ok(info.leader.length > 1 && info.leader.length === info.follower.length);
    return info;
  }

  async function importTake(take) {
    await page.setInputFiles('#motionFile', {name:'fixture.json', mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify(take))});
    const result = await playback('ddOwn');
    assert.ok(await page.isVisible('#raw'));
    return result;
  }

  await page.goto(device + '/walzer/');
  await approve(1);
  await playback('example');
  await page.click('#ddMode');
  await approve(2);
  const reference = await playback('ddReference');
  await page.click('#ddVideo');
  const video = await playback('ddVideo');
  assert.equal(video.leader.length,405);
  assert.notEqual(video.clipHash, reference.clipHash);
  assert.ok(await page.isVisible('#videoInfo'));
  await page.click('#ddTest');
  const estimate = await playback('ddTest');
  assert.ok(reference.clipHash !== estimate.clipHash, 'Three-point synthesis must differ from the reference');
  await page.click('#ddReference');
  assert.ok((await playback('ddReference')).clipHash === reference.clipHash);
  console.log('Both approved transfers, DD100 reference and separate three-point synthesis passed.');

  const own = await importTake(sample);
  await page.waitForFunction(() => document.getElementById('local').textContent.startsWith('Offline'));
  await page.context().setOffline(true);
  await page.reload();
  const resumed = await playback('ddOwn');
  assert.ok(resumed.clipHash === own.clipHash && resumed.takeHash === own.takeHash);
  await page.click('#redo');
  assert.ok((await playback('ddOwn')).clipHash === own.clipHash, 'Offline reconstruction must be repeatable');

  // Shift only the input path after calibration. A canned animation would remain unchanged.
  const shifted = structuredClone(sample);
  const duration = shifted.frames.at(-1).t;
  for (const frame of shifted.frames) {
    const fraction = Math.max(0, (frame.t / duration - .33) / .67);
    const offset = .14 * (1 - Math.cos(Math.PI * fraction));
    for (const joint of ['head','left','right']) frame[joint][0] += offset;
  }
  const changed = await importTake(shifted);
  assert.ok(changed.takeHash !== own.takeHash);
  for (const role of ['leader','follower']) {
    assert.equal(changed[role].length, own[role].length);
    const delta = changed[role].map((p,i) => Math.hypot(...p.map((v,k) => v - own[role][i][k])));
    assert.ok(Math.max(...delta) > .01, role + ' root did not respond to changed input');
  }
  console.log('Offline restart and synthesis passed. Both root trajectories changed with the input.');

  await page.click('#vwMode');
  assert.ok((await playback('own')).takeHash === changed.takeHash);
  await page.click('#ddMode');
  assert.ok((await playback('ddOwn')).clipHash === changed.clipHash);
  const storage = await page.evaluate(async () => {
    const {get} = await import('./store.js');
    const vw = await get('pack'), dd = await get('dd100');
    const hashes = [vw?.serverHash, dd?.serverHash];
    for (const key of await caches.keys()) {
      const requests = await (await caches.open(key)).keys();
      if (requests.some(r => r.url.includes('/private/'))) return false;
    }
    return hashes.every(h => /^[0-9a-f]{64}$/.test(h)) && hashes[0] !== hashes[1] &&
      Object.keys(vw.models).length === 4 && Boolean(dd.id);
  });
  assert.ok(storage, 'Both packs must persist outside the app cache');
  assert.equal(starts, 2);
  assert.deepEqual(downloads, ['/walzer/private/bundle','/walzer/private/dd100/bundle']);
  assert.deepEqual(errors, []);
  console.log('Offline switch in both directions passed. No duplicate pairing or upload.');
} finally {
  await browser.close();
}
