import {managed, pairing, fetchPack} from './auto.js';
import {parseBundle,get,put,clear,remove} from './store.js';
import {resample} from './engine.js';
import {record,reasons} from './capture.js';
import {Viewer} from './viewer.js';
import {analyseClip} from './viewer-math.js';

const $ = id => document.getElementById(id);
let pack, take, viewer, clip, work, busy=true, supported=false, running=false, angle=0;
let storageNote='', latest='', lastKind='', xrActive=false;
let syncOff=false;
const prompt = $('dialog');
function notify(text='', error=false) {
  $('notice').textContent=[text,storageNote].filter(Boolean).join(' ');
  $('notice').toggleAttribute('data-error',error || !!storageNote);
}
function ui() {
  $('welcome').hidden=!!pack || !!clip || busy;
  $('workspace').hidden=(!pack && !clip) || busy;
  $('stage').hidden=$('controls').hidden=!clip;
  $('actions').hidden=busy || (!clip && !take);
  $('raw').hidden=!take;
  $('redo').hidden=!pack || !take;
  $('save').hidden=!clip;
  $('example').hidden=!pack?.exampleTake;
  $('comparePaper').hidden=!clip || lastKind!=='example';
  $('new').hidden=!supported;
  $('captureOnly').hidden=!supported;
  $('captureOnly').disabled=busy;
  $('addPack').hidden=!!pack;
  $('needsPack').hidden=!!pack || !take || busy;
  $('new').disabled=!supported;
  $('enter').hidden=!supported || !clip;
  $('helpVR').textContent=supported ?
    'Zurück zur App mit X links, A rechts oder durch Halten des Triggers. Kurz drücken pausiert, die Grifftaste wechselt das Tempo und der Stick dreht das Paar.' :
    'Ziehe das Bild zum Drehen. Für VR und eigene Aufnahmen öffne diese Seite im Quest Browser.';
  $('pick').disabled=$('manage').disabled=busy;
  $('sync').hidden=!managed;
  if(managed) $('tip').textContent=pairing ?
    'Wähle „Vom Server laden“ für einen neuen Code. Auf deinem Tablet kannst du die Übertragung freigeben.':
    'Wähle „Vom Server laden“, sobald dein privater Walzerdienst erreichbar ist.';
  $('retry').hidden=busy || !managed || !!pack;
  $('task').hidden=!busy;
  $('fileStatus').textContent=[pack?'Paket geladen':'Kein Modellpaket',take?'Aufnahme vorhanden':'Keine Aufnahme',
    clip?'Wiedergabe vorhanden':'Keine Wiedergabe'].join(' · ');
  $('title').textContent=clip?(lastKind==='example'?'Beispielpaar':lastKind==='own'?'Deine Aufnahme':'3D-Wiedergabe'):'Bereit zur Aufnahme';
  $('source').textContent=lastKind==='example'?'Wiener Walzer  /  VWaltz 04  ·  Datensatz der Autoren':'Wiener Walzer';
}
function start(label, cancelable=false) {
  busy=true;
  viewer?.play(false);
  $('operation').textContent=label;
  $('pct').textContent='';
  $('progress').removeAttribute('value');
  $('progressText').textContent=cancelable?'Die Brille berechnet beide Körper nacheinander. Bitte lass das Fenster geöffnet.':'Bitte lass dieses Fenster geöffnet.';
  $('stop').hidden=!cancelable;
  notify();
  ui();
}
function progress(value) {
  $('progress').value=value;
  $('pct').textContent=Math.round(100*value)+' %';
}
function finish(text,err=false) {
  busy=false;
  ui();
  notify(text,err);
  viewer?.resize();
}
async function remember(key,value) {
  try { await put(key,value); }
  catch {
    storageNote='Lokaler Speicher nicht verfügbar oder voll. Neue Daten sind nur bis zum Schließen verfügbar.';
  }
}
function controls(s) {
  running=s.playing;
  xrActive=s.vr;
  angle=s.angle;
  if (s.vr) return;
  $('play').textContent=running?'Pause':'Start';
  $('position').max=s.duration;
  $('position').value=s.time;
  $('time').textContent=[s.time,s.duration].map(x=>x.toFixed(1).replace('.',',')).join(' / ')+' s';
  for(const button of document.querySelectorAll('[data-rate]')) {
    button.setAttribute('aria-pressed', Number(button.dataset.rate)===s.rate ? 'true':'false');
  }
}
function display(data,kind) {
  analyseClip(data);
  if (!viewer) viewer=new Viewer($('canvas'),controls);
  viewer.load(data);
  clip=data;
  lastKind=kind;
}
async function playClip(data,kind) {
  display(data,kind);
  await remember('clip',{data,kind});
  finish(kind==='example'?'Mit den vier Walzermodellen aus drei Messpunkten der Beispielaufnahme berechnet.':
    kind==='own'?(latest || 'Berechnung abgeschlossen. Die Fußbewegungen sind geschätzt.'):'Die 3D-Wiedergabe ist geöffnet.');
}
async function compute(input,kind) {
  if(!pack || !input || work) return;
  start('Modelle werden geladen',true);
  let worker;
  try {
    worker=new Worker(new URL('./inference.js',import.meta.url),{type:'module'});
    const job=work={worker};
    const output=await new Promise((resolve,reject)=>{
      job.cancel=()=>reject(new Error('Berechnung abgebrochen.'));
      worker.onerror=e=>reject(new Error(e.message || 'Die Berechnung konnte nicht starten. Bitte prüfe den verfügbaren Speicher.'));
      worker.onmessageerror=()=>reject(new Error('Ungültige Antwort beim Berechnen.'));
      worker.onmessage=({data})=>{
        if(data.type==='error') reject(new Error(data.message));
        if(data.type==='result') resolve(data.clip);
        if(data.type==='progress'){
          const follower=data.role==='follower';
          const fraction=data.done/data.total;
          $('operation').textContent=(follower?'Follower':'Leader')+(fraction<.5?' · Bewegung vorhersagen':' · Körper berechnen');
          progress(((follower?1:0)+fraction)/2);
        }
      };
      worker.postMessage({models:pack.models,seed:pack.seed,take:input});
    });
    $('stop').hidden=true;
    await playClip(output,kind);
  } catch(e) {finish(e.message,true);}
  finally {worker?.terminate(); work=null;}
}
function example() {
  if(pack?.exampleTake) return compute({...pack.exampleTake,calibrationFrame:14},'example');
}
// The private server opts in. A paired Quest only requests when needed. A manually selected model wins.
// Use a single IndexedDB write after all hashes pass. Never clear a take on update.
async function syncPack() {
  const resume=running;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  start('Privates Walzerpaket prüfen',true);
  $('progressText').textContent='Das Modell wird auf der Brille gespeichert. Deine Bewegungen bleiben hier.';
  work={cancel};
  let next;
  try {
    next=await fetchPack(pack?.serverHash,controller.signal,(label,ratio)=>{
      $('operation').textContent=label;
      progress(ratio);
    },code=>{
      $('pairCode').textContent=code;
      $('pairCode').hidden=!code;
      $('operation').textContent=code?'Quest koppeln':'Walzerpaket prüfen';
      $('progressText').textContent=code?
        'Gib diesen Code innerhalb von fünf Minuten auf deinem Tablet auf der privaten Seite „Quest koppeln“ ein.':
        'Das Modell wird auf der Brille gespeichert. Deine Bewegungen bleiben hier.';
    });
    if(controller.signal.aborted) throw new Error();
    $('stop').hidden=true;
    if(next){
      $('operation').textContent='Walzerpaket speichern';
      try { await put('pack',next); }
      catch {
        if(pack) throw new Error('Zu wenig Speicher für das neue Modell.');
        storageNote='Das Modell steht nur bis zum Schließen zur Verfügung. Prüfe den freien Speicher.';
      }
      pack=next;
      navigator.storage?.persist?.().catch(()=>{});
    }
  } catch(e) {
    const reason=controller.signal.aborted?'Laden abgebrochen.':
      e.message?.startsWith('Dieses Tailscale') || e.message?.startsWith('Zu wenig') || e.message?.startsWith('Der Code') ?
        e.message : pairing ? 'Kopplung oder Laden fehlgeschlagen. Prüfe die Verbindung und wähle „Vom Server laden“.' : 'Privates Paket nicht geladen. Prüfe Tailscale und die Verbindung zum Server.';
    finish(reason+(pack?' Das vorhandene Modell bleibt verfügbar.':''),!pack);
    return;
  } finally {
    work=null;
    if(resume) viewer?.play(true);
  }
  if(!next) {
    if(!clip && !take && pack?.exampleTake) return example();
    return finish('Privates Walzerpaket ist aktuell.');
  }
  if(!clip && take) return compute(take,'own');
  if((!clip || lastKind==='example') && pack.exampleTake) return example();
  finish('Privates Walzerpaket geladen. Deine gespeicherte Wiedergabe bleibt erhalten.');
}
async function requestSync() {
  if(busy || xrActive || !managed) return;
  prompt.close();
  syncOff=false;
  void remove('syncOff').catch(()=>{});
  return syncPack();
}
$('sync').onclick=$('retry').onclick=requestSync;

async function importPack(file) {
  start('Walzerpaket prüfen');
  try {
    const next=await parseBundle(file,(i,n)=>progress(i/n));
    $('operation').textContent='Speichere das Paket auf diesem Gerät';
    storageNote='';
    await remember('pack',next);
    pack=next;
    navigator.storage?.persist?.().catch(()=>{});
    if (take) await compute(take,'own');
    else if (pack.exampleTake) await example();
    else finish('Modelle geladen. Du kannst jetzt eine Aufnahme öffnen oder in VR starten.');
  } catch(e){finish(e.message,true);}
}
async function openMotion(file) {
  start('Bewegung öffnen');
  try {
    if(file.size>36*1024**2)throw new Error('Diese Aufnahme ist größer als 36 MB.');
    const data=JSON.parse(await file.text());
    if(data.format==='dancing-points-quest/1'){
      resample(data,pack?.seed.leader);
      take=data;
      latest='';
      await remember('take',take);
      await processTake();
    } else await playClip(data,'file');
  } catch(e){finish(e instanceof SyntaxError?'Bitte wähle eine JSON-Aufnahme oder eine gespeicherte 3D-Wiedergabe.':e.message,true);}
}
async function processTake() {
  if(pack) return compute(take,'own');
  const duration=take.frames.at(-1).t.toFixed(1).replace('.',',');
  finish([latest,duration+' Sekunden erfasst. Du kannst die Sensorspuren jetzt sichern.'].filter(Boolean).join(' '));
}
async function capture() {
  if(busy || xrActive || !supported) return;
  start('VR wird geöffnet');
  try {
    const session=await record();
    const raw=session.export();
    if(!raw && session.endReason==='return') return finish('Zurück in der App. Keine neue Aufnahme gespeichert.');
    if(!raw) throw new Error('Aufnahme zu kurz. Beide Controller sichtbar halten und nach dem Countdown mindestens eine Sekunde aufzeichnen.');
    resample(raw,pack?.seed.leader);
    take=raw;
    latest=['manual','limit'].includes(raw.endReason)?'':(reasons[raw.endReason]||'Aufnahme unterbrochen.');
    await remember('take',take);
    await processTake();
  } catch(e){finish('Aufnahme beendet. '+e.message,true);}
}
function download(data,name){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  a.download=name+'.json';
  document.body.append(a);
  a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
function popup(section) {
  for(const name of ['instructions','files','about']) $(name).hidden=name!==section;
  prompt.showModal();
}
function choose(input,callback,buttons) {
  buttons.forEach(name=>$(name).onclick=()=>{prompt.close(); $(input).click();});
  $(input).onchange=()=>{
    const file=$(input).files[0];
    $(input).value='';
    if(file && !busy) callback(file);
  };
}
choose('packFile',importPack,['pick','replace','addPack']);
choose('motionFile',openMotion,['openClip','read']);
$('manage').onclick=()=>popup('files');
$('guide').onclick=()=>popup('instructions');
$('privacy').onclick=()=>popup('about');
$('erase').onclick=async()=>{
  if (!confirm('Modelle, Aufnahme und Wiedergabe aus diesem Browser löschen? Lokale Downloads bleiben erhalten.'))return;
  prompt.close();
  start('Daten löschen');
  try {
    await clear(managed);
    syncOff=managed;
    viewer?.dispose();
    pack=clip=take=viewer=undefined;
    storageNote=latest=lastKind='';
    finish('Lokale Walzerdaten gelöscht.');
  }catch(e){finish('Löschen fehlgeschlagen. '+e.message,true);}
};
$('new').onclick=$('captureOnly').onclick=capture;
$('example').onclick=example;
$('stop').onclick=()=>work?.cancel?.();
$('redo').onclick=()=>compute(take,'own');
$('raw').onclick=()=>download(take,'DancingPoints-'+(take.createdAt || new Date().toISOString()).replace(/[:.]/g,'-'));
$('save').onclick=()=>download(clip,'Wiener-Walzer-3D');
$('play').onclick=()=>viewer.play(!running);
$('back').onclick=()=>{viewer.play(false);viewer.seek(Number($('position').value)-1/30);};
$('forward').onclick=()=>{viewer.play(false);viewer.seek(Number($('position').value)+1/30);};
$('turn').onclick=()=>viewer.angle(angle+90);
$('position').oninput=e=>{const t=Number(e.target.value);viewer.play(false);viewer.seek(t);};
for(const button of document.querySelectorAll('[data-rate]')) button.onclick=()=>viewer.rate(Number(button.dataset.rate));
$('enter').onclick=async()=>{
  try {await viewer.enterVR();}
  catch(e){notify('VR konnte nicht starten. '+e.message,true);}
};
async function init() {
  if(!window.isSecureContext)return finish('Zum Starten bitte die HTTPS-Adresse im Quest Browser öffnen.',true);
  navigator.xr?.isSessionSupported('immersive-vr').then(ok=>{supported=ok;ui();}).catch(()=>{});
  if('serviceWorker' in navigator){
    navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'}).then(async r=>{
      const active=r.active || r.installing || r.waiting;
      const status=()=>{
        if(active?.state==='activated')$('local').textContent='Offline verfügbar · Daten auf diesem Gerät';
      };
      active?.addEventListener('statechange',status);
      status();
    }).catch(()=>{});
  }
  let saved;
  try { [pack,take,saved,syncOff]=await Promise.all(['pack','take','clip','syncOff'].map(get)); }
  catch { storageNote='Kein lokaler Speicher. Sichere Aufnahmen, bevor du die Seite schließt.'; }
  try {
    if(saved?.data) display(saved.data,saved.kind);
    if(managed && !syncOff && (!pack || (pack.serverHash && !pairing)) && (!pack || navigator.onLine!==false)) {
      return syncPack();
    }
    finish('');
  } catch(e) {
    await remove('clip').catch(()=>{});
    finish('Letzte Wiedergabe nicht verfügbar. '+e.message,true);
  }
}
init();
