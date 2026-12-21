import {managed, pairing, fetchPack} from './auto.js';
import {parseBundle,get,put,clear,remove} from './store.js';
import {parseDD100,takeSensors,encodeDD100} from './dd100.js';
import {resample} from './engine.js';
import {record,reasons} from './capture.js';
import {Viewer} from './viewer.js';
import {analyseClip} from './viewer-math.js';

const $ = id => document.getElementById(id);
let pack, take, viewer, clip, work, busy=true, supported=false, running=false, angle=0;
let dd100, ddMode=false;
let storageNote='', latest='', lastKind='', xrActive=false;
let syncOff=false;
const prompt = $('dialog');
function notify(text='', error=false) {
  $('notice').textContent=[text,storageNote].filter(Boolean).join(' ');
  $('notice').toggleAttribute('data-error',error || !!storageNote);
}
function ui() {
  const ready=!!(pack || dd100 || clip);
  $('welcome').hidden=ready || busy;
  $('workspace').hidden=!ready || busy;
  $('stage').hidden=$('controls').hidden=!clip;
  $('actions').hidden=busy || (!clip && !take);
  $('raw').hidden=!take;
  $('redo').hidden=!(ddMode ? dd100 : pack) || !take;
  $('save').hidden=!clip;
  $('example').hidden=ddMode || !pack?.exampleTake;
  $('modes').hidden=!dd100 && !(managed && pack);
  $('vwMode').setAttribute('aria-pressed',String(!ddMode));
  $('ddMode').setAttribute('aria-pressed',String(ddMode));
  $('ddReference').hidden=$('ddTest').hidden=!ddMode;
  $('ddVideo').hidden=!ddMode || !dd100?.videoReference;
  $('ddVideo').setAttribute('aria-pressed',String(lastKind==='ddVideo'));
  $('videoInfo').hidden=lastKind!=='ddVideo';
  $('ddReference').setAttribute('aria-pressed',String(lastKind==='ddReference'));
  $('ddTest').setAttribute('aria-pressed',String(lastKind==='ddTest'));
  $('modeInfo').textContent=ddMode ? 'Eigenes DD100-Modell · experimentell' :
    dd100 ? 'Beide Modelle sind auf diesem Gerät verfügbar.' :
    pairing ? 'DD100 einmalig mit einem neuen Code laden.' : 'DD100 mit einem Klick vom Server laden.';
  $('comparePaper').hidden=!clip || (!ddMode && lastKind!=='example');
  $('ddHint').hidden=!ddMode;
  $('new').hidden=!supported;
  $('captureOnly').hidden=!supported;
  $('captureOnly').disabled=busy;
  $('addPack').hidden=!!pack || !!dd100;
  $('needsPack').hidden=!!pack || !!dd100 || !take || busy;
  $('new').disabled=!supported;
  $('enter').hidden=!supported || !clip;
  $('helpVR').textContent=supported ?
    'Zurück zur App mit X links, A rechts oder durch Halten des Triggers. Kurz drücken pausiert, die Grifftaste wechselt das Tempo und der Stick dreht das Paar.' :
    'Ziehe das Bild zum Drehen. Für VR und eigene Aufnahmen öffne diese Seite im Quest Browser.';
  $('pick').disabled=$('manage').disabled=busy;
  $('sync').hidden=$('ddSync').hidden=!managed;
  if(managed) $('tip').textContent=pairing ?
    'Wähle „Vom Server laden“ für einen neuen Code. Auf deinem Tablet kannst du die Übertragung freigeben.':
    'Wähle „Vom Server laden“, sobald dein privater Walzerdienst erreichbar ist.';
  $('retry').hidden=busy || !managed || !!pack || !!dd100;
  $('task').hidden=!busy;
  $('fileStatus').textContent=[pack?'Wiener Walzer geladen':'Wiener Walzer fehlt',dd100?'DD100 geladen':'DD100 fehlt',take?'Aufnahme vorhanden':'Keine Aufnahme',
    clip?'Wiedergabe vorhanden':'Keine Wiedergabe'].join(' · ');
  const titles={example:'Beispielpaar',own:'Deine Aufnahme',ddOwn:'Deine Aufnahme',
    ddReference:'DD100-Referenz',ddTest:'3-Punkt-Test',ddVideo:'Video-Vergleich',file:'3D-Wiedergabe'};
  $('title').textContent=clip ? titles[lastKind] || titles.file : 'Bereit zur Aufnahme';
  $('source').textContent=lastKind==='file' ? 'Geöffnete Datei' :
    lastKind==='ddVideo' ? 'DD100-Aufnahme  /  '+(dd100?.videoId || 'Waltz_002_008') :
    ddMode ? (lastKind==='ddOwn' ? 'DD100-Walzer  /  Eigene Führung' : 'DD100-Walzer  /  '+dd100.id) :
    lastKind==='example'?'Wiener Walzer  /  VWaltz 04  ·  Datensatz der Autoren':'Wiener Walzer';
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
async function playClip(data,kind,model=null) {
  // Keep the selected model and the displayed clip consistent on errors or cancellation.
  if(model && model!==dd100) {
    analyseClip(data);
    try { await put('dd100',model); }
    catch {
      if(dd100) throw new Error('Zu wenig Speicher für das neue DD100-Paket.');
      storageNote='DD100 steht nur bis zum Schließen zur Verfügung. Prüfe den freien Speicher.';
    }
    dd100=model;
    navigator.storage?.persist?.().catch(()=>{});
  }
  display(data,kind);
  ddMode=!!model;
  await remember('clip',ddMode ? {data,kind,mode:'dd100'} : {data,kind});
  const messages={
    example:'Mit den vier Walzermodellen aus drei Messpunkten der Beispielaufnahme berechnet.',
    ddReference:'Aufgezeichnete Paarbewegung aus DD100. Vergleiche sie mit dem 3-Punkt-Test.',
    ddVideo:'Der 3-Punkt-Test verwendet die separate Testreferenz '+(model?.id || '')+'.',
    ddTest:'Beide Körper wurden aus Kopf und Handgelenken der führenden Person der Referenz geschätzt.',
    file:'Die 3D-Wiedergabe ist geöffnet.'
  };
  finish(messages[kind] || [latest,'Fußbewegungen und Partnerbewegung sind geschätzt.'].filter(Boolean).join(' '));
}
async function compute(input,kind,model=null) {
  if(work || (!model && (!pack || !input))) return;
  start(model ? 'DD100-Walzer berechnen' : 'Modelle werden geladen',true);
  if(model) $('progressText').textContent='Die Brille schätzt beide Körper aus drei Messpunkten. Bitte lass das Fenster geöffnet.';
  let worker;
  try {
    const url=new URL(model ? './dd100-worker.js' : './inference.js',import.meta.url);
    worker=new Worker(url,{type:'module'});
    const job=work={worker};
    const output=await new Promise((resolve,reject)=>{
      job.cancel=()=>reject(new Error('Berechnung abgebrochen.'));
      worker.onerror=e=>reject(new Error(e.message || 'Die Berechnung konnte nicht starten. Bitte prüfe den verfügbaren Speicher.'));
      worker.onmessageerror=()=>reject(new Error('Ungültige Antwort beim Berechnen.'));
      worker.onmessage=({data})=>{
        if(data.type==='error') reject(new Error(data.message));
        if(data.type==='result') resolve(data.clip);
        if(!model && data.type==='progress'){
          const follower=data.role==='follower';
          const fraction=data.done/data.total;
          $('operation').textContent=(follower?'Follower':'Leader')+(fraction<.5?' · Bewegung vorhersagen':' · Körper berechnen');
          progress(((follower?1:0)+fraction)/2);
        }
      };
      worker.postMessage(model ? {
        pack:{model:model.model,bones:model.bones,sensors:input ? null : model.sensors},take:input
      } : {models:pack.models,seed:pack.seed,take:input});
    });
    $('stop').hidden=true;
    await playClip(output,kind,model);
  } catch(e) {finish(e.message,true);}
  finally {worker?.terminate(); work=null;}
}
function example() {
  if(pack?.exampleTake) return compute({...pack.exampleTake,calibrationFrame:14},'example');
}
async function reference(model=dd100,warning='',video=false) {
  if(!model || work) return;
  start('DD100-Referenz öffnen');
  try {
    if(video) await playClip(model.videoReference,'ddVideo',model);
    else await playClip(model.reference,'ddReference',model);
    if(warning) notify(warning,true);
  }
  catch(e) { finish(e.message,true); }
}
function activateDD(model) {
  if(!take) return reference(model);
  // An old VWaltz take can be valid but have both hands together. Keep the
  // take and make the new mode available for recording in dance position.
  try { encodeDD100(takeSensors(take)); }
  catch(e) {
    return reference(model,'DD100 zeigt die Referenz. Deine letzte Aufnahme bleibt gespeichert. '+e.message);
  }
  return compute(take,'ddOwn',model);
}
function activateViennese() {
  if(take) return compute(take,'own');
  if(pack?.exampleTake) return example();
  // A recording-only VWaltz package has no example of its own.
  if(ddMode) {
    ddMode=false;
    viewer?.dispose();
    viewer=clip=undefined;
    lastKind='';
    void remove('clip').catch(()=>{});
  }
  finish('Modelle geladen. Du kannst jetzt eine Aufnahme öffnen oder in VR starten.');
}
// The private server opts in. A paired Quest only requests when needed. A manually selected model wins.
// Use a single IndexedDB write after all hashes pass. Never clear a take on update.
async function syncPack(dd=false, select=false) {
  const resume=running;
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  const label=dd?'DD100-Paket':'Walzerpaket';
  const current=dd ? dd100 : pack;
  start(label+' prüfen',true);
  $('progressText').textContent='Das Modell wird auf der Brille gespeichert. Deine Bewegungen bleiben hier.';
  work={cancel};
  let next;
  try {
    next=await fetchPack(current?.serverHash,controller.signal,(label,ratio)=>{
      $('operation').textContent=label;
      progress(ratio);
    },code=>{
      $('pairCode').textContent=code;
      $('pairCode').hidden=!code;
      $('operation').textContent=code?(dd?'DD100 freigeben':'Quest koppeln'):label+' prüfen';
      $('progressText').textContent=code?
        'Gib diesen Code innerhalb von fünf Minuten auf deinem Tablet auf der privaten Seite „Quest koppeln“ ein.':
        'Das Modell wird auf der Brille gespeichert. Deine Bewegungen bleiben hier.';
    },dd);
    if(controller.signal.aborted) throw new Error();
    $('stop').hidden=true;
    if(next && !dd){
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
    const retry=dd?'DD100 vom Server laden':'Vom Server laden';
    const reason=controller.signal.aborted?'Laden abgebrochen.':
      e.message?.startsWith('Dieses Tailscale') || e.message?.startsWith('Zu wenig') || e.message?.startsWith('Der Code') || e.message?.startsWith('Das DD100-Paket') ?
        e.message : pairing ? 'Kopplung oder Laden fehlgeschlagen. Prüfe die Verbindung und wähle unter „Dateien“ die Option „'+retry+'“.' : 'Privates Paket nicht geladen. Prüfe Tailscale und die Verbindung zum Server.';
    finish(reason+(current?' Das vorhandene Modell bleibt verfügbar.':''),!current && !controller.signal.aborted);
    return;
  } finally {
    work=null;
    if(resume) viewer?.play(true);
  }
  if(dd) return activateDD(next || current);
  if(select) return activateViennese();
  if(!next) {
    if(!clip && !take && pack?.exampleTake) return example();
    return finish('Privates Walzerpaket ist aktuell.');
  }
  if(!clip && take) return compute(take,'own');
  if((!clip || lastKind==='example') && pack.exampleTake) return example();
  finish('Privates Walzerpaket geladen. Deine gespeicherte Wiedergabe bleibt erhalten.');
}
async function requestSync(dd=false) {
  if(busy || xrActive || !managed) return;
  prompt.close();
  syncOff=false;
  void remove('syncOff').catch(()=>{});
  return syncPack(dd,ddMode);
}
$('sync').onclick=$('retry').onclick=()=>requestSync();
$('ddSync').onclick=()=>requestSync(true);
$('ddMode').onclick=()=>{
  if(busy || xrActive || ddMode) return;
  return dd100 ? activateDD(dd100) : requestSync(true);
};
$('vwMode').onclick=()=>{
  if(busy || xrActive || !ddMode) return;
  if(pack) return activateViennese();
  if(managed) return requestSync();
  $('packFile').click();
};
$('ddReference').onclick=()=>reference();
$('ddTest').onclick=()=>compute(null,'ddTest',dd100);
$('ddVideo').onclick=()=>reference(dd100,'',true);

async function importDD(file) {
  start('DD100-Paket prüfen');
  try {
    if(file.size>64*1024**2) throw new Error('Das DD100-Paket ist größer als 64 MB.');
    const model=await parseDD100(file);
    return await activateDD(model);
  } catch(e) {finish(e.message,true);}
}

async function importPack(file) {
  start('Walzerpaket prüfen');
  try {
    const next=await parseBundle(file,(i,n)=>progress(i/n));
    $('operation').textContent='Speichere das Paket auf diesem Gerät';
    storageNote='';
    await remember('pack',next);
    pack=next;
    navigator.storage?.persist?.().catch(()=>{});
    await activateViennese();
  } catch(e){finish(e.message,true);}
}
async function openMotion(file) {
  start('Bewegung öffnen');
  try {
    if(file.size>36*1024**2)throw new Error('Diese Aufnahme ist größer als 36 MB.');
    const data=JSON.parse(await file.text());
    if(data.format==='dancing-points-quest/1'){
      resample(data,ddMode ? undefined : pack?.seed.leader);
      take=data;
      latest='';
      await remember('take',take);
      await processTake();
    } else await playClip(data,'file',ddMode ? dd100 : null);
  } catch(e){finish(e instanceof SyntaxError?'Bitte wähle eine JSON-Aufnahme oder eine gespeicherte 3D-Wiedergabe.':e.message,true);}
}
async function processTake() {
  if(ddMode) return compute(take,'ddOwn',dd100);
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
    resample(raw,ddMode ? undefined : pack?.seed.leader);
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
choose('ddFile',importDD,['ddImport']);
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
    pack=dd100=clip=take=viewer=undefined;
    ddMode=false;
    storageNote=latest=lastKind='';
    finish('Lokale Walzerdaten gelöscht.');
  }catch(e){finish('Löschen fehlgeschlagen. '+e.message,true);}
};
$('new').onclick=$('captureOnly').onclick=capture;
$('example').onclick=example;
$('stop').onclick=()=>work?.cancel?.();
$('redo').onclick=()=>processTake();
$('raw').onclick=()=>download(take,'DancingPoints-'+(take.createdAt || new Date().toISOString()).replace(/[:.]/g,'-'));
$('save').onclick=()=>download(clip,ddMode?'DD100-Walzer-3D':'Wiener-Walzer-3D');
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
  try { [pack,dd100,take,saved,syncOff]=await Promise.all(['pack','dd100','take','clip','syncOff'].map(get)); }
  catch { storageNote='Kein lokaler Speicher. Sichere Aufnahmen, bevor du die Seite schließt.'; }
  try {
    ddMode=!!dd100 && (saved?.mode==='dd100' || !pack);
    if(saved?.data) display(saved.data,saved.kind);
    else if(ddMode) return activateDD(dd100);
    if(!ddMode && managed && !syncOff && (!pack || (pack.serverHash && !pairing)) && (!pack || navigator.onLine!==false)) {
      return syncPack();
    }
    finish('');
  } catch(e) {
    await remove('clip').catch(()=>{});
    finish('Letzte Wiedergabe nicht verfügbar. '+e.message,true);
  }
}
init();
