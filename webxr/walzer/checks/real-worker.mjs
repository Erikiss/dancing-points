// Run with the private local model file and a local HTTP server on port 8765.
// Only the number of predictions and timing are logged. No poses leave this process.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ headless:true, args:['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error(e.message));
  page.on('console', m=> {if(m.type()==='error') console.error(m.text().slice(0,200))});
  await page.goto('http://127.0.0.1:8765/walzer/');
  await page.setContent('<input type=file>');
  await page.locator('input').setInputFiles(process.argv[2]);
  const result = await page.evaluate(async () => {
    const file = document.querySelector('input').files[0];
    const len = new DataView(await file.slice(8,12).arrayBuffer()).getUint32(0,true);
    const meta = JSON.parse(await file.slice(12,12+len).text());
    let start = 12+len;
    const models = {};
    for(const entry of meta.models){
      models[entry.name] = file.slice(start,start+entry.bytes);
      start += entry.bytes;
    }
    const before = performance.now();
    const worker = new Worker('/walzer/inference.js', {type:'module'});
    return new Promise((resolve,reject) => {
      const timer=setTimeout(()=>reject(Error('Inference timed out')),240000);
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>{
        if(data.type==='error') reject(Error(data.message));
        if(data.type!=='result')return;
        clearTimeout(timer);
        const summary = ['leader','follower'].map(k=>{
          const x=data.clip[k];
          return [x.length, x.every(p=>p.length===34&&p.flat().every(Number.isFinite)),
             x.some(p=>Math.abs(p[0][0]-x[0][0][0])>.05)];
        });
        resolve({summary,ms:Math.round(performance.now()-before)});
      };
      worker.postMessage({models, seed:meta.seed, take:meta.exampleTake});
    });
  });
  assert.deepEqual(result.summary,[[240,true,true],[240,true,true]]);
  console.log('Two moving bodies, 240 frames each, 34 joints each. Desktop Chromium time in ms',result.ms);
} finally { await browser.close(); }
