// Conexión con la nube (Supabase): cuenta, libros, notas y PDFs.
// Lo usan la app de la compu (para sincronizar) y la versión web del celu.
// La clave "publishable" es pública por diseño: la seguridad la dan las reglas (RLS) de la base,
// que sólo dejan a cada usuario ver y modificar sus propios datos.
const SUPABASE_URL = 'https://qhqutzenbagjlzoferdm.supabase.co';
const SUPABASE_KEY = 'sb_publishable_RyXBtRJ301PHyIreRzlItg_qSETiQlt';
const BUCKET = 'libros';
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'mi-biblioteca-auth' }
});

let session = null;
const listeners = new Set();
export const onAuth = fn => { listeners.add(fn); return () => listeners.delete(fn); };
sb.auth.onAuthStateChange((_ev, s) => { session = s; listeners.forEach(fn => fn(s)); });

export async function getSession() {
  const { data } = await sb.auth.getSession();
  session = data.session;
  return session;
}
export const user = () => session?.user || null;
const uid = () => session?.user?.id;

export function errMsg(e) {
  const m = e?.message || String(e);
  if (/Invalid login credentials/i.test(m)) return 'Email o contraseña incorrectos.';
  if (/Email not confirmed/i.test(m)) return 'Todavía no confirmaste tu email: revisá tu correo (y la carpeta de spam) y tocá el enlace.';
  if (/already registered/i.test(m)) return 'Ese email ya tiene cuenta. Usá "Entrar".';
  if (/Password should be at least/i.test(m)) return 'La contraseña tiene que tener al menos 6 caracteres.';
  if (/rate limit/i.test(m)) return 'Demasiados intentos seguidos. Esperá un rato y probá de nuevo.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'No hay conexión a internet.';
  return m;
}

export async function signIn(email, password) {
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(errMsg(error));
  session = data.session;
  return session;
}
export async function signUp(email, password) {
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) throw new Error(errMsg(error));
  session = data.session; // null si hay que confirmar el email
  return data;
}
export async function signOut() { await sb.auth.signOut(); session = null; }

/* --- Datos ---
   Campos que se sincronizan entre dispositivos. El zoom NO: cada pantalla tiene el suyo. */
export const SYNC_FIELDS = ['title', 'categories', 'lastPage', 'totalPages', 'highlights', 'notes', 'bookmarks', 'addedAt', 'lastOpened'];

export function rowToBook(r) {
  return {
    title: r.title, categories: r.categories || [], lastPage: r.last_page, totalPages: r.total_pages,
    highlights: r.highlights || [], notes: r.notes || [], bookmarks: r.bookmarks || [],
    addedAt: r.added_at, lastOpened: r.last_opened, updatedAt: r.updated_at,
    size: r.size, hasPdf: r.has_pdf, hasThumb: r.has_thumb, deleted: r.deleted
  };
}
export function bookToRow(id, b) {
  return {
    user_id: uid(), id, title: b.title, categories: b.categories || [], last_page: b.lastPage || 1,
    total_pages: b.totalPages || 0, highlights: b.highlights || [], notes: b.notes || [],
    bookmarks: b.bookmarks || [], added_at: b.addedAt || Date.now(), last_opened: b.lastOpened || 0,
    updated_at: b.updatedAt || Date.now()
  };
}

export async function listBooks() {
  const { data, error } = await sb.from('books').select('*');
  if (error) throw new Error(errMsg(error));
  return data;
}
export async function upsertBook(id, b, extra = {}) {
  const { error } = await sb.from('books').upsert({ ...bookToRow(id, b), ...extra });
  if (error) throw new Error(errMsg(error));
}
export async function setFlags(id, flags) {
  const { error } = await sb.from('books').update(flags).eq('user_id', uid()).eq('id', id);
  if (error) throw new Error(errMsg(error));
}
export async function getPrefs() {
  const { data, error } = await sb.from('prefs').select('*').maybeSingle();
  if (error) throw new Error(errMsg(error));
  return data;
}
export async function setPrefs(categories, updatedAt) {
  const { error } = await sb.from('prefs').upsert({ user_id: uid(), categories, updated_at: updatedAt });
  if (error) throw new Error(errMsg(error));
}

/* --- Archivos --- */
const pdfPath = id => `${uid()}/${id}.pdf`;
const thumbPath = id => `${uid()}/${id}.jpg`;

export async function uploadPdf(id, bytes) {
  const { error } = await sb.storage.from(BUCKET).upload(pdfPath(id), new Blob([bytes], { type: 'application/pdf' }),
    { upsert: true, contentType: 'application/pdf' });
  if (error) throw new Error(errMsg(error));
}
export async function uploadThumb(id, blob) {
  const { error } = await sb.storage.from(BUCKET).upload(thumbPath(id), blob, { upsert: true, contentType: 'image/jpeg' });
  if (error) throw new Error(errMsg(error));
}
export async function downloadPdf(id) {
  const { data, error } = await sb.storage.from(BUCKET).download(pdfPath(id));
  if (error) throw new Error(errMsg(error));
  return new Uint8Array(await data.arrayBuffer());
}
export async function thumbUrls(ids) {
  if (!ids.length) return {};
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(ids.map(thumbPath), 60 * 60 * 24 * 7);
  if (error) throw new Error(errMsg(error));
  const out = {};
  data.forEach((d, i) => { if (d.signedUrl) out[ids[i]] = d.signedUrl; });
  return out;
}
