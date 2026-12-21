// A separate scope and cache for the headset. No weights or recordings in CacheStorage.
const cacheName='quest-walzer-05';
const files=['./','./index.html','./style.css','./app.js','./auto.js','./capture.js','./viewer.js','./viewer-math.js',
  './dd100.js','./dd100-worker.js','./engine.js','./inference.js','./store.js','./manifest.webmanifest','./icon.svg','./icon-192.png','./icon-512.png','./cover.svg',
  './ort-license.txt','../vendor/three.LICENSE','../src/net/pipeline.js','../vendor/three.module.js',
  '../vendor/ort/ort.wasm.min.mjs','../vendor/ort/ort-wasm-simd-threaded.mjs','../vendor/ort/ort-wasm-simd-threaded.wasm'];
const urls=new Set(files.map(path=>new URL(path,self.location).href));
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  await cache.addAll([...urls].map(href=>new Request(href,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for (const key of await caches.keys()) if (key.startsWith('quest-walzer-') && key!==cacheName) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET')return;
  const url=new URL(event.request.url);
  url.search='';
  if (!urls.has(url.href))return;
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName);
    return await cache.match(url.href) || fetch(event.request);
  })());
});
