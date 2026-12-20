// Run against a localhost copy (or the final https URL), with an optional personal DPW file.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const base = process.env.WALZER_URL || 'http://127.0.0.1:8765/walzer/';
const real = process.argv[2];
const browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
const errors=[];
try {
  const page=await browser.newPage({viewport:{width:1180,height:760}});
  page.on('pageerror',e=>{errors.push(e.message); console.error(e.message.slice(0,320));});
  page.on('console',m=>{ if(m.type()==='error') {errors.push(m.text()); console.error(m.text().slice(0,260));} });
  page.on('request',req=>{
    if(req.url().startsWith('http') && (!req.url().startsWith(new URL(base).origin+'/') || req.method()!=='GET')) errors.push('Unexpected request');
  });
  const result=await page.goto(base);
  assert.equal(result.status(),200);
  await page.waitForSelector('#pick:enabled');
  assert.equal(await page.title(),'Wiener Walzer · Dancing Points');
  await page.waitForFunction(()=>document.querySelector('#local').textContent.startsWith('Offline'));
  await mkdir('check-images',{recursive:true});
  await page.screenshot({path:'check-images/start.png'});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'check-images/phone.png',fullPage:true});
  await page.setViewportSize({width:1180,height:760});
  await page.click('#guide');
  assert.ok(await page.locator('#instructions').isVisible());
  await page.keyboard.press('Escape');
  await page.setInputFiles('#packFile',{name:'fehler.dpw',buffer:Buffer.from('bad'),mimeType:'application/octet-stream'});
  await page.waitForSelector('#notice[data-error]');
  assert.ok(await page.locator('#pick').isEnabled());
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('#pick:enabled');
  console.log('Offline app start, file rejection and responsive layout passed.');
  if(real){
    await page.setInputFiles('#packFile',real);
    await page.waitForSelector('#stage:not([hidden]), #notice[data-error]',{timeout:300000});
    const message=await page.locator('#notice').textContent();
    assert.ok(await page.locator('#stage').isVisible(),message);
    const checked=await page.evaluate(async()=>{
      const store=await import('./store.js');
      const saved=await store.get('clip');
      const pack=await store.get('pack');
      return [saved?.kind,Object.keys(pack.models).length,...['leader','follower'].map(k=>{
        const frames=saved.data[k];
        return [frames.length,frames.every(p=>p.length===34&&p.flat().every(Number.isFinite)),frames.some(p=>Math.abs(p[0][0]-frames[0][0][0])>.05)];
      })];
    });
    assert.deepEqual(checked,['example',4,[240,true,true],[240,true,true]]);
    console.log('4 validated model entries in IndexedDB. 240 nonstatic poses per role while offline.');
  } else {
    // A real headset can save a take before a model is available. Exercise the
    // equivalent import and persistence path without WebXR privileges.
    const reading=[0,1.7,0,0,0,0,1];
    const raw={format:'dancing-points-quest/1',space:'local-floor',units:'m',
      frames:Array.from({length:31},(_,i)=>({t:i/30,head:reading,left:reading,right:reading}))};
    await page.setInputFiles('#motionFile',{name:'take.json',buffer:Buffer.from(JSON.stringify(raw)),mimeType:'application/json'});
    await page.waitForSelector('#raw:not([hidden])');
    assert.ok(await page.locator('#needsPack').isVisible());
    await page.reload();
    await page.waitForSelector('#raw:not([hidden])');
    assert.ok(await page.locator('#redo').isHidden());
    // Programmatic stick geometry to test playback controls, not presented in the application.
    const bones=34;
    const pose=(x,step)=>Array.from({length:bones},(_,i)=>[x+.12*Math.sin(i+step),.08+i*.05,.18*Math.cos(i*.5+step)]);
    const clip={fps:30,parents:Array.from({length:bones},(_,i)=>i-1),joints:Array(bones).fill('j'),
      leader:Array.from({length:60},(_,i)=>pose(-.22,i/30)),follower:Array.from({length:60},(_,i)=>pose(.22,i/30))};
    await page.setInputFiles('#motionFile',{name:'sample.json',buffer:Buffer.from(JSON.stringify(clip)),mimeType:'application/json'});
    await page.waitForSelector('#stage:not([hidden])');
  }
  await page.click('#play');
  await page.click('#forward');
  await page.click('#turn');
  await page.click('[data-rate="0.5"]');
  assert.equal(await page.locator('[data-rate="0.5"]').getAttribute('aria-pressed'),'true');
  await page.waitForFunction(()=>document.querySelector('#canvas').width>500);
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(()=>!!document.querySelector('#canvas').getContext('webgl2')));
  await page.reload();
  await page.waitForSelector('#stage:not([hidden])');
  await page.click('#manage');
  page.once('dialog',d=>d.accept());
  await page.click('#erase');
  await page.waitForSelector('#pick:enabled');
  await page.reload();
  await page.waitForSelector('#welcome:not([hidden])');
  assert.deepEqual(errors,[]);
  console.log('WebGL 2, pause, frame step, angle, slow motion, saved replay and deletion passed.');
} finally { await browser.close(); }
