// DPWALTZ1 is generated privately by ballroom/make_quest_pack.py.
// Embedded SHA-256 values catch corrupt transfers. Import only trusted files.
import { checkSeed, resample } from './engine.js';

const FORMAT = 'DPWALTZ1';
const ORDER = ['mapping_leader','tracking_leader','mapping_follower','tracking_follower'];
const MiB = 1024 ** 2;
const PREFIX = 12;

function requireValid(value, message = 'Bitte eine vollständige DPWALTZ1-Datei auswählen.') {
  if (!value) throw new Error(message);
}

function checkHeader(meta, payloadLength) {
  requireValid(meta?.format === FORMAT && Array.isArray(meta.models) && meta.models.length === ORDER.length);
  let length = 0;
  for (const [i, name] of ORDER.entries()) {
    const item = meta.models[i];
    requireValid(item?.name === name &&
      Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 192 * MiB &&
      typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256),
      'Ungültige Modellangaben im Walzerpaket.');
    length += item.bytes;
  }
  requireValid(length === payloadLength, 'Die Größe des Walzerpakets stimmt nicht.');
  for (const role of ['leader', 'follower']) {
    const initial = meta.seed?.[role];
    requireValid(Array.isArray(initial?.rm) && initial.rm.length === 4 && initial.rm.every(Number.isFinite),
      'Die Anfangsposition des Paars fehlt.');
    checkSeed(initial);
  }
  // An example can be omitted for a recording-only installation.
  if ('exampleTake' in meta) {
    requireValid(meta.exampleTake?.space === 'local-floor' && meta.exampleTake?.units === 'm',
      'Die Beispielaufnahme hat ein ungültiges Koordinatensystem.');
    resample(meta.exampleTake, meta.seed.leader);
  }
}

async function checkedCopy(blob, offset, item) {
  const bytes = await blob.slice(offset, offset + item.bytes).arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
  requireValid(bytes.byteLength === item.bytes && hex === item.sha256,
    'Prüfsumme falsch. Bitte die Walzerdatei erneut laden.');
  // A slice of a picked File may still depend on the download on disk. Make
  // an owned Blob so IndexedDB can replay it even after the download is gone.
  return new Blob([bytes], {type:'application/octet-stream'});
}

export async function parseBundle(blob, onProgress = () => {}) {
  requireValid(blob instanceof Blob && blob.size >= PREFIX && blob.size <= 512 * MiB);
  requireValid(globalThis.crypto?.subtle, 'Bitte öffne die Anwendung über HTTPS.');
  const prefix = await blob.slice(0, PREFIX).arrayBuffer();
  const decode = new TextDecoder('utf-8', {fatal:true});
  requireValid(decode.decode(new Uint8Array(prefix, 0, 8)) === FORMAT);
  const len = new DataView(prefix).getUint32(8, true);
  let offset = PREFIX + len;
  requireValid(len > 0 && len <= 2 * MiB && offset < blob.size);
  let meta;
  try {
    meta = JSON.parse(decode.decode(await blob.slice(PREFIX, offset).arrayBuffer()));
  } catch {
    throw new Error('Das Walzerpaket enthält unlesbare Modellangaben.');
  }
  checkHeader(meta, blob.size - offset);
  const models = {};
  // Limit peak memory on the headset to one model read at a time.
  for (const [i, item] of meta.models.entries()) {
    models[item.name] = await checkedCopy(blob, offset, item);
    offset += item.bytes;
    onProgress(i + 1, ORDER.length);
  }
  return {models, seed:meta.seed, exampleTake:meta.exampleTake};
}

const DB = 'dancing-points-walzer';
const STORE = 'items';

function open() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('Lokaler Speicher ist in diesem Browser nicht verfügbar.'));
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('Bitte andere Walzer-Fenster schließen und erneut versuchen.'));
    };
    request.onsuccess = () => resolve(request.result);
  });
}

// Commit one record atomically. Quota errors can arrive after a successful
// put request. Never report success before the transaction completes.
async function use(mode, run) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || request.error || new Error('Speichervorgang abgebrochen.'));
    });
  } finally {
    db.close();
  }
}

export const get = key => use('readonly', store => store.get(key));
export const put = (key, value) => use('readwrite', store => store.put(value, key));
export const remove = key => use('readwrite', store => store.delete(key));
export const clear = (disableSync=false) => use('readwrite', store => {
  const request=store.clear();
  return disableSync ? store.put(true,'syncOff') : request;
});
