/* SolveSnap — клієнтська частина */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const T = (k, v) => I18N.t(k, v);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- Сховище ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  function makeUuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16); (window.crypto || {}).getRandomValues ? crypto.getRandomValues(b) : b.forEach((_, i) => (b[i] = Math.random() * 256));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  let USER_ID = store.get('ss_uid', '');
  if (!/^[0-9a-f-]{36}$/i.test(USER_ID)) { USER_ID = makeUuid(); store.set('ss_uid', USER_ID); }

  const state = {
    lang: store.get('ss_lang', 'uk'), grade: parseInt(store.get('ss_grade', '7'), 10) || 7, name: store.get('ss_name', ''),
    subject: 'auto', expanded: false, photo: null, sol: null, usage: null, aiConfigured: true, view: 'home', solveToken: 0,
  };
  I18N.setLang(state.lang);

  /* ---------- API ---------- */
  class ApiError extends Error { constructor(code) { super(code); this.code = code; } }
  async function api(path, { method = 'GET', body } = {}) {
    let r;
    try {
      r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-User-Id': USER_ID }, body: body ? JSON.stringify(body) : undefined });
    } catch { throw new ApiError('NETWORK'); }
    let data = null; try { data = await r.json(); } catch { /* пусте тіло */ }
    if (!r.ok) throw new ApiError((data && data.error) || 'SERVER_ERROR');
    return data;
  }
  const errText = (code) => T('errors.' + code) === 'errors.' + code ? T('errors.SERVER_ERROR') : T('errors.' + code);

  /* ---------- Повідомлення ---------- */
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' err' : ''); el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 320); }, kind === 'err' ? 5200 : 2800);
  }

  /* ---------- Переклад інтерфейсу ---------- */
  function applyI18n() {
    $$('[data-i18n]').forEach((el) => { el.textContent = T(el.dataset.i18n); });
    $$('[data-i18n-ph]').forEach((el) => { el.placeholder = T(el.dataset.i18nPh); });
    $$('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', T(el.dataset.i18nAria)); });
    $('#toggleSubjects').textContent = state.expanded ? T('fewer') : T('allSubjects');
    $$('#langSeg button').forEach((b) => b.classList.toggle('active', b.dataset.lang === state.lang));
    renderGradeSelects(); renderSubjects(); buildNav(); renderUsage();
    document.title = 'SolveSnap — ' + T('slogan');
  }

  function renderGradeSelects() {
    const html = Array.from({ length: 11 }, (_, i) => `<option value="${i + 1}">${esc(T('gradeN', { n: i + 1 }))}</option>`).join('');
    ['#gradeSelect', '#gradeSelect2'].forEach((s) => { const el = $(s); el.innerHTML = html; el.value = String(state.grade); });
  }

  /* ---------- Навігація ---------- */
  const NAV = [
    { id: 'home', ic: '🏠', key: 'navHome' }, { id: 'history', ic: '🕘', key: 'navHistory' },
    { id: 'favorites', ic: '⭐', key: 'navFav' }, { id: 'profile', ic: '👤', key: 'navProfile' },
    { id: 'settings', ic: '⚙️', key: 'navSettings' }, { id: 'premium', ic: '✨', key: 'navPremium', sideOnly: true },
  ];
  function buildNav() {
    const mk = (list) => list.map((n) => `<button type="button" class="navbtn${state.view === n.id ? ' active' : ''}" data-nav="${n.id}"><span class="ic">${n.ic}</span><span>${esc(T(n.key))}</span></button>`).join('');
    $('#sideNav').innerHTML = mk(NAV);
    $('#tabBar').innerHTML = mk(NAV.filter((n) => !n.sideOnly));
  }
  document.addEventListener('click', (e) => {
    const nb = e.target.closest('[data-nav]'); if (nb) location.hash = '#/' + nb.dataset.nav;
  });

  const VIEWS = ['home', 'history', 'favorites', 'profile', 'settings', 'premium'];
  function show(name) {
    state.view = name;
    $$('.view').forEach((v) => { v.hidden = v.dataset.view !== name; });
    buildNav(); window.scrollTo({ top: 0 });
  }
  function route() {
    stopCamera();
    const h = location.hash.replace(/^#\/?/, '') || 'home';
    const [name, arg] = h.split('/');
    if (name === 'solution') { openSolution(parseInt(arg, 10)); return; }
    const v = VIEWS.includes(name) ? name : 'home';
    show(v);
    ({ home: loadRecent, history: loadHistory, favorites: loadFavorites, profile: loadProfile, premium: renderPremium }[v] || (() => {}))();
  }
  window.addEventListener('hashchange', route);

  /* ---------- Предмети ---------- */
  function renderSubjects() {
    const list = state.expanded ? I18N.SUBJECTS : I18N.POPULAR.map((id) => I18N.SUBJECTS.find((s) => s.id === id));
    const tile = (id, icon, name, hint) => `<button type="button" class="subj${state.subject === id ? ' active' : ''}" data-subj="${id}" aria-pressed="${state.subject === id}"><span class="em">${icon}</span><span>${esc(name)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></button>`;
    $('#subjectGrid').innerHTML = tile('auto', '🪄', T('auto'), T('autoHint')) + list.map((s) => tile(s.id, s.icon, s[state.lang])).join('');
    $('#toggleSubjects').textContent = state.expanded ? T('fewer') : T('allSubjects');
  }
  $('#subjectGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-subj]'); if (!b) return;
    state.subject = state.subject === b.dataset.subj ? 'auto' : b.dataset.subj;
    renderSubjects();
  });
  $('#toggleSubjects').addEventListener('click', () => { state.expanded = !state.expanded; renderSubjects(); });

  /* ---------- Профіль / клас / мова ---------- */
  let syncTimer;
  function syncProfile() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => api('/api/me', { method: 'PUT', body: { name: state.name, grade: state.grade, lang: state.lang } }).catch(() => {}), 400);
  }
  function setGrade(g) {
    state.grade = Math.min(11, Math.max(1, parseInt(g, 10) || 7)); store.set('ss_grade', state.grade);
    $('#gradeSelect').value = $('#gradeSelect2').value = String(state.grade); syncProfile();
  }
  $('#gradeSelect').addEventListener('change', (e) => setGrade(e.target.value));
  $('#gradeSelect2').addEventListener('change', (e) => setGrade(e.target.value));
  function setLang(l) {
    state.lang = l; store.set('ss_lang', l); I18N.setLang(l); applyI18n(); syncProfile(); route();
  }
  $('#langSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (b) setLang(b.dataset.lang); });
  $('#nameInput').addEventListener('input', (e) => { state.name = e.target.value.trim(); store.set('ss_name', state.name); $('#avatar').textContent = (state.name[0] || 'S').toUpperCase(); syncProfile(); });
  const calmEl = $('#motionToggle');
  function setCalm(on) { document.body.classList.toggle('calm', on); calmEl.checked = on; store.set('ss_calm', on ? '1' : '0'); }
  calmEl.addEventListener('change', () => setCalm(calmEl.checked));
  setCalm(store.get('ss_calm', '0') === '1');
  $('#clearBtn').addEventListener('click', async () => {
    if (!confirm(T('clearConfirm'))) return;
    try { await api('/api/history', { method: 'DELETE' }); toast(T('cleared')); loadRecent(); loadMe(); } catch (e) { toast(errText(e.code), 'err'); }
  });

  /* ---------- Використання / «me» ---------- */
  async function loadMe() {
    try {
      const me = await api('/api/me');
      state.usage = me.usage; state.aiConfigured = me.aiConfigured; state.total = me.total;
      if (!store.get('ss_lang_set', '') && me.lang) { /* мову беремо локальну */ }
      renderUsage();
    } catch { /* сервер недоступний */ }
  }
  function renderUsage() {
    const el = $('#usageLine'); if (!el) return;
    if (!state.aiConfigured) { el.style.color = 'var(--warn)'; el.textContent = '⚠ ' + T('errors.NO_API_KEY'); return; }
    el.style.color = '';
    el.textContent = state.usage ? T('usage', state.usage) : '';
  }

  /* ---------- Списки історії ---------- */
  const plain = (s) => String(s || '').replace(/\$+/g, '').replace(/\\[a-zA-Z]+/g, '').trim();
  function ago(ts) {
    const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
    if (m < 1) return T('ago.now'); if (m < 60) return T('ago.min', { n: m });
    if (m < 1440) return T('ago.h', { n: Math.round(m / 60) }); return T('ago.d', { n: Math.round(m / 1440) });
  }
  function itemHtml(s, opts = {}) {
    const thumb = s.image ? `<img class="thumb" src="${esc(s.image)}" alt="" loading="lazy">` : `<div class="thumb ph">${I18N.subjectIcon(s.subject)}</div>`;
    const ans = s.result && s.result.answer ? plain(s.result.answer) : (s.result && s.result.note ? plain(s.result.note) : '');
    return `<div class="item" role="button" tabindex="0" data-open="${s.id}">${thumb}
      <div class="meta"><div class="tags"><span>${esc(I18N.subjectName(s.subject))}</span><span>· ${esc(T('gradeN', { n: s.grade || '' }))}</span></div>
      <div class="t">${esc(plain(s.task))}</div>${ans ? `<div class="a">${esc(ans)}</div>` : ''}</div>
      <div class="side"><span class="ago">${esc(ago(s.created_at))}</span>
      <span><button type="button" class="mini" data-fav="${s.id}" aria-label="★">${s.favorite ? '⭐' : '☆'}</button>${opts.canDelete ? `<button type="button" class="mini" data-del="${s.id}" aria-label="${esc(T('delete'))}">🗑️</button>` : ''}</span></div></div>`;
  }
  async function fillList(sel, url, emptyKey, opts) {
    const box = $(sel);
    try {
      const rows = await api(url);
      box.innerHTML = rows.length ? rows.map((r) => itemHtml(r, opts)).join('') : `<div class="empty">${esc(T(emptyKey))}</div>`;
      $$('.item', box).forEach((el, i) => { el.classList.add('card-in'); el.style.setProperty('--i', Math.min(i, 8)); });
      return rows;
    } catch (e) { box.innerHTML = `<div class="empty">${esc(errText(e.code))}</div>`; return []; }
  }
  const loadRecent = () => fillList('#recentList', '/api/history?limit=4', 'noHistory', {});
  const loadHistory = () => fillList('#historyList', '/api/history?limit=100', 'emptyHistory', { canDelete: true });
  const loadFavorites = () => fillList('#favList', '/api/history?favorite=1&limit=100', 'emptyFav', {});
  document.addEventListener('click', async (e) => {
    const fav = e.target.closest('[data-fav]'); const del = e.target.closest('[data-del]');
    if (fav) {
      e.stopPropagation();
      const id = fav.dataset.fav; const on = fav.textContent.trim() === '☆';
      try { await api('/api/solutions/' + id, { method: 'PATCH', body: { favorite: on } }); fav.textContent = on ? '⭐' : '☆'; if (state.view === 'favorites' && !on) loadFavorites(); } catch (er) { toast(errText(er.code), 'err'); }
      return;
    }
    if (del) {
      e.stopPropagation();
      try { await api('/api/solutions/' + del.dataset.del, { method: 'DELETE' }); toast(T('deleted')); loadHistory(); loadMe(); } catch (er) { toast(errText(er.code), 'err'); }
      return;
    }
    const open = e.target.closest('[data-open]'); if (open) location.hash = '#/solution/' + open.dataset.open;
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.item[data-open]')) { e.preventDefault(); location.hash = '#/solution/' + e.target.dataset.open; }
    if (e.key === 'Escape') { if (!$('#cameraModal').hidden) stopCamera(); if (!$('#editorModal').hidden) closeEditor(); }
  });

  /* ---------- Профіль / Premium ---------- */
  async function loadProfile() {
    $('#nameInput').value = state.name; $('#avatar').textContent = (state.name[0] || 'S').toUpperCase();
    await loadMe();
    $('#statSolved').textContent = state.total ?? 0; $('#statToday').textContent = state.usage ? state.usage.used : 0;
    try { const f = await api('/api/history?favorite=1&limit=200'); $('#statFav').textContent = f.length; } catch { /* ignore */ }
  }
  $('#profilePremium').addEventListener('click', () => { location.hash = '#/premium'; });
  $('#topPremium').addEventListener('click', () => { location.hash = '#/premium'; });
  $('#premiumCta').addEventListener('click', () => toast(T('premiumToast')));
  function renderPremium() { $('#planUsage').textContent = state.usage ? T('usage', state.usage) : ''; }

  /* ---------- Рендер математики й тексту ---------- */
  const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  function renderMath(root) {
    if (!window.renderMathInElement) return;
    try {
      window.renderMathInElement(root, { throwOnError: false, delimiters: [
        { left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true },
        { left: '\\(', right: '\\)', display: false }, { left: '$', right: '$', display: false }] });
    } catch { /* залишаємо сирий текст */ }
  }

  /* ---------- Екран результату ---------- */
  const body = $('#resultBody');
  let loadTimer;
  function loaderHtml() {
    return `<div class="loader"><div class="lens"><i></i><i></i><i></i><img src="/logo.svg" alt=""></div>
      <div class="msg" id="loadMsg">${esc(T('loading1'))}</div><div class="dots"><span></span><span></span><span></span></div></div>`;
  }
  function startLoaderMessages() {
    clearInterval(loadTimer); let i = 1;
    loadTimer = setInterval(() => { const m = $('#loadMsg'); if (!m) return clearInterval(loadTimer); i = (i % 3) + 1; m.textContent = T('loading' + i); }, 2600);
  }
  function showResultView() { show('result'); }
  $('#resultBack').addEventListener('click', () => { location.hash = '#/home'; });

  function errorCard(code, retry) {
    body.innerHTML = `<div class="card warn-card stack"><div class="label">${esc(T('unrecognized'))}</div><div>${esc(errText(code))}</div>
      <div class="actions"><button class="btn ghost" data-act="home">${esc(T('back'))}</button>${retry ? `<button class="btn primary" data-act="retry">${esc(T('solve'))}</button>` : ''}</div></div>`;
  }

  async function solve() {
    const text = $('#taskInput').value.trim();
    if (!text && !state.photo) { toast(errText('EMPTY_TASK'), 'err'); return; }
    const token = ++state.solveToken; const wasAuto = state.subject === 'auto';
    const payload = { text, image: state.photo, subject: state.subject, grade: state.grade, lang: state.lang, mode: 'solve' };
    showResultView(); body.innerHTML = loaderHtml(); startLoaderMessages(); $('#solveBtn').disabled = true;
    try {
      const sol = await api('/api/solve', { method: 'POST', body: payload });
      clearInterval(loadTimer);
      if (sol.usage) { state.usage = sol.usage; renderUsage(); }
      state.total = (state.total || 0) + 1;
      if (token !== state.solveToken || state.view !== 'result') { toast('✔ ' + T('solve')); return; }
      history.replaceState(null, '', '#/solution/' + sol.id);
      renderSolution(sol, { detected: wasAuto });
      $('#taskInput').value = ''; clearPhoto();
    } catch (e) {
      clearInterval(loadTimer);
      if (token === state.solveToken && state.view === 'result') { errorCard(e.code, true); body.dataset.retry = '1'; }
    } finally { $('#solveBtn').disabled = false; }
  }
  $('#solveBtn').addEventListener('click', solve);
  $('#taskInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) solve(); });

  async function openSolution(id) {
    showResultView(); body.innerHTML = loaderHtml(); startLoaderMessages();
    try { const sol = await api('/api/solutions/' + id); clearInterval(loadTimer); renderSolution(sol); }
    catch (e) { clearInterval(loadTimer); errorCard(e.code, false); }
  }

  function stepsHtml(steps) {
    return steps.map((s, i) => `<div class="step"><div class="n">${i + 1}</div><div class="b rich">${s.title ? `<b class="t">${rich(s.title)}</b>` : ''}${rich(s.text)}</div></div>`).join('');
  }
  function renderSolution(sol, opts = {}) {
    state.sol = sol; const r = sol.result || {};
    const subj = `${I18N.subjectIcon(sol.subject)} ${esc(I18N.subjectName(sol.subject))} · ${esc(T('gradeN', { n: sol.grade || state.grade }))}`;
    let h = `<div class="stack">`;
    h += `<div class="tags" style="color:var(--accent);font-weight:700;font-size:.85rem">${subj}${opts.detected ? ` <span class="muted" style="font-weight:400">· ${esc(T('detected'))}</span>` : ''}</div>`;
    h += `<div class="card card-in"><div class="label">${esc(T('yourTask'))}</div><div class="task-card">${sol.image ? `<img src="${esc(sol.image)}" alt="">` : ''}<div class="rich">${rich(sol.task)}</div></div></div>`;
    if (r.recognized === false) {
      h += `<div class="card warn-card card-in" style="--i:1"><div class="label">${esc(T('unrecognized'))}</div><div class="rich">${rich(r.note || T('unrecognizedHint'))}</div><p class="muted" style="margin-top:8px">${esc(T('unrecognizedHint'))}</p></div>`;
    } else {
      h += `<div class="card card-in" style="--i:1"><div class="label">${esc(T('steps'))}</div>${stepsHtml(r.steps || [])}</div>`;
      h += `<div class="card answer-card card-in" style="--i:2"><div class="label" style="color:#e9d5ff">${esc(T('answer'))}</div><div class="rich">${rich(r.answer)}</div></div>`;
      if (r.check) h += `<div class="card card-in" style="--i:3"><div class="label">${esc(T('check'))}</div><div class="rich">${rich(r.check)}</div></div>`;
      if (r.simplified) h += `<div class="card card-in" id="simpleCard"><div class="label">💡 ${esc(T('simplifiedTitle'))}</div>${r.simplified.summary ? `<div class="rich" style="font-weight:700;margin-bottom:6px">${rich(r.simplified.summary)}</div>` : ''}${stepsHtml(r.simplified.steps || [])}</div>`;
      if (r.verification) {
        const v = r.verification;
        h += `<div class="card verdict ${esc(v.verdict)} card-in" id="verifyCard"><div class="label">${esc(T('verdict_' + v.verdict))}</div><div class="rich">${rich(v.comment)}</div></div>`;
      }
    }
    h += `<div class="actions">`;
    if (r.recognized !== false) {
      h += `<button class="btn ghost" data-act="simplify">${esc(T('simpler'))}</button><button class="btn ghost" data-act="verify">${esc(T('verify'))}</button>`;
      h += `<button class="btn ghost" data-act="fav">${esc(sol.favorite ? T('saved') : T('save'))}</button><button class="btn ghost" data-act="copy">${esc(T('copy'))}</button>`;
    }
    h += `<button class="btn primary wide" data-act="another">${esc(T('another'))}</button></div></div>`;
    body.innerHTML = h; renderMath(body);
  }

  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act; const sol = state.sol;
    if (act === 'home') { location.hash = '#/home'; return; }
    if (act === 'retry') { solve(); return; }
    if (act === 'another') { $('#taskInput').value = ''; clearPhoto(); state.subject = 'auto'; renderSubjects(); location.hash = '#/home'; setTimeout(() => $('#taskInput').focus(), 80); return; }
    if (!sol) return;
    if (act === 'copy') {
      const text = (sol.result && sol.result.answer) || '';
      try { await navigator.clipboard.writeText(text); }
      catch { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch { /* ignore */ } ta.remove(); }
      toast(T('copied')); return;
    }
    if (act === 'fav') {
      const on = !sol.favorite;
      try { await api('/api/solutions/' + sol.id, { method: 'PATCH', body: { favorite: on } }); sol.favorite = on; b.textContent = on ? T('saved') : T('save'); } catch (er) { toast(errText(er.code), 'err'); }
      return;
    }
    if (act === 'simplify' || act === 'verify') {
      const btns = $$('.actions .btn', body); btns.forEach((x) => (x.disabled = true));
      const wrap = document.createElement('div'); wrap.className = 'inline-loading'; wrap.innerHTML = `<div class="dots"><span></span><span></span><span></span></div><span>${esc(T(act === 'simplify' ? 'loading2' : 'loading3'))}</span>`;
      $('.actions', body).before(wrap);
      try {
        const upd = await api('/api/solve', { method: 'POST', body: { mode: act, id: sol.id, lang: state.lang, grade: sol.grade || state.grade } });
        if (upd.usage) { state.usage = upd.usage; renderUsage(); }
        renderSolution(upd);
        const target = $(act === 'simplify' ? '#simpleCard' : '#verifyCard'); if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (er) { wrap.remove(); btns.forEach((x) => (x.disabled = false)); toast(errText(er.code), 'err'); }
    }
  });

  /* ---------- Фото: вибір, камера, редактор, OCR ---------- */
  function setPhoto(dataUrl) {
    state.photo = dataUrl; $('#photoImg').src = dataUrl; $('#photoPreview').hidden = false;
  }
  function clearPhoto() {
    state.photo = null; $('#photoPreview').hidden = true; $('#photoPreview').classList.remove('scanning'); $('#scanOverlay').hidden = true; $('#ocrTitle').hidden = true;
  }
  $('#removePhoto').addEventListener('click', clearPhoto);

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file); const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad')); };
      img.src = url;
    });
  }
  async function onFile(input) {
    const f = input.files && input.files[0]; input.value = ''; if (!f) return;
    try { openEditor(await loadImageFromFile(f)); } catch { toast(errText('BAD_IMAGE'), 'err'); }
  }
  $('#fileGallery').addEventListener('change', (e) => onFile(e.target));
  $('#fileCapture').addEventListener('change', (e) => onFile(e.target));
  $('#galleryBtn').addEventListener('click', () => $('#fileGallery').click());

  // Камера
  let stream = null; let facing = 'environment';
  async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast(T('camDenied')); $('#fileCapture').click(); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      const v = $('#camVideo'); v.srcObject = stream; $('#cameraModal').hidden = false; await v.play().catch(() => {});
    } catch { stopCamera(); toast(T('camDenied')); $('#fileCapture').click(); }
  }
  function stopCamera() {
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    const v = $('#camVideo'); if (v) v.srcObject = null; $('#cameraModal').hidden = true;
  }
  $('#cameraBtn').addEventListener('click', openCamera);
  $('#camClose').addEventListener('click', stopCamera);
  $('#camFlip').addEventListener('click', async () => { facing = facing === 'environment' ? 'user' : 'environment'; stopCamera(); await openCamera(); });
  $('#camShot').addEventListener('click', () => {
    const v = $('#camVideo'); if (!v.videoWidth) return;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
    stopCamera(); openEditor(c);
  });

  // Редактор: поворот та обрізка
  const ed = { work: null, crop: { x: 0, y: 0, w: 0, h: 0 }, dw: 0, dh: 0 };
  function toWork(src) {
    const sw = src.naturalWidth || src.width; const sh = src.naturalHeight || src.height; const k = Math.min(1, 2400 / Math.max(sw, sh));
    const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c;
  }
  function openEditor(src) { ed.work = toWork(src); $('#editorModal').hidden = false; requestAnimationFrame(layoutEditor); }
  function closeEditor() { $('#editorModal').hidden = true; ed.work = null; }
  function layoutEditor(resetCrop = true) {
    if (!ed.work) return;
    const stage = $('#stage'); const cv = $('#editCanvas'); const w = ed.work;
    const k = Math.min((stage.clientWidth - 36) / w.width, (stage.clientHeight - 36) / w.height, 1.5);
    const prevW = ed.dw || 1; const prevH = ed.dh || 1; const pc = { ...ed.crop };
    ed.dw = Math.max(40, Math.round(w.width * k)); ed.dh = Math.max(40, Math.round(w.height * k));
    cv.width = w.width; cv.height = w.height; cv.style.width = ed.dw + 'px'; cv.style.height = ed.dh + 'px';
    cv.getContext('2d').drawImage(w, 0, 0);
    if (resetCrop === true || !pc.w) ed.crop = { x: 0, y: 0, w: ed.dw, h: ed.dh };
    else ed.crop = { x: pc.x / prevW * ed.dw, y: pc.y / prevH * ed.dh, w: pc.w / prevW * ed.dw, h: pc.h / prevH * ed.dh };
    placeCrop();
  }
  function placeCrop() {
    const sr = $('#stage').getBoundingClientRect(); const cr = $('#editCanvas').getBoundingClientRect(); const box = $('#cropBox');
    box.style.left = (cr.left - sr.left + ed.crop.x) + 'px'; box.style.top = (cr.top - sr.top + ed.crop.y) + 'px';
    box.style.width = ed.crop.w + 'px'; box.style.height = ed.crop.h + 'px';
  }
  window.addEventListener('resize', () => { if (ed.work && !$('#editorModal').hidden) layoutEditor(false); });
  function rotate(dir) {
    if (!ed.work) return; const s = ed.work; const c = document.createElement('canvas'); c.width = s.height; c.height = s.width;
    const x = c.getContext('2d'); x.translate(c.width / 2, c.height / 2); x.rotate(dir * Math.PI / 2); x.drawImage(s, -s.width / 2, -s.height / 2);
    ed.work = c; layoutEditor(true);
  }
  $('#rotL').addEventListener('click', () => rotate(-1));
  $('#rotR').addEventListener('click', () => rotate(1));
  $('#editCancel').addEventListener('click', closeEditor);

  // Перетягування рамки обрізки
  (() => {
    const box = $('#cropBox'); let drag = null; const MIN = 48;
    box.addEventListener('pointerdown', (e) => {
      const h = e.target.dataset && e.target.dataset.h; drag = { mode: h || 'move', sx: e.clientX, sy: e.clientY, c: { ...ed.crop } };
      box.setPointerCapture(e.pointerId); e.preventDefault();
    });
    box.addEventListener('pointermove', (e) => {
      if (!drag) return; const dx = e.clientX - drag.sx; const dy = e.clientY - drag.sy; const c = drag.c; const W = ed.dw; const H = ed.dh;
      let { x, y, w, h } = c;
      if (drag.mode === 'move') { x = Math.min(W - w, Math.max(0, c.x + dx)); y = Math.min(H - h, Math.max(0, c.y + dy)); }
      else {
        let x1 = c.x; let y1 = c.y; let x2 = c.x + c.w; let y2 = c.y + c.h;
        if (drag.mode.includes('l')) x1 = Math.min(x2 - MIN, Math.max(0, c.x + dx));
        if (drag.mode.includes('r')) x2 = Math.max(x1 + MIN, Math.min(W, c.x + c.w + dx));
        if (drag.mode.includes('t')) y1 = Math.min(y2 - MIN, Math.max(0, c.y + dy));
        if (drag.mode.includes('b')) y2 = Math.max(y1 + MIN, Math.min(H, c.y + c.h + dy));
        x = x1; y = y1; w = x2 - x1; h = y2 - y1;
      }
      ed.crop = { x, y, w, h }; placeCrop();
    });
    const end = () => { drag = null; }; box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  })();

  $('#editApply').addEventListener('click', () => {
    if (!ed.work) return; const w = ed.work; const kx = w.width / ed.dw; const ky = w.height / ed.dh; const c = ed.crop;
    const sx = Math.round(c.x * kx); const sy = Math.round(c.y * ky); const sw = Math.max(8, Math.round(c.w * kx)); const sh = Math.max(8, Math.round(c.h * ky));
    const k = Math.min(1, 1600 / Math.max(sw, sh)); const out = document.createElement('canvas'); out.width = Math.max(8, Math.round(sw * k)); out.height = Math.max(8, Math.round(sh * k));
    const x = out.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, out.width, out.height); x.drawImage(w, sx, sy, sw, sh, 0, 0, out.width, out.height);
    const url = out.toDataURL('image/jpeg', 0.86); closeEditor(); setPhoto(url); runOcr();
  });

  // OCR: спершу ІІ (друк, рукопис, формули, українська), запасний варіант — Tesseract у браузері
  function setScanning(on) {
    $('#photoPreview').classList.toggle('scanning', on); $('#scanOverlay').hidden = !on;
    $('#solveBtn').disabled = on; $('#cameraBtn').disabled = on;
  }
  let tessLoading = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (!tessLoading) tessLoading = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = res; s.onerror = () => rej(new Error('tess')); document.head.appendChild(s);
    });
    return tessLoading;
  }
  async function localOcr(dataUrl) {
    await loadTesseract();
    const { data } = await window.Tesseract.recognize(dataUrl, 'ukr+rus+eng');
    return (data.text || '').trim();
  }
  async function runOcr() {
    const photo = state.photo; if (!photo) return; setScanning(true);
    let text = ''; let usedLocal = false; let legible = true;
    try {
      const r = await api('/api/ocr', { method: 'POST', body: { image: photo } });
      text = r.text; legible = r.legible;
    } catch (e) {
      if (['BAD_IMAGE', 'IMAGE_TOO_LARGE', 'RATE_LIMIT'].includes(e.code)) { toast(errText(e.code), 'err'); setScanning(false); return; }
      try { text = await localOcr(photo); usedLocal = true; legible = !!text; }
      catch { toast(errText(e.code), 'err'); setScanning(false); return; }
    }
    setScanning(false);
    if (state.photo !== photo) return;
    if (!legible || !text) { toast(T('ocrIllegible'), 'err'); return; }
    const ta = $('#taskInput'); ta.value = text; $('#ocrTitle').hidden = false; ta.focus();
    toast(usedLocal ? T('ocrLocal') : T('ocrDone'));
  }

  /* ---------- Запуск ---------- */
  applyI18n();
  route();
  loadMe();
})();
