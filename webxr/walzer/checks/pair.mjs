// Run with --pair-port 8794. Simulate Serve identity on the tablet only.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const tablet='http://127.0.0.1:8793/koppeln/';
const headset='http://127.0.0.1:8794/walzer/';
const browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
const errors=[];
try {
  const page=await browser.newPage();
  const control=await browser.newPage({viewport:{width:390,height:844},
    extraHTTPHeaders:{'Tailscale-User-Login':'test@example.invalid'}});
  for(const tab of [page,control]) tab.on('pageerror',e=>errors.push(e.message));
  let bundles=0,starts=0;
  page.on('request',req=>{
    if(req.url().endsWith('/private/bundle')) bundles++;
    if(req.url().endsWith('/private/start')) starts++;
    if(req.url().startsWith('http')&&!req.url().startsWith(new URL(headset).origin+'/')) errors.push('external');
  });
  await page.goto(headset);
  await page.waitForSelector('#pairCode:not([hidden])');
  const code=await page.locator('#pairCode').textContent();
  assert.match(code,/^\d{4} \d{4}$/);
  assert.equal(bundles,0);
  assert.equal((await control.goto(tablet)).status(),200);
  const launch = new URL(await control.locator('.questLaunch').getAttribute('href'));
  assert.equal(launch.origin,'https://www.oculus.com');
  assert.equal(launch.searchParams.get('url'),'https://node.test.ts.net:10000/walzer/');
  assert.ok(await control.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await control.fill('input[name=code]',code);
  await control.click('button');
  assert.match(await control.locator('[role=status]').textContent(),/Freigegeben/);
  console.log('Private tablet approved the device code.');
  await page.waitForSelector('#manage:enabled',{timeout:240000});
  const message=await page.locator('#notice').textContent();
  console.log(message);
  assert.equal(bundles,1);
  assert.ok(await page.locator('#stage').isVisible(),message);
  assert.equal(await page.locator('#title').textContent(),'Beispielpaar');
  await page.waitForFunction(()=>document.querySelector('#local').textContent.startsWith('Offline'));
  for(const offline of [false,true]){
    await page.context().setOffline(offline);
    await page.reload();await page.waitForSelector('#stage:not([hidden])');
    assert.equal(starts,1);assert.equal(bundles,1);
    assert.ok(await page.locator('#pairCode').isHidden());
  }
  assert.deepEqual(errors,[]);
  console.log('No new code or download on online and offline restarts.');
} finally { await browser.close(); }
