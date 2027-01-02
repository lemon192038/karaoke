import * as db from './db.js';
import * as cloud from './sync.js';
import { VERSION } from './version.js';
import { Mic } from './mic.js';
import { grade, best, mergeScores } from './score.js';
import { KINDS, bonus } from './technique.js';
import { Player } from './engine.js';
const $ = id => document.getElementById(id);
const NAMES = { orig: '原曲', kara: 'カラオケ音源', video: 'カラオケ動画' };
const player = new Player(), video = $('video'), mic = new Mic(player, $('bar'));
let songs = [], queue = [], current = null, loading = 0, busy = false, fetching;
const pref = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const time = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const signed = (n, d = 0) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(d);
let toastT;
function toast(m) { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, 4000); }

/* ---- 再生 ---- */
async function start(song) {
  const token = ++loading;
  clearTimeout(nextT); nextT = 0; if ($('res').open) $('res').close();
  mic.cancel(); mic.reset();
  fetching?.abort(); fetching = new AbortController();
  const unlocked = player.unlock();
  player.unload(); clearVideo();
  current = song; busy = true;
  card(song.title, '読み込み中…'); draw();
  try {
    await unlocked;
    if (scoring) await openMic();
    if (token !== loading) return;
    const got = {};
    const tracks = {}, failed = [];
    for (const s of db.SLOTS) if (song.files[s]) {
      got[s] = await obtain(song, s, token);
      if (token !== loading) return;
      if (!got[s]) { delete got[s]; failed.push(NAMES[s]); }
    }
    card(song.title, '読み込み中…');
    for (const s of ['kara', 'orig']) if (got[s]) {
      try { tracks[s] = await player.decode(got[s]); } catch { failed.push(NAMES[s]); }
      if (token !== loading) return;
    }
    // カラオケ音源がなければ動画の音を使う
    if (!tracks.kara && got.video) {
      try { tracks.kara = await player.decode(got.video); } catch { if (!tracks.orig) failed.push('動画の音声'); }
      if (token !== loading) return;
    }
    if (!tracks.kara && !tracks.orig) throw new Error((failed.join('・') || '音源') + 'を読み込めませんでした');
    if (failed.length) toast(failed.join('・') + 'を読み込めなかったので、残りの音源で再生します');
    player.key = song.key; player.tempo = song.tempo / 100; player.offOrig = song.offOrig;
    player.load(tracks);
    if (got.video) {
      video.src = URL.createObjectURL(got.video);
      video.hidden = false; $('card').hidden = true;
      video.onerror = () => { if (!video.getAttribute('src')) return; clearVideo(); card(song.title, song.artist); toast('この動画形式は再生できません。音だけで続けます'); };
    } else card(song.title, song.artist);
    busy = false;
    if (mic.on) mic.prepare(song, tracks).catch(() => { mic.state = ''; });
    resume();
  } catch (e) {
    if (token !== loading) return;
    busy = false; current = null;
    card('再生できませんでした', e.message); draw();
  }
}
// 端末にあればそれを、なければサーバーから取り寄せて端末にも残す
async function obtain(song, slot, token) {
  const s = await db.get(song.id) || song;
  const have = cloud.isLocal(s, slot) && await db.file(song.id, slot);
  if (have) return have;
  const c = s.cloud?.[slot];
  if (!c) return null;
  try {
    const b = await cloud.download(c, p => { if (token === loading) card(song.title, `${NAMES[slot]}をサーバーから取得中 ${Math.round(p * 100)}%`); }, fetching.signal);
    const now = await db.get(song.id);
    if (now?.cloud?.[slot]?.path === c.path) { try { await db.patch(song.id, x => { (x.have ||= {})[slot] = c.path; }, { [slot]: b }); } catch { toast('端末の空きが足りないため、この曲は端末に残せません'); } }
    return b;
  } catch (e) { if (token === loading) toast(e.message); return null; }
}
function clearVideo() {
  const u = video.getAttribute('src');
  video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true;
  if (u) URL.revokeObjectURL(u);
  $('card').hidden = false;
}
function card(a, b) { $('cardTitle').textContent = a; $('cardSub').textContent = b || ''; }
async function resume() {
  if (mic.editing !== null) editGuide(false);
  try { await player.unlock(); } catch {}
  player.play(); syncVideo(true); wake(true); draw();
}
function pause() { player.pause(); video.pause(); wake(false); draw(); }
function finish() {
  const song = current, res = mic.on && !busy && song ? takeScore() : null;
  mic.cancel(); mic.reset();
  loading++; fetching?.abort(); busy = false; player.unload(); clearVideo(); current = null; wake(false);
  if (!queue.length) mic.release();
  if (res) { card(song.title, '採点結果'); draw(); showScore(song, res, queue.length > 0); return; }
  next();
}
let nextT = 0;
function next() {
  clearTimeout(nextT); nextT = 0;
  const n = queue.shift();
  if (n) start(songs.find(s => s.id === n.id));
  else { card('曲を選んでください', '下の曲リストから「歌う」を押すと始まります'); draw(); }
}
player.onend = finish;
player.onstate = s => { if (s !== 'running' && player.playing && !document.hidden) { pause(); toast('音声が中断されました。「再生」で続けられます'); } };

// 映像を音に合わせる。小さなずれは速度で、大きなずれは移動で直す
function syncVideo(force) {
  if (!current || !video.getAttribute('src') || video.readyState < 1) return;
  const want = player.position + current.offVideo, dur = video.duration || 0;
  const inside = want >= 0 && want < dur;
  if (!inside) { video.pause(); if (want < 0 && video.currentTime > 0.05 && !video.seeking) video.currentTime = 0; return; }
  const diff = want - video.currentTime;
  if (!video.seeking && (force ? Math.abs(diff) > 0.05 : Math.abs(diff) > 0.3)) video.currentTime = want;
  const base = player.tempo, rate = Math.abs(diff) > 0.04 && Math.abs(diff) < 0.5 ? base * (1 + Math.max(-0.1, Math.min(0.1, diff))) : base;
  if (Math.abs(video.playbackRate - rate) > 0.005) video.playbackRate = rate;
  if (player.playing && video.paused) video.play().catch(() => {});
}
video.addEventListener('loadedmetadata', () => syncVideo(true));
let lock;
async function wake(on) {
  try { if (on && !lock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => { lock = null; }; } else if (!on) await lock?.release(); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !player.playing) return;
  if (player.ctx.state !== 'running') player.ctx.resume().catch(() => {});
  setTimeout(() => { if (player.playing && player.ctx.state !== 'running') { pause(); toast('「再生」で続きから歌えます'); } }, 800);
  syncVideo(true); wake(true);
});
let dragging = false;
setInterval(() => {
  if (player.playing) syncVideo();
  if (!dragging) { $('seek').value = player.position; $('cur').value = time(player.position); }
}, 200);

/* ---- 採点 ---- */
let scoring = pref.get('scoring', '0') === '1';
async function openMic() {
  try { await mic.open(); await player.unlock(); } catch (e) { scoring = false; toast(e.message + '（採点なしで続けます）'); draw(); }
}
mic.onbleed = () => toast('伴奏がマイクに入っています。正しく採点するにはイヤホンがおすすめです');
mic.onfail = e => { scoring = false; draw(); toast(e.message); };
mic.onlost = () => { scoring = false; draw(); toast('マイクが切れたため、採点を止めました'); };
$('scoring').onclick = async () => {
  scoring = !scoring; pref.set('scoring', scoring ? '1' : '0');
  if (!scoring) { mic.cancel(); mic.reset(); mic.release(); draw(); return; }
  draw();
  const song = current, token = loading;
  await player.unlock().catch(() => {}); await openMic();
  if (!scoring) { mic.release(); return; }
  if (!song || busy) return;
  if (!mic.on || token !== loading) { if (!current) mic.release(); return; }
  mic.reset(); mic.prepare(song, player.tracks).catch(() => { mic.state = ''; });
  if (!player.playing) resume();
};
// お手本を手で直す。歌の途中でも記録を消さずに、別の画面を見て直せる
function editGuide(on) {
  if (on && player.playing) pause();
  mic.editing = on ? Math.max(0, mic.cut.at.findLastIndex(t => t <= player.position)) : null;
  if (on) mic.turnPage(0);
  $('fixBox').hidden = !on; $('bar').classList.toggle('edit', on); drawFix();
}
function drawFix() {
  if (mic.editing === null) return;
  requestAnimationFrame(() => {
    if (mic.editing === null) return;
    mic.draw();
    const list = mic.shown();
    $('fixAt').textContent = `${mic.editing + 1} / ${mic.cut.at.length - 1}`;
    $('fixPrev').disabled = !mic.editing; $('fixNext').disabled = mic.editing >= mic.cut.at.length - 2;
    $('fixAll').disabled = !list.length; $('fixAll').textContent = list.some(n => mic.uses(n)) ? 'この画面を全部外す' : 'この画面を全部戻す';
  });
}
function saveFix(fix) {
  mic.apply(fix); current.fix = fix;
  db.patch(current.id, s => { s.fix = fix; cloud.touch(s); }).then(later, () => toast('保存できませんでした')); drawFix();
}
$('fixOpen').onclick = () => editGuide(mic.editing === null);
$('fixDone').onclick = () => editGuide(false);
$('fixPrev').onclick = () => { mic.turnPage(-1); drawFix(); };
$('fixNext').onclick = () => { mic.turnPage(1); drawFix(); };
$('fixAll').onclick = () => { const l = mic.shown(); saveFix(mic.change(l, !l.some(n => mic.uses(n)))); };
$('fixAuto').onclick = () => saveFix({ on: [], off: [] });
$('bar').onclick = e => { if (mic.editing === null) return; const r = $('bar').getBoundingClientRect(), n = mic.hit(e.clientX - r.left, e.clientY - r.top); if (n) saveFix(mic.change([n], !mic.uses(n))); };
// 曲の半分以上を歌っていれば採点し、9割以上なら記録に残す
function takeScore() {
  const total = Math.floor(player.duration * 4), cover = mic.seen.size / (total || 1);
  if (cover < 0.5) return null;
  mic.detect(Infinity);
  const r = grade(mic.frames, mic.guide, t => mic.heard(t));
  delete r.lag; if (!r.simple) delete r.simple;
  const tech = mic.count(), B = bonus(tech, r.score, mic.seen.size / 4), base = r.score;
  return { ...r, score: Math.min(100, base + B), B, base, t: Date.now(), key: player.key, full: cover >= 0.9, warned: mic.warned, tech };
}
const LABEL = { P: '音程', T: 'タイミング', S: '声の安定', D: '抑揚' };
function techList(box, n) {
  box.replaceChildren(...KINDS.map(k => {
    const li = el('li'); li.style.setProperty('--c', k.color);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('viewBox', '0 0 14 13'); svg.setAttribute('aria-hidden', 'true'); p.setAttribute('d', k.path); svg.append(p);
    li.append(svg, el('span', { textContent: k.name }), el('b', { textContent: n[k.id] })); return li;
  }));
}
mic.onskill = s => {
  const n = mic.count();
  if (!$('tech').children.length) techList($('tech'), n);
  KINDS.forEach((k, i) => {
    const li = $('tech').children[i]; li.querySelector('b').textContent = n[k.id];
    if (s?.k === k.id) { li.classList.remove('lit'); void li.offsetWidth; li.classList.add('lit'); }
  });
};
mic.onskill(null);
function showScore(song, r, more) {
  const s = songs.find(x => x.id === song.id) || song, old = best(s.scores, !!r?.simple);
  let list = s.scores || [], msg = '';
  if (r) {
    const { full, warned, tech, base, ...rec } = r;
    if (!full) msg = '途中までの採点のため、記録には残りません。';
    else {
      msg = !old ? '初めての記録です。' : rec.score > old.score ? `最高点を更新しました（これまで ${old.score}点）` : `最高点は ${old.score}点`;
      list = s.scores = mergeScores(list, [rec]);
      db.patch(song.id, x => { x.scores = mergeScores(x.scores, [rec]); cloud.touch(x); }).then(reload).then(later).catch(() => toast('点数を保存できませんでした'));
    }
    if (r.simple) msg = '簡易採点（お手本との比較なし）。' + msg;
    if (warned) msg += ' 伴奏がマイクに入っていたため、点数が正しくない可能性があります。';
  }
  $('resT').textContent = s.title;
  $('resScore').hidden = $('resBars').hidden = $('resTech').hidden = $('resSum').hidden = !r;
  if (r) $('resSum').textContent = `基本 ${r.base}点 ＋ 技法 ${r.B}点` + (r.base + r.B > 100 ? '（上限100点）' : '');
  if (r) techList($('resTech'), r.tech);
  if (r) {
    $('resScore').replaceChildren(String(r.score), el('small', { textContent: '点' }));
    $('resBars').replaceChildren(...Object.keys(LABEL).filter(k => k in r).map(k => { const i = el('i'); i.style.setProperty('--v', r[k] + '%'); return el('div', {}, LABEL[k], i, el('b', { textContent: r[k] })); }));
  }
  const top = best(list), easy = best(list, true);
  $('resNote').textContent = r ? msg : [top && `最高点 ${top.score}点`, easy && `簡易採点の最高点 ${easy.score}点`].filter(Boolean).join(' ／ ');
  $('histT').hidden = !list.length;
  $('hist').replaceChildren(...list.map(x => el('li', {}, el('span', { textContent: new Date(x.t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + (x.key ? ` キー${signed(x.key)}` : '') + (x.simple ? ' 簡易' : '') }), el('b', { textContent: x.score + '点' }))));
  $('resOk').textContent = more ? '次の曲へ' : '閉じる';
  if (!$('res').open) $('res').showModal();
  if (more) nextT = setTimeout(() => $('res').close(), 10000);
  else if (r) nextT = -1;
}
$('res').addEventListener('close', () => { if (nextT && !current) next(); });
function paint() {
  const show = mic.on && !!current && !busy;
  if ($('bar').hidden === show) $('bar').hidden = $('tech').hidden = !show;
  if (show) mic.draw();
  const can = show && !!mic.all && !!mic.cut;
  if ($('fixOpen').hidden === can) $('fixOpen').hidden = !can;
  if (!$('fixBox').hidden && (mic.editing === null || !show)) { $('fixBox').hidden = true; $('bar').classList.remove('edit'); }
  const box = scoring && !!mic.timer && (mic.on || mic.plain);
  if ($('micBox').hidden === box) $('micBox').hidden = !box;
  if (box) {
    const v = Math.max(0, Math.min(1, (20 * Math.log10(mic.level + 1e-6) + 70) / 60)).toFixed(2), st = mic.status;
    $('micLevel').style.setProperty('--v', v);
    if ($('micName').textContent !== mic.name) $('micName').textContent = mic.name;
    if ($('micState').textContent !== st) $('micState').textContent = st;
  }
  requestAnimationFrame(paint);
}
requestAnimationFrame(paint);

document.addEventListener('pointerdown', () => { if (mic.ctx && mic.ctx.state !== 'running') mic.ctx.resume().catch(() => {}); });
document.addEventListener('visibilitychange', () => { if (document.hidden && mic.on && !player.playing) { mic.release(); scoring = false; draw(); } });

/* ---- 予約 ---- */
let qid = 0;
function reserve(song) {
  if (!current) return start(song);
  queue.push({ id: song.id, q: ++qid }); toast(`「${song.title}」を予約しました`); draw();
}

/* ---- 表示 ---- */
function draw() {
  const on = !!current && !busy;
  $('nowTitle').textContent = current ? current.title : '停止中';
  $('nowSub').textContent = current ? (busy ? '読み込み中…' : current.artist) : '';
  for (const id of ['play', 'head', 'seek', 'reset']) $(id).disabled = !on;
  $('skip').disabled = !current;
  $('scoring').textContent = '採点 ' + (scoring ? 'オン' : 'オフ'); $('scoring').setAttribute('aria-pressed', scoring);
  document.querySelectorAll('[data-k]').forEach(b => { b.disabled = !on || (b.dataset.k === 'offOrig' && !(player.tracks?.kara && player.tracks?.orig)) || (b.dataset.k === 'offVideo' && !current.files.video); });
  $('play').textContent = player.playing ? '一時停止' : '再生';
  for (const [id, m] of [['mKara', 'kara'], ['mOrig', 'orig']]) { $(id).disabled = !on || !player.tracks?.[m]; $(id).setAttribute('aria-pressed', player.mode === m); }
  $('seek').max = player.duration || 1; $('dur').value = time(player.duration);
  const c = current || { key: 0, tempo: 100, offOrig: 0, offVideo: 0 };
  $('key').value = signed(c.key); $('tempo').value = c.tempo + '%';
  $('offOrig').value = signed(c.offOrig, 2) + '秒'; $('offVideo').value = signed(c.offVideo, 2) + '秒';
  $('qn').textContent = queue.length + '曲';
  $('queue').replaceChildren(...queue.map((q, i) => {
    const s = songs.find(x => x.id === q.id);
    return el('li', {}, el('span', { textContent: s.title }),
      el('button', { type: 'button', textContent: '先に', disabled: !i, ariaLabel: s.title + 'を先にする', onclick: () => { queue.splice(i, 1); queue.splice(i - 1, 0, q); draw(); } }),
      el('button', { type: 'button', textContent: '取消', ariaLabel: s.title + 'の予約を取り消す', onclick: () => { queue.splice(i, 1); draw(); } }));
  }));
  if (!queue.length) $('queue').append(el('li', { className: 'none', textContent: '演奏中に「予約」を押すと、ここに並んで続けて流れます。' }));
}
const norm = s => s.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s/g, '');
function drawSongs() {
  const f = norm($('find').value), hit = songs.filter(s => norm(s.title + s.artist).includes(f));
  $('songs').replaceChildren(...hit.map(s => el('li', {},
    el('div', { className: 't' }, el('b', { textContent: s.title }), el('small', { textContent: [s.artist, db.SLOTS.filter(k => s.files[k]).map(k => NAMES[k]).join('・')].filter(Boolean).join(' ／ ') }), el('small', { className: 'where', textContent: where(s) })),
    ...(s.scores?.length ? [el('button', { type: 'button', className: 'top', textContent: `最高 ${(best(s.scores) || best(s.scores, true)).score}点`, ariaLabel: s.title + 'の採点履歴', onclick: () => showScore(s, null, false) })] : []),
    el('button', { type: 'button', textContent: '編集', onclick: () => edit(s) }),
    el('button', { type: 'button', textContent: '予約', onclick: () => reserve(s) }),
    el('button', { type: 'button', className: 'main', textContent: '歌う', onclick: () => { start(s); $('player').scrollIntoView({ block: 'start' }); } }))));
  if (!hit.length) $('songs').append(el('li', { className: 'none', textContent: songs.length ? '見つかりませんでした。' : 'まだ曲がありません。「曲を登録」から、原曲・カラオケ音源・カラオケ動画を選んでください。' }));
}
function where(s) {
  const k = db.SLOTS.filter(x => s.files[x]), up = k.filter(x => s.cloud?.[x]).length;
  if (!cloud.user() && !up) return '';
  return up < k.length ? (up ? '一部だけサーバーに保存' : 'サーバーには未保存') : k.every(x => cloud.isLocal(s, x)) ? 'サーバーに保存済み' : 'サーバーに保存済み・歌うときに取得';
}
async function drawStore() {
  const used = songs.reduce((n, x) => n + Object.values(x.cloud || {}).reduce((a, c) => a + c.size, 0), 0);
  let s = cloud.user() ? `サーバー 約${Math.round(used / 1048576)}MB / 1000MB。50MBを超えるファイルはこの端末だけに保存されます。` : '曲のファイルはこの端末の中だけに保存されます。元のファイルは消さずに残してください。';
  try { const e = await navigator.storage.estimate(); s += ` 端末の使用量 約${Math.round(e.usage / 1048576)}MB`; } catch {}
  $('store').textContent = s;
}
async function reload() {
  songs = (await db.list()).filter(s => !s.deleted).sort((a, b) => a.title.localeCompare(b.title, 'ja'));
  if (current) current = songs.find(s => s.id === current.id) || current;
  queue = queue.filter(q => songs.some(s => s.id === q.id));
  drawSongs(); draw(); drawStore();
}

/* ---- 操作 ---- */
$('play').onclick = () => player.playing ? pause() : resume();
$('head').onclick = () => { mic.seek(0); player.seek(0); syncVideo(true); };
$('skip').onclick = finish;
$('mKara').onclick = () => { player.setMode('kara'); draw(); };
$('mOrig').onclick = () => { player.setMode('orig'); draw(); };
$('seek').oninput = e => { dragging = true; $('cur').value = time(+e.target.value); };
$('seek').onchange = e => { dragging = false; mic.seek(+e.target.value); player.seek(+e.target.value); syncVideo(true); };
$('vol').value = player.volume = +pref.get('vol', 0.9);
$('vol').oninput = e => { player.setVolume(+e.target.value); pref.set('vol', e.target.value); };
const LIMIT = { key: [-7, 7], tempo: [50, 150], offOrig: [-30, 30], offVideo: [-30, 30] };
function apply(k, v) {
  const [lo, hi] = LIMIT[k];
  v = Math.round(Math.max(lo, Math.min(hi, v)) * 100) / 100;
  if (v === current[k]) return;
  current[k] = v;
  if (k === 'key') player.setKey(v);
  if (k === 'tempo') player.setTempo(v / 100);
  if (k === 'offOrig') player.setOffOrig(v);
  syncVideo(true);
  db.patch(current.id, s => { s[k] = v; cloud.touch(s); }).then(later, () => {});
  draw();
}
document.querySelectorAll('[data-k]').forEach(b => { b.onclick = () => apply(b.dataset.k, current[b.dataset.k] + +b.dataset.d); });
$('reset').onclick = () => { apply('key', 0); apply('tempo', 100); };
$('find').oninput = drawSongs;

// 全画面:使えない端末では画面いっぱいに広げる
const stage = $('stage');
function theater(on) { stage.classList.toggle('theater', on); $('full').textContent = on ? '戻る' : '全画面'; idle(); }
$('full').onclick = async () => {
  const on = !stage.classList.contains('theater');
  theater(on);
  try { if (on) await (stage.requestFullscreen || stage.webkitRequestFullscreen).call(stage); else if (document.fullscreenElement || document.webkitFullscreenElement) await (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch {}
};
for (const n of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(n, () => { if (!document.fullscreenElement && !document.webkitFullscreenElement) theater(false); });
let idleT;
function idle() { stage.classList.remove('idle'); clearTimeout(idleT); if (stage.classList.contains('theater')) idleT = setTimeout(() => stage.classList.add('idle'), 3000); }
for (const n of ['pointerdown', 'pointermove']) stage.addEventListener(n, idle);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && stage.classList.contains('theater')) theater(false);
  if (e.key === ' ' && current && !busy && !$('dlg').open && !e.target.closest('button,input,summary')) { e.preventDefault(); $('play').click(); }
});

/* ---- 登録・編集 ---- */
let editing, changes;
const isVideo = f => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(f.name);
function edit(song) {
  editing = song; changes = {};
  $('dlgT').textContent = song ? '曲を編集' : '曲を登録';
  $('fTitle').value = song?.title || ''; $('fArtist').value = song?.artist || '';
  $('del').hidden = !song; $('del').textContent = '曲を削除'; $('err').textContent = '';
  drawSlots(); $('dlg').showModal();
}
const slotName = s => s in changes ? changes[s]?.name : editing?.files[s];
function drawSlots() {
  $('slots').replaceChildren(...db.SLOTS.map(s => {
    const input = el('input', { type: 'file', id: 'f-' + s, accept: s === 'video' ? 'video/*,.mp4,.mov,.m4v' : 'audio/*,video/mp4,.mp3,.m4a,.wav,.aac,.flac', onchange: () => { if (input.files[0]) put(s, input.files[0]); } });
    const d = el('div', { className: 'slot' }, el('label', { className: 'pick' }, NAMES[s], el('span', { textContent: slotName(s) || '選んでいません' }), input));
    if (slotName(s)) d.append(el('button', { type: 'button', textContent: '外す', onclick: () => { changes[s] = null; drawSlots(); } }));
    return d;
  }));
}
function put(s, f) {
  changes[s] = f;
  if (!$('fTitle').value) $('fTitle').value = f.name.replace(/\.[^.]+$/, '').replace(/[\s_\-(（\[【]*(カラオケ|からおけ|karaoke|off ?vocal|instrumental|inst|原曲|original)[)）\]】]*/gi, '').trim();
  drawSlots();
}
$('fMany').onchange = e => {
  const audio = [];
  for (const f of e.target.files) isVideo(f) ? put('video', f) : audio.push(f);
  const k = audio.find(f => /カラオケ|からおけ|karaoke|off.?vocal|inst|伴奏/i.test(f.name.normalize('NFC')));
  if (k) put('kara', k);
  const o = audio.find(f => f !== k);
  if (o) put('orig', o);
  e.target.value = '';
};
$('add').onclick = () => edit(null);
$('cancel').onclick = () => $('dlg').close();
$('form').onsubmit = async e => {
  e.preventDefault();
  const title = $('fTitle').value.trim();
  if (!title) { $('err').textContent = '曲名を入れてください。'; return; }
  const files = Object.fromEntries(db.SLOTS.map(s => [s, slotName(s)]).filter(x => x[1]));
  if (!Object.keys(files).length) { $('err').textContent = '音源か動画を1つ以上選んでください。'; return; }
  const change = s => {
    s.title = title; s.artist = $('fArtist').value.trim();
    for (const [slot, f] of Object.entries(changes)) cloud.setFile(s, slot, f);
    cloud.touch(s);
  };
  $('ok').disabled = true; $('ok').textContent = '保存中…';
  try {
    navigator.storage?.persist?.().catch(() => {});
    if (editing) await db.patch(editing.id, change, changes);
    else {
      const song = { key: 0, tempo: 100, offOrig: 0, offVideo: 0, files: {}, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6) };
      change(song); await db.save(song, changes);
    }
    $('dlg').close(); await reload(); later(); toast(`「${title}」を保存しました`);
  } catch (x) {
    $('err').textContent = x?.name === 'QuotaExceededError' ? '端末の空き容量が足りません。' : '保存できませんでした。プライベートブラウズを使っている場合は、通常のタブで開いてください。';
  }
  $('ok').disabled = false; $('ok').textContent = '保存';
};
$('del').onclick = async () => {
  if ($('del').textContent !== '本当に削除') { $('del').textContent = '本当に削除'; return; }
  const id = editing.id;
  try {
    if ((await db.get(id))?.synced) await db.patch(id, s => { s.deleted = true; cloud.touch(s); }, { orig: null, kara: null, video: null });
    else await db.remove(id);
  } catch { $('err').textContent = '削除できませんでした。'; return; }
  queue = queue.filter(q => q.id !== id);
  if (current?.id === id) finish();
  $('dlg').close(); await reload(); later(); toast('削除しました');
};

/* ---- サーバー ---- */
let note = '', laterT, recovery = false;
function say(m, bad) { $('aMsg').textContent = m; $('aMsg').classList.toggle('bad', !!bad); }
function drawAccount() {
  const u = cloud.user();
  $('server').textContent = u ? (note || 'サーバー') : 'サーバーに保存';
  $('aIn').hidden = !u || recovery; $('aOut').hidden = !!u && !recovery;
  $('aWho').textContent = u ? u.email + ' でログイン中' : '';
  $('aNote').textContent = recovery ? '新しいパスワードを決めてください。' : 'ログインすると、登録した曲がサーバーに保存され、ほかの端末でも使えます。見られるのは本人だけです。';
  $('aMailBox').hidden = recovery; $('aMail').disabled = recovery;
  $('aNew').hidden = $('aForgot').hidden = recovery;
  $('aLogin').textContent = recovery ? 'パスワードを変更' : 'ログイン';
  $('aPass').autocomplete = recovery ? 'new-password' : 'current-password';
}
async function syncNow() {
  if (!cloud.user()) return;
  note = '同期中…'; drawAccount(); say('同期中…');
  try {
    await cloud.sync(m => { note = '送信中…'; drawAccount(); say(m); }, reload);
    note = ''; say('同期しました（' + new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) + '）');
  } catch (e) { note = e.status === 0 ? '未接続' : '同期エラー'; say(e.message, true); }
  drawAccount(); drawSongs(); drawStore();
}
function later() { clearTimeout(laterT); laterT = setTimeout(syncNow, 2500); }
$('server').onclick = () => { drawAccount(); $('acc').showModal(); };
$('aClose').onclick = () => $('acc').close();
$('aSync').onclick = syncNow;
$('aExit').onclick = () => { cloud.logout(); note = ''; say('ログアウトしました。この端末の曲はそのまま残ります'); drawAccount(); drawSongs(); drawStore(); };
const guard = fn => async e => {
  e.preventDefault();
  const btns = [$('aLogin'), $('aNew'), $('aForgot')];
  if (btns[0].disabled) return;
  btns.forEach(b => { b.disabled = true; }); say('通信中…');
  try { await fn($('aMail').value.trim(), $('aPass').value); } catch (x) { say(x.message, true); }
  btns.forEach(b => { b.disabled = false; }); drawAccount();
};
const check = (mail, pass) => { if (!recovery && !/.+@.+/.test(mail)) throw new Error('メールアドレスを入れてください'); if (pass !== undefined && pass.length < 8) throw new Error('パスワードは8文字以上にしてください'); };
$('aForm').onsubmit = guard(async (m, p) => {
  check(m, p);
  if (recovery) { await cloud.setPassword(p); recovery = false; } else await cloud.login(m, p);
  $('aPass').value = ''; syncNow();
});
$('aNew').onclick = guard(async (m, p) => {
  check(m, p);
  if (await cloud.signup(m, p)) { $('aPass').value = ''; syncNow(); } else say('確認メールを送りました。メールのリンクを開いたあと、ここで「ログイン」を押してください。');
});
$('aForgot').onclick = guard(async m => { check(m); await cloud.recover(m); say('再設定のメールを送りました。メールのリンクを開いてください。'); });
addEventListener('online', syncNow);
document.addEventListener('visibilitychange', () => { if (!document.hidden) later(); });

video.hidden = true;
$('ver').textContent = 'うちカラ v' + VERSION;
draw(); drawAccount();
try { await db.open(); await reload(); } catch { drawSongs(); toast('この端末では保存領域を使えません。通常のタブで開いてください'); }
try {
  const t = await cloud.fromLink();
  if (t) { recovery = t === 'recovery'; say(recovery ? '' : 'メールアドレスを確認しました'); drawAccount(); $('acc').showModal(); }
} catch (e) { say(e.message, true); $('acc').showModal(); }
if (!recovery) syncNow();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
