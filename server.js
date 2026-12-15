'use strict';
/**
 * SolveSnap — сервер.
 * Ключ ІІ живе тільки тут (змінна середовища / .env) і ніколи не потрапляє у браузер.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const Database = require('better-sqlite3');

// ---------- .env (без зовнішніх залежностей) ----------
try {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch (e) { console.warn('Не вдалося прочитати .env:', e.message); }

const PORT = Number(process.env.PORT) || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY || '';
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const API_BASE = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT) || 20;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Довідники ----------
const SUBJECTS = {
  math: 'Математика', algebra: 'Алгебра', geometry: 'Геометрія',
  ukrlang: 'Українська мова', ukrlit: 'Українська література', english: 'Англійська мова',
  worldlit: 'Зарубіжна література', histua: 'Історія України', historyworld: 'Всесвітня історія',
  geography: 'Географія', biology: 'Біологія', physics: 'Фізика', chemistry: 'Хімія',
  informatics: 'Інформатика', nature: 'Природознавство', health: "Основи здоров'я",
  civic: 'Громадянська освіта', tech: 'Технології',
};
const LANGS = { uk: 'українською', ru: 'російською', en: 'англійською' };

// ---------- База даних ----------
const db = new Database(path.join(DATA_DIR, 'solvesnap.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', grade INTEGER DEFAULT 7, lang TEXT DEFAULT 'uk',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS solutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, subject TEXT, grade INTEGER,
  task TEXT NOT NULL, image TEXT, result TEXT NOT NULL, favorite INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_solutions_user ON solutions(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS usage (
  user_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day)
);
`);
const q = {
  getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
  addUser: db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)'),
  setUser: db.prepare('UPDATE users SET name = ?, grade = ?, lang = ? WHERE id = ?'),
  getUsage: db.prepare('SELECT count FROM usage WHERE user_id = ? AND day = ?'),
  incUsage: db.prepare(`INSERT INTO usage (user_id, day, count) VALUES (?, ?, 1)
                        ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1`),
  addSol: db.prepare(`INSERT INTO solutions (user_id, subject, grade, task, image, result, created_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?)`),
  getSol: db.prepare('SELECT * FROM solutions WHERE id = ? AND user_id = ?'),
  updSol: db.prepare('UPDATE solutions SET result = ?, task = ? WHERE id = ? AND user_id = ?'),
  favSol: db.prepare('UPDATE solutions SET favorite = ? WHERE id = ? AND user_id = ?'),
  delSol: db.prepare('DELETE FROM solutions WHERE id = ? AND user_id = ?'),
  list: db.prepare('SELECT * FROM solutions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'),
  listFav: db.prepare('SELECT * FROM solutions WHERE user_id = ? AND favorite = 1 ORDER BY created_at DESC, id DESC LIMIT ?'),
  allImages: db.prepare('SELECT image FROM solutions WHERE user_id = ? AND image IS NOT NULL'),
  delAll: db.prepare('DELETE FROM solutions WHERE user_id = ?'),
};
const today = () => new Date().toISOString().slice(0, 10);
const usedToday = (uid) => (q.getUsage.get(uid, today()) || { count: 0 }).count;

// ---------- Express ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
    "font-src 'self' data: https://cdn.jsdelivr.net",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "connect-src 'self' data: blob: https://cdn.jsdelivr.net https://tessdata.projectnaptha.com",
  ].join('; '));
  next();
});
app.use(express.json({ limit: '12mb' }));

// Простий ліміт запитів за IP для ІІ-ендпоінтів
const hits = new Map();
function burstLimit(max, windowMs) {
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip;
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: 'RATE_LIMIT' });
    arr.push(now); hits.set(key, arr);
    next();
  };
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60000)) hits.delete(k); }, 60000).unref();

// Ідентифікація користувача: випадковий UUID пристрою (без паролів)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function auth(req, res, next) {
  const id = String(req.get('X-User-Id') || '');
  if (!UUID_RE.test(id)) return res.status(401).json({ error: 'BAD_USER' });
  let user = q.getUser.get(id);
  if (!user) { q.addUser.run(id, Date.now()); user = q.getUser.get(id); }
  req.user = user;
  next();
}

// ---------- Робота із ІІ ----------
class AiError extends Error { constructor(code, status = 502, detail = '') { super(code); this.code = code; this.status = status; this.detail = detail; } }

async function callAI({ system, content, maxTokens = 3500 }) {
  if (!API_KEY) throw new AiError('NO_API_KEY', 503);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  let resp;
  try {
    resp = await fetch(`${API_BASE}/v1/messages`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
    });
  } catch (e) {
    throw new AiError(e.name === 'AbortError' ? 'AI_TIMEOUT' : 'AI_UNREACHABLE', 504);
  } finally { clearTimeout(timer); }
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    console.error('AI HTTP', resp.status, body.slice(0, 300));
    if (resp.status === 401 || resp.status === 403) throw new AiError('AI_AUTH', 502);
    if (resp.status === 429 || resp.status === 529) throw new AiError('AI_BUSY', 503);
    throw new AiError('AI_ERROR', 502);
  }
  const data = await resp.json();
  return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function parseJSON(text) {
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new AiError('AI_BAD_FORMAT');
  try { return JSON.parse(text.slice(start, end + 1)); } catch { throw new AiError('AI_BAD_FORMAT'); }
}

function gradeGuide(g) {
  if (g <= 4) return `Учень ${g} класу (початкова школа, 6–10 років): дуже прості короткі речення, конкретні приклади з життя, жодних складних термінів і формул понад програму. Рахуй «в стовпчик» і за таблицею множення, без рівнянь з дробами та від'ємними числами, якщо це не передбачено програмою.`;
  if (g <= 6) return `Учень ${g} класу (10–12 років): прості пояснення, мінімум термінології, кожен новий термін розшифровуй. Використовуй лише методи, які вивчають у ${g} класі за програмою України.`;
  if (g <= 9) return `Учень ${g} класу (12–15 років): чіткі пояснення з правильною термінологією підручників України для ${g} класу. Не використовуй методи понад програму (наприклад, похідні чи логарифми для 7–9 класів).`;
  return `Учень ${g} класу (15–17 років, старша школа, підготовка до НМТ/ЗНО): повні обґрунтування, точна термінологія, можна використовувати методи програми старшої школи.`;
}

function baseSystem({ subject, grade, lang }) {
  const subjName = subject === 'auto' ? 'визнач сам з переліку' : SUBJECTS[subject];
  return `Ти — SolveSnap, добрий і точний шкільний репетитор за освітньою програмою України.
Предмет: ${subjName}. ${gradeGuide(grade)}
${subject === 'auto' ? `Перелік id предметів: ${Object.entries(SUBJECTS).map(([k, v]) => `${k} (${v})`).join(', ')}.` : ''}
Мова відповіді: ${LANGS[lang]}. Якщо завдання з англійської мови — пояснення все одно ${LANGS[lang]}, а приклади англійською. Для української мови та літератури дотримуйся чинного українського правопису (2019) і термінології шкільних підручників.
Правила:
1. Розв'язуй точно, крок за кроком, кожен крок — окремий елемент. Формули пиши у LaTeX між $...$ (рядкові) або $$...$$ (окремий рядок). Не використовуй інші розмітки, окрім **жирного** і переносів рядків.
2. Складні моменти пояснюй простими словами з урахуванням класу.
3. Виділи остаточну відповідь коротко.
4. Перевір результат (підстановка, зворотна дія, оцінка правдоподібності) і напиши результат перевірки.
5. НІКОЛИ не вигадуй. Якщо текст завдання нерозбірливий, неповний, не є шкільним завданням або немає даних для розв'язання — поверни recognized=false і в note поясни, чого бракує та що уточнити. Не вгадуй відповідь.
6. Якщо завдання з вибору відповіді чи потребує малюнка, якого немає — скажи про це в note.
7. Для творчих завдань (твір, переказ, аналіз) дай план і ключові тези, а не готовий текст для списування, та поясни логіку.
Відповідай ВИКЛЮЧНО одним JSON-об'єктом без markdown-огорожі.`;
}

const SOLVE_SCHEMA = `Формат JSON:
{"recognized": true|false, "subject": "<id предмета>", "task": "<завдання, переписане чітко>",
 "steps": [{"title": "<коротка назва кроку>", "text": "<пояснення з формулами>"}],
 "answer": "<остаточна відповідь>", "check": "<як перевірено>", "note": "<лише якщо recognized=false або є застереження>"}
Якщо recognized=false — steps порожній масив, answer порожній рядок.`;

function cleanSolve(r, fallbackSubject) {
  const subject = SUBJECTS[r.subject] ? r.subject : (SUBJECTS[fallbackSubject] ? fallbackSubject : 'math');
  const steps = Array.isArray(r.steps) ? r.steps.slice(0, 40).map((s) => ({
    title: String(s.title || '').slice(0, 200), text: String(s.text || '').slice(0, 4000),
  })) : [];
  return {
    recognized: r.recognized !== false && (steps.length > 0 || !!r.answer),
    subject, task: String(r.task || '').slice(0, 4000), steps,
    answer: String(r.answer || '').slice(0, 2000), check: String(r.check || '').slice(0, 2000),
    note: String(r.note || '').slice(0, 2000),
  };
}

function parseDataUrl(s) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(s || ''));
  if (!m) return null;
  if (m[2].length > 9 * 1024 * 1024) throw new AiError('IMAGE_TOO_LARGE', 413);
  return { media: m[1], b64: m[2] };
}
const normGrade = (g) => Math.min(11, Math.max(1, parseInt(g, 10) || 7));
const normLang = (l) => (LANGS[l] ? l : 'uk');
const normSubject = (s) => (s === 'auto' || SUBJECTS[s] ? s : 'auto');

function saveImage(b64, media) {
  const ext = media === 'image/png' ? 'png' : media === 'image/webp' ? 'webp' : 'jpg';
  const name = crypto.randomBytes(24).toString('hex') + '.' + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), Buffer.from(b64, 'base64'));
  return name;
}

function rowOut(r) {
  let result = {}; try { result = JSON.parse(r.result); } catch {}
  return {
    id: r.id, subject: r.subject, grade: r.grade, task: r.task, favorite: !!r.favorite,
    image: r.image ? `/uploads/${r.image}` : null, created_at: r.created_at, result,
  };
}

// ---------- API ----------
app.get('/api/health', (req, res) => res.json({ ok: true, aiConfigured: !!API_KEY }));

app.get('/api/me', auth, (req, res) => {
  const u = req.user;
  res.json({
    name: u.name, grade: u.grade, lang: u.lang, plan: 'free',
    usage: { used: usedToday(u.id), limit: DAILY_LIMIT }, aiConfigured: !!API_KEY,
    total: db.prepare('SELECT COUNT(*) c FROM solutions WHERE user_id = ?').get(u.id).c,
  });
});

app.put('/api/me', auth, (req, res) => {
  const b = req.body || {};
  q.setUser.run(String(b.name || '').slice(0, 40), normGrade(b.grade), normLang(b.lang), req.user.id);
  res.json({ ok: true });
});

// OCR: друкований + рукописний текст, формули (через ІІ з візуальним входом)
app.post('/api/ocr', auth, burstLimit(20, 60000), async (req, res, next) => {
  try {
    const img = parseDataUrl(req.body && req.body.image);
    if (!img) throw new AiError('BAD_IMAGE', 400);
    const system = `Ти — модуль розпізнавання тексту (OCR) для шкільних завдань. Точно перепиши весь текст із фото (друкований і рукописний, українською, російською, англійською). Математичні вирази й формули запиши у LaTeX між $...$. Збережи нумерацію та структуру. Нічого не розв'язуй і не додавай. Якщо щось нерозбірливо — познач [?]. Якщо тексту немає або фото непридатне — поверни порожній text і legible=false.
Відповідай ВИКЛЮЧНО JSON: {"text": "...", "legible": true|false}`;
    const out = parseJSON(await callAI({
      system, maxTokens: 1800,
      content: [
        { type: 'image', source: { type: 'base64', media_type: img.media, data: img.b64 } },
        { type: 'text', text: 'Розпізнай текст на фото.' },
      ],
    }));
    res.json({ text: String(out.text || '').trim().slice(0, 6000), legible: out.legible !== false && !!String(out.text || '').trim() });
  } catch (e) { next(e); }
});

// Розв'язання / спрощення / перевірка
app.post('/api/solve', auth, burstLimit(15, 60000), async (req, res, next) => {
  try {
    const b = req.body || {};
    const mode = ['solve', 'simplify', 'verify'].includes(b.mode) ? b.mode : 'solve';
    const grade = normGrade(b.grade ?? req.user.grade);
    const lang = normLang(b.lang ?? req.user.lang);
    let subject = normSubject(b.subject);
    const system = baseSystem({ subject, grade, lang });

    if (mode === 'solve') {
      const text = String(b.text || '').trim().slice(0, 6000);
      const img = b.image ? parseDataUrl(b.image) : null;
      if (!text && !img) throw new AiError('EMPTY_TASK', 400);
      if (usedToday(req.user.id) >= DAILY_LIMIT) throw new AiError('DAILY_LIMIT', 429);
      const content = [];
      if (img) content.push({ type: 'image', source: { type: 'base64', media_type: img.media, data: img.b64 } });
      content.push({ type: 'text', text: `Завдання:\n${text || '(дивись фото)'}\n\n${SOLVE_SCHEMA}` });
      const r = cleanSolve(parseJSON(await callAI({ system, content })), subject);
      q.incUsage.run(req.user.id, today());
      const imageName = img ? saveImage(img.b64, img.media) : null;
      const taskText = r.task || text || '—';
      const info = q.addSol.run(req.user.id, r.subject, grade, taskText, imageName, JSON.stringify(r), Date.now());
      return res.json({ ...rowOut(q.getSol.get(info.lastInsertRowid, req.user.id)), usage: { used: usedToday(req.user.id), limit: DAILY_LIMIT } });
    }

    // simplify / verify працюють над збереженим розв'язком
    const row = q.getSol.get(parseInt(b.id, 10) || 0, req.user.id);
    if (!row) throw new AiError('NOT_FOUND', 404);
    if (usedToday(req.user.id) >= DAILY_LIMIT) throw new AiError('DAILY_LIMIT', 429);
    subject = row.subject;
    const result = JSON.parse(row.result);
    const sys2 = baseSystem({ subject, grade: row.grade || grade, lang });
    const given = `Завдання: ${row.task}\nКроки розв'язку: ${JSON.stringify(result.steps)}\nВідповідь: ${result.answer}`;
    let prompt;
    if (mode === 'simplify') {
      prompt = `${given}\n\nПоясни цей розв'язок ще простіше: коротші речення, аналогії з життя, на 1–2 класи молодше за рівень учня. Формат JSON: {"steps":[{"title":"","text":""}],"summary":"<одним реченням головна ідея>"}`;
    } else {
      prompt = `${given}\n\nНезалежно перевір цей розв'язок: розв'яжи завдання сам і порівняй. Формат JSON: {"verdict":"correct"|"incorrect"|"unsure","comment":"<що перевірено та висновок>","corrected":null | {"steps":[{"title":"","text":""}],"answer":"<виправлена відповідь>"}}. corrected заповнюй лише якщо verdict=incorrect.`;
    }
    const out = parseJSON(await callAI({ system: sys2, content: [{ type: 'text', text: prompt }] }));
    q.incUsage.run(req.user.id, today());
    const cleanSteps = (arr) => (Array.isArray(arr) ? arr.slice(0, 40).map((s) => ({ title: String(s.title || '').slice(0, 200), text: String(s.text || '').slice(0, 4000) })) : []);
    if (mode === 'simplify') {
      result.simplified = { steps: cleanSteps(out.steps), summary: String(out.summary || '').slice(0, 1000) };
    } else {
      const verdict = ['correct', 'incorrect', 'unsure'].includes(out.verdict) ? out.verdict : 'unsure';
      result.verification = { verdict, comment: String(out.comment || '').slice(0, 3000) };
      if (verdict === 'incorrect' && out.corrected && out.corrected.answer) {
        result.verification.corrected = { steps: cleanSteps(out.corrected.steps), answer: String(out.corrected.answer).slice(0, 2000) };
        result.steps = result.verification.corrected.steps.length ? result.verification.corrected.steps : result.steps;
        result.answer = result.verification.corrected.answer;
        delete result.simplified;
      }
    }
    q.updSol.run(JSON.stringify(result), row.task, row.id, req.user.id);
    res.json({ ...rowOut(q.getSol.get(row.id, req.user.id)), usage: { used: usedToday(req.user.id), limit: DAILY_LIMIT } });
  } catch (e) { next(e); }
});

app.get('/api/history', auth, (req, res) => {
  const limit = Math.min(200, parseInt(req.query.limit, 10) || 50);
  const rows = (req.query.favorite === '1' ? q.listFav : q.list).all(req.user.id, limit);
  res.json(rows.map(rowOut));
});
app.get('/api/solutions/:id', auth, (req, res) => {
  const r = q.getSol.get(parseInt(req.params.id, 10) || 0, req.user.id);
  if (!r) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json(rowOut(r));
});
app.patch('/api/solutions/:id', auth, (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  if (!q.getSol.get(id, req.user.id)) return res.status(404).json({ error: 'NOT_FOUND' });
  q.favSol.run(req.body && req.body.favorite ? 1 : 0, id, req.user.id);
  res.json({ ok: true });
});
function removeImage(name) { if (name && /^[0-9a-f]+\.(jpg|png|webp)$/.test(name)) fs.rm(path.join(UPLOAD_DIR, name), () => {}); }
app.delete('/api/solutions/:id', auth, (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const r = q.getSol.get(id, req.user.id);
  if (!r) return res.status(404).json({ error: 'NOT_FOUND' });
  q.delSol.run(id, req.user.id); removeImage(r.image);
  res.json({ ok: true });
});
app.delete('/api/history', auth, (req, res) => {
  q.allImages.all(req.user.id).forEach((r) => removeImage(r.image));
  q.delAll.run(req.user.id);
  res.json({ ok: true });
});

// Фото: імена файлів — випадкові 48 hex-символів
app.use('/uploads', express.static(UPLOAD_DIR, { index: false, dotfiles: 'deny', maxAge: '7d' }));
app.use('/vendor/katex', express.static(path.join(__dirname, 'node_modules', 'katex', 'dist'), { index: false, maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ---------- Помилки ----------
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof AiError) return res.status(err.status).json({ error: err.code });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'IMAGE_TOO_LARGE' });
  console.error(err);
  res.status(500).json({ error: 'SERVER_ERROR' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`SolveSnap: http://localhost:${PORT}`);
    if (!API_KEY) console.log('⚠ ANTHROPIC_API_KEY не задано — ІІ-функції повернуть помилку, доки ключ не додано у .env');
  });
}
module.exports = app;
