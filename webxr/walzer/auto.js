// Only enabled by server HTML. No URLs or secrets from links.
import {parseBundle} from './store.js';
import {parseDD100} from './dd100.js';

const source = typeof document !== 'undefined' && document.querySelector('meta[name="walzer-source"]')?.content;
export const pairing = source === 'pair';
export const managed = pairing || source === 'tailnet';
const invalid = () => new Error('Das private Walzerpaket ist unvollständig oder hat sich geändert.');

async function read(path, headers, signal, max, timeout, report) {
  const request = new AbortController();
  const cancel = () => request.abort();
  let timer;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(cancel,timeout);
  };
  if (signal.aborted) throw new Error('Abgebrochen');
  signal.addEventListener('abort',cancel,{once:true});
  reset();
  try {
    const response = await fetch('./private/'+path,{
      headers, signal:request.signal, cache:'no-store', credentials:'omit',
      redirect:'error', mode:'same-origin', referrerPolicy:'no-referrer'
    });
    if (response.status !== 200 || !response.body) {
      if (response.status === 404 && path==='dd100/manifest')
        throw new Error('Das DD100-Paket liegt noch nicht auf diesem Server.');
      throw new Error(response.status === 403 ? 'Dieses Tailscale-Konto hat keinen Zugriff.' :
        'Der private Walzerdienst ist nicht erreichbar.');
    }
    const size = Number(response.headers.get('Content-Length'));
    if (!Number.isSafeInteger(size) || size <= 0 || size > max || (report && size !== max)) throw invalid();
    const reader = response.body.getReader();
    const bytes = new Uint8Array(size);
    let at = 0;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      reset();
      if (value.length > size-at) throw invalid();
      bytes.set(value,at);
      at += value.length;
      report?.(at/size);
    }
    if (at !== size) throw invalid();
    return bytes;
  } finally {
    cancel();
    clearTimeout(timer);
    signal.removeEventListener('abort',cancel);
  }
}

async function pairDevice(signal, onCode) {
  // The tablet approves the display code. The session credential never
  // leaves this tab except as a header on same-origin requests.
  const call = async (path,headers={})=>{
    const r=await fetch('./private/'+path,{method:'POST',headers,signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),
      redirect:'error',cache:'no-store',mode:'same-origin',credentials:'omit',referrerPolicy:'no-referrer'});
    if(!r.ok) throw new Error('Koppeln nicht möglich.');
    return r.json();
  };
  const {token,code}=await call('start');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!/^\d{8}$/.test(code)) throw invalid();
  const headers={'X-Walzer-Session':token};
  onCode(code.slice(0,4)+' '+code.slice(4));
  try {
    for(let i=0;i<150;i++){
      await new Promise(resolve=>setTimeout(resolve,2000));
      if(signal.aborted) throw new Error('Abgebrochen');
      const {state}=await call('poll',headers);
      if(state==='ready') return headers;
      if(state!=='waiting') break;
    }
    throw new Error('Der Code ist abgelaufen.');
  } finally { onCode(''); }
}

export async function fetchPack(previous, signal, report=()=>{}, onCode=()=>{}, dd=false) {
  // Both downloads use the same one-use approval, but never share cache entries.
  const prefix=dd ? 'dd100/' : '';
  const label=dd ? 'DD100-Paket' : 'Walzerpaket';
  const limit=(dd ? 64 : 512)*1024*1024;
  const headers=pairing ? await pairDevice(signal,onCode) : {};
  const raw = await read(prefix+'manifest',headers,signal,2048,previous ? 3000 : 10000);
  const {format,bytes,sha256} = JSON.parse(new TextDecoder().decode(raw));
  if (format !== (dd ? 'DPDD1001' : 'DPWALTZ1') || !Number.isSafeInteger(bytes) || bytes < 12 ||
      bytes > limit || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw invalid();
  if (previous === sha256) return null;
  report(label+' wird geladen',0);
  let body = await read(prefix+'bundle',{...headers,'X-Walzer-SHA256':sha256},signal,bytes,30000,
    x=>report(label+' wird geladen',x));
  report(label+' wird geprüft',0);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',body));
  if (Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('') !== sha256) throw invalid();
  const blob = new Blob([body]);
  body = null;
  const pack = dd ? await parseDD100(blob) : await parseBundle(blob,(i,n)=>report('Modelle werden geprüft',i/n));
  return {...pack, serverHash:sha256};
}
