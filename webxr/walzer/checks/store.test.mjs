import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseBundle, put, get, remove, clear } from '../store.js';

const names = ['mapping_leader','tracking_leader','mapping_follower','tracking_follower'];
const payload = names.map((_, i) => Buffer.from([i,0,254,19,128,...Array(i).fill(1)]));
const sensor = [0,1.65,0,0,0,0,1];

function start(x) {
  return {rm:[1,0,x,0], pose:{
    positions:Array(34).fill([0,1.6,0]),
    velocities:Array(34).fill([0,0,0]),
    contacts:[0,1,1,0],
    rotations:Array(34).fill([[1,0,0],[0,1,0],[0,0,1]])
  }};
}

function bundle(change = () => {}) {
  const meta = {
    format:'DPWALTZ1',
    models:names.map((name,i) => ({name,bytes:payload[i].length,
      sha256:createHash('sha256').update(payload[i]).digest('hex')})),
    seed:{leader:start(0),follower:start(.5)},
    exampleTake:{
      format:'dancing-points-quest/1',space:'local-floor',units:'m',
      frames:Array.from({length:16}, (_,i) => ({t:i/30,head:sensor,left:sensor,right:sensor}))
    }
  };
  change(meta);
  const bytes = Buffer.from(JSON.stringify(meta));
  const header = Buffer.alloc(12);
  header.write('DPWALTZ1');
  header.writeUInt32LE(bytes.length,8);
  return new File([header,bytes,...payload],'Wiener_Walzer.dpw');
}

test('reads distinct model bytes, reports integrity progress and validates the recording', async () => {
  const calls = [];
  const { models, seed, exampleTake } = await parseBundle(bundle(), (...args) => calls.push(args));
  assert.deepEqual(calls, [[1,4],[2,4],[3,4],[4,4]]);
  assert.deepEqual(seed.leader, start(0));
  assert.deepEqual(seed.follower, start(.5));
  assert.equal(exampleTake.frames.length,16);
  assert.deepEqual(Object.keys(models), names);
  for (const [i,name] of names.entries()) {
    assert.equal(models[name].type,'application/octet-stream');
    assert.deepEqual(Buffer.from(await models[name].arrayBuffer()),payload[i]);
  }
});

test('accepts a private package made with --no-example', async () => {
  const data = await parseBundle(bundle(m => { delete m.exampleTake; }));
  assert.equal(data.exampleTake, undefined);
});

test('rejects invalid header, impossible lengths, truncated and appended bytes', async () => {
  const file = bundle();
  for (const blob of [
    new Blob(), file.slice(0,12), file.slice(0,-1),
    new Blob(['X',file.slice(1)]), new Blob([file, 'x']),
    new Blob([file.slice(0,8),new Uint8Array([0,0,0,128]),file.slice(12)]),
    new Blob([file.slice(0,12),'!',file.slice(13)])
  ]) await assert.rejects(parseBundle(blob));
});

test('refuses mismatched roles, malformed seeds or disjoint tracking before reading weights', async () => {
  let calls = 0;
  for (const change of [
    m => { m.models.reverse(); },
    m => { m.models[0].bytes = -5; },
    m => { m.models[3].name = m.models[1].name; },
    m => { m.models[2].sha256 = 'bogus'; },
    m => { m.models.pop(); },
    m => { m.seed.follower.pose.contacts.pop(); },
    m => { m.seed.leader.pose.positions.pop(); },
    m => { m.seed.follower.rm = [0,0,0,0]; },
    m => { m.exampleTake.frames[9].t = 0; },
    m => { m.exampleTake.frames[6].right = []; },
    m => { m.exampleTake.space = 'local'; }
  ]) await assert.rejects(parseBundle(bundle(change), () => calls++));
  assert.equal(calls,0);
});

test('rejects a damaged last model even if all declared lengths still match', async () => {
  const file = bundle();
  const bad = new Blob([file.slice(0,-1),'!']);
  let done = 0;
  await assert.rejects(parseBundle(bad, n => { done = n; }),/Prüfsumme/);
  assert.equal(done,3);
});

test('a late IndexedDB abort rejects the put and the previous bundle survives', async t => {
  // Mock only the IDB request/commit event order. Browser CI covers real Blob storage.
  const data = new Map();
  let abort = false, closed = 0;
  const old = Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  t.after(() => {
    if (old) Object.defineProperty(globalThis,'indexedDB',old);
    else delete globalThis.indexedDB;
  });
  const db = {
    close() { closed++; },
    transaction(name,mode) {
      assert.equal(name,'items');
      const staged = new Map(data);
      const tx = { objectStore() { return {
        get(key) { assert.equal(mode,'readonly'); return {result:staged.get(key)}; },
        put(value,key) { staged.set(key,value); return {result:key}; },
        delete(key) { staged.delete(key); return {}; },
        clear() { staged.clear(); return {}; }
      }; } };
      queueMicrotask(() => {
        if (abort) {
          tx.error = new DOMException('Quota','QuotaExceededError');
          tx.onabort();
        } else {
          data.clear();
          staged.forEach((v,k) => data.set(k,v));
          tx.oncomplete();
        }
      });
      return tx;
    }
  };
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open() {
    const req = {result:db};
    queueMicrotask(() => req.onsuccess());
    return req;
  }}});
  await put('pack',1);
  abort = true;
  await assert.rejects(put('pack',2), {name:'QuotaExceededError'});
  abort = false;
  assert.equal(await get('pack'), 1);
  await put('recording',3);
  await remove('recording');
  assert.equal(await get('recording'), undefined);
  assert.equal(await get('pack'), 1);
  await clear();
  assert.equal(await get('pack'), undefined);
  assert.equal(closed,9);
});
