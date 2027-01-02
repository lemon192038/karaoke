// Supabaseへのログインと曲の同期。公開キーは公開前提のもので、保護はサーバー側の権限(RLS)で行う。
import * as db from './db.js';
import { mergeScores } from './score.js';
const URL_ = 'https://idqlkwwmcoohjblpyjsw.supabase.co', KEY = 'sb_publishable_Ndy_IqqSCqhVlGSQ0Z5Kkw_uCt7KVE7';
export const LIMIT = 50 * 1024 * 1024;
const FIELDS = ['title', 'artist', 'key', 'tempo', 'offOrig', 'offVideo', 'files', 'cloud', 'scores', 'fix'];
const rand = () => Math.random().toString(36).slice(2, 10);
let session = null;
try { session = JSON.parse(localStorage.getItem('session')); } catch {}
export const user = () => session && { id: session.id, email: session.email };
function keep(s) {
  session = s && { at: s.access_token, rt: s.refresh_token, exp: Date.now() + s.expires_in * 1000, id: s.user?.id || session?.id, email: s.user?.email || session?.email };
  try { session ? localStorage.setItem('session', JSON.stringify(session)) : localStorage.removeItem('session'); } catch {}
}
const fail = (message, status) => Object.assign(new Error(message), { status });

/* ---- ログイン ---- */
const AUTH = {
  invalid_credentials: 'メールアドレスかパスワードが違います', email_not_confirmed: '確認メールのリンクを開いてから、ログインしてください',
  user_already_exists: 'このメールアドレスは登録済みです。「ログイン」を押してください', weak_password: 'パスワードをもっと長く、複雑にしてください',
  over_email_send_rate_limit: 'メールの送信回数の上限です。1時間ほど待ってください', same_password: '前と違うパスワードにしてください', signup_disabled: '新規登録は停止されています',
};
async function auth(path, body, method = 'POST', token) {
  let r;
  try { r = await fetch(URL_ + '/auth/v1/' + path, { method, headers: { apikey: KEY, 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: body && JSON.stringify(body) }); } catch { throw fail('サーバーに接続できません', 0); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(AUTH[d.error_code || d.code] || `サーバーエラー（${r.status}）`, r.status);
  return d;
}
const back = () => '?redirect_to=' + encodeURIComponent(location.origin + location.pathname);
export async function login(email, password) { keep(await auth('token?grant_type=password', { email, password })); }
// 確認メールが必要なときは false
export async function signup(email, password) { const d = await auth('signup' + back(), { email, password }); if (d.access_token) keep(d); return !!d.access_token; }
export const recover = email => auth('recover' + back(), { email });
export async function setPassword(password) { await auth('user', { password }, 'PUT', await token()); }
export function logout() { const t = session?.at; keep(null); if (t) auth('logout?scope=local', null, 'POST', t).catch(() => {}); }
// メールのリンクから戻ったとき。'recovery'ならパスワード再設定
export async function fromLink() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.has('access_token') && !p.has('error_description')) return '';
  history.replaceState(null, '', location.pathname);
  if (!p.has('access_token')) throw fail('メールのリンクが無効か、期限切れです');
  const at = p.get('access_token'), u = await auth('user', null, 'GET', at);
  keep({ access_token: at, refresh_token: p.get('refresh_token'), expires_in: +p.get('expires_in') || 3600, user: u });
  return p.get('type') || 'signup';
}
let refreshing;
async function token() {
  if (!session) throw fail('ログインしてください', 401);
  if (session.exp - Date.now() > 60000) return session.at;
  refreshing ||= auth('token?grant_type=refresh_token', { refresh_token: session.rt }).then(d => { if (session) keep(d); }, e => {
    if (e.status >= 400 && e.status < 500 && e.status !== 429) { keep(null); throw fail('もう一度ログインしてください', 401); }
    throw e;
  }).finally(() => { refreshing = null; });
  await refreshing;
  if (!session) throw fail('ログインしてください', 401);
  return session.at;
}

/* ---- 通信 ---- */
async function explain(status, text) {
  if (/row-level security|42501/.test(text)) return fail('このメールアドレスには保存の許可がありません', 403);
  if (status === 413 || /exceeded the maximum allowed size/i.test(text)) return fail('ファイルが大きすぎます（1つ50MBまで）', 413);
  if (/quota|limit/i.test(text)) return fail('サーバーの容量か通信量の上限に達しました', status);
  return fail(`サーバーエラー（${status}）`, status);
}
async function api(path, opt = {}) {
  const t = await token();
  let r;
  try { r = await fetch(URL_ + path, { ...opt, headers: { apikey: KEY, authorization: 'Bearer ' + t, ...(opt.body && { 'content-type': 'application/json' }), ...opt.headers } }); } catch (e) { if (e.name === 'AbortError') throw e; throw fail('サーバーに接続できません', 0); }
  if (!r.ok) throw await explain(r.status, await r.text().catch(() => ''));
  return r;
}
async function upload(path, blob, progress) {
  const t = await token();
  return new Promise((ok, ng) => {
    const x = new XMLHttpRequest();
    x.open('POST', `${URL_}/storage/v1/object/songs/${path}`);
    x.setRequestHeader('apikey', KEY); x.setRequestHeader('authorization', 'Bearer ' + t);
    x.setRequestHeader('content-type', blob.type || 'application/octet-stream');
    x.upload.onprogress = e => progress(e.loaded / e.total);
    x.onload = async () => x.status < 300 ? ok() : ng(await explain(x.status, x.responseText));
    x.onerror = () => ng(fail('サーバーに接続できません', 0));
    x.send(blob);
  });
}
export async function download(file, progress, signal) {
  const r = await api('/storage/v1/object/authenticated/songs/' + file.path, { signal });
  const rd = r.body.getReader(), parts = [];
  for (let n = 0; ;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; progress(Math.min(1, n / file.size)); }
  return new Blob(parts, { type: r.headers.get('content-type') || '' });
}

/* ---- 同期 ---- */
// 曲の項目: cloud{枠:{path,size}}=サーバーにあるファイル / have{枠:path}=この端末にある版
// pend{枠:印}=未送信のファイル / trash=消すべき古いファイル / updated・dirty・synced・deleted
export const touch = s => { s.updated = Math.max(Date.now(), (s.updated || 0) + 1); s.dirty = true; };
export function setFile(s, slot, file) {
  for (const k of ['cloud', 'have', 'pend']) s[k] ||= {};
  if (s.cloud[slot]) (s.trash ||= []).push(s.cloud[slot].path);
  if (slot !== 'video') delete s.fix; // 音源が変わると、手で直したお手本の位置も合わなくなる
  delete s.cloud[slot]; delete s.have[slot]; delete s.pend[slot];
  if (file) { s.files[slot] = file.name; s.pend[slot] = rand(); } else delete s.files[slot];
}
// 端末にある版がサーバーの版と同じか、まだ送っていないファイルなら、端末のものを使える
export const isLocal = (s, slot) => !s.cloud?.[slot] || s.have?.[slot] === s.cloud[slot].path;

async function merge(l, r) {
  const n = { ...r.data, id: r.id, updated: r.updated, synced: true, dirty: false, have: {}, pend: {}, trash: [...(l?.trash || [])] }, files = {};
  n.files ||= {}; n.cloud ||= {};
  for (const slot of l ? db.SLOTS : []) {
    const blob = l.files[slot] && !l.cloud?.[slot] && await db.file(l.id, slot);
    if (blob && (blob.size <= LIMIT || (n.files[slot] === l.files[slot] && !n.cloud[slot]))) {
      // まだ送っていないファイルは失わないように残す
      if (n.cloud[slot]) { n.trash.push(n.cloud[slot].path); delete n.cloud[slot]; }
      n.files[slot] = l.files[slot]; n.pend[slot] = l.pend?.[slot] || rand();
      if (blob.size <= LIMIT) touch(n);
    } else if (l.have?.[slot] && l.have[slot] === n.cloud[slot]?.path) n.have[slot] = l.have[slot];
    else files[slot] = null;
  }
  // 採点の履歴は、どちらの端末の分も残す
  n.scores = mergeScores(l?.scores, r.data.scores);
  if (n.scores.length > (r.data.scores?.length || 0)) touch(n);
  const now = l && await db.get(l.id);
  if (now?.updated === l?.updated) await db.save(n, files);
}
async function clean(paths) {
  if (paths.length) await api('/storage/v1/object/songs', { method: 'DELETE', body: JSON.stringify({ prefixes: paths }) });
}
async function push(id, status, changed) {
  const uid = session.id;
  let s = await db.get(id);
  if (!s) return;
  if (!s.deleted) for (const slot of db.SLOTS) {
    if (!s.files[slot] || s.cloud?.[slot]) continue;
    const blob = await db.file(id, slot), mark = s.pend?.[slot];
    if (!blob || blob.size > LIMIT) continue;
    const path = `${uid}/${id}/${slot}-${rand()}`;
    await upload(path, blob, p => status(`「${s.title}」を送信中 ${Math.round(p * 100)}%`));
    s = await db.patch(id, x => {
      if (x.deleted || !x.files[slot] || x.pend?.[slot] !== mark) { (x.trash ||= []).push(path); return; }
      (x.cloud ||= {})[slot] = { path, size: blob.size }; (x.have ||= {})[slot] = path; if (x.pend) delete x.pend[slot];
    });
    if (!s) { await clean([path]); return; }
    changed();
  }
  const data = s.deleted ? {} : Object.fromEntries(FIELDS.map(k => [k, s[k]]));
  await api('/rest/v1/songs?on_conflict=user_id,id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: uid, id, data, updated: s.updated, deleted: !!s.deleted }) });
  const old = [...(s.trash || []), ...(s.deleted ? Object.values(s.cloud || {}).map(c => c.path) : [])];
  await clean(old);
  if (s.deleted) await db.remove(id);
  else await db.patch(id, x => { x.synced = true; if (x.updated === s.updated) x.dirty = false; x.trash = (x.trash || []).filter(p => !old.includes(p)); });
}
let running = null, again = false;
export function sync(status, changed) {
  if (running) { again = true; return running; }
  running = (async () => {
    do {
      again = false;
      const rows = await (await api('/rest/v1/songs?select=id,data,updated,deleted')).json();
      const local = new Map((await db.list()).map(s => [s.id, s]));
      for (const r of rows) {
        const l = local.get(r.id);
        if (r.deleted) { if (l && !(l.dirty && l.updated > r.updated)) await db.remove(r.id); }
        else if (!l || r.updated > (l.updated || 0)) await merge(l, r);
        else if (l.dirty && !l.deleted && r.data.scores) await db.patch(r.id, x => { x.scores = mergeScores(x.scores, r.data.scores); });
      }
      await changed();
      for (const s of await db.list()) if (s.dirty || !s.updated) {
        if (!s.updated) await db.patch(s.id, touch);
        await push(s.id, status, changed);
      }
      await changed();
    } while (again && session);
  })().finally(() => { running = null; });
  return running;
}
