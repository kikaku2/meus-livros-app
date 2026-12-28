'use strict';
/* Meus Livros — núcleo único (APK Android via WebView + PWA iPhone).
   Dados só no aparelho (IndexedDB, com fallback localStorage).
   Internet só na busca de capa/dados (Open Library, sem conta/chave). */

const GENRE_PRESETS = ['Romance','Fantasia','Ficção científica','Distopia','Terror','Suspense','Mistério','Drama','Comédia','Aventura','Clássico','Biografia','História','Filosofia','Psicologia','Autoajuda','Negócios','Ciência','Poesia','Contos','Young Adult','HQ/Mangá','Religião','Infantil','Não ficção'];
const STATUS = { lido:'Lido', lendo:'Lendo', quero:'Quero ler' };
const STATUS_RANK = { quero:0, lendo:1, lido:2 };

/* ---------- lógica pura (testável em Node) ---------- */
function normalize(s){
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g,'')
    .toLowerCase().replace(/[™®]/g,'').replace(/\s+/g,' ').trim();
}
function normalizeIsbn(s){ return String(s == null ? '' : s).replace(/[^0-9Xx]/g,'').toUpperCase(); }
function parseRating(v){
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' && !/^\s*\d{1,2}([.,]\d+)?\s*$/.test(v)) return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',','.'));
  if (!isFinite(n) || n < 0 || n > 10) return null;
  return Math.round(n * 10) / 10;
}
function escHtml(s){
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
/* Data local AAAA-MM-DD (toISOString é UTC: depois das 21h no Brasil
   já seria "amanhã"). */
function localDateStr(d){
  const x = d ? new Date(d) : new Date();
  const pad = n => String(n).padStart(2, '0');
  return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
}
function isValidDateStr(s){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}
/* Capa vinda de fora: só https e data URL raster com teto — fecha
   javascript:/data:image/svg+xml (XSS) via arquivo importado. */
const MAX_COVER_DATA = 2000000;
function validCoverUrl(u){
  const s = String(u || '').trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
}
function validCoverData(u){
  const s = typeof u === 'string' ? u : '';
  return s.length <= MAX_COVER_DATA &&
    /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(s) ? s : '';
}
/* ISBN canônico: ISBN-10 vira ISBN-13 (978 + dígito verificador),
   para a mesma edição não duplicar entre formatos. */
function isbnCanonical(s){
  const raw = normalizeIsbn(s);
  if (/^97[89]\d{10}$/.test(raw)) return raw;
  if (/^\d{9}[\dX]$/.test(raw)){
    const core = '978' + raw.slice(0, 9);
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1);
    return core + String((10 - (sum % 10)) % 10);
  }
  return '';
}
function fmtRating(n){ return n == null ? '—' : String(n.toFixed(1)).replace('.',','); }
function parseIntOrNull(v){
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' && !/^\s*\d+\s*$/.test(v)) return null;
  const n = typeof v === 'number' ? Math.trunc(v) : parseInt(String(v).trim(), 10);
  return isFinite(n) && n > 0 && n <= 100000 ? n : null;
}
function progressPct(book){
  const total = parseIntOrNull(book.pages), cur = parseIntOrNull(book.currentPage);
  if (!total || cur == null) return null;
  return Math.max(0, Math.min(100, Math.round(cur / total * 100)));
}
function dedupeKey(book){
  const isbn = isbnCanonical(book.isbn);
  if (isbn) return 'isbn:' + isbn;
  /* Sem autor não mescla por título: livros diferentes com o mesmo
     título (ex.: "1984" de outro autor) não podem virar um só. */
  if (!normalize(book.author)) return '';
  return 'ta:' + normalize(book.title) + '|' + normalize(book.author);
}
function titleAuthorKey(book){
  if (!normalize(book.author)) return '';
  return 'ta:' + normalize(book.title) + '|' + normalize(book.author);
}
function sanitizeBook(raw, now, issues){
  const warn = code => { if (issues) issues.push(code); };
  if (!raw || !String(raw.title || raw.name || '').trim()) return null;
  let status;
  if (raw.status === undefined || raw.status === null || raw.status === '') status = 'lido';
  else {
    status = normalizeStatus(raw.status);
    if (!status){ warn('status'); return null; }
  }
  const rawId = String(raw.id || '');
  const rating = status === 'quero' ? null : parseRating(raw.rating);
  if (status !== 'quero' && raw.rating !== undefined && raw.rating !== null &&
      raw.rating !== '' && rating === null) warn('rating');
  const finished = status === 'lido' && raw.finishedDate ? String(raw.finishedDate) : '';
  if (finished && !isValidDateStr(finished)) warn('date');
  const coverUrl = validCoverUrl(raw.coverUrl);
  if (raw.coverUrl && !coverUrl) warn('cover');
  const coverData = validCoverData(raw.coverData);
  if (raw.coverData && !coverData) warn('cover');
  const year = parseIntOrNull(raw.year);
  const b = {
    id: /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId
      : ('b' + Math.random().toString(36).slice(2,10) + Date.now().toString(36)),
    title: String(raw.title || raw.name).trim().slice(0, 300),
    author: String(raw.author || '').trim().slice(0, 200),
    status,
    rating,
    genres: sanitizeGenres(raw.genres),
    pages: parseIntOrNull(raw.pages),
    currentPage: status === 'lendo' ? parseIntOrNull(raw.currentPage) : null,
    finishedDate: finished && isValidDateStr(finished) ? finished : '',
    comment: String(raw.comment || '').trim().slice(0, 5000),
    publisher: String(raw.publisher || '').trim().slice(0, 200),
    year: year && year <= 2100 ? year : null,
    isbn: String(raw.isbn || '').trim().slice(0, 32),
    coverUrl,
    coverData,
    createdAt: raw.createdAt || now || new Date().toISOString(),
    updatedAt: raw.updatedAt || now || new Date().toISOString()
  };
  if (b.currentPage != null && b.pages && b.currentPage > b.pages) b.currentPage = b.pages;
  return b;
}
function normalizeStatus(s){
  const n = normalize(s);
  if (['lido','lidos','read','finished','terminado'].includes(n)) return 'lido';
  if (['lendo','reading','em leitura'].includes(n)) return 'lendo';
  if (['quero','quero ler','wishlist','want'].includes(n)) return 'quero';
  return null;
}
function sanitizeGenres(g){
  let arr = [];
  if (Array.isArray(g)) arr = g;
  else if (typeof g === 'string') arr = g.split(',');
  const out = [], seen = new Set();
  for (const item of arr){
    const clean = String(item || '').trim().slice(0, 60);
    if (!clean) continue;
    const preset = GENRE_PRESETS.find(p => normalize(p) === normalize(clean));
    const val = preset || clean;
    const key = normalize(val);
    if (!seen.has(key) && out.length < 12){ seen.add(key); out.push(val); }
  }
  return out;
}
/* Junta importados sem duplicar: preenche vazios, nunca apaga
   nota/comentário existentes, situação só avança. */
function mergeBooks(existing, incomingRaw){
  const books = existing.map(b => ({...b, genres:[...(b.genres||[])]}));
  const byKey = new Map(), byTitleAuthor = new Map(), usedIds = new Set();
  const index = b => {
    const k = dedupeKey(b); if (k) byKey.set(k, b);
    const ta = titleAuthorKey(b); if (ta) byTitleAuthor.set(ta, b);
    usedIds.add(b.id);
  };
  for (const b of books) index(b);
  let added = 0, merged = 0, ignored = 0;
  const issues = [];
  for (const raw of incomingRaw || []){
    const inc = sanitizeBook(raw, undefined, issues);
    if (!inc){ ignored++; continue; }
    const k = dedupeKey(inc), ta = titleAuthorKey(inc);
    const found = (k && byKey.get(k)) || (ta && byTitleAuthor.get(ta)) || null;
    if (!found){
      if (usedIds.has(inc.id))
        inc.id = 'b' + Math.random().toString(36).slice(2,10) + Date.now().toString(36);
      books.push(inc); added++; index(inc);
      continue;
    }
    merged++;
    if (STATUS_RANK[inc.status] > STATUS_RANK[found.status]) found.status = inc.status;
    if (found.rating == null && inc.rating != null && found.status !== 'quero') found.rating = inc.rating;
    if (!found.comment && inc.comment) found.comment = inc.comment;
    if (!found.author && inc.author) found.author = inc.author;
    if (!found.pages && inc.pages) found.pages = inc.pages;
    if (found.currentPage == null && inc.currentPage != null && found.status === 'lendo') found.currentPage = inc.currentPage;
    if (!found.finishedDate && inc.finishedDate && found.status === 'lido') found.finishedDate = inc.finishedDate;
    if (!found.publisher && inc.publisher) found.publisher = inc.publisher;
    if (!found.year && inc.year) found.year = inc.year;
    if (!found.isbn && inc.isbn) found.isbn = inc.isbn;
    if (!found.coverData && inc.coverData) found.coverData = inc.coverData;
    if (!found.coverUrl && inc.coverUrl) found.coverUrl = inc.coverUrl;
    for (const g of inc.genres) if (!found.genres.some(x => normalize(x) === normalize(g))) found.genres.push(g);
    if (found.status !== 'lendo') found.currentPage = null;
    if (found.status === 'quero'){ found.rating = null; found.finishedDate = ''; }
    found.updatedAt = new Date().toISOString();
    index(found);
  }
  return { books, added, merged, ignored, warnings: issues.length };
}
/* Restaurar backup: o acervo vira exatamente o do arquivo
   (dedupe dentro do próprio arquivo, ids únicos). */
function replaceBooks(incomingRaw){
  const result = mergeBooks([], incomingRaw);
  return { books: result.books, added: result.books.length,
           merged: result.merged, ignored: result.ignored,
           warnings: result.warnings };
}
/* Busca interna por tokens: "machado casmurro" acha Dom Casmurro;
   inclui ISBN (só dígitos), editora e ano. */
function bookMatchesSearch(book, query){
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = normalize([book.title, book.author, book.comment, book.publisher,
    book.year || '', ...(book.genres || [])].join(' '));
  const isbnDigits = normalizeIsbn(book.isbn);
  return tokens.every(t => hay.includes(t) ||
    (isbnDigits && isbnDigits.includes(t.replace(/[^0-9x]/g, '')) && /\d/.test(t)));
}
/* Lembrete de backup: acervo não vazio e último backup há >30 dias
   (ou nunca), respeitando o "agora não" (snooze). */
function backupReminderDue(lastBackupAt, snoozeUntil, bookCount, now){
  if (!bookCount) return false;
  const t = now ? new Date(now).getTime() : Date.now();
  if (snoozeUntil && new Date(snoozeUntil).getTime() > t) return false;
  if (!lastBackupAt) return true;
  return t - new Date(lastBackupAt).getTime() > 30 * 24 * 3600 * 1000;
}
function sortBooks(books, mode){
  const arr = [...books];
  const byTitle = (a,b) => normalize(a.title).localeCompare(normalize(b.title));
  switch(mode){
    case 'titulo': arr.sort(byTitle); break;
    case 'autor': arr.sort((a,b) => normalize(a.author).localeCompare(normalize(b.author)) || byTitle(a,b)); break;
    case 'nota': arr.sort((a,b) => (b.rating ?? -1) - (a.rating ?? -1) || byTitle(a,b)); break;
    case 'paginas': arr.sort((a,b) => (b.pages || 0) - (a.pages || 0) || byTitle(a,b)); break;
    case 'data': arr.sort((a,b) => String(b.finishedDate||'').localeCompare(String(a.finishedDate||'')) || byTitle(a,b)); break;
    default: arr.sort((a,b) => String(b.updatedAt||b.createdAt||'').localeCompare(String(a.updatedAt||a.createdAt||'')));
  }
  return arr;
}
const SUBJECT_MAP = [
  [/fantasy|fantasia/i,'Fantasia'], [/science fiction|ficção científica/i,'Ficção científica'],
  [/dystopia|distopia/i,'Distopia'], [/horror|terror/i,'Terror'],
  [/mystery|detective|mistério/i,'Mistério'], [/thriller|suspense/i,'Suspense'],
  [/biograph|autobiograph/i,'Biografia'], [/history|história/i,'História'],
  [/philosoph|filosofia/i,'Filosofia'], [/psycholog|psicologia/i,'Psicologia'],
  [/poetry|poesia|poems/i,'Poesia'], [/comic|graphic novel|manga/i,'HQ/Mangá'],
  [/young adult|juvenile/i,'Young Adult'], [/children|infantil/i,'Infantil'],
  [/religion|religião|spiritual/i,'Religião'], [/business|negócios/i,'Negócios'],
  [/science|ciência/i,'Ciência'], [/self-help|autoajuda/i,'Autoajuda'],
  [/short stories|contos/i,'Contos'], [/adventure|aventura/i,'Aventura'],
  [/drama/i,'Drama'], [/comedy|humor|comédia/i,'Comédia'],
  [/classic|clássico/i,'Clássico'], [/fiction|romance|novel/i,'Romance']
];
function mapSubjects(subjects){
  const out = [];
  for (const s of subjects || []){
    for (const [re, genre] of SUBJECT_MAP){
      if (re.test(String(s))){ if (!out.includes(genre)) out.push(genre); break; }
    }
    if (out.length >= 4) break;
  }
  return out;
}
/* ---------- busca de capas: variantes e ranking (lógica pura) ----------
   A Open Library cataloga "O Livro dos Cinco Anéis" / "Miyamoto
   Musashi"; quem digita "O livro dos 5 anéis" / "Musashi Miyamoto"
   precisa de variantes: algarismo<->extenso, sem autor, consulta
   geral e autor só pelo último nome. */
const NUMBER_WORDS_PT = ['zero','um','dois','três','quatro','cinco','seis','sete',
  'oito','nove','dez','onze','doze','treze','catorze','quinze','dezesseis',
  'dezessete','dezoito','dezenove','vinte'];
function titleVariants(title){
  const base = String(title || '').trim();
  if (!base) return [];
  const out = [base];
  const spelled = base.replace(/\b(\d{1,2})\b/g, (m, n) =>
    NUMBER_WORDS_PT[Number(n)] || m);
  if (spelled !== base) out.push(spelled);
  const wordToDigit = new Map(NUMBER_WORDS_PT.map((w, i) => [normalize(w), String(i)]));
  wordToDigit.set('quatorze', '14'); wordToDigit.set('dezasseis', '16');
  wordToDigit.set('dezassete', '17'); wordToDigit.set('dezanove', '19');
  const digitized = base.replace(/[A-Za-zÀ-ÖØ-öø-ÿ]+/g, w =>
    wordToDigit.get(normalize(w)) || w);
  if (digitized !== base) out.push(digitized);
  return [...new Set(out)];
}
/* Chave canônica: sem acento/caixa/pontuação e com extenso virando
   algarismo, p/ "5 anéis" e "cinco anéis" contarem como iguais. */
function canonicalTitle(s){
  const wordToDigit = new Map(NUMBER_WORDS_PT.map((w, i) => [normalize(w), String(i)]));
  wordToDigit.set('quatorze', '14');
  return normalize(s).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map(w => wordToDigit.get(w) || w).join(' ');
}
function candidateScore(c, wantedTitle, wantedAuthor){
  const wanted = canonicalTitle(wantedTitle);
  const got = canonicalTitle(c.title);
  let titleScore = 0;
  if (got && got === wanted) titleScore = 4;
  else if (got && wanted){
    const wTokens = new Set(wanted.split(' '));
    const gTokens = got.split(' ');
    const hits = gTokens.filter(t => wTokens.has(t)).length;
    titleScore = 2 * hits / Math.max(wTokens.size, gTokens.length);
  }
  /* Autor no ranking: ordem dos nomes não importa ("Musashi
     Miyamoto" casa com "Miyamoto Musashi"). */
  let authorScore = 0;
  const wa = normalize(wantedAuthor).split(/\s+/).filter(t => t.length > 2);
  const ga = new Set(normalize(c.author).split(/\s+/).filter(Boolean));
  if (wa.length && ga.size)
    authorScore = 3 * wa.filter(t => ga.has(t)).length / wa.length;
  return titleScore + authorScore + (c.coverUrl ? 2 : 0) +
    ((c.languages || []).includes('por') ? 2 : 0) +
    Math.min(1, (c.editions || 0) / 50);
}
/* Junta listas de candidatos de várias consultas sem duplicar:
   mesma obra (título canônico + autor) vira um item só, preenchendo
   campos vazios e unindo idiomas/gêneros. */
function mergeCandidates(lists, wantedTitle, wantedAuthor){
  const byKey = new Map();
  for (const list of lists || []){
    for (const c of list || []){
      if (!c || !c.title) continue;
      const key = canonicalTitle(c.title) + '|' + normalize(c.author);
      const found = byKey.get(key);
      if (!found){
        byKey.set(key, { ...c, genres: [...(c.genres || [])],
          languages: [...(c.languages || [])] });
        continue;
      }
      for (const f of ['author','year','coverUrl','pages','publisher','isbn'])
        if (!found[f] && c[f]) found[f] = c[f];
      found.editions = Math.max(found.editions || 0, c.editions || 0);
      for (const g of c.genres || []) if (!found.genres.includes(g)) found.genres.push(g);
      for (const l of c.languages || []) if (!found.languages.includes(l)) found.languages.push(l);
    }
  }
  return [...byKey.values()]
    .sort((a, b) => candidateScore(b, wantedTitle, wantedAuthor) - candidateScore(a, wantedTitle, wantedAuthor));
}
/* Estratégias de consulta (objetos de parâmetros p/ search.json). */
function buildSearchQueries(title, author, isbn){
  const variants = titleVariants(title);
  const queries = [], seen = new Set();
  const add = q => {
    const key = JSON.stringify(q);
    if (!seen.has(key) && queries.length < 6){ seen.add(key); queries.push(q); }
  };
  const isbnNorm = normalizeIsbn(isbn);
  if (isbnNorm.length >= 10) add({ isbn: isbnNorm });
  for (const v of variants){
    if (author) add({ title: v, author });
    add({ title: v });
  }
  if (author) add({ q: title + ' ' + author });
  for (const v of variants) add({ q: v });
  return queries;
}
function authorLastWord(author){
  const parts = String(author || '').trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : '';
}
if (typeof module !== 'undefined' && module.exports){
  module.exports = { normalize, normalizeIsbn, isbnCanonical, parseRating, fmtRating,
    progressPct, dedupeKey, titleAuthorKey, sanitizeBook, normalizeStatus,
    mergeBooks, replaceBooks, sortBooks, mapSubjects, GENRE_PRESETS,
    titleVariants, canonicalTitle, candidateScore, mergeCandidates,
    buildSearchQueries, authorLastWord, escHtml, localDateStr, isValidDateStr,
    validCoverUrl, validCoverData, bookMatchesSearch, backupReminderDue };
}

/* ---------- app (navegador / WebView) ---------- */
if (typeof document !== 'undefined'){
const $ = id => document.getElementById(id);
const state = {
  books: [], tab: 'lido', view: 'capas', theme: 'classica', sort: 'recentes',
  search: '', genre: '', editingId: null, formStatus: 'lido', formGenres: [],
  formCoverData: '', formCoverUrl: '', formCandidateGenres: [],
  storageBlocked: false, lastBackupAt: '', backupSnoozeUntil: ''
};

/* armazenamento: IndexedDB com fallback localStorage.
   Leitura distingue "vazio" de "erro": erro NUNCA vira acervo vazio
   silencioso (o próximo salvar sobrescreveria tudo). Há cópia
   interna books.bak da última gravação boa para recuperar. */
const store = {
  db: null, backend: 'local',
  open(){
    return new Promise(resolve => {
      if (!window.indexedDB) return resolve(false);
      let settled = false;
      const done = ok => { if (!settled){ settled = true; resolve(ok); } };
      const timer = setTimeout(() => done(false), 6000);
      let req;
      try { req = indexedDB.open('meus-livros', 1); }
      catch(e){ clearTimeout(timer); return done(false); }
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => { clearTimeout(timer); store.db = req.result; store.backend = 'idb'; done(true); };
      req.onerror = () => { clearTimeout(timer); done(false); };
      req.onblocked = () => { clearTimeout(timer); done(false); };
    });
  },
  /* -> { ok, value } ; value null = chave inexistente (vazio de verdade) */
  async get(key){
    if (store.db) return new Promise(resolve => {
      try {
        const r = store.db.transaction('kv').objectStore('kv').get(key);
        r.onsuccess = () => resolve({ ok: true, value: r.result ?? null });
        r.onerror = () => resolve({ ok: false, value: null });
      } catch(e){ resolve({ ok: false, value: null }); }
    });
    try {
      const v = localStorage.getItem('meuslivros:' + key);
      return { ok: true, value: v ? JSON.parse(v) : null };
    } catch(e){ return { ok: false, value: null }; }
  },
  getLocal(key){
    try {
      const v = localStorage.getItem('meuslivros:' + key);
      return v ? JSON.parse(v) : null;
    } catch(e){ return null; }
  },
  async set(key, value){
    if (store.db) return new Promise(resolve => {
      try {
        const tx = store.db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch(e){ resolve(false); }
    });
    try { localStorage.setItem('meuslivros:' + key, JSON.stringify(value)); return true; }
    catch(e){ return false; }
  }
};
let lastGoodBooks = null;
async function persistBooks(){
  if (state.storageBlocked){
    toast('Armazenamento com problema: nada foi gravado. Feche e reabra o app; se persistir, restaure um backup.');
    return false;
  }
  /* guarda a última versão boa antes de sobrescrever */
  if (lastGoodBooks) await store.set('books.bak', lastGoodBooks);
  const ok = await store.set('books', state.books);
  if (ok) lastGoodBooks = JSON.parse(JSON.stringify(state.books));
  else toast('Não consegui gravar no aparelho (espaço cheio?). Exporte um backup agora para não perder nada.');
  return ok;
}
async function persistSettings(){
  return store.set('settings', { theme: state.theme, view: state.view,
    sort: state.sort, tab: state.tab, lastBackupAt: state.lastBackupAt,
    backupSnoozeUntil: state.backupSnoozeUntil });
}
async function persist(){ const ok = await persistBooks(); await persistSettings(); return ok; }
/* Troca o acervo e grava; se a gravação falhar, volta ao anterior
   em vez de fingir que salvou. */
async function commitBooks(newBooks){
  const prev = state.books;
  state.books = newBooks;
  const ok = await persistBooks();
  if (!ok) state.books = prev;
  render();
  return ok;
}
function toast(msg){
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._h); toast._h = setTimeout(() => t.hidden = true, 3400);
}
const esc = escHtml;
function coverColor(title){
  let h = 0; for (const ch of normalize(title)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `linear-gradient(150deg, hsl(${h},42%,32%), hsl(${(h+40)%360},48%,18%))`;
}
function coverHtml(book, showScore){
  const src = book.coverData || book.coverUrl;
  const score = showScore && book.rating != null ? `<span class="score">${fmtRating(book.rating)}</span>` : '';
  if (src) return `<div class="cover-wrap"><img class="cover-bg" src="${esc(src)}" alt="" loading="lazy" decoding="async"><img class="cover-img" src="${esc(src)}" alt="Capa de ${esc(book.title)}" loading="lazy" decoding="async" onerror="this.closest('.cover-wrap').classList.add('broken')"><div class="generated cover-fallback" style="background:${coverColor(book.title)}"><div class="g-title">${esc(book.title)}</div><div class="g-author">${esc(book.author)}</div></div>${score}</div>`;
  return `<div class="cover-wrap"><div class="generated" style="background:${coverColor(book.title)}"><div class="g-title">${esc(book.title)}</div><div class="g-author">${esc(book.author)}</div></div>${score}</div>`;
}
function metaLine(b){
  const parts = [];
  if (b.genres && b.genres.length) parts.push(b.genres.join(' · '));
  if (b.status === 'lendo'){
    const pct = progressPct(b);
    parts.push(pct != null ? `pág. ${b.currentPage} de ${b.pages} · ${pct}%` : (b.pages ? `${b.pages} pág.` : 'lendo agora'));
  } else if (b.status === 'lido'){
    if (b.pages) parts.push(`${b.pages} pág.`);
    if (b.finishedDate) parts.push('lido em ' + b.finishedDate.split('-').reverse().join('/'));
  } else if (b.pages) parts.push(`${b.pages} pág.`);
  return parts.join('<br>');
}
function visibleBooks(){
  let arr = state.books.filter(b => b.status === state.tab);
  if (state.genre) arr = arr.filter(b => (b.genres||[]).some(g => normalize(g) === normalize(state.genre)));
  if (state.search) arr = arr.filter(b => bookMatchesSearch(b, state.search));
  return sortBooks(arr, state.sort);
}
function render(){
  document.documentElement.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]').content =
    state.theme === 'noturna' ? '#10131f' : state.theme === 'editorial' ? '#0f766e' : '#8a5a2b';
  for (const btn of $('tabs').children) btn.classList.toggle('on', btn.dataset.tab === state.tab);
  for (const btn of $('view-seg').children) btn.classList.toggle('on', btn.dataset.view === state.view);
  for (const btn of $('theme-seg').children) btn.classList.toggle('on', btn.dataset.themeVal === state.theme);
  $('sort').value = state.sort;
  const counts = { lido:0, lendo:0, quero:0 };
  let pagesRead = 0, ratingSum = 0, ratingCount = 0;
  for (const b of state.books){
    counts[b.status]++;
    if (b.status === 'lido' && b.pages) pagesRead += b.pages;
    if (b.status === 'lendo' && b.currentPage) pagesRead += b.currentPage;
    if (b.rating != null){ ratingSum += b.rating; ratingCount++; }
  }
  $('count-lido').textContent = counts.lido ? `(${counts.lido})` : '';
  $('count-lendo').textContent = counts.lendo ? `(${counts.lendo})` : '';
  $('count-quero').textContent = counts.quero ? `(${counts.quero})` : '';
  $('summary').textContent = state.books.length
    ? `${counts.lido} lidos · ${counts.lendo} lendo · ${counts.quero} quero ler` +
      (ratingCount ? ` · nota média ${fmtRating(ratingSum/ratingCount)}` : '') +
      (pagesRead ? ` · ${pagesRead.toLocaleString('pt-BR')} páginas` : '')
    : 'Sua biblioteca começa aqui.';
  /* chips de gênero da aba atual */
  const genreCounts = new Map();
  for (const b of state.books) if (b.status === state.tab)
    for (const g of b.genres || []) genreCounts.set(g, (genreCounts.get(g)||0)+1);
  const chips = [`<button class="chip ${!state.genre?'on':''}" data-genre="" aria-pressed="${!state.genre}">Todos</button>`];
  for (const [g,c] of [...genreCounts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])))
    chips.push(`<button class="chip ${normalize(state.genre)===normalize(g)?'on':''}" data-genre="${esc(g)}" aria-pressed="${normalize(state.genre)===normalize(g)}">${esc(g)} (${c})</button>`);
  const chipsScroll = $('genre-chips').scrollLeft;
  $('genre-chips').innerHTML = chips.join('');
  $('genre-chips').scrollLeft = chipsScroll;
  for (const chip of $('genre-chips').children)
    chip.onclick = () => { state.genre = chip.dataset.genre; render(); };

  const banner = $('backup-banner');
  if (banner) banner.hidden = state.storageBlocked ||
    !backupReminderDue(state.lastBackupAt, state.backupSnoozeUntil, state.books.length);
  const books = visibleBooks();
  const list = $('list');
  list.className = 'list ' + state.view;
  $('empty').hidden = books.length > 0;
  if (!books.length){
    const msgs = {
      lido: ['Nenhum livro lido por aqui ainda', 'Toque em “+ Livro” e registre o primeiro — com capa, nota e tudo.'],
      lendo: ['Nada em leitura agora', 'Começou um livro? Adicione aqui e acompanhe a página e o progresso.'],
      quero: ['Sua lista de desejos está vazia', 'Anote os próximos livros que você quer ler pra não esquecer.']
    };
    const m = (state.search || state.genre)
      ? ['Nada encontrado', 'Tente outra busca ou limpe o filtro de gênero.']
      : msgs[state.tab];
    $('empty').innerHTML = `<div class="big">${m[0]}</div>${m[1]}`;
    list.innerHTML = '';
    return;
  }
  if (state.view === 'planilha'){
    list.innerHTML = `<div class="table-head"><span></span><span>Título · autor</span><span style="text-align:right">${state.tab==='lendo'?'Progresso':'Nota'}</span><span style="text-align:right">Páginas</span></div>` +
      books.map(b => `<button class="row-line" data-id="${esc(b.id)}">${coverHtml(b,false)}
        <span><span class="row-title">${esc(b.title)}</span><br><span class="row-sub">${esc(b.author)}${b.genres?.length ? ' · ' + esc(b.genres.join(', ')) : ''}</span></span>
        <span class="row-num">${b.status==='lendo' ? (progressPct(b) != null ? progressPct(b)+'%' : '—') : fmtRating(b.rating)}</span>
        <span class="row-pages">${b.pages || '—'}</span></button>`).join('');
  } else {
    list.innerHTML = books.map(b => {
      const pct = b.status === 'lendo' ? progressPct(b) : null;
      return `<button class="card" data-id="${esc(b.id)}">${coverHtml(b, true)}
        <div class="card-title">${esc(b.title)}</div>
        <div class="card-author">${esc(b.author)}</div>
        ${state.view === 'capas' ? `<div class="card-meta">${metaLine(b)}</div>` : ''}
        ${pct != null ? `<div class="mini-progress"><div style="width:${pct}%"></div></div>` : ''}
      </button>`;
    }).join('');
  }
  for (const el of list.querySelectorAll('[data-id]'))
    el.onclick = () => openDetail(el.dataset.id);
}
const sheetStack = [];
function openSheet(id){
  $(id).hidden = false;
  const i = sheetStack.indexOf(id);
  if (i >= 0) sheetStack.splice(i, 1);
  sheetStack.push(id);
}
function closeSheet(id){
  $(id).hidden = true;
  const i = sheetStack.indexOf(id);
  if (i >= 0) sheetStack.splice(i, 1);
}
/* Chamado pelo botão voltar do Android (MainActivity) e pelo Esc. */
window.__closeTopSheet = () => {
  while (sheetStack.length){
    const id = sheetStack[sheetStack.length - 1];
    if (!$(id).hidden){ closeSheet(id); return true; }
    sheetStack.pop();
  }
  return false;
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') window.__closeTopSheet();
});
document.querySelectorAll('[data-close]').forEach(el =>
  el.addEventListener('click', () => closeSheet(el.dataset.close)));
document.querySelectorAll('.sheet-backdrop').forEach(el =>
  el.addEventListener('click', e => { if (e.target === el) closeSheet(el.id); }));

/* ---------- detalhe ---------- */
let detailId = null;
function openDetail(id){
  const b = state.books.find(x => x.id === id); if (!b) return;
  detailId = id;
  const pct = progressPct(b);
  const rows = [
    ['Situação', STATUS[b.status]],
    b.rating != null ? ['Sua nota', fmtRating(b.rating) + ' / 10'] : null,
    b.genres?.length ? ['Gêneros', b.genres.join(', ')] : null,
    b.pages ? ['Páginas', b.status === 'lendo' && b.currentPage ? `${b.currentPage} de ${b.pages} (${pct ?? 0}%)` : String(b.pages)] : null,
    b.finishedDate ? ['Terminei em', b.finishedDate.split('-').reverse().join('/')] : null,
    b.publisher ? ['Editora', b.publisher] : null,
    b.year ? ['Ano', String(b.year)] : null,
    b.isbn ? ['ISBN', b.isbn] : null,
    b.comment ? ['Comentário', b.comment] : null
  ].filter(Boolean);
  const move = b.status === 'quero'
    ? `<button class="btn primary" id="d-move">Comecei a ler</button>`
    : b.status === 'lendo'
    ? `<button class="btn primary" id="d-move">Terminei!</button>`
    : `<button class="btn" id="d-move">Ler de novo</button>`;
  $('detail-content').innerHTML = `
    <div class="detail-head">${coverHtml(b, true)}
      <div><div class="detail-title">${esc(b.title)}</div>
      <div class="detail-author">${esc(b.author)}</div>${move}</div>
    </div>
    ${pct != null && b.status === 'lendo' ? `<div class="progress-line"><div class="progress-bar"><div style="width:${pct}%"></div></div><span>${pct}%</span></div>` : ''}
    <div class="detail-rows">${rows.map(([k,v]) => `<div><b>${k}:</b> ${esc(v)}</div>`).join('')}</div>
    <div class="form-actions">
      <button class="btn danger" id="d-delete">Apagar</button><span class="spacer"></span>
      <button class="btn primary" id="d-edit">Editar</button>
    </div>`;
  openSheet('detail-backdrop');
  $('d-edit').onclick = () => { closeSheet('detail-backdrop'); openForm(b); };
  $('d-delete').onclick = () => deleteBook(b);
  $('d-move').onclick = async () => {
    const snapshot = JSON.parse(JSON.stringify(state.books));
    const book = state.books.find(x => x.id === b.id);
    if (book.status === 'quero'){ book.status = 'lendo'; state.tab = 'lendo'; }
    else if (book.status === 'lendo'){
      book.status = 'lido'; book.currentPage = null;
      if (!book.finishedDate) book.finishedDate = localDateStr();
      state.tab = 'lido';
      book.updatedAt = new Date().toISOString();
      closeSheet('detail-backdrop');
      if (await commitBooks(state.books)){
        await persistSettings();
        toast('Parabéns! Quer dar a nota?'); openForm(book);
      } else { state.books = snapshot; render(); }
      return;
    } else {
      if (book.finishedDate && !confirm(
        'Ler de novo apaga a data em que você terminou (' +
        book.finishedDate.split('-').reverse().join('/') + '). A nota fica. Continuar?'))
        return;
      book.status = 'lendo'; book.currentPage = null; book.finishedDate = '';
      state.tab = 'lendo';
    }
    book.updatedAt = new Date().toISOString();
    closeSheet('detail-backdrop');
    if (await commitBooks(state.books)) await persistSettings();
    else { state.books = snapshot; render(); }
  };
}
async function deleteBook(b){
  if (!confirm(`Apagar “${b.title}” da biblioteca?`)) return;
  closeSheet('detail-backdrop'); closeSheet('form-backdrop');
  if (await commitBooks(state.books.filter(x => x.id !== b.id)))
    toast('Livro apagado.');
}

/* ---------- formulário ---------- */
function renderFormCover(){
  $('cover-preview').innerHTML = coverHtml({
    title: $('f-title').value || 'Título do livro', author: $('f-author').value,
    coverData: state.formCoverData, coverUrl: state.formCoverUrl, rating: null
  }, false);
}
function renderGenrePicker(){
  const all = [...GENRE_PRESETS];
  for (const g of state.formGenres) if (!all.some(x => normalize(x) === normalize(g))) all.push(g);
  $('genre-picker').innerHTML = all.map(g =>
    `<button type="button" class="chip ${state.formGenres.some(x=>normalize(x)===normalize(g))?'on':''}" data-g="${esc(g)}">${esc(g)}</button>`).join('');
  for (const chip of $('genre-picker').children) chip.onclick = () => {
    const g = chip.dataset.g;
    const i = state.formGenres.findIndex(x => normalize(x) === normalize(g));
    if (i >= 0) state.formGenres.splice(i,1); else state.formGenres.push(g);
    renderGenrePicker();
  };
}
function applyFormStatus(){
  for (const btn of $('status-seg').children)
    btn.classList.toggle('on', btn.dataset.status === state.formStatus);
  $('wrap-rating').style.display = state.formStatus === 'quero' ? 'none' : '';
  $('wrap-current').style.display = state.formStatus === 'lendo' ? '' : 'none';
  $('wrap-finished').style.display = state.formStatus === 'lido' ? '' : 'none';
  updateProgressLine();
}
function updateProgressLine(){
  const pct = progressPct({ pages: $('f-pages').value, currentPage: $('f-current').value });
  const show = state.formStatus === 'lendo' && pct != null;
  $('progress-line').hidden = !show;
  if (show){ $('progress-fill').style.width = pct + '%'; $('progress-text').textContent = pct + '% lido'; }
}
function openForm(book){
  state.editingId = book ? book.id : null;
  state.formStatus = book ? book.status : state.tab;
  state.formGenres = book ? [...(book.genres||[])] : [];
  state.formCoverData = book ? (book.coverData||'') : '';
  state.formCoverUrl = book ? (book.coverUrl||'') : '';
  state.formCandidateGenres = [];
  $('form-title').textContent = book ? 'Editar livro' : 'Novo livro';
  $('f-title').value = book?.title || '';
  $('f-author').value = book?.author || '';
  $('f-rating').value = book?.rating != null ? fmtRating(book.rating) : '';
  $('f-pages').value = book?.pages || '';
  $('f-current').value = book?.currentPage || '';
  $('f-finished').value = book?.finishedDate || '';
  $('f-comment').value = book?.comment || '';
  $('f-publisher').value = book?.publisher || '';
  $('f-year').value = book?.year || '';
  $('f-isbn').value = book?.isbn || '';
  $('btn-delete').hidden = !book;
  $('form-error').hidden = true;
  renderGenrePicker(); applyFormStatus(); renderFormCover();
  openSheet('form-backdrop');
}
for (const btn of $('status-seg').children) btn.onclick = () => {
  state.formStatus = btn.dataset.status; applyFormStatus();
};
$('f-title').addEventListener('input', renderFormCover);
$('f-author').addEventListener('input', renderFormCover);
$('f-pages').addEventListener('input', updateProgressLine);
$('f-current').addEventListener('input', updateProgressLine);
$('btn-add-genre').onclick = () => {
  const v = $('custom-genre').value.trim(); if (!v) return;
  if (!state.formGenres.some(g => normalize(g) === normalize(v))) state.formGenres.push(v);
  $('custom-genre').value = ''; renderGenrePicker();
};
$('btn-remove-cover').onclick = () => {
  state.formCoverData = ''; state.formCoverUrl = ''; renderFormCover();
};
$('btn-delete').onclick = () => {
  const b = state.books.find(x => x.id === state.editingId);
  if (b) deleteBook(b);
};
$('book-form').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('f-title').value.trim();
  const err = $('form-error');
  const fail = msg => { err.textContent = msg; err.hidden = false; };
  if (!title) return fail('Dá um título pro livro pra eu salvar.');
  const ratingRaw = $('f-rating').value.trim();
  if (ratingRaw && parseRating(ratingRaw) == null && state.formStatus !== 'quero')
    return fail('A nota precisa ser de 0 a 10 (pode usar vírgula, tipo 9,5).');
  const pages = parseIntOrNull($('f-pages').value);
  const current = parseIntOrNull($('f-current').value);
  if (current && pages && current > pages)
    return fail('A página atual não pode passar do total de páginas.');
  if ($('f-finished').value && !isValidDateStr($('f-finished').value))
    return fail('A data de término não é uma data válida.');
  const existing = state.books.find(x => x.id === state.editingId);
  /* mudar a situação pode apagar nota/data/página: avisar antes */
  if (existing && existing.status !== state.formStatus){
    const losses = [];
    if (state.formStatus === 'quero' && existing.rating != null) losses.push('a nota');
    if (state.formStatus !== 'lido' && existing.finishedDate) losses.push('a data de término');
    if (state.formStatus !== 'lendo' && existing.currentPage) losses.push('a página atual');
    if (losses.length && !confirm(
      `Mudar para “${STATUS[state.formStatus]}” apaga ${losses.join(', ')} deste livro. Continuar?`))
      return;
  }
  const book = sanitizeBook({
    id: existing?.id, title, author: $('f-author').value, status: state.formStatus,
    rating: ratingRaw, genres: state.formGenres, pages, currentPage: current,
    finishedDate: $('f-finished').value, comment: $('f-comment').value,
    publisher: $('f-publisher').value, year: $('f-year').value, isbn: $('f-isbn').value,
    coverData: state.formCoverData, coverUrl: state.formCoverUrl,
    createdAt: existing?.createdAt
  });
  book.updatedAt = new Date().toISOString();
  /* duplicado no cadastro manual (ISBN ou título+autor) */
  const dupKey = dedupeKey(book), dupTa = titleAuthorKey(book);
  const dup = state.books.find(x => x.id !== book.id &&
    ((dupKey && dedupeKey(x) === dupKey) || (dupTa && titleAuthorKey(x) === dupTa)));
  if (dup && !confirm(
    `Já existe “${dup.title}”${dup.author ? ' de ' + dup.author : ''} na biblioteca. Salvar mesmo assim, como outro livro?`))
    return;
  const newBooks = existing
    ? state.books.map(x => x.id === existing.id ? book : x)
    : [book, ...state.books];
  state.tab = book.status;
  if (await commitBooks(newBooks)){
    closeSheet('form-backdrop');
    await persistSettings();
    toast(existing ? 'Livro atualizado.' : 'Livro adicionado à biblioteca.');
  } else {
    fail('Não consegui gravar no aparelho. Exporte um backup e tente de novo.');
  }
});

/* foto da galeria: reduz antes de guardar */
function fileToCoverData(file){
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxW = 400, maxH = 600;
      const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = reject;
    img.src = url;
  });
}
$('photo-input').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    state.formCoverData = await fileToCoverData(file);
    state.formCoverUrl = ''; renderFormCover(); toast('Capa da foto aplicada.');
  } catch(err){ toast('Não consegui ler essa foto. Tenta outra?'); }
});

/* ---------- busca automática (Open Library, sem chave) ---------- */
async function searchCandidates(title, author, isbn){
  const fields = 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,publisher,isbn,subject,language,edition_count';
  const runQuery = async q => {
    const params = new URLSearchParams({ ...q, limit: '14', fields });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let res;
    try {
      res = await fetch('https://openlibrary.org/search.json?' + params.toString(),
        { signal: ctrl.signal });
    } finally { clearTimeout(timer); }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return (data.docs || []).map(d => ({
      title: d.title || '', author: (d.author_name || [])[0] || '',
      year: d.first_publish_year || null,
      coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : '',
      pages: d.number_of_pages_median || null,
      publisher: (d.publisher || [])[0] || '',
      isbn: (d.isbn || []).find(i => normalizeIsbn(i).length === 13) || (d.isbn || [])[0] || '',
      genres: mapSubjects(d.subject),
      languages: d.language || [], editions: d.edition_count || 0
    }));
  };
  /* em lotes de até 4; para na primeira leva com candidato bom */
  const runStaged = async queries => {
    const lists = [];
    let failures = 0;
    for (let i = 0; i < queries.length; i += 4){
      const batch = queries.slice(i, i + 4);
      const settled = await Promise.allSettled(batch.map(runQuery));
      for (const r of settled){
        if (r.status === 'fulfilled') lists.push(r.value);
        else failures++;
      }
      const merged = mergeCandidates(lists, title, author);
      const best = merged[0];
      if (best && candidateScore(best, title, author) >= 6)
        return { merged, failures, total: queries.length };
    }
    if (!lists.length && failures) throw new Error('todas as consultas falharam');
    return { merged: mergeCandidates(lists, title, author),
             failures, total: queries.length };
  };
  let result = await runStaged(buildSearchQueries(title, author, isbn));
  /* Autor em ordem trocada ("Musashi Miyamoto") pode zerar tudo:
     tenta só pelo último nome. */
  const last = authorLastWord(author);
  if (!result.merged.length && last)
    result = await runStaged(buildSearchQueries(title, last, isbn));
  return { candidates: result.merged.slice(0, 10),
           partial: result.failures > 0 };
}
async function coverUrlToData(url){
  const res = await fetch(url);
  if (!res.ok) throw new Error('capa HTTP ' + res.status);
  const blob = await res.blob();
  return fileToCoverData(blob);
}
const LANG_LABEL = { por:'Português', eng:'Inglês', spa:'Espanhol',
  fre:'Francês', ger:'Alemão', ita:'Italiano', jpn:'Japonês' };
$('btn-search-cover').onclick = async () => {
  const title = $('f-title').value.trim();
  const isbn = $('f-isbn').value.trim();
  if (!title && !isbn){ toast('Escreve o título (ou o ISBN) primeiro, aí eu busco.'); $('f-title').focus(); return; }
  const btn = $('btn-search-cover');
  btn.disabled = true; btn.textContent = 'Buscando…';
  try {
    const { candidates: cands, partial } =
      await searchCandidates(title, $('f-author').value.trim(), isbn);
    if (!cands.length){
      toast('Não achei esse título. Dá pra usar foto da galeria ou a capa gerada.');
      return;
    }
    if (partial) toast('Parte da busca falhou (rede lenta?) — mostrando o que achei.');
    $('cand-list').innerHTML = cands.map((c,i) => {
      const langs = [...new Set((c.languages || [])
        .map(l => LANG_LABEL[l]).filter(Boolean))].slice(0, 3).join(', ');
      return `
      <button class="cand" data-i="${i}">${coverHtml({title:c.title, author:c.author, coverUrl:c.coverUrl}, false)}
        <span><span class="cand-title">${esc(c.title)}</span><br>
        <span class="cand-meta">${esc(c.author)}${c.year ? ' · ' + c.year : ''}${c.pages ? ' · ' + c.pages + ' pág.' : ''}${langs ? ' · ' + esc(langs) : ''}<br>
        ${esc(c.publisher)}${c.genres.length ? '<br>' + esc(c.genres.join(' · ')) : ''}</span></span>
      </button>`;
    }).join('');
    openSheet('cand-backdrop');
    for (const el of $('cand-list').children) el.onclick = async () => {
      const c = cands[Number(el.dataset.i)];
      closeSheet('cand-backdrop');
      /* aplicar substitui os dados do candidato anterior (sem
         acumular gêneros nem manter campo de outra edição) */
      if (c.author) $('f-author').value = c.author;
      if (c.pages) $('f-pages').value = c.pages;
      if (c.publisher) $('f-publisher').value = c.publisher;
      if (c.year) $('f-year').value = c.year;
      if (c.isbn) $('f-isbn').value = c.isbn;
      state.formGenres = state.formGenres.filter(g =>
        !state.formCandidateGenres.some(x => normalize(x) === normalize(g)));
      for (const g of c.genres)
        if (!state.formGenres.some(x => normalize(x) === normalize(g))) state.formGenres.push(g);
      state.formCandidateGenres = [...c.genres];
      renderGenrePicker(); updateProgressLine(); renderFormCover();
      if (c.coverUrl){
        state.formCoverUrl = c.coverUrl; state.formCoverData = '';
        renderFormCover();
        try { state.formCoverData = await coverUrlToData(c.coverUrl); }
        catch(e){ /* mantém a URL; a capa aparece com internet */ }
        renderFormCover();
      }
      toast('Dados preenchidos — confere e salva.');
    };
  } catch(err){
    toast('A busca falhou (sem internet ou rede lenta?). O cadastro segue normal sem ela.');
  } finally {
    btn.disabled = false; btn.textContent = 'Buscar capa e dados';
  }
};

/* ---------- estatísticas, backup e importação ---------- */
function renderStats(){
  const counts = { lido:0, lendo:0, quero:0 };
  let pagesRead = 0, pagesTotal = 0, ratingSum = 0, ratingCount = 0, best = null;
  const byGenre = new Map(), byAuthor = new Map();
  for (const b of state.books){
    counts[b.status]++;
    if (b.pages) pagesTotal += b.pages;
    if (b.status === 'lido' && b.pages) pagesRead += b.pages;
    if (b.status === 'lendo' && b.currentPage) pagesRead += b.currentPage;
    if (b.rating != null){
      ratingSum += b.rating; ratingCount++;
      if (!best || b.rating > best.rating) best = b;
    }
    if (b.status !== 'quero'){
      for (const g of b.genres || []){
        const k = normalize(g);
        const cur = byGenre.get(k) || { label: g, n: 0 };
        cur.n++; byGenre.set(k, cur);
      }
      if (b.author){
        const k = normalize(b.author);
        const cur = byAuthor.get(k) || { label: b.author, n: 0 };
        cur.n++; byAuthor.set(k, cur);
      }
    }
  }
  const bars = map => {
    const entries = [...map.values()].sort((a,b)=>b.n-a.n).slice(0,8);
    const max = entries[0]?.n || 1;
    return entries.map(e =>
      `<div class="bar-row"><span>${esc(e.label)}</span><span class="bar-track"><div style="width:${Math.round(e.n/max*100)}%"></div></span><span>${e.n}</span></div>`).join('')
      || '<p class="hint">Nada por aqui ainda.</p>';
  };
  $('stats-content').innerHTML = `
    <div class="stat-grid">
      <div class="stat"><div class="n">${counts.lido}</div><div class="l">livros lidos</div></div>
      <div class="stat"><div class="n">${counts.lendo}</div><div class="l">lendo agora</div></div>
      <div class="stat"><div class="n">${counts.quero}</div><div class="l">quero ler</div></div>
      <div class="stat"><div class="n">${pagesRead.toLocaleString('pt-BR')}</div><div class="l">páginas lidas</div></div>
      <div class="stat"><div class="n">${ratingCount ? fmtRating(ratingSum/ratingCount) : '—'}</div><div class="l">nota média</div></div>
      <div class="stat"><div class="n">${pagesTotal.toLocaleString('pt-BR')}</div><div class="l">páginas no acervo</div></div>
    </div>
    ${best ? `<p class="hint">Maior nota: <strong>${esc(best.title)}</strong> (${fmtRating(best.rating)})</p>` : ''}
    <h3>Por gênero (lidos e lendo)</h3>${bars(byGenre)}
    <h3>Por autor (lidos e lendo)</h3>${bars(byAuthor)}`;
}
function backupJson(){
  return JSON.stringify({
    app: 'meus-livros', version: 1, exportedAt: new Date().toISOString(),
    books: state.books
  }, null, 2);
}
$('btn-export').onclick = async () => {
  const name = 'meus-livros-backup-' + localDateStr() + '.json';
  const content = backupJson();
  if (window.AndroidBridge && AndroidBridge.saveFile){
    AndroidBridge.saveFile(name, content);
    return;
  }
  const file = new File([content], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })){
    try {
      await navigator.share({ files: [file], title: 'Backup Meus Livros' });
      await markBackupDone();
      return;
    } catch(e){
      if (e.name === 'AbortError'){
        toast('Compartilhamento cancelado — nenhum backup foi salvo.');
        return;
      }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  await markBackupDone();
  toast('Backup exportado.');
};
async function markBackupDone(){
  state.lastBackupAt = new Date().toISOString();
  state.backupSnoozeUntil = '';
  await persistSettings();
  render();
}
window.__onSaveResult = ok => {
  if (ok){ markBackupDone(); toast('Backup salvo.'); }
  else toast('Backup não foi salvo.');
};
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_IMPORT_BOOKS = 5000;
async function handleImportFile(file, mode){
  const out = $('import-result');
  try {
    if (file.size > MAX_IMPORT_BYTES)
      throw new Error('arquivo grande demais (máx. 25 MB)');
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : (data.books || data.livros || []);
    if (!Array.isArray(list) || !list.length) throw new Error('vazio');
    if (list.length > MAX_IMPORT_BOOKS)
      throw new Error('lista grande demais (máx. ' + MAX_IMPORT_BOOKS + ' livros)');
    if (!Array.isArray(data) && data.app && data.app !== 'meus-livros' &&
        !confirm('Este arquivo não parece ser do Meus Livros. Importar mesmo assim?'))
      return;
    if (!Array.isArray(data) && Number(data.version) > 1 &&
        !confirm('Este backup é de uma versão mais nova do app; alguns campos podem não entrar. Continuar?'))
      return;
    if (mode === 'replace'){
      const valid = list.filter(x => x && String(x.title || x.name || '').trim()).length;
      if (!confirm(`Substituir TODOS os ${state.books.length} livro(s) atuais pelos ${valid} do arquivo?\n\nO que está só neste aparelho e não está no arquivo será apagado.`))
        return;
      if (state.books.length && !confirm('Tem certeza? Essa troca não tem desfazer (só importando outro backup).'))
        return;
    }
    const result = mode === 'replace'
      ? replaceBooks(list) : mergeBooks(state.books, list);
    if (!(await commitBooks(result.books))){
      out.textContent = 'Não consegui gravar a importação no aparelho — nada mudou.';
      return;
    }
    renderStats();
    out.textContent = (mode === 'replace'
      ? `Acervo substituído: ${result.books.length} livro(s) do arquivo`
      : `Pronto: ${result.added} livro(s) novo(s), ${result.merged} já existia(m) e foi/foram completado(s)`) +
      (result.ignored ? `, ${result.ignored} ignorado(s) (sem título ou situação inválida)` : '') +
      (result.warnings ? `, ${result.warnings} campo(s) suspeito(s) ajustado(s) (nota/data/capa)` : '') + '.';
    toast(mode === 'replace' ? 'Backup restaurado.' : 'Importação concluída, sem duplicar.');
  } catch(err){
    out.textContent = 'Não consegui importar: ' +
      (err.message && err.message !== 'vazio' ? err.message + '. ' : '') +
      'O arquivo precisa ser o JSON de backup/lista do Meus Livros.';
  }
}
$('import-input').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (file) await handleImportFile(file, 'merge');
});
$('restore-input').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (file) await handleImportFile(file, 'replace');
});

/* ---------- controles principais ---------- */
for (const btn of $('tabs').children) btn.onclick = () => {
  state.tab = btn.dataset.tab; state.genre = ''; render(); persistSettings();
};
for (const btn of $('view-seg').children) btn.onclick = () => {
  state.view = btn.dataset.view; render(); persistSettings();
};
for (const btn of $('theme-seg').children) btn.onclick = () => {
  state.theme = btn.dataset.themeVal; render(); persistSettings();
};
$('btn-theme').onclick = () => { $('theme-row').hidden = !$('theme-row').hidden; };
$('btn-stats').onclick = () => { renderStats(); $('import-result').textContent=''; openSheet('stats-backdrop'); };
$('fab').onclick = () => openForm(null);
let searchTimer = null;
$('search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value; render(); }, 150);
});
$('btn-banner-backup').onclick = () => {
  renderStats(); $('import-result').textContent = '';
  openSheet('stats-backdrop');
};
$('btn-banner-snooze').onclick = async () => {
  state.backupSnoozeUntil =
    new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  await persistSettings(); render();
};
$('sort').addEventListener('change', e => { state.sort = e.target.value; render(); persistSettings(); });

/* ---------- início ---------- */
(async function init(){
  await store.open();
  const main = await store.get('books');
  const parseBooks = v => Array.isArray(v)
    ? v.map(b => sanitizeBook(b)).filter(Boolean) : null;
  let books = main.ok ? parseBooks(main.value) : null;
  if (books === null && main.ok && main.value === null){
    /* vazio de verdade — mas pode haver acervo no localStorage de
       uma fase em que o IndexedDB falhou: migra de volta. */
    const local = store.backend === 'idb' ? parseBooks(store.getLocal('books')) : null;
    if (local && local.length){
      books = local;
      state.books = books;
      if (await persistBooks())
        toast('Recuperei sua biblioteca do armazenamento reserva.');
    } else books = [];
  }
  if (books === null){
    /* erro de leitura ou dado corrompido: tenta a cópia interna */
    const bak = await store.get('books.bak');
    const bakBooks = bak.ok ? parseBooks(bak.value) : null;
    if (bakBooks){
      books = bakBooks;
      state.books = books;
      const ok = await persistBooks();
      toast(ok
        ? 'A biblioteca principal falhou e foi restaurada da cópia interna. Exporte um backup por segurança.'
        : 'Recuperei da cópia interna, mas não consegui regravar. Exporte um backup agora.');
    } else {
      state.storageBlocked = true;
      books = [];
      toast('Não consegui ler sua biblioteca neste aparelho. Nada será gravado por cima — feche e reabra o app; se persistir, restaure um backup em Estatísticas.');
    }
  }
  state.books = books;
  if (!state.storageBlocked)
    lastGoodBooks = JSON.parse(JSON.stringify(books));
  const settingsRes = await store.get('settings');
  const settings = settingsRes.ok ? settingsRes.value : null;
  if (settings){
    if (['classica','noturna','editorial'].includes(settings.theme)) state.theme = settings.theme;
    if (['capas','grade','planilha'].includes(settings.view)) state.view = settings.view;
    if (settings.sort) state.sort = settings.sort;
    if (['lido','lendo','quero'].includes(settings.tab)) state.tab = settings.tab;
    if (settings.lastBackupAt) state.lastBackupAt = settings.lastBackupAt;
    if (settings.backupSnoozeUntil) state.backupSnoozeUntil = settings.backupSnoozeUntil;
  }
  render();
  /* pede ao navegador (principalmente iOS) para não limpar os dados */
  if (navigator.storage && navigator.storage.persist)
    navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')){
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
}
