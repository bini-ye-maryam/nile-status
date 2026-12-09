// Checks every Nile Learn service once, records the result in docs/status.json
// (which the status page reads), and opens or closes a GitHub issue when a
// service goes down or comes back. GitHub emails the owner about both.
//   node check.mjs            (GITHUB_TOKEN and GITHUB_REPOSITORY set by Actions)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OWNER_TO_ALERT = 'bini-ye-maryam';
const TARGETS = [
  { id: 'website', name: 'Website', url: 'https://nilelearn.com/', expect: '<html' },
  { id: 'api', name: 'Platform API and database', url: 'https://nilelearn.com/api/v1/site/resolve?host=addisclass.nilelearn.com', expect: 'addisclass' },
  { id: 'school', name: 'School website (Addis Class)', url: 'https://addisclass.nilelearn.com/', expect: '<html' },
  { id: 'school-domain', name: 'School website on its own domain (addisclass.pro.et)', url: 'https://addisclass.pro.et/', expect: '<html' },
  { id: 'portal', name: 'School portal sign-in', url: 'https://portal.addisclass.pro.et/login', expect: '<html' },
  { id: 'exam', name: 'Exam platform', url: 'https://exam.nilelearn.com/', expect: '<html' },
  { id: 'exam-api', name: 'Exam API and database', url: 'https://exam.nilelearn.com/api/health', expect: '"status":"ok"' },
  { id: 'video', name: 'Proctor video', url: 'https://livekit.nilelearn.com/', expect: 'OK' },
  { id: 'expo', name: 'Mobile app in Expo Go', url: 'https://app.nilelearn.com/status', expect: 'running' },
  { id: 'downloads', name: 'App downloads', url: 'https://nilelearn.com/downloads/nile-learn.json', expect: 'sha256' },
];
const FILE = 'docs/status.json';
const DAYS_KEPT = 90;
const RECENT_KEPT = 288; // one day at one check every five minutes

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(t) {
  const start = Date.now();
  try {
    const res = await fetch(t.url, {
      signal: AbortSignal.timeout(20000),
      headers: { 'user-agent': 'nile-status-check', 'cache-control': 'no-cache' },
    });
    const body = await res.text();
    const ms = Date.now() - start;
    if (res.status !== 200) return { ok: false, ms, error: `answered ${res.status}` };
    if (t.expect && !body.includes(t.expect)) return { ok: false, ms, error: 'answered, but not with the expected page' };
    return { ok: true, ms };
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError';
    return { ok: false, ms: Date.now() - start, error: timedOut ? 'no answer within 20 seconds' : `could not connect (${e?.cause?.code ?? e?.message ?? 'error'})` };
  }
}

// One failure is retried after 20 seconds, so a single slow moment is not an outage.
async function check(t) {
  const first = await probe(t);
  if (first.ok) return first;
  await sleep(20000);
  return probe(t);
}

async function github(method, path, body) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) return null; // run by hand: no alerts
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) console.error(`GitHub ${method} ${path}: ${res.status} ${await res.text()}`);
  return res.ok ? res.json() : null;
}

// The same alert on Telegram (secrets TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID).
async function telegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  }).catch((e) => ({ ok: false, statusText: e.message }));
  if (!res.ok) console.error(`Telegram: ${res.status ?? ''} ${res.statusText}`);
}
const PAGE = `https://${OWNER_TO_ALERT}.github.io/nile-status/`;

const minutes = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / 60000));
const addis = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Addis_Ababa', dateStyle: 'medium', timeStyle: 'short' }) + ' (Addis Ababa)';

const state = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { services: {}, incidents: [] };
const now = new Date().toISOString();
const day = now.slice(0, 10);
const results = await Promise.all(TARGETS.map(check));

for (const [i, t] of TARGETS.entries()) {
  const r = results[i];
  const s = (state.services[t.id] ??= { up: true, since: now, days: {}, recent: [] });
  Object.assign(s, { name: t.name, url: t.url, order: i, ms: r.ok ? r.ms : null, error: r.ok ? null : r.error, checked: now });
  const d = (s.days[day] ??= [0, 0]);
  d[0] += 1;
  if (r.ok) d[1] += 1;
  for (const k of Object.keys(s.days).sort().slice(0, -DAYS_KEPT)) delete s.days[k];
  s.recent.push([now, r.ok ? r.ms : null]);
  s.recent = s.recent.slice(-RECENT_KEPT);

  if (s.up && !r.ok) {
    s.up = false;
    s.since = now;
    state.incidents.unshift({ service: t.id, name: t.name, start: now, end: null, error: r.error });
    const issue = await github('POST', '/issues', {
      title: `DOWN: ${t.name}`,
      body: `@${OWNER_TO_ALERT} **${t.name}** stopped answering at ${addis(now)}.\n\n- Address: ${t.url}\n- What happened: ${r.error}\n\nThis issue closes by itself when it is back. Status page: ${PAGE}`,
      labels: ['outage'],
    });
    s.issue = issue?.number ?? null;
    await telegram(`🔴 DOWN: ${t.name}
${addis(now)}
${r.error}
${t.url}

Status: ${PAGE}`);
    console.log(`DOWN ${t.id}: ${r.error}`);
  } else if (!s.up && r.ok) {
    const incident = state.incidents.find((x) => x.service === t.id && !x.end);
    if (incident) incident.end = now;
    if (s.issue) {
      await github('POST', `/issues/${s.issue}/comments`, { body: `@${OWNER_TO_ALERT} **${t.name}** is back, at ${addis(now)}, after about ${minutes(s.since, now)} minute(s).` });
      await github('PATCH', `/issues/${s.issue}`, { state: 'closed', state_reason: 'completed' });
    }
    await telegram(`✅ BACK: ${t.name}
${addis(now)}, after about ${minutes(s.since, now)} minute(s)

Status: ${PAGE}`);
    s.up = true;
    s.since = now;
    s.issue = null;
    console.log(`UP ${t.id}`);
  } else {
    console.log(`${r.ok ? 'ok  ' : 'DOWN'} ${t.id} ${r.ok ? r.ms + ' ms' : r.error}`);
  }
}

for (const id of Object.keys(state.services)) if (!TARGETS.some((t) => t.id === id)) delete state.services[id];
state.incidents = state.incidents.slice(0, 50);
state.updated = now;
writeFileSync(FILE, JSON.stringify(state) + '\n');
