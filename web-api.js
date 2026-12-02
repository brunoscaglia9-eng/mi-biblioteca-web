// Versión web (celu): misma interfaz que window.api de la compu, pero con los datos en la nube.
// - Los cambios (página, subrayados, notas, marcadores) se suben a los ~1,5 s.
// - Si no hay internet, quedan guardados en el celu y se suben cuando vuelve la conexión.
// - Los PDF ya abiertos quedan guardados en el celu (Cache Storage): la próxima vez abren al instante.
import * as cloud from './cloud.js';

const LS = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v))
};

let DB = null;
let thumbs = {};
const pending = new Map(Object.entries(LS.get('pendientes', {}))); // id -> libro sin subir
let pushTimer = null;

function savePending() { LS.set('pendientes', Object.fromEntries(pending)); }

async function flush() {
  clearTimeout(pushTimer);
  pushTimer = null;
  for (const [id, b] of [...pending]) {
    try {
      await cloud.upsertBook(id, b);
      if (pending.get(id) === b) pending.delete(id);
    } catch (e) {
      console.warn('Sin conexión, se reintenta más tarde', e);
      pushTimer = setTimeout(flush, 15000);
      break;
    }
  }
  savePending();
}
function queuePush(id) {
  pending.set(id, { ...DB.books[id] });
  savePending();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(flush, 1500);
}
// si la app pasa a segundo plano (o el iPhone la cierra), subir ya
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && pending.size) flush(); });
window.addEventListener('online', () => { if (pending.size) flush(); });

const zooms = LS.get('zooms', {});

async function getData() {
  const [rows, prefs] = await Promise.all([cloud.listBooks(), cloud.getPrefs()]);
  const books = {};
  for (const r of rows) {
    if (r.deleted || !r.has_pdf) continue;
    const b = cloud.rowToBook(r);
    const local = pending.get(r.id);
    books[r.id] = { ...(local && local.updatedAt > b.updatedAt ? local : b), thumb: r.has_thumb, zoom: zooms[r.id] };
  }
  DB = {
    folders: [], books,
    categories: prefs?.categories || [],
    categoriesUpdatedAt: prefs?.updated_at || 0,
    settings: LS.get('ajustes', {})
  };
  try { thumbs = await cloud.thumbUrls(Object.keys(books).filter(id => books[id].thumb)); } catch { thumbs = {}; }
  if (pending.size) flush();
  return DB;
}

async function updateBook(id, patch) {
  const b = DB?.books[id];
  if (!b) return null;
  if ('zoom' in patch) { zooms[id] = patch.zoom; LS.set('zooms', zooms); }
  const synced = cloud.SYNC_FIELDS.some(k => k in patch);
  Object.assign(b, patch);
  if (synced) {
    if (!('updatedAt' in patch)) b.updatedAt = Date.now();
    queuePush(id);
  }
  return b;
}

async function setCategories(cats) {
  const removed = DB.categories.filter(c => !cats.includes(c));
  DB.categories = cats;
  DB.categoriesUpdatedAt = Date.now();
  for (const [id, b] of Object.entries(DB.books)) {
    if (b.categories.some(c => removed.includes(c))) await updateBook(id, { categories: b.categories.filter(c => !removed.includes(c)) });
  }
  await cloud.setPrefs(cats, DB.categoriesUpdatedAt);
  return DB;
}

async function renameCategory(oldName, newName) {
  DB.categories = DB.categories.map(c => (c === oldName ? newName : c));
  DB.categoriesUpdatedAt = Date.now();
  for (const [id, b] of Object.entries(DB.books)) {
    if (b.categories.includes(oldName)) await updateBook(id, { categories: b.categories.map(c => (c === oldName ? newName : c)) });
  }
  await cloud.setPrefs(DB.categories, DB.categoriesUpdatedAt);
  return DB;
}

async function readPdf(id) {
  const key = new Request(location.origin + '/__pdf__/' + id);
  let cache = null;
  try { cache = await caches.open('libros-pdf'); } catch {}
  const hit = cache && await cache.match(key);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const bytes = await cloud.downloadPdf(id);
  try { await cache?.put(key, new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } })); } catch {}
  return bytes;
}

async function exportNotes(id, md) {
  const name = (DB.books[id]?.title || 'notas') + ' - notas.md';
  const file = new File([md], name, { type: 'text/markdown' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return true; } catch { return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return true;
}

window.api = {
  platform: 'web',
  getData,
  updateBook,
  setCategories,
  renameCategory,
  setSettings: async patch => { DB.settings = { ...DB.settings, ...patch }; LS.set('ajustes', DB.settings); },
  readPdf,
  getThumb: async id => thumbs[id] || null,
  saveThumb: async () => {},
  showFile: async () => {},
  exportNotes,
  addFolder: async () => DB,
  removeFolder: async () => DB,
  hashBook: async id => id,
  setMeta: async () => {}
};
