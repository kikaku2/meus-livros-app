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
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',','.'));
  if (!isFinite(n) || n < 0 || n > 10) return null;
  return Math.round(n * 10) / 10;
}
function fmtRating(n){ return n == null ? '—' : String(n.toFixed(1)).replace('.',','); }
function parseIntOrNull(v){
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(String(v).replace(/[^\d-]/g,''), 10);
  return isFinite(n) && n > 0 ? n : null;
}
function progressPct(book){
  const total = parseIntOrNull(book.pages), cur = parseIntOrNull(book.currentPage);
  if (!total || cur == null) return null;
  return Math.max(0, Math.min(100, Math.round(cur / total * 100)));
}
function dedupeKey(book){
  const isbn = normalizeIsbn(book.isbn);
  if (isbn.length >= 10) return 'isbn:' + isbn;
  return 'ta:' + normalize(book.title) + '|' + normalize(book.author);
}
function sanitizeBook(raw, now){
  if (!raw || !String(raw.title || raw.name || '').trim()) return null;
  const status = normalizeStatus(raw.status);
  const b = {
    id: String(raw.id || ('b' + Math.random().toString(36).slice(2,10) + Date.now().toString(36))),
    title: String(raw.title || raw.name).trim(),
    author: String(raw.author || '').trim(),
    status,
    rating: status === 'quero' ? null : parseRating(raw.rating),
    genres: sanitizeGenres(raw.genres),
    pages: parseIntOrNull(raw.pages),
    currentPage: status === 'lendo' ? parseIntOrNull(raw.currentPage) : null,
    finishedDate: status === 'lido' && /^\d{4}-\d{2}-\d{2}$/.test(raw.finishedDate || '') ? raw.finishedDate : '',
    comment: String(raw.comment || '').trim(),
    publisher: String(raw.publisher || '').trim(),
    year: parseIntOrNull(raw.year),
    isbn: String(raw.isbn || '').trim(),
    coverUrl: String(raw.coverUrl || '').trim(),
    coverData: typeof raw.coverData === 'string' && raw.coverData.startsWith('data:image/') ? raw.coverData : '',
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
  return 'lido';
}
function sanitizeGenres(g){
  let arr = [];
  if (Array.isArray(g)) arr = g;
  else if (typeof g === 'string') arr = g.split(',');
  const out = [], seen = new Set();
  for (const item of arr){
    const clean = String(item || '').trim();
    if (!clean) continue;
    const preset = GENRE_PRESETS.find(p => normalize(p) === normalize(clean));
    const val = preset || clean;
    const key = normalize(val);
    if (!seen.has(key)){ seen.add(key); out.push(val); }
  }
  return out;
}
/* Junta importados sem duplicar: preenche vazios, nunca apaga
   nota/comentário existentes, situação só avança. */
function mergeBooks(existing, incomingRaw){
  const books = existing.map(b => ({...b, genres:[...(b.genres||[])]}));
  const byKey = new Map(), byTitleAuthor = new Map();
  for (const b of books){
    byKey.set(dedupeKey(b), b);
    byTitleAuthor.set('ta:' + normalize(b.title) + '|' + normalize(b.author), b);
  }
  let added = 0, merged = 0, ignored = 0;
  for (const raw of incomingRaw || []){
    const inc = sanitizeBook(raw);
    if (!inc){ ignored++; continue; }
    const found = byKey.get(dedupeKey(inc)) ||
      byTitleAuthor.get('ta:' + normalize(inc.title) + '|' + normalize(inc.author));
    if (!found){
      books.push(inc); added++;
      byKey.set(dedupeKey(inc), inc);
      byTitleAuthor.set('ta:' + normalize(inc.title) + '|' + normalize(inc.author), inc);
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
  }
  return { books, added, merged, ignored };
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
function candidateScore(c, wantedTitle){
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
  return titleScore + (c.coverUrl ? 2 : 0) +
    ((c.languages || []).includes('por') ? 2 : 0) +
    Math.min(1, (c.editions || 0) / 50);
}
/* Junta listas de candidatos de várias consultas sem duplicar:
   mesma obra (título canônico + autor) vira um item só, preenchendo
   campos vazios e unindo idiomas/gêneros. */
function mergeCandidates(lists, wantedTitle){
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
    .sort((a, b) => candidateScore(b, wantedTitle) - candidateScore(a, wantedTitle));
}
/* Estratégias de consulta (objetos de parâmetros p/ search.json). */
function buildSearchQueries(title, author){
  const variants = titleVariants(title);
  const queries = [], seen = new Set();
  const add = q => {
    const key = JSON.stringify(q);
    if (!seen.has(key)){ seen.add(key); queries.push(q); }
  };
  for (const v of variants){
    if (author) add({ title: v, author });
    add({ title: v });
  }
  if (author){
    add({ q: title + ' ' + author });
    for (const v of variants.slice(1)) add({ q: v + ' ' + author });
  }
  for (const v of variants) add({ q: v });
  return queries;
}
function authorLastWord(author){
  const parts = String(author || '').trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : '';
}
if (typeof module !== 'undefined' && module.exports){
  module.exports = { normalize, normalizeIsbn, parseRating, fmtRating, progressPct,
    dedupeKey, sanitizeBook, mergeBooks, sortBooks, mapSubjects, GENRE_PRESETS,
    titleVariants, canonicalTitle, candidateScore, mergeCandidates,
    buildSearchQueries, authorLastWord };
}

/* ---------- app (navegador / WebView) ---------- */
if (typeof document !== 'undefined'){
const $ = id => document.getElementById(id);
const state = {
  books: [], tab: 'lido', view: 'capas', theme: 'classica', sort: 'recentes',
  search: '', genre: '', editingId: null, formStatus: 'lido', formGenres: [],
  formCoverData: '', formCoverUrl: ''
};

/* armazenamento: IndexedDB com fallback localStorage */
const store = {
  db: null,
  open(){
    return new Promise(resolve => {
      if (!window.indexedDB) return resolve(false);
      const req = indexedDB.open('meus-livros', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => { store.db = req.result; resolve(true); };
      req.onerror = () => resolve(false);
    });
  },
  async get(key){
    if (store.db) return new Promise(resolve => {
      const r = store.db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => resolve(r.result ?? null); r.onerror = () => resolve(null);
    });
    try { const v = localStorage.getItem('meuslivros:' + key); return v ? JSON.parse(v) : null; }
    catch(e){ return null; }
  },
  async set(key, value){
    if (store.db) return new Promise(resolve => {
      const tx = store.db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false);
    });
    try { localStorage.setItem('meuslivros:' + key, JSON.stringify(value)); return true; }
    catch(e){ return false; }
  }
};
async function persist(){
  await store.set('books', state.books);
  await store.set('settings', { theme: state.theme, view: state.view, sort: state.sort, tab: state.tab });
}
function toast(msg){
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._h); toast._h = setTimeout(() => t.hidden = true, 3400);
}
function esc(s){ return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function coverColor(title){
  let h = 0; for (const ch of normalize(title)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `linear-gradient(150deg, hsl(${h},42%,32%), hsl(${(h+40)%360},48%,18%))`;
}
function coverHtml(book, showScore){
  const src = book.coverData || book.coverUrl;
  const score = showScore && book.rating != null ? `<span class="score">${fmtRating(book.rating)}</span>` : '';
  if (src) return `<div class="cover-wrap"><img class="cover-bg" src="${esc(src)}" alt=""><img class="cover-img" src="${esc(src)}" alt="Capa de ${esc(book.title)}" loading="lazy">${score}</div>`;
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
  const q = normalize(state.search);
  let arr = state.books.filter(b => b.status === state.tab);
  if (state.genre) arr = arr.filter(b => (b.genres||[]).some(g => normalize(g) === normalize(state.genre)));
  if (q) arr = arr.filter(b => [b.title, b.author, b.comment, ...(b.genres||[])].some(x => normalize(x).includes(q)));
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
  const chips = [`<button class="chip ${!state.genre?'on':''}" data-genre="">Todos</button>`];
  for (const [g,c] of [...genreCounts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])))
    chips.push(`<button class="chip ${normalize(state.genre)===normalize(g)?'on':''}" data-genre="${esc(g)}">${esc(g)} (${c})</button>`);
  $('genre-chips').innerHTML = chips.join('');
  for (const chip of $('genre-chips').children)
    chip.onclick = () => { state.genre = chip.dataset.genre; render(); };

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
      books.map(b => `<button class="row-line" data-id="${b.id}">${coverHtml(b,false)}
        <span><span class="row-title">${esc(b.title)}</span><br><span class="row-sub">${esc(b.author)}${b.genres?.length ? ' · ' + esc(b.genres.join(', ')) : ''}</span></span>
        <span class="row-num">${b.status==='lendo' ? (progressPct(b) != null ? progressPct(b)+'%' : '—') : fmtRating(b.rating)}</span>
        <span class="row-pages">${b.pages || '—'}</span></button>`).join('');
  } else {
    list.innerHTML = books.map(b => {
      const pct = b.status === 'lendo' ? progressPct(b) : null;
      return `<button class="card" data-id="${b.id}">${coverHtml(b, true)}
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
function openSheet(id){ $(id).hidden = false; }
function closeSheet(id){ $(id).hidden = true; }
document.querySelectorAll('[data-close]').forEach(el =>
  el.addEventListener('click', () => closeSheet(el.dataset.close)));
document.querySelectorAll('.sheet-backdrop').forEach(el =>
  el.addEventListener('click', e => { if (e.target === el) el.hidden = true; }));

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
    if (b.status === 'quero'){ b.status = 'lendo'; state.tab = 'lendo'; }
    else if (b.status === 'lendo'){
      b.status = 'lido'; b.currentPage = null;
      if (!b.finishedDate) b.finishedDate = new Date().toISOString().slice(0,10);
      state.tab = 'lido';
      closeSheet('detail-backdrop'); await persist(); render();
      toast('Parabéns! Quer dar a nota?'); openForm(b); return;
    } else { b.status = 'lendo'; b.currentPage = null; state.tab = 'lendo'; }
    b.updatedAt = new Date().toISOString();
    closeSheet('detail-backdrop'); await persist(); render();
  };
}
async function deleteBook(b){
  if (!confirm(`Apagar “${b.title}” da biblioteca?`)) return;
  state.books = state.books.filter(x => x.id !== b.id);
  closeSheet('detail-backdrop'); closeSheet('form-backdrop');
  await persist(); render(); toast('Livro apagado.');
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
  const existing = state.books.find(x => x.id === state.editingId);
  const book = sanitizeBook({
    id: existing?.id, title, author: $('f-author').value, status: state.formStatus,
    rating: ratingRaw, genres: state.formGenres, pages, currentPage: current,
    finishedDate: $('f-finished').value, comment: $('f-comment').value,
    publisher: $('f-publisher').value, year: $('f-year').value, isbn: $('f-isbn').value,
    coverData: state.formCoverData, coverUrl: state.formCoverUrl,
    createdAt: existing?.createdAt
  });
  book.updatedAt = new Date().toISOString();
  if (existing) state.books[state.books.indexOf(existing)] = book;
  else state.books.unshift(book);
  state.tab = book.status;
  closeSheet('form-backdrop');
  await persist(); render();
  toast(existing ? 'Livro atualizado.' : 'Livro adicionado à biblioteca.');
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
async function searchCandidates(title, author){
  const fields = 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,publisher,isbn,subject,language,edition_count';
  const runQuery = async q => {
    const params = new URLSearchParams({ ...q, limit: '14', fields });
    const res = await fetch('https://openlibrary.org/search.json?' + params.toString());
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
  const runAll = async queries => {
    const settled = await Promise.allSettled(queries.map(runQuery));
    const lists = settled.filter(s => s.status === 'fulfilled').map(s => s.value);
    if (!lists.length && settled.length) throw settled[0].reason;
    return lists;
  };
  let merged = mergeCandidates(
    await runAll(buildSearchQueries(title, author)), title);
  /* Autor em ordem trocada ("Musashi Miyamoto") pode zerar tudo:
     tenta só pelo último nome. */
  const last = authorLastWord(author);
  if (!merged.length && last){
    merged = mergeCandidates(
      await runAll(buildSearchQueries(title, last)), title);
  }
  return merged.slice(0, 10);
}
async function coverUrlToData(url){
  const res = await fetch(url);
  if (!res.ok) throw new Error('capa HTTP ' + res.status);
  const blob = await res.blob();
  return fileToCoverData(blob);
}
$('btn-search-cover').onclick = async () => {
  const title = $('f-title').value.trim();
  if (!title){ toast('Escreve o título primeiro, aí eu busco.'); $('f-title').focus(); return; }
  const btn = $('btn-search-cover');
  btn.disabled = true; btn.textContent = 'Buscando…';
  try {
    const cands = await searchCandidates(title, $('f-author').value.trim());
    if (!cands.length){
      toast('Não achei esse título. Dá pra usar foto da galeria ou a capa gerada.');
      return;
    }
    $('cand-list').innerHTML = cands.map((c,i) => `
      <button class="cand" data-i="${i}">${coverHtml({title:c.title, author:c.author, coverUrl:c.coverUrl}, false)}
        <span><span class="cand-title">${esc(c.title)}</span><br>
        <span class="cand-meta">${esc(c.author)}${c.year ? ' · ' + c.year : ''}${c.pages ? ' · ' + c.pages + ' pág.' : ''}<br>
        ${esc(c.publisher)}${c.genres.length ? '<br>' + esc(c.genres.join(' · ')) : ''}</span></span>
      </button>`).join('');
    openSheet('cand-backdrop');
    for (const el of $('cand-list').children) el.onclick = async () => {
      const c = cands[Number(el.dataset.i)];
      closeSheet('cand-backdrop');
      if (!$('f-author').value.trim() && c.author) $('f-author').value = c.author;
      if (!$('f-pages').value && c.pages) $('f-pages').value = c.pages;
      if (!$('f-publisher').value.trim() && c.publisher) $('f-publisher').value = c.publisher;
      if (!$('f-year').value && c.year) $('f-year').value = c.year;
      if (!$('f-isbn').value.trim() && c.isbn) $('f-isbn').value = c.isbn;
      for (const g of c.genres)
        if (!state.formGenres.some(x => normalize(x) === normalize(g))) state.formGenres.push(g);
      renderGenrePicker(); updateProgressLine();
      if (c.coverUrl){
        state.formCoverUrl = c.coverUrl; renderFormCover();
        try { state.formCoverData = await coverUrlToData(c.coverUrl); }
        catch(e){ /* mantém a URL; a capa aparece com internet */ }
        renderFormCover();
      }
      toast('Dados preenchidos — confere e salva.');
    };
  } catch(err){
    toast('A busca falhou (sem internet?). O cadastro segue normal sem ela.');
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
    for (const g of b.genres || []) byGenre.set(g, (byGenre.get(g)||0)+1);
    if (b.author) byAuthor.set(b.author, (byAuthor.get(b.author)||0)+1);
  }
  const bars = map => {
    const entries = [...map.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8);
    const max = entries[0]?.[1] || 1;
    return entries.map(([k,v]) =>
      `<div class="bar-row"><span>${esc(k)}</span><span class="bar-track"><div style="width:${Math.round(v/max*100)}%"></div></span><span>${v}</span></div>`).join('')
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
    <h3>Por gênero</h3>${bars(byGenre)}
    <h3>Por autor</h3>${bars(byAuthor)}`;
}
function backupJson(){
  return JSON.stringify({
    app: 'meus-livros', version: 1, exportedAt: new Date().toISOString(),
    books: state.books
  }, null, 2);
}
$('btn-export').onclick = async () => {
  const name = 'meus-livros-backup-' + new Date().toISOString().slice(0,10) + '.json';
  const content = backupJson();
  if (window.AndroidBridge && AndroidBridge.saveFile){
    AndroidBridge.saveFile(name, content);
    return;
  }
  const file = new File([content], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })){
    try { await navigator.share({ files: [file], title: 'Backup Meus Livros' }); return; }
    catch(e){ if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Backup exportado.');
};
window.__onSaveResult = ok => toast(ok ? 'Backup salvo.' : 'Backup não foi salvo.');
$('import-input').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const list = Array.isArray(data) ? data : (data.books || data.livros || []);
    if (!Array.isArray(list) || !list.length) throw new Error('vazio');
    const result = mergeBooks(state.books, list);
    state.books = result.books;
    await persist(); render(); renderStats();
    $('import-result').textContent =
      `Pronto: ${result.added} livro(s) novo(s), ${result.merged} já existia(m) e foi/foram completado(s)` +
      (result.ignored ? `, ${result.ignored} ignorado(s) sem título` : '') + '.';
    toast('Importação concluída, sem duplicar.');
  } catch(err){
    $('import-result').textContent = 'Não consegui ler esse arquivo. Ele precisa ser o JSON de backup/lista do Meus Livros.';
  }
});

/* ---------- controles principais ---------- */
for (const btn of $('tabs').children) btn.onclick = () => {
  state.tab = btn.dataset.tab; state.genre = ''; render(); persist();
};
for (const btn of $('view-seg').children) btn.onclick = () => {
  state.view = btn.dataset.view; render(); persist();
};
for (const btn of $('theme-seg').children) btn.onclick = () => {
  state.theme = btn.dataset.themeVal; render(); persist();
};
$('btn-theme').onclick = () => { $('theme-row').hidden = !$('theme-row').hidden; };
$('btn-stats').onclick = () => { renderStats(); $('import-result').textContent=''; openSheet('stats-backdrop'); };
$('fab').onclick = () => openForm(null);
$('search').addEventListener('input', e => { state.search = e.target.value; render(); });
$('sort').addEventListener('change', e => { state.sort = e.target.value; render(); persist(); });

/* ---------- início ---------- */
(async function init(){
  await store.open();
  const savedBooks = await store.get('books');
  if (Array.isArray(savedBooks))
    state.books = savedBooks.map(b => sanitizeBook(b)).filter(Boolean);
  const settings = await store.get('settings');
  if (settings){
    if (['classica','noturna','editorial'].includes(settings.theme)) state.theme = settings.theme;
    if (['capas','grade','planilha'].includes(settings.view)) state.view = settings.view;
    if (settings.sort) state.sort = settings.sort;
    if (['lido','lendo','quero'].includes(settings.tab)) state.tab = settings.tab;
  }
  render();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')){
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
}
