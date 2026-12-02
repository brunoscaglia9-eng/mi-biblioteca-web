import * as cloud from './cloud.js';

const PDFJS_BASE = window.PDFJS_BASE || new URL('../node_modules/pdfjs-dist/', import.meta.url).href;
const pdfjsLib = await import(PDFJS_BASE + 'build/' + (window.PDFJS_FILE || 'pdf.mjs'));
pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'build/pdf.worker.min.mjs';
const DOC_OPTS = {
  cMapUrl: PDFJS_BASE + 'cmaps/',
  cMapPacked: true,
  standardFontDataUrl: PDFJS_BASE + 'standard_fonts/',
  wasmUrl: PDFJS_BASE + 'wasm/'
};

const COLORS = ['amarillo', 'verde', 'azul', 'rosa'];
const THEMES = [
  { id: 'claro', label: '☀ Claro' },
  { id: 'sepia', label: '☕ Sepia' },
  { id: 'oscuro', label: '☾ Noche' }
];

const api = window.api;
const IS_WEB = api.platform === 'web';
const IS_TOUCH = matchMedia('(hover: none)').matches || 'ontouchstart' in window;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

let DB = null;
let shelf = { type: 'all' };

/* =====================================================================
   Utilidades de UI: toast, modal, popover
   ===================================================================== */
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}

function modal({ title, body = '', okText = 'Guardar', cancelText = 'Cancelar', danger = false, focus }) {
  return new Promise(resolve => {
    const m = $('#modal');
    const box = $('.modal-box', m);
    box.innerHTML = `<h3>${esc(title)}</h3><div class="modal-body">${body}</div>
      <div class="modal-actions">
        ${cancelText ? `<button class="btn ghost" data-r="0">${esc(cancelText)}</button>` : ''}
        <button class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(okText)}</button>
      </div>`;
    m.classList.remove('hidden');
    const done = ok => {
      m.classList.add('hidden');
      document.removeEventListener('keydown', onKey, true);
      resolve(ok ? box : null);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.stopPropagation(); done(false); }
      if (e.key === 'Enter' && (e.ctrlKey || e.target.tagName !== 'TEXTAREA')) { e.preventDefault(); e.stopPropagation(); done(true); }
    };
    document.addEventListener('keydown', onKey, true);
    box.onclick = e => { const b = e.target.closest('[data-r]'); if (b) done(b.dataset.r === '1'); };
    m.onmousedown = e => { if (e.target === m) done(false); };
    const f = focus ? $(focus, box) : $('input, textarea', box);
    if (f) setTimeout(() => { f.focus(); if (f.select && f.tagName === 'INPUT') f.select(); }, 30);
  });
}

async function promptText(title, value = '', placeholder = '') {
  const box = await modal({ title, body: `<input type="text" value="${esc(value)}" placeholder="${esc(placeholder)}">` });
  if (!box) return null;
  const v = $('input', box).value.trim();
  return v || null;
}

async function confirmBox(title, msg, okText = 'Aceptar') {
  return !!(await modal({ title, body: `<p>${msg}</p>`, okText, danger: true }));
}

function showPopover(x, y, html, onClick) {
  const p = $('#popover');
  p.innerHTML = html;
  p.dataset.kind = '';
  p.classList.remove('hidden');
  const r = p.getBoundingClientRect();
  p.style.left = clamp(x, 8, innerWidth - r.width - 8) + 'px';
  p.style.top = clamp(y, 8, innerHeight - r.height - 8) + 'px';
  p.onclick = e => onClick(e, p);
  p.onchange = e => onClick(e, p);
}
function hidePopover() { $('#popover').classList.add('hidden'); }
document.addEventListener('mousedown', e => {
  if (!e.target.closest('#popover') && !e.target.closest('.more') && !e.target.closest('#bmMenuBtn')) hidePopover();
});

/* =====================================================================
   BIBLIOTECA
   ===================================================================== */
const isDone = b => b.totalPages > 0 && b.lastPage >= b.totalPages;
const progressOf = b => (b.totalPages ? clamp(b.lastPage / b.totalPages, 0, 1) : 0);
const books = () => Object.entries(DB.books).filter(([, b]) => !b.missing).map(([file, b]) => ({ file, b }));

function shelfBooks() {
  let list = books();
  switch (shelf.type) {
    case 'reading': list = list.filter(({ b }) => b.lastOpened && !isDone(b)); break;
    case 'done': list = list.filter(({ b }) => isDone(b)); break;
    case 'uncat': list = list.filter(({ b }) => !b.categories.length); break;
    case 'cat': list = list.filter(({ b }) => b.categories.includes(shelf.name)); break;
  }
  const q = $('#search').value.trim().toLowerCase();
  if (q) list = list.filter(({ b }) => b.title.toLowerCase().includes(q));
  const sort = $('#sort').value;
  const cmp = {
    recent: (x, y) => (y.b.lastOpened || 0) - (x.b.lastOpened || 0) || x.b.title.localeCompare(y.b.title),
    title: (x, y) => x.b.title.localeCompare(y.b.title, 'es', { numeric: true }),
    progress: (x, y) => progressOf(y.b) - progressOf(x.b),
    added: (x, y) => (y.b.addedAt || 0) - (x.b.addedAt || 0)
  }[sort];
  return list.sort(cmp);
}

function shelfTitle() {
  return { all: 'Todos los libros', reading: 'Leyendo', done: 'Terminados', uncat: 'Sin categoría', cat: shelf.name }[shelf.type];
}

function renderSidebar() {
  const all = books();
  const shelves = [
    { type: 'all', icon: '📚', name: 'Todos', n: all.length },
    { type: 'reading', icon: '📖', name: 'Leyendo', n: all.filter(({ b }) => b.lastOpened && !isDone(b)).length },
    { type: 'done', icon: '✅', name: 'Terminados', n: all.filter(({ b }) => isDone(b)).length },
    { type: 'uncat', icon: '🗂', name: 'Sin categoría', n: all.filter(({ b }) => !b.categories.length).length }
  ];
  $('#shelves').innerHTML = shelves.map(s => `
    <li data-type="${s.type}" class="${shelf.type === s.type ? 'active' : ''}">
      <span>${s.icon}</span><span class="name">${s.name}</span><span class="count">${s.n}</span>
    </li>`).join('');

  $('#cats').innerHTML = DB.categories.map(c => `
    <li data-type="cat" data-name="${esc(c)}" class="${shelf.type === 'cat' && shelf.name === c ? 'active' : ''}">
      <span>🏷</span><span class="name">${esc(c)}</span>
      <span class="count">${all.filter(({ b }) => b.categories.includes(c)).length}</span>
      <span class="acts">
        <button class="icon-btn" data-act="rename" title="Renombrar">✎</button>
        <button class="icon-btn" data-act="delete" title="Eliminar">✕</button>
      </span>
    </li>`).join('') || '<li class="small" style="cursor:default;opacity:.6">Sin categorías</li>';

  $('#folders').innerHTML = DB.folders.map(f => `
    <li title="${esc(f)}" data-folder="${esc(f)}">
      <span>📁</span><span class="name">${esc(f.split(/[\\/]/).pop() || f)}</span>
      <span class="acts"><button class="icon-btn" data-act="remove-folder" title="Quitar carpeta">✕</button></span>
    </li>`).join('') || '<li>Todavía no agregaste carpetas</li>';
}

function cardHTML(file, b) {
  const pct = Math.round(progressOf(b) * 100);
  const status = !b.lastOpened ? (b.totalPages ? `${b.totalPages} páginas · Sin empezar` : 'Sin empezar')
    : isDone(b) ? 'Terminado ✓' : `Pág. ${b.lastPage} de ${b.totalPages || '?'} · ${pct}%`;
  return `
    <div class="card" draggable="true" data-file="${esc(file)}">
      <div class="cover">
        <div class="ph">${esc(b.title)}</div>
        ${b.lastOpened ? `<div class="prog"><i style="width:${pct}%"></i></div>` : ''}
      </div>
      <button class="more" title="Opciones">⋯</button>
      <div class="meta">
        <div class="t" title="${esc(b.title)}">${esc(b.title)}</div>
        <div class="s">${status}</div>
        <div class="tags">${b.categories.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>
      </div>
    </div>`;
}

const coverCache = new Map();
async function fillCover(card) {
  const file = card.dataset.file;
  const b = DB.books[file];
  const cover = $('.cover', card);
  const put = url => {
    if (!url || $('img', cover)) return;
    const img = new Image();
    img.src = url;
    img.draggable = false;
    cover.prepend(img);
    $('.ph', cover)?.remove();
  };
  if (coverCache.has(file)) return put(coverCache.get(file));
  if (b.thumb) {
    const url = await api.getThumb(file);
    if (url) { coverCache.set(file, url); return put(url); }
  }
  if (!b.thumbFailed && !IS_WEB) queueThumb(file);
}

function renderLibrary() {
  renderSidebar();
  $('#shelfTitle').textContent = shelfTitle();
  const list = shelfBooks();
  const grid = $('#grid');
  const empty = $('#empty');
  grid.innerHTML = list.map(({ file, b }) => cardHTML(file, b)).join('');
  $$('.card', grid).forEach(fillCover);

  if (IS_WEB && !books().length) {
    empty.innerHTML = `<div class="big">☁️</div><h2>Todavía no hay libros en la nube</h2>
      <p>Abrí <b>Mi Biblioteca</b> en tu compu, tocá <b>☁ Conectar</b> con esta misma cuenta y tus libros se suben solos.</p>
      <button class="btn primary" id="emptyRefresh">↻ Actualizar</button>`;
    empty.classList.remove('hidden');
    $('#emptyRefresh').onclick = () => rescan();
  } else if (!IS_WEB && !DB.folders.length) {
    empty.innerHTML = `<div class="big">📚</div><h2>Tu biblioteca está vacía</h2>
      <p>Elegí una carpeta de tu computadora donde tengas libros en PDF.</p>
      <button class="btn primary" id="emptyAdd">＋ Agregar carpeta</button>`;
    empty.classList.remove('hidden');
    $('#emptyAdd').onclick = addFolder;
  } else if (!list.length) {
    empty.innerHTML = `<div class="big">🔍</div><h2>No hay libros acá</h2>
      <p>${shelf.type === 'cat' ? 'Arrastrá libros a esta categoría desde "Todos".' : 'Probá con otro estante o búsqueda.'}</p>`;
    empty.classList.remove('hidden');
  } else {
    empty.classList.add('hidden');
  }
}

/* --- Portadas (se generan una vez y se guardan) --- */
const thumbQueue = [];
let thumbBusy = false;
function queueThumb(file) {
  if (!thumbQueue.includes(file)) thumbQueue.push(file);
  processThumbs();
}
async function processThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const file = thumbQueue.shift();
    const b = DB.books[file];
    if (!b) continue;
    let doc, task;
    try {
      const bytes = await api.readPdf(file);
      task = pdfjsLib.getDocument({ data: bytes, ...DOC_OPTS });
      doc = await task.promise;
      const page = await doc.getPage(1);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 360 / v1.width });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const url = c.toDataURL('image/jpeg', 0.82);
      await api.saveThumb(file, url);
      b.thumb = true;
      coverCache.set(file, url);
      if (b.totalPages !== doc.numPages) {
        b.totalPages = doc.numPages;
        await api.updateBook(file, { totalPages: doc.numPages });
      }
      const card = $(`.card[data-file="${CSS.escape(file)}"]`);
      if (card) {
        card.outerHTML = cardHTML(file, b);
        const fresh = $(`.card[data-file="${CSS.escape(file)}"]`);
        if (fresh) fillCover(fresh);
      }
    } catch (err) {
      console.warn('No se pudo generar la portada', file, err);
      b.thumbFailed = true;
    } finally {
      task?.destroy();
    }
  }
  thumbBusy = false;
}

/* --- Acciones de biblioteca --- */
async function addFolder() {
  const before = DB.folders.length;
  DB = await api.addFolder();
  renderLibrary();
  if (DB.folders.length > before) toast(`Carpeta agregada · ${books().length} libros en total`);
}

async function rescan() {
  DB = await api.getData();
  renderLibrary();
}

async function updateBook(file, patch) {
  Object.assign(DB.books[file], patch);
  const res = await api.updateBook(file, patch);
  if (res?.updatedAt) DB.books[file].updatedAt = res.updatedAt;
  if (!('updatedAt' in patch) && cloud.SYNC_FIELDS.some(k => k in patch)) scheduleCloudSync();
}

async function toggleCategory(file, cat, on) {
  const b = DB.books[file];
  const set = new Set(b.categories);
  on ? set.add(cat) : set.delete(cat);
  await updateBook(file, { categories: [...set] });
}

async function newCategory() {
  const name = await promptText('Nueva categoría', '', 'Ej: Filosofía, Programación, Para leer…');
  if (!name) return null;
  if (DB.categories.includes(name)) { toast('Esa categoría ya existe'); return name; }
  DB = await api.setCategories([...DB.categories, name]);
  renderLibrary();
  return name;
}

function openCardMenu(file, x, y) {
  const b = DB.books[file];
  const html = `
    <div class="pop-title">Categorías</div>
    ${DB.categories.map(c => `<label><input type="checkbox" data-cat="${esc(c)}" ${b.categories.includes(c) ? 'checked' : ''}> ${esc(c)}</label>`).join('')}
    <div class="pop-item" data-act="newcat">＋ Nueva categoría…</div>
    <hr>
    <div class="pop-item" data-act="open">📖 Abrir</div>
    <div class="pop-item" data-act="rename">✎ Cambiar título…</div>
    ${IS_WEB ? '' : '<div class="pop-item" data-act="show">📁 Mostrar en la carpeta</div>'}
    <div class="pop-item" data-act="reset">↺ Marcar como no leído</div>`;
  showPopover(x, y, html, async (e) => {
    const cb = e.target.closest('input[data-cat]');
    if (cb && e.type === 'change') {
      await toggleCategory(file, cb.dataset.cat, cb.checked);
      renderLibrary();
      return;
    }
    const it = e.target.closest('.pop-item');
    if (!it || e.type !== 'click') return;
    hidePopover();
    switch (it.dataset.act) {
      case 'newcat': {
        const name = await newCategory();
        if (name) { await toggleCategory(file, name, true); renderLibrary(); }
        break;
      }
      case 'open': openBook(file); break;
      case 'rename': {
        const t = await promptText('Título del libro', b.title);
        if (t) { await updateBook(file, { title: t }); renderLibrary(); }
        break;
      }
      case 'show': api.showFile(file); break;
      case 'reset':
        await updateBook(file, { lastPage: 1, lastOpened: 0 });
        renderLibrary();
        break;
    }
  });
}

function bindLibrary() {
  $('#addFolderBtn').onclick = addFolder;
  $('#rescanBtn').onclick = async () => { await rescan(); toast('Biblioteca actualizada'); };
  $('#addCatBtn').onclick = newCategory;
  $('#search').oninput = debounce(renderLibrary, 120);
  $('#sort').onchange = () => { api.setSettings({ sort: $('#sort').value }); renderLibrary(); };

  $('#shelves').onclick = e => {
    const li = e.target.closest('li[data-type]');
    if (li) { shelf = { type: li.dataset.type }; renderLibrary(); }
  };

  $('#cats').onclick = async e => {
    const li = e.target.closest('li[data-type="cat"]');
    if (!li) return;
    const name = li.dataset.name;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'rename') {
      const nn = await promptText('Renombrar categoría', name);
      if (nn && nn !== name) {
        if (DB.categories.includes(nn)) return toast('Ya existe una categoría con ese nombre');
        DB = await api.renameCategory(name, nn);
        if (shelf.name === name) shelf.name = nn;
        renderLibrary();
      }
    } else if (act === 'delete') {
      if (await confirmBox('Eliminar categoría', `¿Eliminar la categoría <b>${esc(name)}</b>? Los libros no se borran.`, 'Eliminar')) {
        DB = await api.setCategories(DB.categories.filter(c => c !== name));
        if (shelf.type === 'cat' && shelf.name === name) shelf = { type: 'all' };
        renderLibrary();
      }
    } else {
      shelf = { type: 'cat', name };
      renderLibrary();
    }
  };

  // Arrastrar libro → categoría
  $('#cats').addEventListener('dragover', e => {
    const li = e.target.closest('li[data-type="cat"]');
    if (!li) return;
    e.preventDefault();
    $$('#cats li.drop').forEach(x => x !== li && x.classList.remove('drop'));
    li.classList.add('drop');
  });
  $('#cats').addEventListener('dragleave', e => {
    const li = e.target.closest('li[data-type="cat"]');
    if (li && !li.contains(e.relatedTarget)) li.classList.remove('drop');
  });
  $('#cats').addEventListener('drop', async e => {
    const li = e.target.closest('li[data-type="cat"]');
    if (!li) return;
    e.preventDefault();
    li.classList.remove('drop');
    const file = e.dataTransfer.getData('text/x-book');
    if (file && DB.books[file]) {
      await toggleCategory(file, li.dataset.name, true);
      toast(`"${DB.books[file].title}" → ${li.dataset.name}`);
      renderLibrary();
    }
  });

  $('#folders').onclick = async e => {
    if (e.target.closest('[data-act="remove-folder"]')) {
      const f = e.target.closest('li').dataset.folder;
      const ok = await confirmBox('Quitar carpeta',
        `¿Quitar <b>${esc(f)}</b> de la biblioteca?<br><br>Tus archivos PDF <b>no</b> se borran, pero se perderán el progreso, los subrayados y las notas de esos libros.`, 'Quitar');
      if (ok) { DB = await api.removeFolder(f); renderLibrary(); }
    }
  };

  const grid = $('#grid');
  grid.addEventListener('click', e => {
    const card = e.target.closest('.card');
    if (!card) return;
    if (e.target.closest('.more')) {
      const r = e.target.getBoundingClientRect();
      openCardMenu(card.dataset.file, r.right - 220, r.bottom + 4);
    } else {
      openBook(card.dataset.file);
    }
  });
  grid.addEventListener('contextmenu', e => {
    const card = e.target.closest('.card');
    if (card) { e.preventDefault(); openCardMenu(card.dataset.file, e.clientX, e.clientY); }
  });
  grid.addEventListener('dragstart', e => {
    const card = e.target.closest('.card');
    if (card) { e.dataTransfer.setData('text/x-book', card.dataset.file); e.dataTransfer.effectAllowed = 'copy'; }
  });

  let lastFocusScan = 0;
  window.addEventListener('focus', () => {
    if ($('#library').classList.contains('hidden') || Date.now() - lastFocusScan < 5000) return;
    lastFocusScan = Date.now();
    rescan();
  });
}

/* =====================================================================
   LECTOR
   ===================================================================== */
const R = {
  file: null, book: null, doc: null, scale: 1.3, pages: [], sizes: {}, base: null,
  rendered: new Map(), current: 1, observer: null, filter: 'all', activeHl: null
};

async function openBook(file) {
  hidePopover();
  const b = DB.books[file];
  $('#library').classList.add('hidden');
  $('#reader').classList.remove('hidden');
  $('#rTitle').textContent = b.title;
  const viewer = $('#viewer');
  viewer.innerHTML = '<div class="loading">Abriendo libro…</div>';
  $('#annList').innerHTML = '';
  try {
    const bytes = await api.readPdf(file);
    const task = pdfjsLib.getDocument({ data: bytes, ...DOC_OPTS });
    const doc = await task.promise;
    Object.assign(R, { file, book: b, doc, task, sizes: {}, current: b.lastPage || 1 });
    b.highlights ||= [];
    b.notes ||= [];
    b.bookmarks ||= [];
    const patch = { lastOpened: Date.now() };
    if (b.totalPages !== doc.numPages) patch.totalPages = doc.numPages;
    updateBook(file, patch);
    const p1 = await doc.getPage(1);
    const v = p1.getViewport({ scale: 1 });
    R.base = { w: v.width, h: v.height };
    R.scale = b.zoom || (IS_WEB ? clamp(($('#viewer').clientWidth - 16) / R.base.w, MIN_ZOOM, MAX_ZOOM) : DB.settings.zoom || 1.3);
    $('#pageTotal').textContent = '/ ' + doc.numPages;
    $('#pageInput').max = doc.numPages;
    buildPages(clamp(b.lastPage || 1, 1, doc.numPages));
    renderPanel();
    if ((b.lastPage || 1) > 1) toast(`Seguís desde la página ${b.lastPage}`);
  } catch (err) {
    console.error(err);
    viewer.innerHTML = `<div class="loading">No se pudo abrir este PDF 😕<br><small>${esc(err.message || err)}</small></div>`;
  }
}

function closeBook() {
  if (Z.active && R.file) updateBook(R.file, { zoom: Math.round(Z.target * 1000) / 1000 });
  zoomCancel();
  saveProgressNow();
  hideToolbars();
  R.observer?.disconnect();
  R.rendered.forEach(t => cancelRender(t));
  R.rendered.clear();
  R.task?.destroy();
  R.task = null;
  R.doc = null;
  R.file = null;
  $('#viewer').innerHTML = '';
  $('#reader').classList.add('hidden');
  $('#library').classList.remove('hidden');
  renderLibrary();
}

function cancelRender(t) {
  t.cancelled = true;
  try { t.task?.cancel(); } catch {}
  try { t.textLayer?.cancel(); } catch {}
}

function pageSize(i) { return R.sizes[i] || R.base; }

function buildPages(goto) {
  zoomCancel();
  R.observer?.disconnect();
  R.rendered.forEach(t => cancelRender(t));
  R.rendered.clear();
  const viewer = $('#viewer');
  viewer.innerHTML = '<div id="pages"></div>';
  R.pages = [];
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= R.doc.numPages; i++) {
    const d = document.createElement('div');
    d.className = 'pg' + (bookmarkAt(i) ? ' bookmarked' : '');
    d.dataset.page = i;
    const s = pageSize(i);
    d.style.width = (s.w * R.scale) + 'px';
    d.style.height = (s.h * R.scale) + 'px';
    d.style.setProperty('--scale-factor', R.scale);
    d.style.setProperty('--total-scale-factor', R.scale);
    d.innerHTML = `<div class="pg-num">${i}</div>`;
    frag.appendChild(d);
    R.pages.push(d);
  }
  pagesEl().appendChild(frag);
  R.observer = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) renderPage(+e.target.dataset.page);
  }, { root: viewer, rootMargin: '1200px 0px' });
  R.pages.forEach(p => R.observer.observe(p));
  $('#zoomLabel').textContent = Math.round(R.scale * 100) + '%';
  R.current = goto;
  scrollToPage(goto);
  updatePageUI();
}

async function renderPage(i) {
  if (!R.doc || R.zooming) return;
  const prev = R.rendered.get(i);
  if (prev && prev.scale === R.scale) return;
  // Si la página ya estaba dibujada a otro zoom, se deja visible (estirada) hasta que la nueva esté lista
  if (prev) { prev.cancelled = true; try { prev.task?.cancel(); } catch {} }
  const token = { cancelled: false, scale: R.scale, textLayer: prev?.textLayer };
  R.rendered.set(i, token);
  const doc = R.doc;
  const div = R.pages[i - 1];
  try {
    const page = await doc.getPage(i);
    if (token.cancelled || doc !== R.doc) return;
    const raw = page.getViewport({ scale: 1 });
    const changedSize = !R.sizes[i] && (Math.abs(raw.width - R.base.w) > 1 || Math.abs(raw.height - R.base.h) > 1);
    R.sizes[i] = { w: raw.width, h: raw.height };
    const vp = page.getViewport({ scale: R.scale });
    if (changedSize) {
      const v = $('#viewer');
      const before = pageTop(div) < v.scrollTop;
      const oldH = div.offsetHeight;
      div.style.width = vp.width + 'px';
      div.style.height = vp.height + 'px';
      if (before) v.scrollTop += div.offsetHeight - oldH;
    }
    const dpr = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width * dpr);
    canvas.height = Math.floor(vp.height * dpr);
    const ctx = canvas.getContext('2d');
    token.task = page.render({ canvasContext: ctx, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
    await token.task.promise;
    if (token.cancelled) return;

    const prevCanvases = $$('canvas', div);
    const oldCanvas = prevCanvases[prevCanvases.length - 1];
    if (oldCanvas && token.textLayer && $('.textLayer', div)) {
      // Re-render por zoom: sólo se cambia la imagen (texto y subrayados se escalan solos por CSS).
      // La imagen nítida aparece con un fundido sobre la anterior, sin "saltito" visual.
      canvas.className = 'fade';
      oldCanvas.after(canvas);
      requestAnimationFrame(() => requestAnimationFrame(() => canvas.classList.add('shown')));
      // terminado el fundido, se borran las imágenes viejas que quedaron debajo
      setTimeout(() => {
        if (!canvas.isConnected) return;
        $$('canvas', div).forEach(c => {
          if (c !== canvas && (c.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING)) c.remove();
        });
      }, 260);
      token.textLayer.update({ viewport: vp });
      return;
    }

    const hl = document.createElement('div');
    hl.className = 'hlLayer';
    const tl = document.createElement('div');
    tl.className = 'textLayer';
    div.replaceChildren(canvas, hl, tl);
    drawHighlights(i);

    token.textLayer = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp });
    await token.textLayer.render();
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException' && err?.name !== 'AbortException') console.warn('Página', i, err);
  }
  pruneRendered();
}

function pruneRendered() {
  if (R.rendered.size <= 16) return;
  for (const [i, t] of R.rendered) {
    if (Math.abs(i - R.current) > 8) {
      cancelRender(t);
      R.rendered.delete(i);
      const d = R.pages[i - 1];
      if (d) d.innerHTML = `<div class="pg-num">${i}</div>`;
    }
  }
}

function scrollToPage(i, flashId) {
  i = clamp(i, 1, R.pages.length);
  const d = R.pages[i - 1];
  if (!d) return;
  zoomFinishNow();
  $('#viewer').scrollTop = pageTop(d) - 14;
  if (flashId) {
    setTimeout(() => {
      $$(`.hl[data-id="${flashId}"]`).forEach(el => {
        el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
      });
    }, 350);
  }
}

function findCurrentPage() {
  const v = $('#viewer');
  return pageIndexAt(v.scrollTop - (pagesEl()?.offsetTop || 0) + v.clientHeight * 0.35) + 1;
}

function updatePageUI() {
  if (document.activeElement !== $('#pageInput')) $('#pageInput').value = R.current;
  const total = R.doc?.numPages || 1;
  $('#progressBar').style.width = (R.current / total * 100) + '%';
  $$('#annList .ann').forEach(el => el.classList.toggle('current-page', +el.dataset.page === R.current));
  $('#addNoteBtn').textContent = `＋ Nota en la página ${R.current}`;
  updateBmBtn();
}

const saveProgress = debounce(() => saveProgressNow(), 700);
function saveProgressNow() {
  if (!R.file) return;
  if (DB.books[R.file].lastPage !== R.current) updateBook(R.file, { lastPage: R.current });
}

/* --- Zoom ---
   Mientras hacés zoom sólo se agranda/achica la imagen con la GPU (transform sobre #pages):
   no se recalcula ninguna página ni texto, así que queda fluido aunque gires la rueda muy rápido.
   Cuando parás, se aplica el tamaño real UNA sola vez (sin salto: el punto bajo el mouse queda
   fijo) y las páginas visibles se redibujan nítidas, empezando por la que estás mirando. */
const MIN_ZOOM = 0.4, MAX_ZOOM = 4;
const Z = { active: false, base: 1, target: 1, visual: 1, ax: 0, ay: 0, oy: 0, idx: 0, fx: 0.5, left0: 0, sl0: 0, st0: 0, peH0: 0, raf: 0, lastInput: 0 };

const pagesEl = () => $('#pages');
const pageTop = d => d.offsetTop + (pagesEl()?.offsetTop || 0);

function pageIndexAt(y) {
  let lo = 0, hi = R.pages.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (R.pages[mid].offsetTop <= y) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function zoomTo(target, ax, ay) {
  const v = $('#viewer'), pe = pagesEl();
  if (!R.doc || !pe || !R.pages.length) return;
  target = clamp(target, MIN_ZOOM, MAX_ZOOM);
  if (!Z.active) {
    if (Math.abs(target - R.scale) < 0.001) return;
    if (ax == null) { ax = v.clientWidth / 2; ay = v.clientHeight / 2; }
    const oy = v.scrollTop + ay - pe.offsetTop;
    const idx = pageIndexAt(oy), d = R.pages[idx];
    Object.assign(Z, {
      active: true, base: R.scale, visual: 1, ax, ay, oy, idx,
      // fracción horizontal de la página que está bajo el mouse (0 = borde izq., 1 = borde der.)
      fx: clamp((v.scrollLeft + ax - pe.offsetLeft - d.offsetLeft) / d.offsetWidth, 0, 1),
      left0: d.offsetLeft, top0: d.offsetTop, fy: clamp((oy - d.offsetTop) / d.offsetHeight, 0, 1), sl0: v.scrollLeft, st0: v.scrollTop, peH0: pe.offsetHeight
    });
    R.zooming = true;
    hideToolbars();
    pe.style.transformOrigin = '0 0';
    pe.style.willChange = 'transform';
    // fija el ancho desplazable: si no, al achicar la imagen el navegador recorta el scroll horizontal
    pe.style.minWidth = Math.max(0, v.scrollWidth - pe.offsetLeft) + 'px';
  }
  Z.target = target;
  Z.lastInput = performance.now();
  $('#zoomLabel').textContent = Math.round(target * 100) + '%';
  if (!Z.raf) Z.raf = requestAnimationFrame(zoomFrame);
}

// Dónde va a quedar todo si el zoom terminara en el factor k (respecto del inicio):
//  - Si la página entra a lo ancho → centrada; si es más ancha que la ventana → sin espacio vacío a los costados.
//  - En vertical, lo que estaba en el centro de la pantalla queda en el centro.
// Se calcula con los mismos redondeos que va a usar el tamaño final, para que al terminar no se mueva ni 1 px.
const PAGE_GAP = 14;
function layoutTop(idx, s) {
  let y = 0;
  for (let i = 0; i < idx; i++) y += pageSize(i + 1).h * s + PAGE_GAP * s;
  return y;
}
function zoomPredict(k) {
  const v = $('#viewer'), pe = pagesEl();
  const s = Z.base * k;
  const vw = v.clientWidth; // ancho real de la ventana (pe puede estar estirado durante el gesto)
  const ws = pageSize(Z.idx + 1).w * s;
  let sl, left;
  if (ws <= vw) { sl = 0; left = (vw - ws) / 2; }
  else { sl = clamp(Z.fx * ws - Z.ax, 0, ws - vw); left = -sl; }
  const topN = layoutTop(Z.idx, s);
  const hN = pageSize(Z.idx + 1).h * s;
  const totalN = layoutTop(R.pages.length, s);
  const maxSt = Math.max(0, pe.offsetTop + totalN + 60 - v.clientHeight);
  const st = clamp(pe.offsetTop + topN + Z.fy * hN - Z.ay, 0, maxSt);
  return { sl, st, left, top: topN };
}

function zoomApplyVisual() {
  const pe = pagesEl();
  const k = Z.visual, p = zoomPredict(k);
  // la página del centro aparece exactamente donde va a quedar al terminar → no hay salto final
  const tx = p.left + $('#viewer').scrollLeft - Z.left0 * k;
  const ty = p.top - p.st - Z.top0 * k + $('#viewer').scrollTop;
  pe.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
}
function zoomFrame(now) {
  Z.raf = 0;
  if (!Z.active || !pagesEl()) return;
  const cur = Math.log(Z.visual), goal = Math.log(Z.target / Z.base);
  // se acerca al objetivo con suavidad (35% del camino por cuadro)
  const next = Math.abs(goal - cur) < 0.0004 ? goal : cur + (goal - cur) * 0.35;
  Z.visual = Math.exp(next);
  zoomApplyVisual();
  if (next !== goal || now - Z.lastInput < 140) Z.raf = requestAnimationFrame(zoomFrame);
  else zoomCommit();
}

function zoomCommit() {
  const v = $('#viewer'), pe = pagesEl();
  if (!pe || !R.doc) return zoomCancel();
  const s = Z.target;
  const p = zoomPredict(s / Z.base);
  pe.style.minWidth = '';
  pe.style.transform = '';
  pe.style.transformOrigin = '';
  pe.style.willChange = '';
  R.scale = s;
  for (let i = 0; i < R.pages.length; i++) {
    const pg = R.pages[i], sz = pageSize(i + 1);
    pg.style.width = (sz.w * s) + 'px';
    pg.style.height = (sz.h * s) + 'px';
    pg.style.setProperty('--scale-factor', s);
    pg.style.setProperty('--total-scale-factor', s);
  }
  v.scrollTop = p.st;
  v.scrollLeft = p.sl;
  Z.active = false;
  R.zooming = false;
  $('#zoomLabel').textContent = Math.round(s * 100) + '%';
  updateBook(R.file, { zoom: Math.round(s * 1000) / 1000 });
  api.setSettings({ zoom: Math.round(s * 1000) / 1000 });
  R.current = findCurrentPage();
  updatePageUI();

  // redibujar nítido: primero las páginas a la vista, de la más centrada hacia afuera
  const top = v.scrollTop - pe.offsetTop, bottom = top + v.clientHeight, mid = (top + bottom) / 2;
  R.pages
    .filter(p => p.offsetTop + p.offsetHeight > top - 200 && p.offsetTop < bottom + 200)
    .sort((a, b) => Math.abs(a.offsetTop + a.offsetHeight / 2 - mid) - Math.abs(b.offsetTop + b.offsetHeight / 2 - mid))
    .forEach(p => renderPage(+p.dataset.page));
  // y el resto de las cercanas, a medida que el observer las detecta
  R.observer.disconnect();
  R.pages.forEach(p => R.observer.observe(p));
}

function zoomFinishNow() {
  if (!Z.active) return;
  cancelAnimationFrame(Z.raf);
  Z.raf = 0;
  Z.visual = Z.target / Z.base;
  zoomCommit();
}

function zoomCancel() {
  cancelAnimationFrame(Z.raf);
  Z.raf = 0;
  Z.active = false;
  R.zooming = false;
  const pe = pagesEl();
  if (pe) { pe.style.transform = ''; pe.style.transformOrigin = ''; pe.style.willChange = ''; pe.style.minWidth = ''; }
}

function zoomBy(factor, ax, ay) {
  zoomTo((Z.active ? Z.target : R.scale) * factor, ax, ay);
}

function setScale(s) { zoomTo(s); }

function fitWidth() {
  const v = $('#viewer');
  zoomTo((v.clientWidth - 48) / pageSize(R.current).w);
}

/* --- Marcadores --- */
const bookmarkAt = p => R.book?.bookmarks.find(b => b.page === p);
const bmLabel = b => b.label || `Página ${b.page}`;

function toggleBookmark(page = R.current) {
  const ex = bookmarkAt(page);
  if (ex) {
    R.book.bookmarks = R.book.bookmarks.filter(b => b !== ex);
    toast('Marcador quitado');
  } else {
    R.book.bookmarks.push({ id: uid(), page, label: '', createdAt: Date.now() });
    toast(`🔖 Marcador en la página ${page}`);
  }
  saveAnnotations();
  refreshBookmarks();
}

function refreshBookmarks() {
  R.pages.forEach((d, i) => d.classList.toggle('bookmarked', !!bookmarkAt(i + 1)));
  updateBmBtn();
  renderPanel();
}

function updateBmBtn() {
  const on = !!bookmarkAt(R.current);
  const b = $('#bmBtn');
  b.classList.toggle('active', on);
  b.innerHTML = '🔖<span class="lbl"> ' + (on ? 'Marcada' : 'Marcar') + '</span>';
  b.title = on ? 'Quitar el marcador de esta página (Ctrl+D)' : 'Marcar esta página (Ctrl+D)';
}

async function renameBookmark(b) {
  const t = await promptText(`Nombre del marcador · página ${b.page}`, b.label, 'Ej: Capítulo 3, Para repasar…');
  if (t === null) return;
  b.label = t;
  saveAnnotations();
  renderPanel();
}

function toggleBookmarkMenu() {
  const pop = $('#popover');
  if (!pop.classList.contains('hidden') && pop.dataset.kind === 'bm') return hidePopover();
  const r = $('#bmMenuBtn').getBoundingClientRect();
  const list = R.book.bookmarks.slice().sort((a, b) => a.page - b.page);
  const html = `<div class="pop-title">Marcadores</div>` +
    (list.length
      ? list.map(b => `<div class="pop-item" data-page="${b.page}">🔖 <span>${esc(bmLabel(b))}</span><span class="pop-page">pág. ${b.page}</span></div>`).join('')
      : `<div class="pop-item" style="cursor:default;color:var(--muted)">Todavía no hay marcadores</div>`) +
    `<hr><div class="pop-item" data-act="toggle">${bookmarkAt(R.current) ? '✕ Quitar' : '＋ Agregar'} marcador en la página ${R.current}</div>`;
  showPopover(r.right - 260, r.bottom + 6, html, e => {
    if (e.type !== 'click') return;
    const it = e.target.closest('.pop-item');
    if (!it) return;
    if (it.dataset.page) { hidePopover(); scrollToPage(+it.dataset.page); }
    else if (it.dataset.act === 'toggle') { hidePopover(); toggleBookmark(); }
  });
  pop.dataset.kind = 'bm';
}

/* --- Subrayados --- */
function drawHighlights(page) {
  const div = R.pages[page - 1];
  const layer = div && $('.hlLayer', div);
  if (!layer) return;
  const hs = R.book.highlights.filter(h => h.page === page);
  layer.innerHTML = hs.map(h => {
    const rects = h.rects.map(r =>
      `<div class="hl" data-id="${h.id}" style="left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;background:var(--hl-${h.color})"></div>`
    ).join('');
    const f = h.rects[0];
    const badge = h.note ? `<div class="hl-note-badge" style="left:${f.x * 100}%;top:${f.y * 100}%">✎</div>` : '';
    return rects + badge;
  }).join('');
}

function selectionGroups(sel) {
  const range = sel.getRangeAt(0);
  const rects = [...range.getClientRects()].filter(r => r.width > 0.5 && r.height > 0.5);
  if (!rects.length) return [];
  const heights = rects.map(r => r.height).sort((a, b) => a - b);
  const median = heights[heights.length >> 1];
  const renderedPages = [...R.rendered.keys()].map(i => R.pages[i - 1]);
  const byPage = new Map();
  for (const rc of rects) {
    if (rc.height > median * 2.5) continue; // descarta rectángulos de contenedores
    const cx = rc.left + rc.width / 2, cy = rc.top + rc.height / 2;
    const pg = renderedPages.find(p => {
      const b = p.getBoundingClientRect();
      return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom;
    });
    if (!pg) continue;
    const pb = pg.getBoundingClientRect();
    const page = +pg.dataset.page;
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push({
      x: (rc.left - pb.left) / pb.width,
      y: (rc.top - pb.top) / pb.height,
      w: rc.width / pb.width,
      h: rc.height / pb.height
    });
  }
  return [...byPage.entries()].map(([page, rs]) => [page, mergeRects(rs)]);
}

function mergeRects(rs) {
  rs.sort((a, b) => a.y - b.y || a.x - b.x);
  const out = [];
  for (const r of rs) {
    const last = out[out.length - 1];
    const sameLine = last && Math.abs((last.y + last.h / 2) - (r.y + r.h / 2)) < Math.max(last.h, r.h) * 0.5;
    if (sameLine && r.x <= last.x + last.w + 0.015) {
      const x1 = Math.min(last.x, r.x), x2 = Math.max(last.x + last.w, r.x + r.w);
      const y1 = Math.min(last.y, r.y), y2 = Math.max(last.y + last.h, r.y + r.h);
      Object.assign(last, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    } else {
      out.push({ ...r });
    }
  }
  const round = n => Math.round(n * 10000) / 10000;
  return out.map(r => ({ x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) }));
}

function saveAnnotations() {
  updateBook(R.file, { highlights: R.book.highlights, notes: R.book.notes, bookmarks: R.book.bookmarks });
}

let lastSel = null; // { groups, text, at }: en táctil, al tocar un botón el iPhone puede borrar la selección
async function createHighlight(color, withNote) {
  const sel = window.getSelection();
  let groups, text;
  if (sel && !sel.isCollapsed && sel.toString().trim()) {
    groups = selectionGroups(sel);
    text = sel.toString().replace(/\s+/g, ' ').trim();
  } else if (lastSel && Date.now() - lastSel.at < 15000) {
    ({ groups, text } = lastSel);
  } else return;
  lastSel = null;
  sel?.removeAllRanges();
  hideToolbars();
  if (!groups.length) return;
  const created = groups.map(([page, rects]) => ({
    id: uid(), page, rects, text, color, note: '', createdAt: Date.now()
  }));
  R.book.highlights.push(...created);
  created.forEach(h => drawHighlights(h.page));
  saveAnnotations();
  renderPanel();
  if (withNote) await editHighlightNote(created[0]);
}

async function editHighlightNote(h) {
  const box = await modal({
    title: h.note ? 'Editar nota' : 'Agregar nota',
    body: `<div class="quote">${esc(h.text)}</div><textarea placeholder="Escribí tu nota… (Ctrl+Enter para guardar)">${esc(h.note)}</textarea>`,
    focus: 'textarea'
  });
  if (!box) return;
  h.note = $('textarea', box).value.trim();
  drawHighlights(h.page);
  saveAnnotations();
  renderPanel();
}

async function deleteHighlight(h) {
  if (h.note && !(await confirmBox('Borrar subrayado', 'Este subrayado tiene una nota. ¿Borrar los dos?', 'Borrar'))) return;
  R.book.highlights = R.book.highlights.filter(x => x.id !== h.id);
  drawHighlights(h.page);
  saveAnnotations();
  renderPanel();
}

async function editPageNote(n) {
  const isNew = !n;
  const page = n ? n.page : R.current;
  const box = await modal({
    title: (isNew ? 'Nueva nota' : 'Editar nota') + ` · página ${page}`,
    body: `<textarea placeholder="Escribí tu nota… (Ctrl+Enter para guardar)">${esc(n?.text || '')}</textarea>`,
    focus: 'textarea'
  });
  if (!box) return;
  const text = $('textarea', box).value.trim();
  if (!text) return;
  if (isNew) R.book.notes.push({ id: uid(), page, text, createdAt: Date.now() });
  else n.text = text;
  saveAnnotations();
  renderPanel();
}

/* --- Barras flotantes --- */
function placeFloating(el, x, y) {
  el.classList.remove('hidden');
  const r = el.getBoundingClientRect();
  el.style.left = clamp(x - r.width / 2, 8, innerWidth - r.width - 8) + 'px';
  el.style.top = (y - r.height - 10 < 60 ? y + 28 : y - r.height - 10) + 'px';
}
function hideToolbars() {
  $('#selToolbar').classList.add('hidden');
  $('#hlToolbar').classList.add('hidden');
  R.activeHl = null;
}

function onViewerMouseUp(e) {
  if (e.button !== 0) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim() && $('#viewer').contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      $('#hlToolbar').classList.add('hidden');
      placeFloating($('#selToolbar'), r.left + r.width / 2, r.top);
      return;
    }
    hideToolbars();
    const pg = e.target.closest('.pg');
    if (!pg || !R.book) return;
    const b = pg.getBoundingClientRect();
    const x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
    const page = +pg.dataset.page;
    const hit = R.book.highlights.slice().reverse().find(h => h.page === page &&
      h.rects.some(q => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h));
    if (hit) {
      R.activeHl = hit;
      placeFloating($('#hlToolbar'), e.clientX, e.clientY - 6);
    }
  }, 0);
}

/* --- Panel de notas --- */
function renderPanel() {
  if (!R.book) return;
  const items = [];
  const f = R.filter;
  const addHl = h => items.push({ kind: 'hl', page: h.page, at: h.createdAt, order: 1, h });
  if (f === 'all' || f === 'bm') R.book.bookmarks.forEach(b => items.push({ kind: 'bm', page: b.page, at: b.createdAt, order: 0, b }));
  if (f === 'all' || f === 'hl') R.book.highlights.forEach(addHl);
  if (f === 'note') R.book.highlights.filter(h => h.note).forEach(addHl);
  if (f === 'all' || f === 'note') R.book.notes.forEach(n => items.push({ kind: 'note', page: n.page, at: n.createdAt, order: 2, n }));
  items.sort((a, b) => a.page - b.page || a.order - b.order || a.at - b.at);

  const list = $('#annList');
  if (!items.length) {
    list.innerHTML = `<div class="ann-empty">${{
      all: 'Todavía no hay marcadores, subrayados ni notas.<br><br>Seleccioná texto en el libro para subrayarlo, o tocá "🔖 Marcar" para guardar la página.',
      hl: 'Seleccioná texto en el libro para subrayarlo.',
      note: 'Sin notas todavía. Usá el botón de abajo o seleccioná texto → "Nota".',
      bm: 'Sin marcadores todavía.<br><br>Tocá "🔖 Marcar" arriba (o Ctrl+D) para marcar la página en la que estás.'
    }[f]}</div>`;
    updatePageUI();
    return;
  }
  list.innerHTML = items.map(it => {
    if (it.kind === 'bm') {
      const b = it.b;
      return `<div class="ann bm" data-kind="bm" data-id="${b.id}" data-page="${b.page}" style="border-left-color:var(--accent)">
        <span class="bm-icon">🔖</span>
        <div class="bm-body"><div class="bm-label">${esc(bmLabel(b))}</div><div class="bm-page">${b.label ? `Página ${b.page}` : 'Tocá ✎ para ponerle nombre'}</div></div>
        <span class="ann-acts"><button class="icon-btn" data-act="edit" title="Cambiar nombre">✎</button><button class="icon-btn" data-act="del" title="Quitar">✕</button></span>
      </div>`;
    }
    if (it.kind === 'hl') {
      const h = it.h;
      return `<div class="ann" data-kind="hl" data-id="${h.id}" data-page="${h.page}" style="border-left-color:var(--hl-${h.color})">
        <div class="ann-top"><span>Pág. ${h.page} · Subrayado</span>
          <span class="ann-acts"><button class="icon-btn" data-act="edit" title="Nota">✎</button><button class="icon-btn" data-act="del" title="Borrar">✕</button></span></div>
        <div class="ann-quote">“${esc(h.text)}”</div>
        ${h.note ? `<div class="ann-note">${esc(h.note)}</div>` : ''}
      </div>`;
    }
    const n = it.n;
    return `<div class="ann page-note" data-kind="note" data-id="${n.id}" data-page="${n.page}" style="border-left-color:var(--accent)">
      <div class="ann-top"><span>Pág. ${n.page} · Nota</span>
        <span class="ann-acts"><button class="icon-btn" data-act="edit" title="Editar">✎</button><button class="icon-btn" data-act="del" title="Borrar">✕</button></span></div>
      <div class="ann-note">${esc(n.text)}</div>
    </div>`;
  }).join('');
  updatePageUI();
}

function exportMarkdown() {
  const b = R.book;
  const pages = new Map();
  const add = (p, s) => { if (!pages.has(p)) pages.set(p, []); pages.get(p).push(s); };
  b.highlights.slice().sort((x, y) => x.page - y.page || x.createdAt - y.createdAt)
    .forEach(h => add(h.page, `> ${h.text}${h.note ? `\n\n**Nota:** ${h.note}` : ''}`));
  b.notes.slice().sort((x, y) => x.page - y.page || x.createdAt - y.createdAt)
    .forEach(n => add(n.page, `**Nota:** ${n.text}`));
  let md = `# ${b.title}\n\n_Notas exportadas el ${new Date().toLocaleDateString('es')}_\n\n`;
  if (b.bookmarks?.length) {
    md += `## Marcadores\n\n${b.bookmarks.slice().sort((x, y) => x.page - y.page).map(m => `- ${bmLabel(m)} — página ${m.page}`).join('\n')}\n\n`;
  }
  [...pages.keys()].sort((x, y) => x - y).forEach(p => { md += `## Página ${p}\n\n${pages.get(p).join('\n\n')}\n\n`; });
  return md;
}

function bindReader() {
  const viewer = $('#viewer');
  let raf = 0;
  viewer.addEventListener('scroll', () => {
    if (!$('#selToolbar').classList.contains('hidden') || !$('#hlToolbar').classList.contains('hidden')) hideToolbars();
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!R.doc) return;
      const p = findCurrentPage();
      if (p !== R.current) { R.current = p; updatePageUI(); saveProgress(); }
    });
  });
  viewer.addEventListener('mousedown', e => {
    const tl = e.target.closest('.textLayer');
    if (tl) tl.classList.add('selecting');
  });
  document.addEventListener('mouseup', () => $$('.textLayer.selecting').forEach(t => t.classList.remove('selecting')));
  viewer.addEventListener('mouseup', onViewerMouseUp);

  // Ctrl + rueda / pellizco en touchpad
  let lastCtrlWheel = 0;
  viewer.addEventListener('wheel', e => {
    if (!R.doc) return;
    const now = performance.now();
    if (!e.ctrlKey) {
      // Al soltar Ctrl la rueda/touchpad suele seguir girando un poquito: esos últimos
      // movimientos se ignoran para que la página no suba ni baje después del zoom.
      if (now - lastCtrlWheel < 600) { e.preventDefault(); return; }
      zoomFinishNow(); // scroll normal: termina el zoom primero
      return;
    }
    lastCtrlWheel = now;
    e.preventDefault();
    const delta = clamp(e.deltaY * (e.deltaMode === 1 ? 33 : 1), -300, 300);
    const speed = Math.abs(delta) >= 40 ? 0.0018 : 0.01; // rueda del mouse vs. touchpad
    zoomBy(Math.exp(-delta * speed)); // siempre anclado al centro de la pantalla: lo que ves en el medio queda en el medio
  }, { passive: false });

  $('#backBtn').onclick = closeBook;
  $('#prevBtn').onclick = () => scrollToPage(R.current - 1);
  $('#nextBtn').onclick = () => scrollToPage(R.current + 1);
  $('#pageInput').onchange = e => scrollToPage(parseInt(e.target.value, 10) || 1);
  $('#pageInput').onkeydown = e => { if (e.key === 'Enter') { e.target.blur(); scrollToPage(parseInt(e.target.value, 10) || 1); } };
  $('#zoomIn').onclick = () => zoomBy(1.2);
  $('#zoomOut').onclick = () => zoomBy(1 / 1.2);
  $('#fitBtn').onclick = fitWidth;
  $('#bmBtn').onclick = () => toggleBookmark();
  $('#bmMenuBtn').onclick = toggleBookmarkMenu;
  $('#themeBtn').onclick = () => {
    const i = (THEMES.findIndex(t => t.id === document.body.dataset.theme) + 1) % THEMES.length;
    applyTheme(THEMES[i].id);
    api.setSettings({ theme: THEMES[i].id });
  };
  $('#panelBtn').onclick = () => {
    const p = $('#panel');
    p.classList.toggle('collapsed');
    api.setSettings({ panel: !p.classList.contains('collapsed') });
  };

  $('.tabs').onclick = e => {
    const t = e.target.closest('.tab');
    if (!t) return;
    $$('.tab').forEach(x => x.classList.toggle('active', x === t));
    R.filter = t.dataset.filter;
    renderPanel();
  };
  $('#annList').onclick = e => {
    const el = e.target.closest('.ann');
    if (!el) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (el.dataset.kind === 'bm') {
      const b = R.book.bookmarks.find(x => x.id === el.dataset.id);
      if (!b) return;
      if (act === 'edit') renameBookmark(b);
      else if (act === 'del') toggleBookmark(b.page);
      else scrollToPage(b.page);
    } else if (el.dataset.kind === 'hl') {
      const h = R.book.highlights.find(x => x.id === el.dataset.id);
      if (!h) return;
      if (act === 'edit') editHighlightNote(h);
      else if (act === 'del') deleteHighlight(h);
      else scrollToPage(h.page, h.id);
    } else {
      const n = R.book.notes.find(x => x.id === el.dataset.id);
      if (!n) return;
      if (act === 'edit') editPageNote(n);
      else if (act === 'del') {
        confirmBox('Borrar nota', '¿Borrar esta nota?', 'Borrar').then(ok => {
          if (!ok) return;
          R.book.notes = R.book.notes.filter(x => x.id !== n.id);
          saveAnnotations();
          renderPanel();
        });
      } else scrollToPage(n.page);
    }
  };
  $('#addNoteBtn').onclick = () => editPageNote(null);
  $('#exportBtn').onclick = async () => {
    if (!R.book.highlights.length && !R.book.notes.length && !R.book.bookmarks.length) return toast('No hay notas para exportar');
    if (await api.exportNotes(R.file, exportMarkdown())) toast('Notas exportadas');
  };

  // Barras flotantes (mousedown + preventDefault para no perder la selección)
  $('#selToolbar').addEventListener('mousedown', e => e.preventDefault());
  $('#selToolbar').addEventListener('click', e => {
    const dot = e.target.closest('.dot');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (dot) createHighlight(dot.dataset.color, false);
    else if (act === 'note') createHighlight('amarillo', true);
    else if (act === 'copy') {
      navigator.clipboard.writeText(window.getSelection().toString());
      window.getSelection().removeAllRanges();
      hideToolbars();
      toast('Texto copiado');
    }
  });
  $('#hlToolbar').addEventListener('mousedown', e => e.preventDefault());
  $('#hlToolbar').addEventListener('click', e => {
    const h = R.activeHl;
    if (!h) return;
    const dot = e.target.closest('.dot');
    const act = e.target.closest('[data-act]')?.dataset.act;
    hideToolbars();
    if (dot) {
      h.color = dot.dataset.color;
      drawHighlights(h.page);
      saveAnnotations();
      renderPanel();
    } else if (act === 'note') editHighlightNote(h);
    else if (act === 'delete') deleteHighlight(h);
  });

  document.addEventListener('keydown', e => {
    if ($('#reader').classList.contains('hidden') || !$('#modal').classList.contains('hidden')) return;
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.key === 'Escape') { hideToolbars(); window.getSelection().removeAllRanges(); return; }
    if (e.ctrlKey && (e.key === '+' || e.key === '=')) { e.preventDefault(); zoomBy(1.2); }
    else if (e.ctrlKey && e.key === '-') { e.preventDefault(); zoomBy(1 / 1.2); }
    else if (e.ctrlKey && e.key === '0') { e.preventDefault(); fitWidth(); }
    else if (typing) return;
    else if (e.ctrlKey && e.key.toLowerCase() === 'd') { e.preventDefault(); toggleBookmark(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); scrollToPage(R.current + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); scrollToPage(R.current - 1); }
  });

  window.addEventListener('beforeunload', saveProgressNow);
}

function applyTheme(id) {
  document.body.dataset.theme = id;
  const [ic, ...rest] = (THEMES.find(t => t.id === id) || THEMES[0]).label.split(' ');
  $('#themeBtn').innerHTML = ic + '<span class="lbl"> ' + rest.join(' ') + '</span>';
}

/* =====================================================================
   Inicio
   ===================================================================== */
async function init() {
  await cloud.getSession();
  if (IS_WEB) {
    document.body.classList.add('web');
    if (!cloud.user()) await loginScreen();
  }
  DB = await api.getData();
  applyTheme(DB.settings.theme || 'claro');
  if (DB.settings.sort) $('#sort').value = DB.settings.sort;
  if (DB.settings.panel === false) $('#panel').classList.add('collapsed');
  if (IS_WEB || window.innerWidth < 760) $('#panel').classList.add('collapsed');
  bindLibrary();
  bindReader();
  bindTouch();
  renderLibrary();
  initCloud();
}
init();

/* =====================================================================
   NUBE: cuenta y sincronización (compu ↔ nube ↔ celu)
   Regla simple: por cada libro gana la versión modificada más recientemente.
   ===================================================================== */
function loginForm(subtitle) {
  return `<p style="color:var(--muted);margin-bottom:12px">${subtitle}</p>
    <input type="email" id="lgEmail" placeholder="Email" autocomplete="username" style="width:100%;margin-bottom:8px">
    <input type="password" id="lgPass" placeholder="Contraseña (mínimo 6 caracteres)" autocomplete="current-password" style="width:100%">
    <label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px;color:var(--muted)">
      <input type="checkbox" id="lgNew"> Es la primera vez: crear mi cuenta
    </label>
    <div id="lgErr" style="color:#c0392b;margin-top:10px;font-size:13px;min-height:18px"></div>`;
}

async function doLogin(box) {
  const email = $('#lgEmail', box).value.trim(), pass = $('#lgPass', box).value;
  if (!email || !pass) throw new Error('Completá el email y la contraseña.');
  if ($('#lgNew', box).checked) {
    const r = await cloud.signUp(email, pass);
    if (!r.session) throw new Error('¡Cuenta creada! Te mandamos un email: tocá el enlace para confirmarla y después entrá acá (sin marcar "primera vez").');
  } else {
    await cloud.signIn(email, pass);
  }
}

// Diálogo de conexión (compu). Devuelve true si quedó conectado.
async function loginDialog() {
  for (;;) {
    const box = await modal({ title: '☁ Conectar con la nube', okText: 'Conectar',
      body: loginForm('Con esta cuenta vas a entrar también desde el celu. Tus libros y notas se suben a un espacio privado: sólo vos los ves.') });
    if (!box) return false;
    try { await doLogin(box); toast('Conectado ✓'); return true; }
    catch (e) { await modal({ title: 'Atención', body: `<p>${esc(e.message)}</p>`, okText: 'Volver', cancelText: '' }); }
  }
}

// Pantalla de entrada (celu): sin cuenta no hay libros para mostrar
function loginScreen() {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'login-screen';
    wrap.innerHTML = `<div class="login-card">
      <div class="login-logo">📚</div><h2>Mi Biblioteca</h2>
      ${loginForm('Entrá con la misma cuenta que conectaste en la app de tu compu.')}
      <button class="btn primary block" id="lgGo" style="margin-top:6px">Entrar</button></div>`;
    document.body.appendChild(wrap);
    const go = async () => {
      const b = $('#lgGo', wrap);
      b.disabled = true; b.textContent = 'Entrando…'; $('#lgErr', wrap).textContent = '';
      try { await doLogin(wrap); wrap.remove(); resolve(); return; }
      catch (e) { $('#lgErr', wrap).textContent = e.message; }
      b.disabled = false; b.textContent = 'Entrar';
    };
    $('#lgGo', wrap).onclick = go;
    wrap.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  });
}

const SYNC = { busy: false, again: false, last: 0, state: 'off', msg: '' };
function setSync(state, msg = '') { SYNC.state = state; SYNC.msg = msg; renderCloudBox(); }
const scheduleCloudSync = debounce(() => cloudSync(), 4000);

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  return m < 1 ? 'recién' : m < 60 ? `hace ${m} min` : `hace ${Math.round(m / 60)} h`;
}

function renderCloudBox() {
  const el = $('#cloudBox');
  if (!el) return;
  const u = cloud.user();
  if (!u) {
    el.innerHTML = IS_WEB ? '' : `<button class="btn block cloud-btn" data-act="login">☁ Conectar (para leer en el celu)</button>`;
    return;
  }
  const status = IS_WEB ? 'Sincronizado con tu compu'
    : SYNC.state === 'busy' ? `⏳ ${esc(SYNC.msg || 'Sincronizando…')}`
    : SYNC.state === 'error' ? `⚠ ${esc(SYNC.msg)}`
    : SYNC.last ? `✓ Sincronizado ${ago(SYNC.last)}` : '';
  el.innerHTML = `<div class="cloud-user" title="${esc(u.email)}">☁ ${esc(u.email)}</div>
    <div class="cloud-status ${SYNC.state === 'error' ? 'err' : ''}">${status}</div>
    <div class="cloud-acts">
      <button class="icon-btn" data-act="sync" title="${IS_WEB ? 'Actualizar' : 'Sincronizar ahora'}">⟳</button>
      <button class="icon-btn" data-act="logout" title="Cerrar sesión">⎋</button>
    </div>`;
}

async function cloudSync() {
  if (IS_WEB || !cloud.user()) return;
  if (SYNC.busy) { SYNC.again = true; return; }
  SYNC.busy = true;
  setSync('busy', 'Sincronizando…');
  try {
    // categorías: gana la lista cambiada más recientemente
    const prefs = await cloud.getPrefs();
    const localTs = DB.categoriesUpdatedAt || 0;
    if (prefs && prefs.updated_at > localTs) {
      const fresh = await api.setCategories(prefs.categories, prefs.updated_at);
      DB.categories = fresh.categories;
      DB.categoriesUpdatedAt = prefs.updated_at;
      for (const [f, b] of Object.entries(fresh.books)) if (DB.books[f]) DB.books[f].categories = b.categories;
    } else if (!prefs || localTs > prefs.updated_at) {
      const ts = localTs || Date.now();
      await cloud.setPrefs(DB.categories, ts);
      if (!localTs) { DB.categoriesUpdatedAt = ts; api.setMeta({ categoriesUpdatedAt: ts }); }
    }

    const remote = new Map((await cloud.listBooks()).map(r => [r.id, r]));
    const list = books();
    let n = 0, tooBig = 0;
    for (const { file, b } of list) {
      n++;
      if (!b.cloudId) {
        b.cloudId = await api.hashBook(file); // la app calcula la huella y el tamaño
        const fresh = (await api.getData()).books[file];
        if (fresh) b.size = fresh.size;
      }
      const id = b.cloudId;
      if (!id) continue;
      const r = remote.get(id);
      const lu = b.updatedAt || 0;
      if (r && r.updated_at > lu) {
        if (file === R.file) continue; // no tocar el libro abierto; se actualiza en la próxima vuelta
        const rb = cloud.rowToBook(r), patch = { updatedAt: r.updated_at };
        cloud.SYNC_FIELDS.forEach(k => { patch[k] = rb[k]; });
        await updateBook(file, patch);
      } else if (!r || lu > r.updated_at) {
        const stamp = lu || b.addedAt || Date.now();
        await cloud.upsertBook(id, { ...b, updatedAt: stamp });
        if (!lu) await updateBook(file, { updatedAt: stamp });
      }
      if (!r?.has_pdf) {
        if ((b.size || 0) > cloud.MAX_PDF_BYTES) { tooBig++; continue; }
        setSync('busy', `Subiendo libros a la nube… ${n} de ${list.length}`);
        await cloud.uploadPdf(id, await api.readPdf(file));
        await cloud.setFlags(id, { has_pdf: true, size: b.size || null });
      }
      if (!r?.has_thumb && b.thumb) {
        const url = await api.getThumb(file);
        if (url) {
          await cloud.uploadThumb(id, await (await fetch(url)).blob());
          await cloud.setFlags(id, { has_thumb: true });
        }
      }
    }
    SYNC.last = Date.now();
    if (tooBig) setSync('error', `${tooBig} libro(s) pesan más de 50 MB y no se pueden subir`);
    else setSync('ok');
  } catch (e) {
    console.warn('Sincronización', e);
    setSync('error', cloud.errMsg(e));
  } finally {
    SYNC.busy = false;
  }
  if (!$('#library').classList.contains('hidden')) renderLibrary();
  if (SYNC.again) { SYNC.again = false; cloudSync(); }
}

function initCloud() {
  renderCloudBox();
  $('#cloudBox')?.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'login') { if (await loginDialog()) { renderCloudBox(); cloudSync(); } }
    else if (act === 'sync') { if (IS_WEB) { await rescan(); toast('Biblioteca actualizada'); } else cloudSync(); }
    else if (act === 'logout') {
      const msg = IS_WEB ? '¿Salir de tu cuenta en este dispositivo?'
        : '¿Desconectar la nube? Tus libros siguen en la compu, pero dejan de sincronizarse con el celu.';
      if (!(await confirmBox('Cerrar sesión', msg, 'Salir'))) return;
      await cloud.signOut();
      if (IS_WEB) location.reload(); else { SYNC.last = 0; setSync('off'); }
    }
  });
  if (!IS_WEB) {
    cloud.onAuth(() => renderCloudBox());
    if (cloud.user()) cloudSync();
    setInterval(() => { if (cloud.user()) cloudSync(); }, 120000);
    window.addEventListener('focus', () => { if (cloud.user() && Date.now() - SYNC.last > 20000) cloudSync(); });
  } else {
    // en el celu: al volver a la app, traer lo último (si estás en la biblioteca)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !$('#library').classList.contains('hidden')) rescan();
    });
  }
}

/* =====================================================================
   TÁCTIL (celu / tablet): selección, pellizco para zoom, menú lateral
   ===================================================================== */
function bindTouch() {
  const viewer = $('#viewer');

  // Seleccionar texto con el dedo → barra de subrayado DEBAJO de la selección
  // (arriba queda el menú propio del iPhone: Copiar, Buscar…)
  let hideT = null;
  document.addEventListener('selectionchange', debounce(() => {
    if ($('#reader').classList.contains('hidden')) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim() && viewer.contains(sel.anchorNode)) {
      clearTimeout(hideT);
      lastSel = { groups: selectionGroups(sel), text: sel.toString().replace(/\s+/g, ' ').trim(), at: Date.now() };
      if (!IS_TOUCH) return; // con mouse se muestra al soltar el botón
      const r = sel.getRangeAt(0).getBoundingClientRect();
      const tb = $('#selToolbar');
      $('#hlToolbar').classList.add('hidden');
      tb.classList.remove('hidden');
      const tr = tb.getBoundingClientRect();
      tb.style.left = clamp(r.left + r.width / 2 - tr.width / 2, 8, innerWidth - tr.width - 8) + 'px';
      tb.style.top = clamp(r.bottom + 34, 60, innerHeight - tr.height - 12) + 'px';
    } else if (IS_TOUCH) {
      clearTimeout(hideT);
      hideT = setTimeout(() => $('#selToolbar').classList.add('hidden'), 400);
    }
  }, 200));

  // Pellizcar con dos dedos = zoom (anclado al centro, igual que en la compu)
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  let pinch = null;
  viewer.addEventListener('touchstart', e => {
    if (e.touches.length === 2 && R.doc) pinch = { d0: dist(e.touches), s0: Z.active ? Z.target : R.scale };
  }, { passive: true });
  viewer.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    zoomTo(pinch.s0 * dist(e.touches) / pinch.d0);
  }, { passive: false });
  viewer.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });
  // que Safari no agrande la página entera con el pellizco
  ['gesturestart', 'gesturechange'].forEach(ev => document.addEventListener(ev, e => e.preventDefault()));

  // Menú lateral (pantallas chicas)
  $('#menuBtn').onclick = () => document.body.classList.toggle('side-open');
  $('#sideShade').onclick = () => document.body.classList.remove('side-open');
  $('.sidebar').addEventListener('click', e => {
    if (e.target.closest('li[data-type]') && !e.target.closest('[data-act]')) document.body.classList.remove('side-open');
  });
  $('#panelClose').onclick = () => $('#panel').classList.add('collapsed');
}
