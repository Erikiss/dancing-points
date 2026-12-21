// Run against a local test instance with a test identity. No connection to a real tailnet.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import {once} from 'node:events';

let downloads=0, checks=0, corrupt=false;
const unexpected=[];
// Simulate Serve at the HTTP layer so the service worker also sees the same identity.
const proxy=createServer((req,res)=>{
  if(req.method!=='GET') unexpected.push(req.method);
  const headers={...req.headers,'tailscale-user-login':'test@example.invalid'};
  const upstream=request({hostname:'127.0.0.1',port:8793,path:req.url,headers},r=>{
    if(req.url.endsWith('/private/manifest')){
      checks++;
      if(corrupt){
        const body=JSON.stringify({format:'DPWALTZ1',bytes:15,sha256:'f'.repeat(64)});
        res.writeHead(200,{'Content-Length':Buffer.byteLength(body)}); res.end(body);
        r.resume(); return;
      }
    }
    if(req.url.endsWith('/private/bundle')){
      downloads++;
      if(corrupt){
        res.writeHead(200,{'Content-Length':15}); res.end('x'.repeat(15)); r.resume(); return;
      }
      assert.equal(r.headers['cache-control'],'no-store');
    }
    res.writeHead(r.statusCode,r.headers); r.pipe(res);
  });
  upstream.on('error',()=>{res.writeHead(503);res.end();});
  upstream.end();
});
proxy.listen(0,'127.0.0.1');
await once(proxy,'listening');
const root='http://127.0.0.1:'+proxy.address().port+'/';
const browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
try {
  const page=await browser.newPage();
  const status=()=>page.locator('#notice').textContent();
  const settled=async()=>{
    await page.waitForSelector('#manage:enabled',{timeout:240000});
    console.log(await status());
  };
  page.on('pageerror',e=>unexpected.push(e.message));
  page.on('request',req=>{
    if(req.url().startsWith('http') && (!req.url().startsWith(root)||req.method()!=='GET')) unexpected.push(req.url());
  });
  await page.goto(root);
  await settled();
  await page.waitForFunction(()=>document.querySelector('#local').textContent.startsWith('Offline'));
  const inspect=()=>page.evaluate(async()=>{
    const {get}=await import('./store.js');
    const p=await get('pack'),clip=await get('clip');
    const leaked=[];
    for(const key of await caches.keys()){
      for(const r of await (await caches.open(key)).keys()) if(r.url.includes('/private/')) leaked.push(r.url);
    }
    return [p?.serverHash, Object.keys(p?.models||{}).length,
      clip?.data.leader.length,clip?.data.follower.length,leaked];
  });
  const result=await inspect();
  assert.match(result[0],/^[0-9a-f]{64}$/);
  assert.deepEqual(result.slice(1),[4,240,240,[]]);
  assert.equal(downloads,1);
  await page.reload(); await settled();
  assert.equal(checks,2); assert.equal(downloads,1);
  assert.deepEqual(await inspect(),result);
  corrupt=true;
  await page.reload(); await settled();
  assert.equal(downloads,2);
  assert.match(await status(),/vorhandene Modell/);
  assert.deepEqual(await inspect(),result);
  await page.context().setOffline(true); await page.reload(); await settled();
  assert.ok(await page.locator('#stage').isVisible());
  assert.deepEqual(await inspect(),result);
  await page.click('#manage');
  page.once('dialog',d=>d.accept()); await page.click('#erase');
  await page.waitForSelector('#pick:enabled');
  await page.context().setOffline(false); await page.reload(); await settled();
  assert.equal(checks,3); assert.equal(downloads,2);
  assert.ok(await page.locator('#retry').isVisible());
  assert.deepEqual(await inspect(),[undefined,0,undefined,undefined,[]]);
  assert.deepEqual(unexpected,[]);
  console.log('Private import, version check, corrupt update, offline, erase and no uploads passed.');
} finally {
  await browser.close(); proxy.close(); proxy.closeAllConnections();
}
