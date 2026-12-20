import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../quest/live.js', import.meta.url), 'utf8');
const code = source.replace("import { drawPartner } from './partner.js';", 'const drawPartner = (...args) => globalThis.rendered = args[4];');
const {LiveLink} = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
globalThis.location = new URL('http://localhost:8765/');
globalThis.WebSocket = class {
  bufferedAmount = 0;
  sent = [];
  constructor(url) { this.url = url; }
  send(packet) { this.sent.push(JSON.parse(packet)); }
  close() { this.closed = true; }
  inject(data) { this.onmessage({data:JSON.stringify(data)}); }
};

test('USB-only host and no outgoing data before Unity is ready', () => {
  const link = new LiveLink();
  assert.equal(link.ws.url, 'ws://localhost:8765/live');
  link.push({t:0});
  assert.equal(link.ws.sent.length, 0);
  link.ws.inject({ready:true});
  link.push({t:.02});
  assert.deepEqual(link.ws.sent, [{t:0}, {t:.02}]);
  link.close();
  assert.ok(link.ws.closed);
});

test('stale or absent predictions draw only floor, recording continues', () => {
  const link = new LiveLink();
  link.ws.inject({ready:true});
  link.push({t:0});
  link.draw();
  assert.equal(globalThis.rendered, null);
  const partner = {t:0, xyz:[0,1,0], parents:[-1]};
  link.ws.inject(partner);
  link.draw();
  assert.deepEqual(globalThis.rendered, partner);
  link.push({t:.35});
  link.draw();
  assert.equal(globalThis.rendered, null);
  assert.equal(link.connected,false);
  link.ws.inject({...partner,t:.32});
  link.draw();
  assert.equal(link.connected,true);
  link.receivedAt -= 300;
  link.draw();
  assert.equal(globalThis.rendered, null);
  link.ws.onclose({reason:'Offline'});
  assert.equal(link.status,'Offline');
  link.push({t:.36});
  assert.equal(link.ws.sent.length,2);
});

test('backpressure stops the stream and bounds memory', () => {
  const link = new LiveLink();
  for(let i=0;i<100;i++) link.push({t:i/72});
  assert.equal(link.closed,true);
  assert.equal(link.pending.length,0);
  assert.equal(link.ws.sent.length,0);
});
