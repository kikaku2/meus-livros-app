'use strict';
/* Meus Livros — núcleo único (APK Android via WebView + PWA iPhone).
   Dados só no aparelho (IndexedDB, com fallback localStorage).
   Internet só na busca de capa/dados (Open Library, sem conta/chave). */

const GENRE_PRESETS = ['Romance','Fantasia','Ficção científica','Distopia','Terror','Suspense','Mistério','Drama','Comédia','Aventura','Clássico','Biografia','História','Filosofia','Psicologia','Autoajuda','Negócios','Ciência','Poesia','Contos','Young Adult','HQ/Mangá','Religião','Infantil','Não ficção'];
const STATUS = { lido:'Lido', lendo:'Lendo', quero:'Quero ler', pausado:'Pausado', abandonei:'Abandonei' };
/* ordem p/ merge: situação só avança; abandonei vale como lendo
   (não é rebaixado por quero, nem apaga um lido). */
const STATUS_RANK = { quero:0, pausado:1, lendo:2, abandonei:2, lido:3 };
const FORMATS = { fisico:'Físico', ebook:'Ebook', audiobook:'Audiobook' };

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
function sanitizeTags(t){
  let arr = [];
  if (Array.isArray(t)) arr = t;
  else if (typeof t === 'string') arr = t.split(/[,;]/);
  const out = [], seen = new Set();
  for (const item of arr){
    const clean = String(item || '').trim().replace(/^#+/, '').slice(0, 60);
    if (!clean) continue;
    const key = normalize(clean);
    if (!seen.has(key) && out.length < 20){ seen.add(key); out.push(clean); }
  }
  return out;
}
function sanitizeReadings(r){
  if (!Array.isArray(r)) return [];
  const out = [];
  for (const x of r.slice(0, 50)){
    if (!x || typeof x !== 'object') continue;
    const started = isValidDateStr(x.started) ? x.started : '';
    const finished = isValidDateStr(x.finished) ? x.finished : '';
    if (!started && !finished) continue;
    out.push({ started, finished });
  }
  return out;
}
function sanitizeLog(l){
  if (!Array.isArray(l)) return [];
  const byDate = new Map();
  for (const x of l.slice(0, 2000)){
    if (!x || !isValidDateStr(x.date)) continue;
    const page = parseIntOrNull(x.page);
    const delta = Math.max(0, Math.min(100000, Math.trunc(Number(x.delta) || 0)));
    if (!page && !delta) continue;
    const cur = byDate.get(x.date) || { date: x.date, page: 0, delta: 0 };
    cur.page = Math.max(cur.page, page || 0);
    cur.delta += delta;
    byDate.set(x.date, cur);
  }
  return [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date)).slice(-730);
}
/* v2.3: citações por livro (texto + página opcional + favorita).
   Campo novo opcional: backup antigo sem citações continua válido;
   texto com teto e sempre escapado na tela (proteção da v1.2). */
function sanitizeQuotes(q){
  if (!Array.isArray(q)) return [];
  const out = [], seen = new Set();
  for (const x of q.slice(0, 400)){
    if (!x || typeof x !== 'object') continue;
    const text = String(x.text || '').trim().slice(0, 2000);
    if (!text) continue;
    const page = parseIntOrNull(x.page);
    const key = normalize(text) + '|' + (page || '');
    if (seen.has(key)) continue;
    seen.add(key);
    const rawId = String(x.id || '');
    out.push({
      id: /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId
        : ('q' + Math.random().toString(36).slice(2,10) + Date.now().toString(36)),
      text, page: page && page <= 100000 ? page : null,
      favorite: x.favorite === true || x.favorite === 1 ||
        normalize(x.favorite) === 'true' || normalize(x.favorite) === 'sim',
      createdAt: typeof x.createdAt === 'string' ? x.createdAt.slice(0, 40) : ''
    });
    if (out.length >= 200) break;
  }
  return out;
}
/* v2.3: histórico de sessões de leitura cronometradas por livro.
   seconds = tempo lendo (pausas descontadas); pages = avanço. */
function sanitizeSessions(s){
  if (!Array.isArray(s)) return [];
  const out = [], seen = new Set();
  for (const x of s.slice(0, 600)){
    if (!x || typeof x !== 'object') continue;
    const seconds = Math.max(0, Math.min(7 * 24 * 3600,
      Math.trunc(Number(x.seconds) || 0)));
    const pages = Math.max(0, Math.min(100000,
      Math.trunc(Number(x.pages) || 0)));
    if (!seconds && !pages) continue;
    const startedAt = typeof x.startedAt === 'string' ? x.startedAt.slice(0, 40) : '';
    const date = isValidDateStr(x.date) ? x.date
      : (startedAt && isValidDateStr(startedAt.slice(0, 10)) ? startedAt.slice(0, 10) : '');
    const rawId = String(x.id || '');
    const id = /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId
      : ('s' + Math.random().toString(36).slice(2,10) + Date.now().toString(36));
    const key = id + '|' + startedAt + '|' + seconds + '|' + pages;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, date, startedAt, seconds, pages,
      fromPage: parseIntOrNull(x.fromPage), toPage: parseIntOrNull(x.toPage) });
  }
  return out.sort((a,b) => String(a.startedAt || a.date)
    .localeCompare(String(b.startedAt || b.date))).slice(-200);
}
/* Sessão em andamento (persistida): accumulatedSec guarda o tempo já
   lido; resumedAt (ms) marca quando voltou a correr, null = pausada.
   Fechar o app não perde nada: o decorrido é tempo real de relógio. */
function sanitizeActiveSession(raw){
  if (!raw || typeof raw !== 'object') return null;
  const bookId = String(raw.bookId || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(bookId)) return null;
  const startedAt = Number(raw.startedAt);
  if (!isFinite(startedAt) || startedAt <= 0) return null;
  const resumedAt = raw.resumedAt == null ? null : Number(raw.resumedAt);
  return {
    bookId, startedAt,
    startPage: parseIntOrNull(raw.startPage) || 0,
    accumulatedSec: Math.max(0, Math.min(7 * 24 * 3600,
      Number(raw.accumulatedSec) || 0)),
    resumedAt: isFinite(resumedAt) && resumedAt > 0 ? resumedAt : null
  };
}
function sessionElapsedSeconds(session, nowMs){
  const s = sanitizeActiveSession(session);
  if (!s) return 0;
  const now = isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const running = s.resumedAt ? Math.max(0, (now - s.resumedAt) / 1000) : 0;
  return Math.floor(s.accumulatedSec + running);
}
function fmtDuration(totalSec){
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60),
    s = sec % 60, mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}
function fmtReadingTime(totalSec){
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  if (sec < 60) return sec + 's';
  const min = Math.round(sec / 60);
  if (min < 60) return min + ' min';
  const h = Math.floor(min / 60), m = min % 60;
  return h + 'h' + (m ? String(m).padStart(2, '0') : '');
}
/* Resumo de uma sessão encerrada: minutos e ritmo (pág./hora). */
function sessionSummary(seconds, pages){
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  const pg = Math.max(0, Math.trunc(Number(pages) || 0));
  return { seconds: sec, minutes: Math.round(sec / 60), pages: pg,
    pagesPerHour: sec >= 60 && pg > 0
      ? Math.round(pg / (sec / 3600) * 10) / 10 : null };
}
/* Tempo/ritmo de todas as sessões cronometradas do acervo. */
function readingTimeStats(books){
  let seconds = 0, pages = 0, count = 0;
  for (const b of books || []) for (const s of b.sessions || []){
    seconds += s.seconds || 0; pages += s.pages || 0; count++;
  }
  return { seconds, pages, count,
    pagesPerHour: seconds >= 60 && pages > 0
      ? Math.round(pages / (seconds / 3600) * 10) / 10 : null,
    /* ritmo confiável p/ estimar: pelo menos 3 sessões e 30 min */
    reliable: count >= 3 && seconds >= 1800 && pages > 0 };
}
/* Horas de leitura que faltam, no ritmo cronometrado. */
function estimateHoursLeft(book, stats){
  const total = parseIntOrNull(book.pages);
  const cur = parseIntOrNull(book.currentPage) || 0;
  if (!total || cur >= total || !stats || !stats.reliable ||
      !(stats.pagesPerHour > 0)) return null;
  return Math.round((total - cur) / stats.pagesPerHour * 10) / 10;
}
/* Citações de todo o acervo p/ home/menu: favoritas primeiro,
   depois as mais recentes. */
function allQuotes(books, limit){
  const n = parseIntOrNull(limit) || 12;
  const out = [];
  for (const b of books || []) for (const q of b.quotes || [])
    out.push({ bookId: b.id, title: b.title, author: b.author, quote: q });
  return out.sort((a,b) =>
    (b.quote.favorite ? 1 : 0) - (a.quote.favorite ? 1 : 0) ||
    String(b.quote.createdAt || '').localeCompare(String(a.quote.createdAt || '')))
    .slice(0, n);
}
function parseVolume(v){
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  return isFinite(n) && n > 0 && n <= 10000 ? Math.round(n * 10) / 10 : null;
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
  const started = status !== 'quero' && raw.startedDate ? String(raw.startedDate) : '';
  if (started && !isValidDateStr(started)) warn('date');
  const loanSince = raw.loanSince ? String(raw.loanSince) : '';
  if (loanSince && !isValidDateStr(loanSince)) warn('date');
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
    currentPage: ['lendo','pausado','abandonei'].includes(status)
      ? parseIntOrNull(raw.currentPage) : null,
    startedDate: started && isValidDateStr(started) ? started : '',
    finishedDate: finished && isValidDateStr(finished) ? finished : '',
    readings: sanitizeReadings(raw.readings),
    readingLog: sanitizeLog(raw.readingLog),
    quotes: sanitizeQuotes(raw.quotes),
    sessions: sanitizeSessions(raw.sessions),
    queuePos: status === 'quero' ? parseIntOrNull(raw.queuePos) : null,
    tags: sanitizeTags(raw.tags),
    series: String(raw.series || '').trim().slice(0, 200),
    seriesVolume: parseVolume(raw.seriesVolume),
    format: FORMATS[normalize(raw.format)] ? normalize(raw.format) : '',
    owned: raw.owned === true ? true : raw.owned === false ? false : null,
    location: String(raw.location || '').trim().slice(0, 200),
    loanTo: String(raw.loanTo || '').trim().slice(0, 200),
    loanSince: loanSince && isValidDateStr(loanSince) ? loanSince : '',
    synopsis: String(raw.synopsis || '').replace(/\s+/g, ' ').trim().slice(0, 8000),
    olKey: /^\/works\/OL\d+W$/.test(String(raw.olKey || '')) ? String(raw.olKey) : '',
    favorite: raw.favorite === true || raw.favorite === 1 ||
      normalize(raw.favorite) === 'true' || normalize(raw.favorite) === 'sim',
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
  if (['lendo','reading','currently-reading','currently reading','em leitura'].includes(n)) return 'lendo';
  if (['quero','quero ler','wishlist','want','to-read','to read'].includes(n)) return 'quero';
  if (['pausado','pausa','paused','on-hold','on hold'].includes(n)) return 'pausado';
  if (['abandonei','abandonado','did-not-finish','did not finish','dnf','dropped'].includes(n)) return 'abandonei';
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
  const books = existing.map(b => ({...b, genres:[...(b.genres||[])], tags:[...(b.tags||[])],
    readings:[...(b.readings||[])], readingLog:[...(b.readingLog||[])],
    quotes: sanitizeQuotes(b.quotes), sessions: sanitizeSessions(b.sessions)}));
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
    if (found.currentPage == null && inc.currentPage != null && ['lendo','pausado','abandonei'].includes(found.status)) found.currentPage = inc.currentPage;
    if (!found.finishedDate && inc.finishedDate && found.status === 'lido') found.finishedDate = inc.finishedDate;
    if (!found.publisher && inc.publisher) found.publisher = inc.publisher;
    if (!found.year && inc.year) found.year = inc.year;
    if (!found.isbn && inc.isbn) found.isbn = inc.isbn;
    if (!found.coverData && inc.coverData) found.coverData = inc.coverData;
    if (!found.coverUrl && inc.coverUrl) found.coverUrl = inc.coverUrl;
    for (const g of inc.genres) if (!found.genres.some(x => normalize(x) === normalize(g))) found.genres.push(g);
    for (const t of inc.tags) if (!found.tags.some(x => normalize(x) === normalize(t))) found.tags.push(t);
    for (const f of ['startedDate','series','format','location','loanTo','loanSince','synopsis','olKey'])
      if (!found[f] && inc[f]) found[f] = inc[f];
    if (found.seriesVolume == null && inc.seriesVolume != null) found.seriesVolume = inc.seriesVolume;
    if (found.owned == null && inc.owned != null) found.owned = inc.owned;
    if (inc.favorite) found.favorite = true;
    if (found.queuePos == null && inc.queuePos != null && found.status === 'quero') found.queuePos = inc.queuePos;
    const rKey = r => (r.started||'') + '|' + (r.finished||'');
    for (const r of inc.readings)
      if (!found.readings.some(x => rKey(x) === rKey(r))) found.readings.push(r);
    found.readingLog = sanitizeLog([...found.readingLog, ...inc.readingLog]);
    /* citações: união sem duplicar; favorita de um lado vale p/ os dois */
    for (const q of inc.quotes){
      const same = found.quotes.find(x => x.id === q.id ||
        (normalize(x.text) === normalize(q.text) && (x.page || null) === (q.page || null)));
      if (same){ if (q.favorite) same.favorite = true; }
      else found.quotes.push(q);
    }
    found.quotes = sanitizeQuotes(found.quotes);
    found.sessions = sanitizeSessions([...found.sessions, ...inc.sessions]);
    if (!['lendo','pausado','abandonei'].includes(found.status)) found.currentPage = null;
    if (found.status === 'quero'){ found.rating = null; found.finishedDate = ''; found.startedDate = ''; }
    if (found.status !== 'quero') found.queuePos = null;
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
const searchHayCache = new WeakMap();
function bookMatchesSearch(book, query){
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  /* v2.4: o texto pesquisável de cada livro é montado uma vez e
     reaproveitado (objeto novo a cada gravação invalida sozinho) */
  let hay = searchHayCache.get(book);
  if (hay == null){
    hay = normalize([book.title, book.author, book.comment, book.publisher,
      book.year || '', book.series || '', book.location || '', book.loanTo || '',
      FORMATS[book.format] || '', ...(book.genres || []), ...(book.tags || []),
      ...(book.quotes || []).map(q => q.text)].join(' '));
    searchHayCache.set(book, hay);
  }
  const isbnDigits = normalizeIsbn(book.isbn);
  return tokens.every(t => hay.includes(t) ||
    (isbnDigits && isbnDigits.includes(t.replace(/[^0-9x]/g, '')) && /\d/.test(t)));
}
/* Lembrete de backup: acervo não vazio e último backup há >30 dias
   (ou nunca), respeitando o "agora não" (snooze). */
/* "Agora nao" do banner: adia o lembrete por 7 dias. */
function backupSnoozeUntil(now, days){
  const t = now ? new Date(now).getTime() : Date.now();
  return new Date(t + (days == null ? 7 : days) * 24 * 3600 * 1000).toISOString();
}
function backupReminderDue(lastBackupAt, snoozeUntil, bookCount, now){
  if (!bookCount) return false;
  const t = now ? new Date(now).getTime() : Date.now();
  if (snoozeUntil && new Date(snoozeUntil).getTime() > t) return false;
  if (!lastBackupAt) return true;
  return t - new Date(lastBackupAt).getTime() > 30 * 24 * 3600 * 1000;
}
function sortBooks(books, mode){
  /* v2.4: chaves normalizadas calculadas uma vez por livro, não a
     cada comparação (acervo grande ordena sem travar) */
  const deco = books.map(b => ({ b,
    title: normalize(b.title), author: normalize(b.author),
    series: normalize(b.series || '\uffff') }));
  const byTitle = (x,y) => x.title.localeCompare(y.title);
  switch(mode){
    case 'titulo': deco.sort(byTitle); break;
    case 'autor': deco.sort((x,y) => x.author.localeCompare(y.author) || byTitle(x,y)); break;
    case 'nota': deco.sort((x,y) => (y.b.rating ?? -1) - (x.b.rating ?? -1) || byTitle(x,y)); break;
    case 'paginas': deco.sort((x,y) => (y.b.pages || 0) - (x.b.pages || 0) || byTitle(x,y)); break;
    case 'data': deco.sort((x,y) => String(y.b.finishedDate||'').localeCompare(String(x.b.finishedDate||'')) || byTitle(x,y)); break;
    case 'fila': deco.sort((x,y) => (x.b.queuePos ?? 1e9) - (y.b.queuePos ?? 1e9) ||
      String(x.b.createdAt||'').localeCompare(String(y.b.createdAt||'')) || byTitle(x,y)); break;
    case 'serie': deco.sort((x,y) => x.series.localeCompare(y.series) ||
      (x.b.seriesVolume ?? 1e9) - (y.b.seriesVolume ?? 1e9) || byTitle(x,y)); break;
    default: deco.sort((x,y) => String(y.b.updatedAt||y.b.createdAt||'').localeCompare(String(x.b.updatedAt||x.b.createdAt||'')));
  }
  return deco.map(x => x.b);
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
      for (const f of ['author','year','coverUrl','pages','publisher','isbn','olKey'])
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

/* ---------- Pacote B: fila, roleta, diário, meta, séries, CSV ---------- */
/* Fila do Quero ler: queuePos 1..N só nos quero; mover troca com o
   vizinho e renumera todo mundo (ids estáveis, sem buracos). */
function queueOrder(books){
  return sortBooks(books.filter(b => b.status === 'quero'), 'fila');
}
function moveInQueue(books, id, dir){
  const queue = queueOrder(books);
  const i = queue.findIndex(b => b.id === id);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= queue.length) return books;
  [queue[i], queue[j]] = [queue[j], queue[i]];
  const pos = new Map(queue.map((b, k) => [b.id, k + 1]));
  return books.map(b => pos.has(b.id) ? { ...b, queuePos: pos.get(b.id) } : b);
}
function renumberQueue(books){
  const pos = new Map(queueOrder(books).map((b, k) => [b.id, k + 1]));
  return books.map(b => b.status === 'quero'
    ? { ...b, queuePos: pos.get(b.id) } : { ...b, queuePos: null });
}
/* Roleta: sorteia do Quero ler com filtros; rng injetável p/ teste.
   Quem está no topo da fila tem peso maior (mas todos podem sair). */
function roulettePool(books, opts){
  const o = opts || {};
  return books.filter(b => b.status === 'quero' &&
    (!o.genre || (b.genres || []).some(g => normalize(g) === normalize(o.genre))) &&
    (!o.maxPages || (b.pages && b.pages <= o.maxPages)));
}
function roulettePick(books, opts, rng){
  const pool = roulettePool(books, opts);
  if (!pool.length) return null;
  const rand = typeof rng === 'function' ? rng : Math.random;
  const ordered = sortBooks(pool, 'fila');
  const weights = ordered.map((b, i) => Math.max(1, 6 - i));
  let ticket = rand() * weights.reduce((a, w) => a + w, 0);
  for (let i = 0; i < ordered.length; i++){
    ticket -= weights[i];
    if (ticket < 0) return ordered[i];
  }
  return ordered[ordered.length - 1];
}
/* Diário: atualizar a página atual registra o dia sozinho.
   delta = páginas avançadas hoje (nunca negativo). */
function logReading(book, newPage, dateStr){
  const date = isValidDateStr(dateStr) ? dateStr : localDateStr();
  const page = parseIntOrNull(newPage);
  const log = sanitizeLog(book.readingLog);
  if (page == null) return { ...book, readingLog: log };
  const prevPage = parseIntOrNull(book.currentPage) || 0;
  const today = log.find(x => x.date === date);
  const delta = Math.max(0, page - prevPage);
  if (today){ today.page = Math.max(today.page, page); today.delta += delta; }
  else log.push({ date, page, delta });
  return { ...book, currentPage: page, readingLog: sanitizeLog(log) };
}
function diaryStats(books, todayStr){
  const today = isValidDateStr(todayStr) ? todayStr : localDateStr();
  const byDate = new Map();
  for (const b of books) for (const x of b.readingLog || [])
    byDate.set(x.date, (byDate.get(x.date) || 0) + (x.delta || 0));
  const days = [...byDate.entries()].filter(([, d]) => d > 0)
    .sort((a, b) => a[0].localeCompare(b[0]));
  const totalPages = days.reduce((a, [, d]) => a + d, 0);
  const last30 = days.filter(([d]) =>
    (new Date(today) - new Date(d)) / 86400000 < 30);
  const pagesPerDay = last30.length
    ? Math.round(last30.reduce((a, [, d]) => a + d, 0) / 30 * 10) / 10 : 0;
  /* sequência: dias seguidos com leitura terminando hoje ou ontem */
  const daySet = new Set(days.map(([d]) => d));
  const shift = (ds, n) => {
    const d = new Date(ds + 'T12:00:00'); d.setDate(d.getDate() + n);
    return localDateStr(d);
  };
  let cursor = daySet.has(today) ? today : shift(today, -1);
  let streak = 0;
  while (daySet.has(cursor)){ streak++; cursor = shift(cursor, -1); }
  return { totalPages, activeDays: days.length, pagesPerDay, streak,
           byDate: Object.fromEntries(days) };
}
function estimateFinish(book, pagesPerDay, todayStr){
  const total = parseIntOrNull(book.pages), cur = parseIntOrNull(book.currentPage) || 0;
  if (!total || cur >= total || !(pagesPerDay > 0)) return null;
  const daysLeft = Math.ceil((total - cur) / pagesPerDay);
  const d = new Date((isValidDateStr(todayStr) ? todayStr : localDateStr()) + 'T12:00:00');
  d.setDate(d.getDate() + daysLeft);
  return { daysLeft, date: localDateStr(d) };
}
/* Meta anual: livros terminados no ano (finishedDate + histórico de
   releituras) e páginas (diário no ano; sem diário, páginas dos
   livros terminados no ano). */
function finishedInYear(books, year){
  const out = [];
  for (const b of books){
    const dates = [];
    if (b.finishedDate) dates.push(b.finishedDate);
    for (const r of b.readings || []) if (r.finished) dates.push(r.finished);
    for (const d of dates) if (d.startsWith(String(year))) out.push({ book: b, date: d });
  }
  return out;
}
function goalProgress(books, goal, year){
  const y = year || new Date().getFullYear();
  const done = finishedInYear(books, y);
  let pages = 0, diaryPages = 0;
  for (const b of books) for (const x of b.readingLog || [])
    if (x.date.startsWith(String(y))) diaryPages += x.delta || 0;
  pages = diaryPages || done.reduce((a, e) => a + (e.book.pages || 0), 0);
  const g = goal || {};
  return { year: y, booksDone: done.length, pagesDone: pages,
    goalBooks: parseIntOrNull(g.books), goalPages: parseIntOrNull(g.pages),
    booksPct: g.books ? Math.min(100, Math.round(done.length / g.books * 100)) : null,
    pagesPct: g.pages ? Math.min(100, Math.round(pages / g.pages * 100)) : null };
}
function monthlyFinished(books, year){
  const months = Array(12).fill(0);
  for (const e of finishedInYear(books, year))
    months[Number(e.date.slice(5, 7)) - 1]++;
  return months;
}
function ratingDistribution(books){
  const dist = Array(11).fill(0);
  for (const b of books) if (b.rating != null)
    dist[Math.max(0, Math.min(10, Math.round(b.rating)))]++;
  return dist;
}
function nextInSeries(books, book){
  if (!book.series) return null;
  const siblings = books.filter(b => b.id !== book.id &&
    normalize(b.series) === normalize(book.series) &&
    b.seriesVolume != null &&
    (book.seriesVolume == null || b.seriesVolume > book.seriesVolume))
    .sort((a, b) => a.seriesVolume - b.seriesVolume);
  return siblings[0] || null;
}
function readCount(book){
  return (book.readings || []).filter(r => r.finished).length +
    (book.status === 'lido' ? 1 : 0);
}
/* CSV genérico (aspas, vírgula ou ponto-e-vírgula). */
function parseCsv(text){
  const src = String(text || '').replace(/^\ufeff/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const delim = (firstLine.match(/;/g) || []).length >
    (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', inQuotes = false;
  for (let i = 0; i < src.length; i++){
    const ch = src[i];
    if (inQuotes){
      if (ch === '"'){
        if (src[i + 1] === '"'){ cell += '"'; i++; }
        else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delim){ row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r'){
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  if (!rows.length) return { headers: [], records: [] };
  const headers = rows[0].map(h => h.trim());
  const records = rows.slice(1).map(r => {
    const o = {};
    headers.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
    return o;
  });
  return { headers, records };
}
function csvDate(v){
  const s = String(v || '').trim();
  let m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s);
  if (m) return isValidDateStr(`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`)
    ? `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}` : '';
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(s);
  if (m) return isValidDateStr(`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`)
    ? `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}` : '';
  return '';
}
/* Título do Goodreads traz série: "Duna (Crônicas de Duna, #1)". */
function splitSeriesFromTitle(title){
  const m = /^(.*?)\s*\(([^()]+?),\s*#([\d]+(?:[.,]\d+)?)\)\s*$/.exec(String(title || ''));
  if (!m) return { title: String(title || '').trim(), series: '', seriesVolume: null };
  return { title: m[1].trim(), series: m[2].trim(),
           seriesVolume: parseVolume(m[3]) };
}
/* Converte CSV do Goodreads / Skoob (ou compatível) p/ livros.
   Retorna null se não reconhecer as colunas. */
function csvToBooks(text){
  const { headers, records } = parseCsv(text);
  if (!headers.length) return null;
  const normHeaders = headers.map(h => normalize(h));
  const col = (...names) => {
    for (const name of names){
      const i = normHeaders.indexOf(normalize(name));
      if (i >= 0) return headers[i];
    }
    return null;
  };
  const cTitle = col('Title', 'Título', 'Titulo', 'Livro', 'Nome');
  if (!cTitle) return null;
  const isGoodreads = normHeaders.includes('exclusive shelf') ||
    normHeaders.includes('my rating');
  const cAuthor = col('Author', 'Autor', 'Autores');
  const cIsbn = col('ISBN13', 'ISBN', 'Isbn');
  const cRating = col('My Rating', 'Nota', 'Minha nota', 'Avaliação', 'Rating');
  const cPages = col('Number of Pages', 'Páginas', 'Paginas', 'Pages');
  const cRead = col('Date Read', 'Data de leitura', 'Terminado em', 'Data término');
  const cStarted = col('Date Started', 'Data de início', 'Comecei em');
  const cShelf = col('Exclusive Shelf', 'Estante', 'Situação', 'Status', 'Prateleira');
  const cShelves = col('Bookshelves', 'Prateleiras', 'Estantes', 'Tags', 'Etiquetas');
  const cPublisher = col('Publisher', 'Editora');
  const cYear = col('Original Publication Year', 'Year Published', 'Ano', 'Ano de publicação');
  const cBinding = col('Binding', 'Formato', 'Tipo');
  const cReview = col('My Review', 'Resenha', 'Comentário', 'Review');
  const cReadCount = col('Read Count', 'Vezes lido', 'Releituras');
  const shelfStatus = v => {
    const n = normalize(v);
    if (!n) return null;
    if (/(did-not-finish|did not finish|abandon)/.test(n)) return 'abandonei';
    if (/(currently-reading|currently reading|lendo)/.test(n)) return 'lendo';
    if (/(to-read|to read|quero|wishlist)/.test(n)) return 'quero';
    if (/(paused|pausado|on-hold)/.test(n)) return 'pausado';
    if (/(^read$|lido|finished)/.test(n)) return 'lido';
    return null;
  };
  const books = [];
  let ignored = 0;
  for (const r of records){
    const rawTitle = r[cTitle];
    if (!rawTitle){ ignored++; continue; }
    const { title, series, seriesVolume } = splitSeriesFromTitle(rawTitle);
    const shelves = cShelves ? r[cShelves].split(/[,;]/).map(x => x.trim()).filter(Boolean) : [];
    let status = cShelf ? shelfStatus(r[cShelf]) : null;
    if (!status) for (const sh of shelves){ status = shelfStatus(sh); if (status) break; }
    if (!status) status = 'lido';
    const favorite = shelves.some(sh => /^(favorites?|favoritos?)$/.test(normalize(sh)));
    const tags = shelves.filter(sh => !shelfStatus(sh) &&
      !/^(favorites?|favoritos?)$/.test(normalize(sh)));
    let rating = null;
    if (cRating && r[cRating]){
      const n = parseFloat(String(r[cRating]).replace(',', '.'));
      if (isFinite(n) && n > 0) rating = isGoodreads && n <= 5 ? n * 2 : n;
    }
    const binding = normalize(cBinding ? r[cBinding] : '');
    const format = /audio/.test(binding) ? 'audiobook'
      : /(ebook|kindle|digital)/.test(binding) ? 'ebook'
      : binding ? 'fisico' : '';
    const finishedDate = cRead ? csvDate(r[cRead]) : '';
    const readings = [];
    const rc = cReadCount ? parseInt(r[cReadCount], 10) : NaN;
    if (isFinite(rc) && rc > 1 && finishedDate)
      for (let i = 1; i < rc; i++) readings.push({ started: '', finished: finishedDate });
    books.push({
      title, series, seriesVolume, favorite,
      author: cAuthor ? r[cAuthor] : '',
      status, rating, tags,
      isbn: cIsbn ? r[cIsbn].replace(/^="?|"?$/g, '') : '',
      pages: cPages ? parseInt(r[cPages], 10) || null : null,
      finishedDate: status === 'lido' ? finishedDate : '',
      startedDate: cStarted ? csvDate(r[cStarted]) : '',
      publisher: cPublisher ? r[cPublisher] : '',
      year: cYear ? parseInt(r[cYear], 10) || null : null,
      format, comment: cReview ? r[cReview] : '', readings
    });
  }
  return { books, ignored, source: isGoodreads ? 'Goodreads' : 'CSV' };
}
function booksToCsv(books){
  const cell = v => {
    const s = String(v ?? '');
    return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = ['Title','Author','ISBN13','My Rating','Number of Pages',
    'Date Read','Date Started','Exclusive Shelf','Bookshelves','Publisher',
    'Original Publication Year','Binding','My Review','Read Count'];
  const shelf = { lido:'read', lendo:'currently-reading', quero:'to-read',
    pausado:'paused', abandonei:'did-not-finish' };
  const lines = [head.join(',')];
  for (const b of books){
    const title = b.series && b.seriesVolume != null
      ? `${b.title} (${b.series}, #${String(b.seriesVolume).replace('.', ',')})` : b.title;
    lines.push([title, b.author, b.isbn,
      b.rating != null ? String(b.rating / 2).replace('.', ',') : '',
      b.pages || '', b.finishedDate || '', b.startedDate || '',
      shelf[b.status] || '',
      [...(b.favorite ? ['favorites'] : []), ...(b.tags || [])].join(', '),
      b.publisher || '',
      b.year || '', FORMATS[b.format] || '', b.comment || '',
      readCount(b) || ''].map(cell).join(','));
  }
  return lines.join('\n');
}
/* Sinopse da Open Library: description pode ser texto ou {value}. */
function extractSynopsis(data){
  const d = data && data.description;
  const text = typeof d === 'string' ? d : (d && typeof d.value === 'string' ? d.value : '');
  return text.replace(/\s+/g, ' ').trim().slice(0, 8000);
}

/* ---------- Pacote C: prateleiras da home e hero ---------- */
/* Selecao/ordenacao das prateleiras (limitadas p/ acervo grande).
   Prateleira vazia nao aparece na tela. */
function homeShelves(books, limit){
  const n = parseIntOrNull(limit) || 12;
  const byUpdated = (a,b) => String(b.updatedAt||b.createdAt||'')
    .localeCompare(String(a.updatedAt||a.createdAt||''));
  const byTitle = (a,b) => normalize(a.title).localeCompare(normalize(b.title));
  return {
    continuar: books.filter(b => b.status === 'lendo')
      .sort(byUpdated).slice(0, n),
    fila: queueOrder(books).slice(0, n),
    favoritos: books.filter(b => b.favorite)
      .sort((a,b) => (b.rating ?? -1) - (a.rating ?? -1) || byUpdated(a,b))
      .slice(0, n),
    topNotas: books.filter(b => b.rating != null)
      .sort((a,b) => b.rating - a.rating || byTitle(a,b)).slice(0, n),
    recentes: books.filter(b => b.status === 'lido')
      .sort((a,b) => String(b.finishedDate||'').localeCompare(String(a.finishedDate||'')) || byUpdated(a,b))
      .slice(0, n)
  };
}
/* v2.5 (visual clean): a home mostra só Continuar lendo e
   Próximos da fila na frente; Top notas, Favoritos, Lidos
   recentes e Citações ficam em "Mais da biblioteca" recolhível.
   A citação em destaque (favorita primeiro) aparece discreta
   acima da seção e não se repete na prateleira de citações. */
function homeLayout(books, limit){
  const sh = homeShelves(books, limit);
  const quotes = allQuotes(books, limit);
  const featuredQuote = quotes.length ? quotes[0] : null;
  const moreQuotes = quotes.slice(1);
  const more = { topNotas: sh.topNotas, favoritos: sh.favoritos,
                 recentes: sh.recentes, quotes: moreQuotes };
  return { continuar: sh.continuar, fila: sh.fila, more,
           featuredQuote,
           hasMore: !!(more.topNotas.length || more.favoritos.length ||
                       more.recentes.length || moreQuotes.length) };
}
/* Estimativa do hero: dias para terminar (lendo/pausado, pelo que
   falta) ou para ler inteiro (quero ler), no ritmo do diario.
   Sem ritmo conhecido, null (a tela mostra outra informacao). */
function heroEstimateDays(book, pagesPerDay){
  const total = parseIntOrNull(book.pages);
  if (!total || !(pagesPerDay > 0)) return null;
  const cur = ['lendo','pausado'].includes(book.status)
    ? (parseIntOrNull(book.currentPage) || 0) : 0;
  if (cur >= total) return null;
  return Math.max(1, Math.ceil((total - cur) / pagesPerDay));
}


/* ---------- v2.4: snapshots, backup automático, diagnóstico, paginação ---------- */
const APP_VERSION = '2.5';
const SNAPSHOT_MAX = 3;
const LIST_PAGE_SIZE = 60;
/* Impressão digital barata do acervo p/ saber se mudou desde o
   último snapshot (não é criptografia, é só detecção de mudança). */
function booksFingerprint(books){
  const s = JSON.stringify(books || []);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return s.length + ':' + h.toString(36);
}
function sanitizeSnapshots(list){
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list){
    if (!x || !Array.isArray(x.books)) continue;
    const at = typeof x.at === 'string' && !isNaN(Date.parse(x.at)) ? x.at : '';
    if (!at) continue;
    out.push({ id: /^[A-Za-z0-9_-]{1,64}$/.test(String(x.id||'')) ? String(x.id)
                 : 'snap-' + Date.parse(at),
               at, fingerprint: String(x.fingerprint || ''),
               goal: x.goal && typeof x.goal === 'object'
                 ? { books: parseIntOrNull(x.goal.books),
                     pages: parseIntOrNull(x.goal.pages) } : {},
               books: x.books });
  }
  return out.sort((a,b) => b.at.localeCompare(a.at)).slice(0, SNAPSHOT_MAX);
}
/* Rotação: novo snapshot entra na frente, duplicado (mesma
   impressão) não entra, teto de 3, mais antigo sai. */
function rotateSnapshots(existing, candidate, max){
  const cap = parseIntOrNull(max) || SNAPSHOT_MAX;
  const cur = sanitizeSnapshots(existing);
  if (!candidate || !Array.isArray(candidate.books) || !candidate.books.length)
    return cur.slice(0, cap);
  const fp = candidate.fingerprint || booksFingerprint(candidate.books);
  if (cur.some(s => s.fingerprint && s.fingerprint === fp))
    return cur.slice(0, cap);
  const snap = { id: candidate.id || ('snap-' + Date.now()),
    at: candidate.at || new Date().toISOString(), fingerprint: fp,
    goal: candidate.goal || {}, books: candidate.books };
  return sanitizeSnapshots([snap, ...cur]).slice(0, cap);
}
/* Snapshot ao abrir: acervo não vazio, mudou desde o último e o
   último tem >24h (ou não existe). */
function snapshotDue(snapshots, books, now){
  if (!books || !books.length) return false;
  const cur = sanitizeSnapshots(snapshots);
  if (!cur.length) return true;
  const t = now ? new Date(now).getTime() : Date.now();
  if (t - Date.parse(cur[0].at) <= 24 * 3600 * 1000) return false;
  return cur[0].fingerprint !== booksFingerprint(books);
}
/* Backup automático semanal (Android): vence 7 dias depois do
   último backup (automático ou manual). */
function autoBackupDue(opts){
  const o = opts || {};
  if (o.enabled === false || !o.bookCount) return false;
  const t = o.now ? new Date(o.now).getTime() : Date.now();
  const last = Math.max(Date.parse(o.lastAutoBackupAt || '') || 0,
                        Date.parse(o.lastBackupAt || '') || 0);
  if (!last) return true;
  return t - last >= 7 * 24 * 3600 * 1000;
}
function pageSlice(items, limit){
  const arr = items || [];
  const n = Math.max(1, parseIntOrNull(limit) || LIST_PAGE_SIZE);
  return { items: arr.slice(0, n), total: arr.length,
           shown: Math.min(n, arr.length), hasMore: arr.length > n,
           remaining: Math.max(0, arr.length - n) };
}
/* Plataforma genérica p/ diagnóstico: sem modelo, sem dados pessoais. */
function genericPlatform(userAgent, isAndroidApp){
  if (isAndroidApp) return 'Android (app)';
  const ua = String(userAgent || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone/iPad (Safari/PWA)';
  if (/Android/i.test(ua)) return 'Android (navegador)';
  return 'Computador (navegador)';
}
/* Texto do diagnóstico p/ colar e mandar: só contagens e estados,
   NUNCA títulos, autores ou qualquer dado do acervo. */
function diagnosticText(info){
  const i = info || {};
  const yn = v => v == null ? 'não sei' : (v ? 'sim' : 'não');
  const lines = [
    'Meus Livros — diagnóstico',
    'Versão: ' + (i.version || APP_VERSION),
    'Aparelho: ' + (i.platform || 'não sei'),
    'Livros: ' + (parseIntOrNull(i.bookCount) ?? 0),
    'Último backup: ' + (i.lastBackupAt
      ? String(i.lastBackupAt).slice(0, 10).split('-').reverse().join('/')
      : 'nunca'),
    'Backup automático: ' + (i.autoBackup || 'não sei'),
    'Cópias internas (snapshots): ' + (parseIntOrNull(i.snapshotCount) ?? 0),
    'Armazenamento persistente: ' + yn(i.persisted),
    'Aberto como app instalado: ' + yn(i.standalone),
    'Sessão de leitura em andamento: ' + yn(i.sessionActive),
    'Checklist do teste: ' + (parseIntOrNull(i.checklistDone) ?? 0) +
      '/' + (parseIntOrNull(i.checklistTotal) ?? 0)
  ];
  return lines.join('\n');
}

if (typeof module !== 'undefined' && module.exports){
  module.exports = { normalize, normalizeIsbn, isbnCanonical, parseRating, fmtRating,
    progressPct, dedupeKey, titleAuthorKey, sanitizeBook, normalizeStatus,
    mergeBooks, replaceBooks, sortBooks, mapSubjects, GENRE_PRESETS,
    titleVariants, canonicalTitle, candidateScore, mergeCandidates,
    buildSearchQueries, authorLastWord, escHtml, localDateStr, isValidDateStr,
    validCoverUrl, validCoverData, bookMatchesSearch, backupReminderDue, backupSnoozeUntil,
    queueOrder, moveInQueue, renumberQueue, roulettePool, roulettePick,
    logReading, diaryStats, estimateFinish, finishedInYear, goalProgress,
    monthlyFinished, ratingDistribution, nextInSeries, readCount,
    parseCsv, csvDate, splitSeriesFromTitle, csvToBooks, booksToCsv,
    extractSynopsis, sanitizeTags, parseVolume, STATUS, FORMATS,
    homeShelves, homeLayout, heroEstimateDays, sanitizeQuotes, sanitizeSessions,
    sanitizeActiveSession, sessionElapsedSeconds, fmtDuration,
    fmtReadingTime, sessionSummary, readingTimeStats, estimateHoursLeft,
    allQuotes, APP_VERSION, SNAPSHOT_MAX, LIST_PAGE_SIZE,
    booksFingerprint, sanitizeSnapshots, rotateSnapshots, snapshotDue,
    autoBackupDue, pageSlice, genericPlatform, diagnosticText };
}

/* ---------- app (navegador / WebView) ---------- */
if (typeof document !== 'undefined'){
const $ = id => document.getElementById(id);
const state = {
  books: [], screen: 'home', tab: 'lido', view: 'capas', theme: 'classica', sort: 'recentes',
  search: '', genre: '', tag: '', favOnly: false, goal: {}, editingId: null, formStatus: 'lido', formGenres: [], formOlKey: '',
  formCoverData: '', formCoverUrl: '', formCandidateGenres: [],
  storageBlocked: false, lastBackupAt: '', backupSnoozeUntil: '',
  autoBackupEnabled: true, lastAutoBackupAt: '', snapshots: [],
  diagChecklist: {}, listLimit: LIST_PAGE_SIZE, moreOpen: false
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
    backupSnoozeUntil: state.backupSnoozeUntil, goal: state.goal,
    autoBackupEnabled: state.autoBackupEnabled,
    lastAutoBackupAt: state.lastAutoBackupAt,
    diagChecklist: state.diagChecklist, moreOpen: state.moreOpen });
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
function coverHtml(book, showScore, showFav = true){
  const src = book.coverData || book.coverUrl;
  const score = showScore && book.rating != null ? `<span class="score">${fmtRating(book.rating)}</span>` : '';
  const fav = showFav && book.favorite ? '<span class="fav-star" aria-label="Favorito">★</span>' : '';
  if (src) return `<div class="cover-wrap"><img class="cover-bg" src="${esc(src)}" alt="" loading="lazy" decoding="async"><img class="cover-img" src="${esc(src)}" alt="Capa de ${esc(book.title)}" loading="lazy" decoding="async" onerror="this.closest('.cover-wrap').classList.add('broken')"><div class="generated cover-fallback" style="background:${coverColor(book.title)}"><div class="g-title">${esc(book.title)}</div><div class="g-author">${esc(book.author)}</div></div>${score}${fav}</div>`;
  return `<div class="cover-wrap"><div class="generated" style="background:${coverColor(book.title)}"><div class="g-title">${esc(book.title)}</div><div class="g-author">${esc(book.author)}</div></div>${score}${fav}</div>`;
}
function badgesHtml(b){
  const out = [];
  if (b.status === 'quero' && b.queuePos) out.push(`<span class="badge queue">#${b.queuePos} na fila</span>`);
  if (b.series) out.push(`<span class="badge">${esc(b.series)}${b.seriesVolume != null ? ' #' + String(b.seriesVolume).replace('.', ',') : ''}</span>`);
  if (readCount(b) > 1) out.push(`<span class="badge">lido ${readCount(b)}×</span>`);
  if (b.loanTo) out.push(`<span class="badge loan">emprestado p/ ${esc(b.loanTo)}</span>`);
  for (const t of (b.tags || []).slice(0, 3)) out.push(`<span class="badge">#${esc(t)}</span>`);
  return out.length ? `<div>${out.join('')}</div>` : '';
}
function metaLine(b){
  const parts = [];
  if (b.genres && b.genres.length) parts.push(esc(b.genres.join(' · ')));
  if (b.status === 'lendo' || b.status === 'pausado' || b.status === 'abandonei'){
    const pct = progressPct(b);
    parts.push(pct != null ? `pág. ${b.currentPage} de ${b.pages} · ${pct}%` : (b.pages ? `${b.pages} pág.` : STATUS[b.status].toLowerCase()));
  } else if (b.status === 'lido'){
    if (b.pages) parts.push(`${b.pages} pág.`);
    if (b.finishedDate) parts.push('lido em ' + b.finishedDate.split('-').reverse().join('/'));
  } else if (b.pages) parts.push(`${b.pages} pág.`);
  return parts.join('<br>') + badgesHtml(b);
}
function visibleBooks(){
  let arr = state.favOnly ? state.books.filter(b => b.favorite)
    : state.books.filter(b => b.status === state.tab);
  if (state.genre) arr = arr.filter(b => (b.genres||[]).some(g => normalize(g) === normalize(state.genre)));
  if (state.tag) arr = arr.filter(b => (b.tags||[]).some(t => normalize(t) === normalize(state.tag)));
  if (state.search) arr = arr.filter(b => bookMatchesSearch(b, state.search));
  return sortBooks(arr, state.sort);
}
function shelfBookHtml(b, meta, play, showScore){
  const pct = ['lendo','pausado'].includes(b.status) ? progressPct(b) : null;
  return `<span class="shelf-item"><button class="shelf-book" data-id="${esc(b.id)}"
      aria-label="${esc(b.title)}${b.author ? ', de ' + esc(b.author) : ''}">
    ${coverHtml(b, !!showScore, false)}
    <span class="shelf-title">${esc(b.title)}</span>
    <span class="shelf-meta">${meta}</span>
    ${pct != null ? `<span class="mini-progress"><span style="width:${pct}%"></span></span>` : ''}
  </button>${play ? `<button class="shelf-play" data-play="${esc(b.id)}"
      aria-label="Ler agora: ${esc(b.title)}" title="Ler agora">▶</button>` : ''}</span>`;
}
function renderHome(){
  const home = $('home');
  if (!state.books.length){
    home.innerHTML = `<div class="home-empty">
      <div class="big">Sua biblioteca começa aqui 📚</div>
      <p>Cadastre o primeiro livro — a busca acha capa, autor e
      gêneros pra você — ou importe um backup/lista que já tenha.</p>
      <div class="home-empty-actions">
        <button class="btn primary" id="home-add">+ Cadastrar livro</button>
        <button class="btn" id="home-import">Importar backup/lista</button>
      </div></div>`;
    $('home-add').onclick = () => openForm(null);
    $('home-import').onclick = () => openDrawer(true);
    return;
  }
  const year = new Date().getFullYear();
  /* v2.5 clean: meta é uma linha com barrinha fina, sem cartão */
  const goal = goalProgress(state.books, state.goal, year);
  const goalCard = (goal.goalBooks || goal.goalPages) ? `
    <button class="goal-line-btn" id="home-goal" aria-label="Meta de leitura de ${year}: ver estatísticas">
      <span class="goal-line-text"><span>Meta de ${year}</span><strong>${
        goal.goalBooks ? `${goal.booksDone} de ${goal.goalBooks} livros` : ''}${
        goal.goalBooks && goal.goalPages ? ' · ' : ''}${
        goal.goalPages ? `${goal.pagesDone.toLocaleString('pt-BR')} de ${goal.goalPages.toLocaleString('pt-BR')} páginas` : ''}</strong></span>
      <span class="goal-thin-bar"><span style="width:${goal.booksPct ?? goal.pagesPct ?? 0}%"></span></span>
    </button>` : `
    <button class="goal-line-btn invite" id="home-goal" aria-label="Definir meta de leitura do ano">
      <span class="goal-line-text"><span>Definir meta de leitura de ${year}</span><span aria-hidden="true">›</span></span>
    </button>`;
  const lay = homeLayout(state.books, 12);
  const shelf = (title, books, goto, meta, play, showScore, extra) =>
    !books.length ? '' : `
    <section class="shelf" aria-label="${title}">
      <div class="shelf-head"><h2>${title}</h2>
        <span class="shelf-head-actions">${extra || ''}
        <button class="shelf-all" data-goto="${goto}">ver tudo ›</button></span></div>
      <div class="shelf-row">${books.map(b => shelfBookHtml(b, meta(b), play, showScore)).join('')}</div>
    </section>`;
  const quoteCard = ({ bookId, title, author, quote }) => `
        <button class="quote-shelf-card" data-quote-book="${esc(bookId)}"
          aria-label="Citação de ${esc(title)}">
          <span class="quote-shelf-text">“${esc(quote.text)}”</span>
          <span class="quote-shelf-meta">${quote.favorite ? '★ ' : ''}${esc(title)}${author ? ' · ' + esc(author) : ''}${quote.page ? ' · pág. ' + quote.page : ''}</span>
        </button>`;
  const quotesShelf = !lay.more.quotes.length ? '' : `
    <section class="shelf" aria-label="Citações">
      <div class="shelf-head"><h2>Citações</h2></div>
      <div class="shelf-row">${lay.more.quotes.map(quoteCard).join('')}</div>
    </section>`;
  const fq = lay.featuredQuote;
  const featuredQuote = !fq ? '' : `
    <button class="featured-quote" data-quote-book="${esc(fq.bookId)}"
      aria-label="Citação em destaque de ${esc(fq.title)}">
      <span class="featured-quote-text">“${esc(fq.quote.text)}”</span>
      <span class="featured-quote-meta">${fq.quote.favorite ? '★ ' : ''}${esc(fq.title)}${fq.author ? ' · ' + esc(fq.author) : ''}</span>
    </button>`;
  const moreSection = !lay.hasMore ? '' : `
    <section class="more-library" aria-label="Mais da biblioteca">
      <button class="more-toggle" id="home-more-toggle"
        aria-expanded="${state.moreOpen}" aria-controls="home-more-panel">
        <span>Mais da biblioteca</span>
        <span class="menu-chevron" aria-hidden="true">▸</span>
      </button>
      <div id="home-more-panel" ${state.moreOpen ? '' : 'hidden'}>
      ${shelf('Top notas', lay.more.topNotas, 'top', b =>
        `★ ${fmtRating(b.rating)}${b.author ? ' · ' + esc(b.author) : ''}`, false, true)}
      ${shelf('Favoritos', lay.more.favoritos, 'favoritos', b =>
        b.rating != null ? `★ ${fmtRating(b.rating)} · ${STATUS[b.status].toLowerCase()}` : STATUS[b.status])}
      ${shelf('Lidos recentes', lay.more.recentes, 'lido', b =>
        b.finishedDate ? 'lido em ' + fmtDate(b.finishedDate) : esc(b.author))}
      ${quotesShelf}
      </div>
    </section>`;
  home.innerHTML = goalCard +
    shelf('Continuar lendo', lay.continuar, 'lendo', b =>
      b.currentPage ? `pág. ${b.currentPage}${b.pages ? ' de ' + b.pages : ''}` : esc(b.author), true) +
    shelf('Próximos da fila', lay.fila, 'quero', b =>
      `#${b.queuePos ?? '–'} na fila${b.pages ? ' · ' + b.pages + ' pág.' : ''}`,
      false, false,
      lay.fila.length > 1
        ? '<button class="shelf-all" id="home-roulette" aria-label="Sortear um livro do Quero ler">🎲 sortear</button>'
        : '') +
    featuredQuote + moreSection;
  const moreToggle = $('home-more-toggle');
  if (moreToggle) moreToggle.onclick = () => {
    state.moreOpen = !state.moreOpen;
    moreToggle.setAttribute('aria-expanded', String(state.moreOpen));
    $('home-more-panel').hidden = !state.moreOpen;
    persistSettings();
  };
  const homeRoulette = $('home-roulette');
  if (homeRoulette) homeRoulette.onclick = () => $('btn-roulette').click();
  $('home-goal').onclick = () => {
    renderStats(); $('import-result').textContent = '';
    openSheet('stats-backdrop');
  };
  for (const el of home.querySelectorAll('[data-id]'))
    el.onclick = () => openDetail(el.dataset.id);
  for (const el of home.querySelectorAll('[data-play]'))
    el.onclick = () => {
      const b = state.books.find(x => x.id === el.dataset.play);
      if (b) startSession(b);
    };
  for (const el of home.querySelectorAll('[data-quote-book]'))
    el.onclick = () => openDetail(el.dataset.quoteBook);
  for (const el of home.querySelectorAll('[data-goto]'))
    el.onclick = () => gotoShelf(el.dataset.goto);
}
function gotoShelf(where){
  state.genre = ''; state.tag = ''; state.favOnly = false;
  if (where === 'favoritos'){ state.favOnly = true; state.sort = 'nota'; }
  else if (where === 'top'){ state.tab = 'lido'; state.screen = 'list'; state.sort = 'nota'; }
  else state.tab = where;
  state.screen = 'list'; state.listLimit = LIST_PAGE_SIZE;
  render(); persistSettings();
  window.scrollTo(0, 0);
}
function render(){
  updateSessionBanner();
  document.documentElement.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]').content =
    state.theme === 'noturna' ? '#10131f' : state.theme === 'editorial' ? '#0f766e' : '#8a5a2b';
  document.body.dataset.screen = state.screen;
  for (const btn of $('tabs').children) btn.classList.toggle('on',
    btn.dataset.tab === 'home' ? state.screen === 'home'
      : state.screen === 'list' && !state.favOnly && btn.dataset.tab === state.tab);
  for (const btn of $('view-seg').children) btn.classList.toggle('on', btn.dataset.view === state.view);
  for (const btn of $('theme-seg').children) btn.classList.toggle('on', btn.dataset.themeVal === state.theme);
  $('sort').value = state.sort;
  const counts = { lido:0, lendo:0, quero:0, pausado:0, abandonei:0 };
  let pagesRead = 0, ratingSum = 0, ratingCount = 0;
  for (const b of state.books){
    counts[b.status]++;
    if (b.status === 'lido' && b.pages) pagesRead += b.pages * Math.max(1, readCount(b));
    if ((b.status === 'lendo' || b.status === 'pausado') && b.currentPage) pagesRead += b.currentPage;
    if (b.rating != null){ ratingSum += b.rating; ratingCount++; }
  }
  $('count-lido').textContent = counts.lido ? `(${counts.lido})` : '';
  $('count-lendo').textContent = counts.lendo ? `(${counts.lendo})` : '';
  $('count-quero').textContent = counts.quero ? `(${counts.quero})` : '';
  $('count-pausado').textContent = counts.pausado ? `(${counts.pausado})` : '';
  $('count-abandonei').textContent = counts.abandonei ? `(${counts.abandonei})` : '';
  $('queue-row').hidden = state.tab !== 'quero' || !counts.quero;
  $('drawer-summary').textContent = state.books.length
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
    chip.onclick = () => { state.genre = chip.dataset.genre; state.listLimit = LIST_PAGE_SIZE; render(); };
  const tagCounts = new Map();
  for (const b of state.books) if (b.status === state.tab)
    for (const t of b.tags || []) tagCounts.set(t, (tagCounts.get(t)||0)+1);
  if (state.favOnly)
    $('tag-chips').innerHTML =
      '<button class="chip on" id="fav-chip" aria-pressed="true">★ Favoritos ×</button>';
  else $('tag-chips').innerHTML = tagCounts.size
    ? [`<button class="chip ${!state.tag?'on':''}" data-tag="">Todas etiquetas</button>`]
      .concat([...tagCounts.entries()].sort((a,b)=>b[1]-a[1])
        .map(([t,c]) => `<button class="chip ${normalize(state.tag)===normalize(t)?'on':''}" data-tag="${esc(t)}">#${esc(t)} (${c})</button>`)).join('')
    : '';
  for (const chip of $('tag-chips').children)
    chip.onclick = chip.id === 'fav-chip'
      ? () => { state.favOnly = false; state.listLimit = LIST_PAGE_SIZE; render(); }
      : () => { state.tag = chip.dataset.tag; state.listLimit = LIST_PAGE_SIZE; render(); };

  const banner = $('backup-banner');
  if (banner) banner.hidden = state.storageBlocked ||
    !backupReminderDue(state.lastBackupAt, state.backupSnoozeUntil, state.books.length);
  if (state.screen === 'home'){
    $('list').hidden = true; $('empty').hidden = true; $('home').hidden = false;
    renderHome();
    return;
  }
  $('home').hidden = true; $('list').hidden = false;
  const books = visibleBooks();
  const list = $('list');
  list.className = 'list ' + state.view;
  $('empty').hidden = books.length > 0;
  if (!books.length){
    const msgs = {
      lido: ['Nenhum livro lido por aqui ainda', 'Toque no botão + e registre o primeiro — com capa, nota e tudo.'],
      lendo: ['Nada em leitura agora', 'Começou um livro? Adicione aqui e acompanhe a página e o progresso.'],
      quero: ['Sua lista de desejos está vazia', 'Anote os próximos livros que você quer ler pra não esquecer.'],
      pausado: ['Nenhum livro pausado', 'Pausou uma leitura? Ela fica guardada aqui, com a página onde parou.'],
      abandonei: ['Nenhum livro abandonado', 'Nem todo livro merece terminar — os que você largar ficam aqui, sem culpa.']
    };
    const m = (state.search || state.genre || state.tag)
      ? ['Nada encontrado', 'Tente outra busca ou limpe os filtros.']
      : msgs[state.tab];
    $('empty').innerHTML = `<div class="big">${m[0]}</div>${m[1]}`;
    list.innerHTML = '';
    return;
  }
  /* v2.4: renderiza em levas (60) — acervo de 1.000 não trava a
     abertura da aba; "Mostrar mais" amplia sem perder a rolagem */
  const page = pageSlice(books, state.listLimit);
  const shownBooks = page.items;
  const moreHtml = page.hasMore
    ? `<button class="btn show-more" id="btn-show-more">Mostrar mais (${page.remaining} restante(s) de ${page.total})</button>` : '';
  if (state.view === 'planilha'){
    list.innerHTML = `<div class="table-head"><span></span><span>Título · autor</span><span style="text-align:right">${(state.tab==='lendo'||state.tab==='pausado'||state.tab==='abandonei')?'Progresso':state.tab==='quero'?'Gêneros':'Nota'}</span><span style="text-align:right">Páginas</span></div>` +
      shownBooks.map(b => `<button class="row-line" data-id="${esc(b.id)}">${coverHtml(b,false)}
        <span><span class="row-title">${b.favorite ? '★ ' : ''}${esc(b.title)}</span><br><span class="row-sub">${esc(b.author)}${b.genres?.length ? ' · ' + esc(b.genres.join(', ')) : ''}</span></span>
        <span class="row-num">${['lendo','pausado','abandonei'].includes(b.status) ? (progressPct(b) != null ? progressPct(b)+'%' : '—') : b.status === 'quero' ? esc((b.genres||[]).join(', ') || '—') : fmtRating(b.rating)}</span>
        <span class="row-pages">${b.pages || '—'}</span></button>`).join('') + moreHtml;
  } else {
    list.innerHTML = shownBooks.map(b => {
      const pct = ['lendo','pausado'].includes(b.status) ? progressPct(b) : null;
      return `<button class="card" data-id="${esc(b.id)}">${coverHtml(b, true)}
        <div class="card-title">${esc(b.title)}</div>
        <div class="card-author">${esc(b.author)}</div>
        ${state.view === 'capas' ? `<div class="card-meta">${metaLine(b)}</div>` : ''}
        ${pct != null ? `<div class="mini-progress"><div style="width:${pct}%"></div></div>` : ''}
      </button>`;
    }).join('') + moreHtml;
  }
  for (const el of list.querySelectorAll('[data-id]'))
    el.onclick = () => openDetail(el.dataset.id);
  const moreBtn = $('btn-show-more');
  if (moreBtn) moreBtn.onclick = () => {
    state.listLimit += LIST_PAGE_SIZE; render();
  };
}
const sheetStack = [];
function openSheet(id){
  $(id).hidden = false;
  const i = sheetStack.indexOf(id);
  if (i >= 0) sheetStack.splice(i, 1);
  sheetStack.push(id);
}
let savedScrollY = null;
function closeSheet(id){
  $(id).hidden = true;
  if (id === 'detail-backdrop' && savedScrollY != null){
    const y = savedScrollY; savedScrollY = null;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }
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
document.querySelectorAll('.sheet-backdrop,.drawer-backdrop').forEach(el =>
  el.addEventListener('click', e => { if (e.target === el) closeSheet(el.id); }));

/* ---------- detalhe ---------- */
let detailId = null;
function fmtDate(ds){ return ds ? ds.split('-').reverse().join('/') : ''; }
async function fetchSynopsis(book){
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    let key = book.olKey;
    if (!key && isbnCanonical(book.isbn)){
      const r = await fetch('https://openlibrary.org/isbn/' +
        isbnCanonical(book.isbn) + '.json', { signal: ctrl.signal });
      if (r.ok){
        const ed = await r.json();
        key = ed.works && ed.works[0] && ed.works[0].key;
      }
    }
    if (!key) return null;
    const r = await fetch('https://openlibrary.org' + key + '.json',
      { signal: ctrl.signal });
    if (!r.ok) return null;
    const text = extractSynopsis(await r.json());
    return text ? { synopsis: text, olKey: key } : null;
  } catch(e){ return null; }
  finally { clearTimeout(timer); }
}
function openDetail(id){
  const b = state.books.find(x => x.id === id); if (!b) return;
  if ($('detail-backdrop').hidden) savedScrollY = window.scrollY;
  detailId = id;
  const pct = progressPct(b);
  const diary = diaryStats(state.books);
  const est = b.status === 'lendo' ? estimateFinish(b, diary.pagesPerDay) : null;
  const next = nextInSeries(state.books, b);
  const rows = [
    ['Situação', STATUS[b.status] + (readCount(b) > 1 ? ` · lido ${readCount(b)}×` : '')],
    b.rating != null ? ['Sua nota', fmtRating(b.rating) + ' / 10'] : null,
    b.genres?.length ? ['Gêneros', b.genres.join(', ')] : null,
    b.tags?.length ? ['Etiquetas', b.tags.map(t => '#' + t).join(' ')] : null,
    b.series ? ['Série', b.series + (b.seriesVolume != null ? ' · volume ' + String(b.seriesVolume).replace('.', ',') : '')] : null,
    b.pages ? ['Páginas', b.currentPage && b.status !== 'lido' ? `${b.currentPage} de ${b.pages} (${pct ?? 0}%)` : String(b.pages)] : null,
    b.startedDate ? ['Comecei em', fmtDate(b.startedDate)] : null,
    b.finishedDate ? ['Terminei em', fmtDate(b.finishedDate)] : null,
    (b.readings || []).length ? ['Leituras anteriores',
      b.readings.map(r => [fmtDate(r.started), fmtDate(r.finished)].filter(Boolean).join(' → ')).join(' · ')] : null,
    est ? ['Estimativa', `termina em ~${est.daysLeft} dia(s) (${fmtDate(est.date)}), no seu ritmo de ${String(diary.pagesPerDay).replace('.', ',')} pág./dia`] : null,
    b.format ? ['Formato', FORMATS[b.format]] : null,
    b.owned != null ? ['Tenho', b.owned ? 'Sim' : 'Não'] : null,
    b.location ? ['Onde está', b.location] : null,
    b.loanTo ? ['Emprestado para', b.loanTo + (b.loanSince ? ' desde ' + fmtDate(b.loanSince) : '')] : null,
    b.publisher ? ['Editora', b.publisher] : null,
    b.year ? ['Ano', String(b.year)] : null,
    b.isbn ? ['ISBN', b.isbn] : null,
    b.comment ? ['Comentário', b.comment] : null
  ].filter(Boolean);
  const rt = readingTimeStats(state.books);
  const hoursLeft = b.status === 'lendo' ? estimateHoursLeft(b, rt) : null;
  const bookSessions = sanitizeSessions(b.sessions);
  if (hoursLeft != null)
    rows.push(['Tempo restante', `~${String(hoursLeft).replace('.', ',')}h de leitura, no seu ritmo de ${String(rt.pagesPerHour).replace('.', ',')} pág./hora`]);
  if (bookSessions.length){
    const sec = bookSessions.reduce((a, s) => a + s.seconds, 0);
    const pg = bookSessions.reduce((a, s) => a + s.pages, 0);
    rows.push(['Tempo neste livro', `${fmtReadingTime(sec)} em ${bookSessions.length} sessão(ões)` +
      (sec >= 60 && pg ? ` · ${String(Math.round(pg / (sec / 3600) * 10) / 10).replace('.', ',')} pág./hora` : '')]);
  }
  const mainAction = {
    quero: '<button class="btn primary" id="d-move">Comecei a ler</button>',
    lendo: '<button class="btn primary" id="d-read-now">▶ Ler agora</button>',
    pausado: '<button class="btn primary" id="d-move">Retomar leitura</button>',
    abandonei: '<button class="btn primary" id="d-move">Dar outra chance</button>',
    lido: '<button class="btn" id="d-move">Ler de novo</button>'
  }[b.status];
  const extra = [];
  if (b.status === 'lendo') extra.push('<button class="btn" id="d-move">Terminei!</button>',
    '<button class="btn" id="d-pause">Pausar</button>',
    '<button class="btn ghost" id="d-drop">Abandonei</button>');
  if (b.status === 'pausado') extra.push('<button class="btn ghost" id="d-drop">Abandonei</button>');
  if (b.status === 'quero'){
    const q = queueOrder(state.books), i = q.findIndex(x => x.id === b.id);
    extra.push(`<span class="badge queue">#${i + 1} de ${q.length} na fila</span>`,
      `<button class="btn small" id="d-up" ${i <= 0 ? 'disabled' : ''}>↑ Subir</button>`,
      `<button class="btn small" id="d-down" ${i >= q.length - 1 ? 'disabled' : ''}>↓ Descer</button>`);
  }
  const heroDays = heroEstimateDays(b, diary.pagesPerDay);
  const heroCards = [
    [b.rating != null ? fmtRating(b.rating) : '—', 'sua nota'],
    [b.pages ? String(b.pages) : '—', 'páginas'],
    b.status === 'lendo' || b.status === 'pausado'
      ? [pct != null ? pct + '%' : '—',
         diary.streak ? `lido · 🔥 ${diary.streak} dia(s)` : 'lido']
      : b.status === 'quero'
        ? [heroDays ? '~' + heroDays + ' dia(s)' : (b.queuePos ? '#' + b.queuePos : '—'),
           heroDays ? 'pra ler no seu ritmo' : 'na fila']
        : b.status === 'lido'
          ? [readCount(b) > 1 ? readCount(b) + '×' : (b.finishedDate ? b.finishedDate.slice(0,4) : '✓'),
             readCount(b) > 1 ? 'vezes lido' : 'ano em que leu']
          : [b.currentPage ? 'pág. ' + b.currentPage : '—', 'onde parou']
  ];
  const heroChips = [
    ...(b.genres || []),
    ...(b.tags || []).map(t => '#' + t),
    ...(b.status === 'quero' && b.queuePos ? ['#' + b.queuePos + ' na fila'] : []),
    ...(b.series ? [b.series + (b.seriesVolume != null
      ? ' #' + String(b.seriesVolume).replace('.', ',') : '')] : []),
    ...(readCount(b) > 1 ? ['lido ' + readCount(b) + '×'] : []),
    ...(b.loanTo ? ['emprestado p/ ' + b.loanTo] : [])
  ];
  const coverSrc = b.coverData || b.coverUrl;
  $('detail-content').innerHTML = `
    <div class="hero">
      ${coverSrc
        ? `<img class="hero-bg" src="${esc(coverSrc)}" alt="" aria-hidden="true"
             onerror="this.remove()">`
        : `<div class="hero-bg" style="background:${coverColor(b.title)}" aria-hidden="true"></div>`}
      <div class="hero-top">
        <button class="hero-btn" id="d-back" aria-label="Voltar">← Voltar</button>
        <button class="hero-btn fav ${b.favorite ? 'on' : ''}" id="d-fav"
          aria-pressed="${!!b.favorite}"
          aria-label="${b.favorite ? 'Desmarcar favorito' : 'Marcar como favorito'}">
          ${b.favorite ? '★ Favorito' : '☆ Favoritar'}</button>
      </div>
      <div class="hero-cover">${coverHtml(b, false)}</div>
    </div>
    <div class="detail-body">
      <div class="detail-title">${esc(b.title)}</div>
      <div class="detail-author">${esc(b.author)}${b.publisher ? ' · ' + esc(b.publisher) : ''}${b.pages ? ' · ' + b.pages + ' pág.' : ''}</div>
      ${heroChips.length ? `<div class="hero-chips">${heroChips.map(c =>
        `<span class="badge">${esc(c)}</span>`).join('')}</div>` : ''}
      <div class="hero-stats">${heroCards.map(([n,l]) =>
        `<div class="hero-stat"><b>${esc(n)}</b><span>${esc(l)}</span></div>`).join('')}</div>
      <div class="detail-actions main">${mainAction}${extra.join('')}</div>
      ${pct != null && ['lendo','pausado'].includes(b.status) ? `<div class="progress-line"><div class="progress-bar"><div style="width:${pct}%"></div></div><span>${pct}%</span></div>` : ''}
      ${['lendo','pausado'].includes(b.status) ? `<div class="page-update">
        <label>Li até a página <input id="d-page" inputmode="numeric" value="${b.currentPage || ''}"></label>
        <button class="btn small primary" id="d-page-save">Registrar hoje</button>
        ${diary.streak ? `<span class="badge">🔥 ${diary.streak} dia(s) seguidos</span>` : ''}
      </div>` : ''}
      <div class="detail-rows">${rows.map(([k,v]) => `<div><b>${k}:</b> ${esc(v)}</div>`).join('')}</div>
      ${next ? `<p class="hint">Próximo da série: <button class="chip" id="d-next">${esc(next.title)}${next.seriesVolume != null ? ' #' + String(next.seriesVolume).replace('.', ',') : ''}</button></p>` : ''}
      ${b.synopsis ? `<h3>Sinopse</h3><p class="synopsis">${esc(b.synopsis)}</p>`
        : (b.olKey || b.isbn) ? '<button class="btn" id="d-synopsis">Buscar sinopse (Open Library)</button>' : ''}
      ${quotesSectionHtml(b)}
      ${sessionsSectionHtml(b)}
      <div class="form-actions">
        <button class="btn danger" id="d-delete">Apagar</button><span class="spacer"></span>
        <button class="btn primary" id="d-edit">Editar</button>
      </div>
    </div>`;
  openSheet('detail-backdrop');
  $('detail-backdrop').querySelector('.sheet').scrollTop = 0;
  $('d-back').onclick = () => closeSheet('detail-backdrop');
  $('d-fav').onclick = async () => {
    const updated = state.books.map(x => x.id === b.id
      ? { ...x, favorite: !x.favorite, updatedAt: new Date().toISOString() } : x);
    if (await commitBooks(updated)){
      toast(b.favorite ? 'Removido dos favoritos.' : '★ Favorito! Ele aparece na tela inicial.');
      openDetail(b.id);
    }
  };
  $('d-edit').onclick = () => { closeSheet('detail-backdrop'); openForm(b); };
  if ($('d-read-now')) $('d-read-now').onclick = () => startSession(b);
  $('d-add-quote').onclick = () => openQuoteForm(b, null);
  for (const el of $('detail-content').querySelectorAll('[data-q-fav],[data-q-share],[data-q-copy],[data-q-edit],[data-q-del]')){
    const qid = el.dataset.qFav || el.dataset.qShare || el.dataset.qCopy ||
      el.dataset.qEdit || el.dataset.qDel;
    const q = sanitizeQuotes(b.quotes).find(x => x.id === qid);
    if (!q) continue;
    el.onclick = async () => {
      if (el.dataset.qShare) return shareQuote(b, q);
      if (el.dataset.qCopy) return copyQuote(b, q);
      if (el.dataset.qEdit) return openQuoteForm(b, q);
      if (el.dataset.qDel && !confirm('Apagar esta citação?')) return;
      const quotes = sanitizeQuotes(b.quotes)
        .filter(x => !(el.dataset.qDel && x.id === qid))
        .map(x => el.dataset.qFav && x.id === qid
          ? { ...x, favorite: !x.favorite } : x);
      const updated = state.books.map(x => x.id === b.id
        ? { ...x, quotes, updatedAt: new Date().toISOString() } : x);
      if (await commitBooks(updated)) openDetail(b.id);
    };
  }
  $('d-delete').onclick = () => deleteBook(b);
  if (next) $('d-next').onclick = () => openDetail(next.id);
  const synBtn = $('d-synopsis');
  if (synBtn) synBtn.onclick = async () => {
    synBtn.disabled = true; synBtn.textContent = 'Buscando sinopse…';
    const found = await fetchSynopsis(b);
    if (!found){ toast('Sem sinopse na Open Library para este livro (ou sem internet).'); synBtn.disabled = false; synBtn.textContent = 'Buscar sinopse (Open Library)'; return; }
    const updated = state.books.map(x => x.id === b.id
      ? { ...x, synopsis: found.synopsis, olKey: found.olKey } : x);
    if (await commitBooks(updated)) openDetail(b.id);
  };
  const pageBtn = $('d-page-save');
  if (pageBtn) pageBtn.onclick = async () => {
    const page = parseIntOrNull($('d-page').value);
    if (page == null){ toast('Escreve a página onde você parou.'); return; }
    if (b.pages && page > b.pages){ toast('A página não pode passar do total do livro.'); return; }
    const updated = state.books.map(x => x.id === b.id
      ? { ...logReading(x, page), status: 'lendo',
          startedDate: x.startedDate || localDateStr(),
          updatedAt: new Date().toISOString() } : x);
    state.tab = 'lendo'; state.screen = 'list';
    if (await commitBooks(updated)){
      await persistSettings();
      toast('Registrado no diário de leitura. 📖');
      openDetail(b.id);
    }
  };
  const moveQueue = async dir => {
    if (await commitBooks(moveInQueue(state.books, b.id, dir))) openDetail(b.id);
  };
  if ($('d-up')) $('d-up').onclick = () => moveQueue(-1);
  if ($('d-down')) $('d-down').onclick = () => moveQueue(1);
  const changeStatus = async (status, tab) => {
    const updated = state.books.map(x => x.id === b.id
      ? { ...x, status, queuePos: status === 'quero' ? x.queuePos : null,
          startedDate: status === 'lendo' && !x.startedDate ? localDateStr() : x.startedDate,
          updatedAt: new Date().toISOString() } : x);
    state.tab = tab; state.screen = 'list';
    closeSheet('detail-backdrop');
    if (await commitBooks(renumberQueue(updated))) await persistSettings();
  };
  if ($('d-pause')) $('d-pause').onclick = () => changeStatus('pausado', 'pausado');
  if ($('d-drop')) $('d-drop').onclick = () => {
    if (confirm(`Marcar “${b.title}” como abandonado? A página onde parou fica guardada.`))
      changeStatus('abandonei', 'abandonei');
  };
  $('d-move').onclick = async () => {
    const snapshot = JSON.parse(JSON.stringify(state.books));
    let books = state.books.map(x => ({ ...x }));
    const book = books.find(x => x.id === b.id);
    if (book.status === 'quero' || book.status === 'pausado' || book.status === 'abandonei'){
      book.status = 'lendo'; book.queuePos = null;
      if (!book.startedDate) book.startedDate = localDateStr();
      state.tab = 'lendo'; state.screen = 'list';
    } else if (book.status === 'lendo'){
      book.status = 'lido';
      book.finishedDate = book.finishedDate || localDateStr();
      if (book.pages) Object.assign(book, logReading(book, book.pages));
      book.currentPage = null;
      state.tab = 'lido'; state.screen = 'list';
      book.updatedAt = new Date().toISOString();
      closeSheet('detail-backdrop');
      if (await commitBooks(renumberQueue(books))){
        await persistSettings();
        toast('Parabéns! Quer dar a nota?');
        openForm(state.books.find(x => x.id === b.id));
      } else { state.books = snapshot; render(); }
      return;
    } else { /* lido -> relendo: guarda a leitura anterior no histórico */
      book.readings = [...(book.readings || []),
        { started: book.startedDate || '', finished: book.finishedDate || '' }]
        .filter(r => r.started || r.finished);
      book.status = 'lendo'; book.currentPage = null;
      book.startedDate = localDateStr(); book.finishedDate = '';
      state.tab = 'lendo'; state.screen = 'list';
    }
    book.updatedAt = new Date().toISOString();
    closeSheet('detail-backdrop');
    if (await commitBooks(renumberQueue(books))) await persistSettings();
    else { state.books = snapshot; render(); }
  };
}
async function deleteBook(b){
  if (!confirm(`Apagar “${b.title}” da biblioteca?`)) return;
  if (activeSession && activeSession.bookId === b.id){
    activeSession = null; pendingStartId = null;
    await persistActiveSession(); updateSessionBanner();
  }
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
  $('wrap-current').style.display =
    ['lendo','pausado','abandonei'].includes(state.formStatus) ? '' : 'none';
  $('wrap-finished').style.display = state.formStatus === 'lido' ? '' : 'none';
  $('wrap-started').style.display = state.formStatus === 'quero' ? 'none' : '';
  updateProgressLine();
}
function updateProgressLine(){
  const pct = progressPct({ pages: $('f-pages').value, currentPage: $('f-current').value });
  const show = ['lendo','pausado'].includes(state.formStatus) && pct != null;
  $('progress-line').hidden = !show;
  if (show){ $('progress-fill').style.width = pct + '%'; $('progress-text').textContent = pct + '% lido'; }
}
function openForm(book){
  state.editingId = book ? book.id : null;
  state.formStatus = book ? book.status : state.tab;
  state.formGenres = book ? [...(book.genres||[])] : [];
  state.formCoverData = book ? (book.coverData||'') : '';
  state.formCoverUrl = book ? (book.coverUrl||'') : '';
  state.formOlKey = book ? (book.olKey||'') : '';
  state.formCandidateGenres = [];
  $('form-title').textContent = book ? 'Editar livro' : 'Novo livro';
  $('f-title').value = book?.title || '';
  $('f-author').value = book?.author || '';
  $('f-rating').value = book?.rating != null ? fmtRating(book.rating) : '';
  $('f-pages').value = book?.pages || '';
  $('f-current').value = book?.currentPage || '';
  $('f-finished').value = book?.finishedDate || '';
  $('f-started').value = book?.startedDate || '';
  $('f-series').value = book?.series || '';
  $('f-volume').value = book?.seriesVolume != null ? String(book.seriesVolume).replace('.', ',') : '';
  $('f-tags').value = (book?.tags || []).join(', ');
  $('f-favorite').checked = !!book?.favorite;
  $('f-format').value = book?.format || '';
  $('f-owned').value = book?.owned === true ? 'sim' : book?.owned === false ? 'nao' : '';
  $('f-location').value = book?.location || '';
  $('f-loanto').value = book?.loanTo || '';
  $('f-loansince').value = book?.loanSince || '';
  $('f-synopsis').value = book?.synopsis || '';
  $('series-list').innerHTML = [...new Set(state.books.map(x => x.series).filter(Boolean))]
    .sort().map(x => `<option value="${esc(x)}">`).join('');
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
  if ($('f-started').value && !isValidDateStr($('f-started').value))
    return fail('A data de início não é uma data válida.');
  if ($('f-loansince').value && !isValidDateStr($('f-loansince').value))
    return fail('A data do empréstimo não é uma data válida.');
  if ($('f-volume').value.trim() && parseVolume($('f-volume').value) == null)
    return fail('O volume da série precisa ser um número (ex.: 1 ou 1,5).');
  const existing = state.books.find(x => x.id === state.editingId);
  /* mudar a situação pode apagar nota/data/página: avisar antes */
  if (existing && existing.status !== state.formStatus){
    const losses = [];
    if (state.formStatus === 'quero' && existing.rating != null) losses.push('a nota');
    if (state.formStatus !== 'lido' && existing.finishedDate &&
        !(state.formStatus === 'lendo' && existing.status === 'lido'))
      losses.push('a data de término');
    if (!['lendo','pausado','abandonei'].includes(state.formStatus) && existing.currentPage)
      losses.push('a página atual');
    if (losses.length && !confirm(
      `Mudar para “${STATUS[state.formStatus]}” apaga ${losses.join(', ')} deste livro. Continuar?`))
      return;
  }
  /* relendo pelo formulário: leitura anterior vai pro histórico */
  let readings = existing ? [...(existing.readings || [])] : [];
  if (existing && existing.status === 'lido' && state.formStatus === 'lendo' &&
      (existing.startedDate || existing.finishedDate))
    readings.push({ started: existing.startedDate || '',
                    finished: existing.finishedDate || '' });
  let book = sanitizeBook({
    id: existing?.id, title, author: $('f-author').value, status: state.formStatus,
    rating: ratingRaw, genres: state.formGenres, pages, currentPage: current,
    startedDate: $('f-started').value ||
      (state.formStatus === 'lendo' && existing?.status !== 'lendo' ? localDateStr() : ''),
    finishedDate: $('f-finished').value, comment: $('f-comment').value,
    publisher: $('f-publisher').value, year: $('f-year').value, isbn: $('f-isbn').value,
    coverData: state.formCoverData, coverUrl: state.formCoverUrl,
    readings, readingLog: existing?.readingLog || [],
    quotes: existing?.quotes || [], sessions: existing?.sessions || [],
    queuePos: existing?.queuePos ?? null,
    tags: $('f-tags').value, series: $('f-series').value,
    seriesVolume: $('f-volume').value, format: $('f-format').value,
    owned: $('f-owned').value === 'sim' ? true : $('f-owned').value === 'nao' ? false : null,
    location: $('f-location').value, loanTo: $('f-loanto').value,
    loanSince: $('f-loansince').value, synopsis: $('f-synopsis').value,
    olKey: state.formOlKey, favorite: $('f-favorite').checked,
    createdAt: existing?.createdAt
  });
  /* página atual nova alimenta o diário de leitura */
  if (['lendo','pausado'].includes(book.status) && current != null &&
      current !== (existing?.currentPage ?? null))
    book = { ...logReading({ ...book, currentPage: existing?.currentPage ?? null }, current),
             status: book.status };
  book.updatedAt = new Date().toISOString();
  /* duplicado no cadastro manual (ISBN ou título+autor) */
  const dupKey = dedupeKey(book), dupTa = titleAuthorKey(book);
  const dup = state.books.find(x => x.id !== book.id &&
    ((dupKey && dedupeKey(x) === dupKey) || (dupTa && titleAuthorKey(x) === dupTa)));
  if (dup && !confirm(
    `Já existe “${dup.title}”${dup.author ? ' de ' + dup.author : ''} na biblioteca. Salvar mesmo assim, como outro livro?`))
    return;
  const newBooks = renumberQueue(existing
    ? state.books.map(x => x.id === existing.id ? book : x)
    : [book, ...state.books]);
  state.tab = book.status; state.screen = 'list'; state.favOnly = false;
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
      genres: mapSubjects(d.subject), olKey: /^\/works\/OL\d+W$/.test(d.key || '') ? d.key : '',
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
      if (c.olKey) state.formOlKey = c.olKey;
      if (!$('f-synopsis').value.trim() && (c.olKey || c.isbn)){
        fetchSynopsis({ olKey: c.olKey || '', isbn: c.isbn || '' }).then(found => {
          if (found && !$('f-synopsis').value.trim()){
            $('f-synopsis').value = found.synopsis;
            state.formOlKey = found.olKey;
          }
        });
      }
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

/* ---------- v2.3: citações ---------- */
let quoteEdit = { bookId: null, quoteId: null };
function quoteTextForCopy(book, q){
  return `“${q.text}”\n— ${book.title}${book.author ? ', ' + book.author : ''}` +
    (q.page ? ` (pág. ${q.page})` : '');
}
function openQuoteForm(book, quote){
  quoteEdit = { bookId: book.id, quoteId: quote ? quote.id : null };
  $('quote-title').textContent = quote ? 'Editar citação' : 'Nova citação';
  $('quote-book').textContent = book.title + (book.author ? ' · ' + book.author : '');
  $('q-text').value = quote ? quote.text : '';
  $('q-page').value = quote && quote.page ? quote.page : '';
  $('q-favorite').checked = !!(quote && quote.favorite);
  $('quote-error').hidden = true;
  openSheet('quote-backdrop');
  $('q-text').focus();
}
$('btn-quote-save').onclick = async () => {
  const book = state.books.find(x => x.id === quoteEdit.bookId);
  if (!book) return;
  const err = $('quote-error');
  const text = $('q-text').value.trim();
  if (!text){ err.textContent = 'Escreve o trecho da citação.'; err.hidden = false; return; }
  const page = parseIntOrNull($('q-page').value);
  if ($('q-page').value.trim() && page == null){
    err.textContent = 'A página precisa ser um número.'; err.hidden = false; return;
  }
  const quotes = sanitizeQuotes(book.quotes);
  if (quoteEdit.quoteId){
    const q = quotes.find(x => x.id === quoteEdit.quoteId);
    if (q){ q.text = text.slice(0, 2000); q.page = page; q.favorite = $('q-favorite').checked; }
  } else {
    quotes.unshift({ id: 'q' + Math.random().toString(36).slice(2,10) + Date.now().toString(36),
      text: text.slice(0, 2000), page, favorite: $('q-favorite').checked,
      createdAt: new Date().toISOString() });
  }
  const updated = state.books.map(x => x.id === book.id
    ? { ...x, quotes: sanitizeQuotes(quotes), updatedAt: new Date().toISOString() } : x);
  if (await commitBooks(updated)){
    closeSheet('quote-backdrop');
    toast('Citação guardada. ❝');
    if (!$('detail-backdrop').hidden) openDetail(book.id);
  } else { err.textContent = 'Não consegui gravar no aparelho.'; err.hidden = false; }
};
async function copyQuote(book, q){
  const text = quoteTextForCopy(book, q);
  try {
    await navigator.clipboard.writeText(text);
    toast('Citação copiada.');
  } catch(e){
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('Citação copiada.'); }
    catch(err){ toast('Não consegui copiar neste aparelho.'); }
    ta.remove();
  }
}
/* Cartão da citação em imagem (canvas), nos tons do tema atual:
   compartilhar pelo Web Share quando existe, senão baixar o PNG. */
function quoteCardBlob(book, q){
  const palettes = {
    classica: { bg1:'#f6efe1', bg2:'#e7d6b4', text:'#3b2a19', muted:'#7a6547', accent:'#8a5a2b', serif:'Georgia, serif' },
    noturna: { bg1:'#171c2e', bg2:'#10131f', text:'#eef0ff', muted:'#a7add6', accent:'#f2b04e', serif:'Georgia, serif' },
    editorial: { bg1:'#ffffff', bg2:'#e6edf2', text:'#17202a', muted:'#5b6b7a', accent:'#0f766e', serif:'system-ui, sans-serif' }
  };
  const p = palettes[state.theme] || palettes.classica;
  const S = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = S; canvas.height = S;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, S);
  grad.addColorStop(0, p.bg1); grad.addColorStop(1, p.bg2);
  ctx.fillStyle = grad; ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = p.accent; ctx.lineWidth = 4;
  ctx.strokeRect(48, 48, S - 96, S - 96);
  ctx.textAlign = 'center';
  ctx.fillStyle = p.accent;
  ctx.font = '150px Georgia, serif';
  ctx.fillText('❝', S / 2, 235);
  const fontSize = q.text.length > 300 ? 40 : q.text.length > 170 ? 47 : 56;
  ctx.font = `italic ${fontSize}px ${p.serif}`;
  ctx.fillStyle = p.text;
  const maxW = S - 220, words = q.text.split(/\s+/), lines = [];
  let line = '';
  for (const w of words){
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && line){ lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  const lineH = fontSize * 1.32;
  let y = Math.max(360, (S - lines.length * lineH) / 2 + fontSize);
  for (const l of lines.slice(0, 12)){ ctx.fillText(l, S / 2, y); y += lineH; }
  ctx.fillStyle = p.accent;
  ctx.fillRect(S / 2 - 45, y + 18, 90, 5);
  ctx.fillStyle = p.text;
  ctx.font = `bold 40px ${p.serif}`;
  ctx.fillText(book.title.slice(0, 60), S / 2, y + 92);
  ctx.fillStyle = p.muted;
  ctx.font = '34px system-ui, sans-serif';
  ctx.fillText([book.author, q.page ? 'pág. ' + q.page : ''].filter(Boolean).join(' · ').slice(0, 70), S / 2, y + 142);
  ctx.font = '28px system-ui, sans-serif';
  ctx.fillText('Meus Livros', S / 2, S - 92);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}
async function shareQuote(book, q){
  try {
    const blob = await quoteCardBlob(book, q);
    if (!blob) throw new Error('canvas');
    const name = 'citacao-' + normalize(book.title).replace(/\s+/g, '-') + '.png';
    const file = new File([blob], name, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })){
      await navigator.share({ files: [file], title: 'Citação — ' + book.title,
        text: quoteTextForCopy(book, q) });
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Cartão da citação baixado.');
  } catch(e){
    if (e && e.name === 'AbortError') return;
    toast('Não consegui gerar o cartão aqui — copiei o texto pra você.');
    copyQuote(book, q);
  }
}
function quotesSectionHtml(b){
  const quotes = sanitizeQuotes(b.quotes);
  const items = quotes.map(q => `
    <article class="quote-card ${q.favorite ? 'fav' : ''}">
      <p class="quote-text">“${esc(q.text)}”</p>
      <div class="quote-meta">${q.page ? 'pág. ' + q.page : ''}${q.favorite ? ' · ★ favorita' : ''}</div>
      <div class="quote-actions">
        <button class="btn small" data-q-fav="${esc(q.id)}" aria-pressed="${!!q.favorite}">${q.favorite ? '★' : '☆'}</button>
        <button class="btn small" data-q-share="${esc(q.id)}">Compartilhar</button>
        <button class="btn small" data-q-copy="${esc(q.id)}">Copiar</button>
        <button class="btn small ghost" data-q-edit="${esc(q.id)}">Editar</button>
        <button class="btn small ghost danger" data-q-del="${esc(q.id)}">Apagar</button>
      </div>
    </article>`).join('');
  return `<h3>Citações${quotes.length ? ` (${quotes.length})` : ''}</h3>
    ${items || '<p class="hint">Nenhuma citação guardada ainda. Achou um trecho bom? Guarda aqui.</p>'}
    <button class="btn" id="d-add-quote">+ Adicionar citação</button>`;
}
function sessionsSectionHtml(b){
  const sessions = sanitizeSessions(b.sessions);
  if (!sessions.length) return '';
  const total = sessions.reduce((a, s) => a + s.seconds, 0);
  const recent = [...sessions].reverse().slice(0, 5);
  return `<h3>Sessões de leitura</h3>
    <p class="hint">${sessions.length} sessão(ões) cronometrada(s) · ${fmtReadingTime(total)} no total</p>
    ${recent.map(s => `<div class="bar-row"><span>${s.date ? fmtDate(s.date) : '—'}</span>
      <span>${fmtReadingTime(s.seconds)}${s.pages ? ' · ' + s.pages + ' pág.' : ''}${s.toPage ? ' · parou na pág. ' + s.toPage : ''}</span><span></span></div>`).join('')}`;
}
function renderDrawerQuotes(){
  const box = $('drawer-quotes');
  if (!box) return;
  const total = state.books.reduce((a, b) => a + (b.quotes || []).length, 0);
  $('drawer-quotes-count').textContent = total
    ? total + (total === 1 ? ' citação guardada' : ' citações guardadas')
    : 'Nenhuma ainda';
  const items = allQuotes(state.books, 8);
  box.innerHTML = items.length ? items.map(({ bookId, title, quote }) => `
    <button class="drawer-quote" data-quote-book="${esc(bookId)}">
      <span class="drawer-quote-text">“${esc(quote.text)}”</span>
      <span class="drawer-quote-meta">${quote.favorite ? '★ ' : ''}${esc(title)}${quote.page ? ' · pág. ' + quote.page : ''}</span>
    </button>`).join('')
    : '<p class="hint">Guarde trechos favoritos no detalhe de cada livro e eles aparecem aqui e na tela inicial.</p>';
  for (const el of box.querySelectorAll('[data-quote-book]'))
    el.onclick = () => { closeSheet('drawer-backdrop'); openDetail(el.dataset.quoteBook); };
}

/* ---------- v2.3: sessão de leitura cronometrada ---------- */
/* Uma sessão por vez, persistida (IndexedDB + espelho localStorage):
   fechar o app ou trocar de aba não perde o cronômetro — ao reabrir,
   o tempo decorrido é o de relógio, descontadas as pausas. */
let activeSession = null;
let pendingStartId = null;
let sessionFinishSeconds = null;
let lastSessionSummary = null;
async function persistActiveSession(){
  try {
    if (activeSession)
      localStorage.setItem('meuslivros:activeSession', JSON.stringify(activeSession));
    else localStorage.removeItem('meuslivros:activeSession');
  } catch(e){}
  await store.set('activeSession', activeSession);
}
function sessionBook(){
  return activeSession
    ? state.books.find(b => b.id === activeSession.bookId) || null : null;
}
function updateSessionBanner(){
  const banner = $('session-banner');
  if (!banner) return;
  const b = sessionBook();
  banner.hidden = !b;
  if (!b) return;
  $('session-banner-text').textContent =
    `⏱ Lendo “${b.title}” · ${fmtDuration(sessionElapsedSeconds(activeSession))}` +
    (activeSession.resumedAt ? '' : ' (pausada)');
}
/* relógio de 1s: só atualiza os textos, sem re-renderizar a tela */
setInterval(() => {
  if (!activeSession) return;
  updateSessionBanner();
  const clock = $('session-clock');
  if (clock && sessionFinishSeconds == null)
    clock.textContent = fmtDuration(sessionElapsedSeconds(activeSession));
}, 1000);
$('btn-session-resume').onclick = () => openSessionSheet();

function startSession(book){
  if (activeSession && activeSession.bookId === book.id){
    openSessionSheet(); return;
  }
  if (activeSession && sessionBook()){
    /* já há sessão em outro livro: abre aquela p/ encerrar antes */
    pendingStartId = book.id;
    openSessionSheet();
    return;
  }
  activeSession = { bookId: book.id, startedAt: Date.now(),
    startPage: book.currentPage || 0, accumulatedSec: 0,
    resumedAt: Date.now() };
  sessionFinishSeconds = null;
  persistActiveSession();
  updateSessionBanner();
  openSessionSheet();
}
function openSessionSheet(){
  const b = sessionBook();
  if (!b){ activeSession = null; persistActiveSession(); updateSessionBanner(); return; }
  sessionFinishSeconds = null;
  const pending = pendingStartId
    ? state.books.find(x => x.id === pendingStartId) : null;
  const paused = !activeSession.resumedAt;
  $('session-content').innerHTML = `
    <div class="session-box">
      ${pending && pending.id !== b.id
        ? `<p class="hint session-notice">Já há uma sessão em andamento. Encerre esta para começar “${esc(pending.title)}”.</p>` : ''}
      <div class="session-cover">${coverHtml(b, false)}</div>
      <div class="detail-title">${esc(b.title)}</div>
      <div class="detail-author">${esc(b.author)}</div>
      <div class="session-clock" id="session-clock" aria-label="Tempo de leitura">${fmtDuration(sessionElapsedSeconds(activeSession))}</div>
      <p class="hint">desde a página ${activeSession.startPage || 0}${paused ? ' · pausada' : ''}<br>
      Pode fechar esta tela ou o app: o cronômetro continua e a sessão fica guardada.</p>
      <div class="stack">
        <button class="btn" id="s-pause">${paused ? '▶ Retomar' : '⏸ Pausar'}</button>
        <button class="btn primary" id="s-finish">Encerrar sessão</button>
        <button class="btn ghost" id="s-minimize">Minimizar</button>
        <button class="btn ghost danger" id="s-cancel">Cancelar sessão (descartar)</button>
      </div>
    </div>`;
  openSheet('session-backdrop');
  $('s-minimize').onclick = () => closeSheet('session-backdrop');
  $('s-pause').onclick = async () => {
    if (activeSession.resumedAt){
      activeSession.accumulatedSec = sessionElapsedSeconds(activeSession);
      activeSession.resumedAt = null;
    } else activeSession.resumedAt = Date.now();
    await persistActiveSession();
    updateSessionBanner();
    openSessionSheet();
  };
  $('s-cancel').onclick = async () => {
    if (!confirm('Cancelar a sessão e descartar o tempo cronometrado?')) return;
    activeSession = null;
    await persistActiveSession();
    updateSessionBanner();
    closeSheet('session-backdrop');
    toast('Sessão cancelada.');
    const next = pendingStartId
      ? state.books.find(x => x.id === pendingStartId) : null;
    pendingStartId = null;
    if (next) startSession(next);
  };
  $('s-finish').onclick = () => {
    /* congela o relógio: se fechar o app aqui, a sessão fica pausada */
    sessionFinishSeconds = sessionElapsedSeconds(activeSession);
    activeSession.accumulatedSec = sessionFinishSeconds;
    activeSession.resumedAt = null;
    persistActiveSession();
    updateSessionBanner();
    renderSessionFinish(b);
  };
}
function renderSessionFinish(b){
  const seconds = sessionFinishSeconds ?? sessionElapsedSeconds(activeSession);
  $('session-content').innerHTML = `
    <div class="session-box">
      <div class="detail-title">Encerrar sessão</div>
      <div class="detail-author">${esc(b.title)}</div>
      <div class="session-clock">${fmtDuration(seconds)}</div>
      <label class="field">Parou em qual página?
        <input id="s-page" inputmode="numeric" value="${b.currentPage || activeSession.startPage || ''}">
      </label>
      <p class="hint">Você começou na página ${activeSession.startPage || 0}. O avanço entra no diário de leitura de hoje.</p>
      <p class="error" id="s-error" hidden></p>
      <div class="stack">
        <button class="btn primary" id="s-save">Registrar sessão</button>
        <button class="btn ghost" id="s-back">Voltar (continuar lendo)</button>
      </div>
    </div>`;
  openSheet('session-backdrop');
  $('s-page').focus();
  $('s-back').onclick = () => openSessionSheet();
  $('s-save').onclick = async () => {
    const err = $('s-error');
    const fail = msg => { err.textContent = msg; err.hidden = false; };
    const page = parseIntOrNull($('s-page').value);
    if (page == null) return fail('Escreve a página onde você parou.');
    if (page < (activeSession.startPage || 0))
      return fail(`Essa página é menor que a inicial (${activeSession.startPage || 0}). Corrige aí — não registro avanço negativo.`);
    if (b.pages && page > b.pages)
      return fail('A página não pode passar do total do livro.');
    const pagesRead = page - (activeSession.startPage || 0);
    const record = { id: 's' + Math.random().toString(36).slice(2,10) + Date.now().toString(36),
      date: localDateStr(), startedAt: new Date(activeSession.startedAt).toISOString(),
      seconds, pages: pagesRead,
      fromPage: activeSession.startPage || 0, toPage: page };
    const updated = state.books.map(x => x.id === b.id
      ? { ...logReading(x, page), status: 'lendo',
          startedDate: x.startedDate || localDateStr(),
          sessions: sanitizeSessions([...(x.sessions || []), record]),
          updatedAt: new Date().toISOString() } : x);
    if (!(await commitBooks(updated))){
      return fail('Não consegui gravar no aparelho. A sessão continua guardada; tenta de novo.');
    }
    lastSessionSummary = { book: state.books.find(x => x.id === b.id),
      ...sessionSummary(seconds, pagesRead), toPage: page };
    activeSession = null;
    sessionFinishSeconds = null;
    await persistActiveSession();
    updateSessionBanner();
    renderSessionSummary();
  };
}
function renderSessionSummary(){
  const s = lastSessionSummary;
  if (!s){ closeSheet('session-backdrop'); return; }
  const pct = s.book ? progressPct(s.book) : null;
  const pending = pendingStartId
    ? state.books.find(x => x.id === pendingStartId) : null;
  $('session-content').innerHTML = `
    <div class="session-box">
      <div class="session-done">✓</div>
      <div class="detail-title">Sessão registrada</div>
      <div class="detail-author">${esc(s.book ? s.book.title : '')}</div>
      <div class="hero-stats">
        <div class="hero-stat"><b>${fmtReadingTime(s.seconds)}</b><span>tempo lendo</span></div>
        <div class="hero-stat"><b>${s.pages}</b><span>página(s)</span></div>
        <div class="hero-stat"><b>${s.pagesPerHour != null ? String(s.pagesPerHour).replace('.', ',') : '—'}</b><span>pág./hora</span></div>
      </div>
      <p class="hint">Você parou na página ${s.toPage}${pct != null ? ` · ${pct}% do livro` : ''}. Registrado no diário de hoje. 📖</p>
      <div class="stack">
        ${pending ? `<button class="btn primary" id="s-next">▶ Começar “${esc(pending.title)}”</button>` : ''}
        <button class="btn ${pending ? '' : 'primary'}" id="s-close">Fechar</button>
      </div>
    </div>`;
  openSheet('session-backdrop');
  $('s-close').onclick = () => { pendingStartId = null; closeSheet('session-backdrop'); };
  const nextBtn = $('s-next');
  if (nextBtn) nextBtn.onclick = () => {
    const next = pending; pendingStartId = null; startSession(next);
  };
}

/* ---------- estatísticas, backup e importação ---------- */
function renderStats(){
  const counts = { lido:0, lendo:0, quero:0, pausado:0, abandonei:0 };
  let pagesRead = 0, pagesTotal = 0, ratingSum = 0, ratingCount = 0, best = null;
  const byGenre = new Map(), byAuthor = new Map();
  for (const b of state.books){
    counts[b.status]++;
    if (b.pages) pagesTotal += b.pages;
    if (b.status === 'lido' && b.pages) pagesRead += b.pages * Math.max(1, readCount(b));
    if ((b.status === 'lendo' || b.status === 'pausado') && b.currentPage) pagesRead += b.currentPage;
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
  const year = new Date().getFullYear();
  const goal = goalProgress(state.books, state.goal, year);
  const diary = diaryStats(state.books);
  const months = monthlyFinished(state.books, year);
  const maxMonth = Math.max(1, ...months);
  const monthNames = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
  const dist = ratingDistribution(state.books);
  const maxDist = Math.max(1, ...dist);
  const lent = state.books.filter(b => b.loanTo);
  const favCount = state.books.filter(b => b.favorite).length;
  /* donut de gêneros (conic-gradient, sem biblioteca) */
  const genreEntries = [...byGenre.values()].sort((a,b)=>b.n-a.n);
  const genreTotal = genreEntries.reduce((a,e)=>a+e.n,0);
  const donutColors = ['#b07d2b','#0f766e','#8a2f23','#274156','#6b4a8a','#3d5a3a','#a06a1c','#20555c'];
  let donutAcc = 0;
  const donutStops = genreEntries.slice(0,8).map((e,i) => {
    const from = donutAcc / Math.max(1,genreTotal) * 360;
    donutAcc += e.n;
    const to = donutAcc / Math.max(1,genreTotal) * 360;
    return `${donutColors[i % donutColors.length]} ${from}deg ${to}deg`;
  }).join(', ');
  const donutHtml = genreTotal ? `<div class="donut-wrap">
      <div class="donut" role="img" aria-label="Distribuição por gênero"
        style="background:conic-gradient(${donutStops})"></div>
      <div class="donut-legend">${genreEntries.slice(0,8).map((e,i) =>
        `<div><span class="dot" style="background:${donutColors[i % donutColors.length]}"></span>${esc(e.label)} · ${e.n}</div>`).join('')}</div>
    </div>` : '';
  const goalHtml = (goal.goalBooks || goal.goalPages) ? `
    <h3>Meta de ${year}</h3>
    ${goal.goalBooks ? `<div>${goal.booksDone} de ${goal.goalBooks} livros (${goal.booksPct}%)</div>
      <div class="goal-bar"><div style="width:${goal.booksPct}%"></div></div>` : ''}
    ${goal.goalPages ? `<div>${goal.pagesDone.toLocaleString('pt-BR')} de ${goal.goalPages.toLocaleString('pt-BR')} páginas (${goal.pagesPct}%)</div>
      <div class="goal-bar"><div style="width:${goal.pagesPct}%"></div></div>` : ''}`
    : '<p class="hint">Defina uma meta do ano aqui embaixo e acompanhe o progresso.</p>';
  $('stats-content').innerHTML = `
    <div class="stat-grid">
      <div class="stat"><div class="n">${counts.lido}</div><div class="l">livros lidos</div></div>
      <div class="stat"><div class="n">${counts.lendo}</div><div class="l">lendo agora</div></div>
      <div class="stat"><div class="n">${counts.quero}</div><div class="l">quero ler</div></div>
      <div class="stat"><div class="n">${counts.pausado + counts.abandonei}</div><div class="l">pausados/abandonados</div></div>
      <div class="stat"><div class="n">${pagesRead.toLocaleString('pt-BR')}</div><div class="l">páginas lidas</div></div>
      <div class="stat"><div class="n">${ratingCount ? fmtRating(ratingSum/ratingCount) : '—'}</div><div class="l">nota média</div></div>
      <div class="stat"><div class="n">${diary.streak ? '🔥 ' + diary.streak : '—'}</div><div class="l">dias seguidos lendo</div></div>
      <div class="stat"><div class="n">${diary.pagesPerDay ? String(diary.pagesPerDay).replace('.', ',') : '—'}</div><div class="l">páginas/dia (30 dias)</div></div>
      <div class="stat"><div class="n">${favCount ? '★ ' + favCount : '—'}</div><div class="l">favoritos</div></div>
      ${(() => { const rt = readingTimeStats(state.books); return rt.count ? `
      <div class="stat"><div class="n">${fmtReadingTime(rt.seconds)}</div><div class="l">tempo de leitura (${rt.count} sessão(ões))</div></div>
      <div class="stat"><div class="n">${rt.pagesPerHour != null ? String(rt.pagesPerHour).replace('.', ',') : '—'}</div><div class="l">páginas/hora (cronômetro)</div></div>` : ''; })()}
      ${(() => { const qc = state.books.reduce((a, b) => a + (b.quotes || []).length, 0);
        return qc ? `<div class="stat"><div class="n">❝ ${qc}</div><div class="l">citações guardadas</div></div>` : ''; })()}
    </div>
    ${goalHtml}
    ${best ? `<p class="hint">Maior nota: <strong>${esc(best.title)}</strong> (${fmtRating(best.rating)})</p>` : ''}
    ${lent.length ? `<h3>Emprestados (${lent.length})</h3>` + lent.slice(0, 20).map(b =>
      `<div class="bar-row"><span>${esc(b.title)}</span><span>${esc(b.loanTo)}${b.loanSince ? ' desde ' + fmtDate(b.loanSince) : ''}</span><span></span></div>`).join('') +
      (lent.length > 20 ? `<p class="hint">…e mais ${lent.length - 20} emprestado(s).</p>` : '') : ''}
    <h3>Livros terminados por mês em ${year}</h3>
    <div class="month-chart">${months.map((n, i) =>
      `<div class="m"><span class="mv">${n || ''}</span><div class="bar" style="height:${Math.max(2, Math.round(n / maxMonth * 62))}px"></div><span class="ml">${monthNames[i]}</span></div>`).join('')}</div>
    <h3>Distribuição de notas</h3>
    ${dist.map((n, nota) => n ? `<div class="bar-row"><span>Nota ${nota}</span><span class="bar-track"><div style="width:${Math.round(n/maxDist*100)}%"></div></span><span>${n}</span></div>` : '').join('') || '<p class="hint">Nenhuma nota ainda.</p>'}
    <h3>Por gênero (lidos e lendo)</h3>${donutHtml}${bars(byGenre)}
    <h3>Por autor (lidos e lendo)</h3>${bars(byAuthor)}`;
  $('goal-books').value = state.goal.books || '';
  $('goal-pages').value = state.goal.pages || '';
}
function backupJson(){
  return JSON.stringify({
    app: 'meus-livros', version: 3, exportedAt: new Date().toISOString(),
    goal: state.goal, books: state.books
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
async function markBackupDone(auto){
  state.lastBackupAt = new Date().toISOString();
  if (auto) state.lastAutoBackupAt = state.lastBackupAt;
  state.backupSnoozeUntil = '';
  const sub = $('drawer-last-backup');
  if (sub) sub.textContent =
    'Último backup em ' + fmtDate(state.lastBackupAt.slice(0, 10));
  await persistSettings();
  renderBackupExtras();
  render();
}

/* ---------- v2.4: snapshots internos + backup automático ---------- */
async function persistSnapshots(){
  return store.set('snapshots', state.snapshots);
}
async function maybeCreateSnapshot(force){
  if (state.storageBlocked || !state.books.length) return false;
  if (!force && !snapshotDue(state.snapshots, state.books)) return false;
  const before = state.snapshots;
  state.snapshots = rotateSnapshots(state.snapshots, {
    at: new Date().toISOString(),
    goal: { ...state.goal },
    books: JSON.parse(JSON.stringify(state.books))
  });
  if (state.snapshots === before || !state.snapshots.length) return false;
  const ok = await persistSnapshots();
  if (!ok) state.snapshots = before;
  return ok;
}
function isAndroidApp(){
  return !!(window.AndroidBridge && AndroidBridge.saveFile);
}
async function maybeAutoBackup(){
  if (!isAndroidApp() || !AndroidBridge.saveAutoBackup) return;
  if (!autoBackupDue({ enabled: state.autoBackupEnabled,
        lastAutoBackupAt: state.lastAutoBackupAt,
        lastBackupAt: state.lastBackupAt,
        bookCount: state.books.length })) return;
  const name = 'meus-livros-backup-' + localDateStr() + '.json';
  let ok = false;
  try { ok = !!AndroidBridge.saveAutoBackup(name, backupJson()); }
  catch(e){ ok = false; }
  if (ok){
    await markBackupDone(true);
    toast('💾 Backup automático salvo em Downloads/MeusLivros.');
  } else {
    toast('Não consegui salvar o backup automático em Downloads. O manual continua no menu ☰.');
  }
}
function fmtDateTime(iso){
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const pad = n => String(n).padStart(2, '0');
  return fmtDate(localDateStr(d)) + ' às ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function renderBackupExtras(){
  const box = $('backup-auto');
  if (!box) return;
  const android = isAndroidApp();
  box.innerHTML = android ? `
    <label class="field check-field"><input type="checkbox" id="auto-backup-toggle"
      ${state.autoBackupEnabled ? 'checked' : ''}>
      Backup automático semanal em Downloads/MeusLivros</label>
    <p class="hint">${state.lastAutoBackupAt
      ? 'Último automático em ' + fmtDateTime(state.lastAutoBackupAt) + '.'
      : 'Ao abrir o app, se fizer 7 dias do último backup, ele salva sozinho.'}</p>`
  : `<p class="hint">No iPhone o sistema não deixa o app gravar arquivo
     sozinho: as cópias internas abaixo protegem contra erro recente, e
     o <strong>Exportar backup</strong> acima é o arquivo pra guardar fora
     (1 toque, de vez em quando).</p>`;
  const toggle = $('auto-backup-toggle');
  if (toggle) toggle.onchange = async () => {
    state.autoBackupEnabled = toggle.checked;
    await persistSettings();
    toast(toggle.checked ? 'Backup automático ligado.' : 'Backup automático desligado.');
    if (toggle.checked) maybeAutoBackup();
  };
  const list = $('snapshot-list');
  if (!list) return;
  list.innerHTML = '<h3 class="drawer-h3">Cópias internas automáticas</h3>' +
    (state.snapshots.length ? state.snapshots.map(s => `
      <div class="snapshot-row">
        <span><strong>${fmtDateTime(s.at)}</strong><br>
        <span class="hint">${s.books.length} livro(s)</span></span>
        <button class="btn small" data-snap="${esc(s.id)}">Restaurar</button>
      </div>`).join('')
    : '<p class="hint">Nenhuma ainda — a primeira é criada ao abrir o app com livros cadastrados.</p>') +
    '<p class="hint">Até 3 cópias datadas, criadas sozinhas (no máximo 1 por dia, quando algo mudou). Restaurar troca o acervo atual pela cópia — a situação atual vira uma cópia antes, pra dar pra voltar.</p>';
  for (const btn of list.querySelectorAll('[data-snap]'))
    btn.onclick = () => restoreSnapshot(btn.dataset.snap);
}
async function restoreSnapshot(id){
  const snap = state.snapshots.find(s => s.id === id);
  if (!snap) return;
  if (!confirm(`Restaurar a cópia de ${fmtDateTime(snap.at)} (${snap.books.length} livro(s))?\n\nEla substitui os ${state.books.length} livro(s) atuais. A situação atual vira uma cópia interna antes, pra dar pra voltar.`))
    return;
  await maybeCreateSnapshot(true);
  const result = replaceBooks(snap.books);
  result.books = renumberQueue(result.books);
  if (!(await commitBooks(result.books))){
    toast('Não consegui gravar a restauração — nada mudou.');
    return;
  }
  if (snap.goal && (snap.goal.books || snap.goal.pages)){
    state.goal = { books: parseIntOrNull(snap.goal.books),
                   pages: parseIntOrNull(snap.goal.pages) };
    await persistSettings();
  }
  renderBackupExtras();
  toast('Cópia interna restaurada.');
}

/* ---------- v2.4: diagnóstico + checklist guiado ---------- */
const DIAG_CHECKLIST = [
  ['icon', 'O ícone na Tela de Início é o do livro (não um genérico)? Se for genérico: segure o atalho, apague, abra o endereço no Safari e adicione de novo (Compartilhar → Adicionar à Tela de Início). O acervo não se perde.'],
  ['open-icon', 'Abrir pelo ícone da Tela de Início (não pelo Safari) e o app abre na biblioteca.'],
  ['test-book', 'Cadastrar um livro de teste (busca acha capa?) e depois apagar ele.'],
  ['backup', 'Fazer um backup pelo menu ☰ → Backup e importação → Exportar backup, e guardar o arquivo.'],
  ['reopen', 'Fechar o app de verdade, reabrir pelo ícone e conferir que os livros continuam lá.']
];
let diagInfo = {};
async function collectDiagnostic(){
  let persisted = null, usage = null;
  try {
    if (navigator.storage && navigator.storage.persisted)
      persisted = await navigator.storage.persisted();
    if (navigator.storage && navigator.storage.estimate){
      const est = await navigator.storage.estimate();
      if (est && est.usage != null) usage = est.usage;
    }
  } catch(e){ /* diagnóstico nunca quebra o app */ }
  const standalone = (window.matchMedia &&
      window.matchMedia('(display-mode: standalone)').matches) ||
    navigator.standalone === true || isAndroidApp();
  diagInfo = {
    version: APP_VERSION,
    platform: genericPlatform(navigator.userAgent, isAndroidApp()),
    bookCount: state.books.length,
    lastBackupAt: state.lastBackupAt,
    autoBackup: isAndroidApp()
      ? (state.autoBackupEnabled ? 'ligado (semanal em Downloads)' : 'desligado')
      : 'cópias internas + exportação manual (limite do iOS)',
    snapshotCount: state.snapshots.length,
    persisted, standalone,
    sessionActive: !!activeSession,
    checklistDone: DIAG_CHECKLIST.filter(([id]) => state.diagChecklist[id]).length,
    checklistTotal: DIAG_CHECKLIST.length,
    usage
  };
  return diagInfo;
}
async function renderDiagnostic(){
  const box = $('diag-content');
  if (!box) return;
  const i = await collectDiagnostic();
  const yn = v => v == null ? 'não sei' : (v ? 'sim' : 'não');
  const rows = [
    ['Versão do app', 'v' + i.version],
    ['Aparelho', i.platform],
    ['Livros neste aparelho', String(i.bookCount)],
    ['Último backup', i.lastBackupAt ? fmtDateTime(i.lastBackupAt) : 'nunca'],
    ['Backup automático', i.autoBackup],
    ['Cópias internas', String(i.snapshotCount) +
      (state.snapshots[0] ? ' (última: ' + fmtDateTime(state.snapshots[0].at) + ')' : '')],
    ['Armazenamento persistente', yn(i.persisted) +
      (i.usage != null ? ' · usando ~' + Math.max(1, Math.round(i.usage / 1024)) + ' KB' : '')],
    ['Aberto como app instalado', yn(i.standalone)],
    ['Sessão de leitura em andamento', i.sessionActive
      ? 'sim · ' + fmtDuration(sessionElapsedSeconds(activeSession)) : 'não']
  ];
  box.innerHTML = rows.map(([k,v]) =>
    `<div class="diag-row"><span>${k}</span><strong>${esc(v)}</strong></div>`).join('') +
    '<h3 class="drawer-h3">Teste guiado (principalmente no iPhone)</h3>' +
    DIAG_CHECKLIST.map(([id, label]) => `
      <label class="field check-field diag-check">
        <input type="checkbox" data-diag="${id}" ${state.diagChecklist[id] ? 'checked' : ''}>
        <span>${label}</span>
      </label>`).join('') +
    `<p class="hint">${i.checklistDone}/${i.checklistTotal} itens conferidos. ` +
    'O botão abaixo copia um resuminho (versão, contagens e estados — sem títulos nem dados pessoais) pra mandar pra quem cuida do app.</p>';
  for (const el of box.querySelectorAll('[data-diag]'))
    el.onchange = async () => {
      state.diagChecklist[el.dataset.diag] = el.checked;
      await persistSettings();
      renderDiagnostic();
    };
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
    if (!Array.isArray(data) && Number(data.version) > 3 &&
        !confirm('Este backup é de uma versão mais nova do app; alguns campos podem não entrar. Continuar?'))
      return;
    if (mode === 'replace'){
      await maybeCreateSnapshot(true); /* desfazer possível via cópia interna */
      const valid = list.filter(x => x && String(x.title || x.name || '').trim()).length;
      if (!confirm(`Substituir TODOS os ${state.books.length} livro(s) atuais pelos ${valid} do arquivo?\n\nO que está só neste aparelho e não está no arquivo será apagado.`))
        return;
      if (state.books.length && !confirm('Tem certeza? Essa troca não tem desfazer (só importando outro backup).'))
        return;
    }
    const result = mode === 'replace'
      ? replaceBooks(list) : mergeBooks(state.books, list);
    result.books = renumberQueue(result.books);
    if (!(await commitBooks(result.books))){
      out.textContent = 'Não consegui gravar a importação no aparelho — nada mudou.';
      return;
    }
    if (!Array.isArray(data) && data.goal &&
        (mode === 'replace' || !state.goal.books && !state.goal.pages)){
      state.goal = { books: parseIntOrNull(data.goal.books),
                     pages: parseIntOrNull(data.goal.pages) };
      await persistSettings();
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
$('csv-input').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const out = $('import-result');
  try {
    if (file.size > MAX_IMPORT_BYTES) throw new Error('arquivo grande demais (máx. 25 MB)');
    const parsed = csvToBooks(await file.text());
    if (!parsed || !parsed.books.length)
      throw new Error('não reconheci as colunas — precisa ser o CSV exportado do Goodreads ou compatível (Skoob)');
    if (parsed.books.length > MAX_IMPORT_BOOKS)
      throw new Error('lista grande demais (máx. ' + MAX_IMPORT_BOOKS + ' livros)');
    const result = mergeBooks(state.books, parsed.books);
    result.books = renumberQueue(result.books);
    if (!(await commitBooks(result.books))){
      out.textContent = 'Não consegui gravar a importação no aparelho — nada mudou.';
      return;
    }
    renderStats();
    out.textContent = `CSV do ${parsed.source} importado: ${result.added} livro(s) novo(s), ` +
      `${result.merged} já existia(m) e foi/foram completado(s)` +
      (result.ignored + parsed.ignored ? `, ${result.ignored + parsed.ignored} ignorado(s)` : '') +
      (result.warnings ? `, ${result.warnings} campo(s) suspeito(s) ajustado(s)` : '') + '.';
    toast('Importação do CSV concluída, sem duplicar.');
  } catch(err){
    out.textContent = 'Não consegui importar o CSV: ' + err.message + '.';
  }
});
$('btn-export-csv').onclick = async () => {
  const name = 'meus-livros-' + localDateStr() + '.csv';
  const content = booksToCsv(state.books);
  if (window.AndroidBridge && AndroidBridge.saveFile){
    AndroidBridge.saveFile(name, content);
    return;
  }
  const file = new File([content], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })){
    try { await navigator.share({ files: [file], title: 'Meus Livros (CSV)' }); return; }
    catch(e){ if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('CSV exportado.');
};
$('btn-goal').onclick = async () => {
  state.goal = { books: parseIntOrNull($('goal-books').value),
                 pages: parseIntOrNull($('goal-pages').value) };
  await persistSettings();
  renderStats();
  toast(state.goal.books || state.goal.pages ? 'Meta salva. Boa leitura! 🎯' : 'Meta apagada.');
};

/* ---------- controles principais ---------- */
for (const btn of $('tabs').children) btn.onclick = () => {
  if (btn.dataset.tab === 'home'){ state.screen = 'home'; }
  else {
    state.screen = 'list'; state.tab = btn.dataset.tab;
    state.genre = ''; state.tag = ''; state.favOnly = false;
  }
  state.listLimit = LIST_PAGE_SIZE;
  render(); persistSettings();
  window.scrollTo(0, 0);
};
for (const btn of $('view-seg').children) btn.onclick = () => {
  state.view = btn.dataset.view; state.listLimit = LIST_PAGE_SIZE;
  render(); persistSettings();
};
for (const btn of $('theme-seg').children) btn.onclick = () => {
  state.theme = btn.dataset.themeVal; render(); persistSettings();
};
$('btn-theme').onclick = () => { $('theme-row').hidden = !$('theme-row').hidden; };
$('btn-stats').onclick = () => { renderStats(); openSheet('stats-backdrop'); };
/* Seções expansíveis do menu lateral (v2.2): o backup fica oculto
   atrás do item e só aparece ao tocar — padrão reutilizável para
   futuras seções (basta repetir o bloco .menu-section no HTML).
   Estado não persiste: cada abertura pelo ☰ vem recolhida; quem
   chega pelo banner/home pedindo backup já abre expandido. */
const menuSectionTimers = new Map();
function setMenuSection(name, open, animate = true){
  const section = document.querySelector(
    `.menu-section[data-menu-section="${name}"]`);
  if (!section) return;
  const toggle = section.querySelector('.menu-section-toggle');
  const panel = $(toggle.getAttribute('aria-controls'));
  if (!panel) return;
  clearTimeout(menuSectionTimers.get(name));
  toggle.setAttribute('aria-expanded', String(open));
  const reduced = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!animate || reduced){
    panel.hidden = !open;
    panel.style.height = '';
    return;
  }
  if (open){
    panel.hidden = false;
    const target = panel.scrollHeight;
    panel.style.height = '0px';
    requestAnimationFrame(() => {
      panel.style.transition = 'height .2s ease';
      panel.style.height = target + 'px';
    });
    menuSectionTimers.set(name, setTimeout(() => {
      panel.style.transition = ''; panel.style.height = '';
    }, 230));
  } else {
    panel.style.height = panel.scrollHeight + 'px';
    requestAnimationFrame(() => {
      panel.style.transition = 'height .2s ease';
      panel.style.height = '0px';
    });
    menuSectionTimers.set(name, setTimeout(() => {
      panel.hidden = true;
      panel.style.transition = ''; panel.style.height = '';
    }, 230));
  }
}
document.querySelectorAll('.menu-section').forEach(section => {
  const toggle = section.querySelector('.menu-section-toggle');
  toggle.onclick = () => setMenuSection(section.dataset.menuSection,
    toggle.getAttribute('aria-expanded') !== 'true');
});
function openDrawer(expandBackup = false){
  $('drawer-last-backup').textContent = state.lastBackupAt
    ? 'Último backup em ' + fmtDate(state.lastBackupAt.slice(0, 10))
    : 'Nenhum backup exportado ainda';
  renderDrawerQuotes();
  renderBackupExtras();
  renderDiagnostic();
  setMenuSection('quotes', false, false);
  setMenuSection('backup', expandBackup, false);
  setMenuSection('diag', false, false);
  openSheet('drawer-backdrop');
}
$('btn-menu').onclick = () => openDrawer();
$('btn-menu-stats').onclick = () => {
  closeSheet('drawer-backdrop'); renderStats(); openSheet('stats-backdrop');
};
$('btn-copy-diag').onclick = async () => {
  const text = diagnosticText(await collectDiagnostic());
  try {
    await navigator.clipboard.writeText(text);
    toast('Diagnóstico copiado — é só colar e mandar.');
  } catch(e){
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch(err){ ok = false; }
    ta.remove();
    toast(ok ? 'Diagnóstico copiado — é só colar e mandar.'
             : 'Não consegui copiar neste aparelho.');
  }
};
$('fab').onclick = () => openForm(null);
let searchTimer = null;
$('search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search = e.target.value;
    state.listLimit = LIST_PAGE_SIZE;
    if (state.search.trim()) state.screen = 'list';
    render();
  }, 150);
});
$('btn-banner-backup').onclick = () => openDrawer(true);
$('btn-banner-snooze').onclick = async () => {
  state.backupSnoozeUntil = backupSnoozeUntil();
  $('backup-banner').hidden = true; /* some na hora, sem esperar gravar */
  await persistSettings(); render();
};
$('sort').addEventListener('change', e => { state.sort = e.target.value; state.listLimit = LIST_PAGE_SIZE; render(); persistSettings(); });

/* ---------- roleta ---------- */
let rouletteCurrent = null;
function rouletteOptions(){
  return { genre: $('roulette-genre').value,
           maxPages: parseIntOrNull($('roulette-maxpages').value) };
}
function spinRoulette(){
  const pool = roulettePool(state.books, rouletteOptions());
  const box = $('roulette-result');
  $('btn-roulette-start').hidden = true;
  if (!pool.length){
    box.innerHTML = '<p class="hint">Nenhum livro do Quero ler passa nesses filtros. Afrouxa o filtro ou adiciona livros à lista.</p>';
    rouletteCurrent = null;
    return;
  }
  const winner = roulettePick(state.books, rouletteOptions());
  box.classList.add('spinning');
  let ticks = 0;
  const timer = setInterval(() => {
    const show = ticks >= 9 ? winner : pool[Math.floor(Math.random() * pool.length)];
    box.innerHTML = coverHtml(show, true) +
      `<div class="r-title">${esc(show.title)}</div><div class="card-author">${esc(show.author)}${show.pages ? ' · ' + show.pages + ' pág.' : ''}</div>`;
    if (++ticks > 9){
      clearInterval(timer);
      box.classList.remove('spinning');
      rouletteCurrent = winner;
      $('btn-roulette-start').hidden = false;
    }
  }, 110);
}
$('btn-roulette').onclick = () => {
  const genres = [...new Set(state.books.filter(b => b.status === 'quero')
    .flatMap(b => b.genres || []))].sort();
  $('roulette-genre').innerHTML = '<option value="">Qualquer</option>' +
    genres.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  if (state.genre) $('roulette-genre').value = state.genre;
  openSheet('roulette-backdrop');
  spinRoulette();
};
$('btn-roulette-again').onclick = spinRoulette;
$('btn-roulette-start').onclick = async () => {
  if (!rouletteCurrent) return;
  const id = rouletteCurrent.id;
  const updated = state.books.map(x => x.id === id
    ? { ...x, status: 'lendo', queuePos: null,
        startedDate: x.startedDate || localDateStr(),
        updatedAt: new Date().toISOString() } : x);
  state.tab = 'lendo'; state.screen = 'list';
  closeSheet('roulette-backdrop');
  if (await commitBooks(renumberQueue(updated))){
    await persistSettings();
    toast('Boa leitura! 📖');
    openDetail(id);
  }
};

/* v2.1: sem cabeçalho recolhível. O título rola com a página e só a
   barra de abas+busca+chips fica fixa (altura estável, sem listener
   de scroll) — a versão que encolhia ao rolar oscilava no Redmi. */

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
      toast('Não consegui ler sua biblioteca neste aparelho. Nada será gravado por cima — feche e reabra o app; se persistir, restaure um backup pelo menu ☰.');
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
    if (['lido','lendo','quero','pausado','abandonei'].includes(settings.tab)) state.tab = settings.tab;
    if (settings.goal) state.goal = { books: parseIntOrNull(settings.goal.books),
      pages: parseIntOrNull(settings.goal.pages) };
    if (settings.lastBackupAt) state.lastBackupAt = settings.lastBackupAt;
    if (settings.backupSnoozeUntil) state.backupSnoozeUntil = settings.backupSnoozeUntil;
    if (typeof settings.autoBackupEnabled === 'boolean')
      state.autoBackupEnabled = settings.autoBackupEnabled;
    if (settings.lastAutoBackupAt) state.lastAutoBackupAt = settings.lastAutoBackupAt;
    if (settings.diagChecklist && typeof settings.diagChecklist === 'object')
      state.diagChecklist = settings.diagChecklist;
    if (typeof settings.moreOpen === 'boolean') state.moreOpen = settings.moreOpen;
  }
  const snapRes = await store.get('snapshots');
  state.snapshots = sanitizeSnapshots(
    (snapRes.ok && snapRes.value) || store.getLocal('snapshots'));
  /* sessão de leitura em andamento sobrevive a fechar o app */
  const sessionRes = await store.get('activeSession');
  activeSession = sanitizeActiveSession(
    (sessionRes.ok && sessionRes.value) || store.getLocal('activeSession'));
  if (activeSession && !sessionBook()){
    activeSession = null;
    await persistActiveSession();
  }
  render();
  /* v2.4: cópia interna do dia + backup automático semanal (Android) */
  maybeCreateSnapshot(false);
  maybeAutoBackup();
  if (activeSession)
    toast(`Sessão de leitura em andamento: “${sessionBook().title}” · ${fmtDuration(sessionElapsedSeconds(activeSession))}. Toque em Retomar. ⏱`);
  /* pede ao navegador (principalmente iOS) para não limpar os dados */
  if (navigator.storage && navigator.storage.persist)
    navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')){
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
}
