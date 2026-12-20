// One job per dedicated module worker. The caller can stop it with terminate().
import { reconstruct } from './engine.js';

self.onmessage = async ({data}) => {
  self.onmessage = null;
  try {
    const module = await import('../vendor/ort/ort.wasm.min.mjs');
    const ort = module.InferenceSession ? module : module.default;
    const vendor = new URL('../vendor/ort/', import.meta.url);
    ort.env.wasm.wasmPaths = {
      mjs: new URL('ort-wasm-simd-threaded.mjs',vendor).href,
      wasm: new URL('ort-wasm-simd-threaded.wasm',vendor).href
    };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    ort.env.wasm.proxy = false;
    const clip = await reconstruct(data, ort, status => self.postMessage(status));
    self.postMessage({type:'result',clip});
  } catch (e) {
    const message = String(e?.message || e).slice(0,350);
    self.postMessage({type:'error',message});
  } finally {
    self.close();
  }
};
