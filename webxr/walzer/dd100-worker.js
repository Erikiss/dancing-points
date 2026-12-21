// Run the private DD100 network locally. The reference bodies are never an input.
import {inferDD100,takeSensors} from './dd100.js';

self.onmessage=async({data:{pack,take}})=>{
  self.onmessage=null;
  try {
    const runtime=await import('../vendor/ort/ort.wasm.min.mjs');
    const ort=runtime.InferenceSession ? runtime : runtime.default;
    const vendor=new URL('../vendor/ort/',import.meta.url);
    ort.env.wasm.wasmPaths={
      mjs:new URL('ort-wasm-simd-threaded.mjs',vendor).href,
      wasm:new URL('ort-wasm-simd-threaded.wasm',vendor).href
    };
    ort.env.wasm.numThreads=1;
    ort.env.wasm.proxy=false;
    const sensors=take===null ? pack.sensors : takeSensors(take);
    const clip=await inferDD100(ort,pack.model,sensors,pack.bones);
    self.postMessage({type:'result',clip});
  }catch(e){
    self.postMessage({type:'error',message:String(e?.message||e).slice(0,300)});
  }finally{self.close();}
};
