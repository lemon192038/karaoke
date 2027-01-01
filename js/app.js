import * as db from './db.js';
import { Player } from './engine.js';
const $ = id => document.getElementById(id);
const NAMES = { orig: '原曲', kara: 'カラオケ音源', video: 'カラオケ動画' };
const player = new Player(), video = $('video');
let songs = [], queue = [], current = null, loading = 0, busy = false;
const pref = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const time = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const signed = (n, d = 0) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(d);
let toastT;
function toast(m) { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, 4000); }

/* ---- 再生 ---- */
async function start(song) {
  const token = ++loading;
  const unlocked = player.unlock();
  player.unload(); clearVideo();
  current = song; busy = true;
  card(song.title, '読み込み中…'); draw();
  try {
    await unlocked;
    const got = {};
    for (const s of db.SLOTS) if (song.files[s]) got[s] = await db.file(song.id, s);
    const tracks = {};
    let failed = [];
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
    resume();
  } catch (e) {
    if (token !== loading) return;
    busy = false; current = null;
    card('再生できませんでした', e.message); draw();
  }
}
function clearVideo() {
  const u = video.getAttribute('src');
  video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true;
  if (u) URL.revokeObjectURL(u);
  $('card').hidden = false;
}
function card(a, b) { $('cardTitle').textContent = a; $('cardSub').textContent = b || ''; }
async function resume() {
  try { await player.unlock(); } catch {}
  player.play(); syncVideo(true); wake(true); draw();
}
function pause() { player.pause(); video.pause(); wake(false); draw(); }
function finish() {
  loading++; busy = false; player.unload(); clearVideo(); current = null; wake(false);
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
    el('div', { className: 't' }, el('b', { textContent: s.title }), el('small', { textContent: [s.artist, db.SLOTS.filter(k => s.files[k]).map(k => NAMES[k]).join('・')].filter(Boolean).join(' ／ ') })),
    el('button', { type: 'button', textContent: '編集', onclick: () => edit(s) }),
    el('button', { type: 'button', textContent: '予約', onclick: () => reserve(s) }),
    el('button', { type: 'button', className: 'main', textContent: '歌う', onclick: () => { start(s); $('player').scrollIntoView({ block: 'start' }); } }))));
  if (!hit.length) $('songs').append(el('li', { className: 'none', textContent: songs.length ? '見つかりませんでした。' : 'まだ曲がありません。「曲を登録」から、原曲・カラオケ音源・カラオケ動画を選んでください。' }));
}
async function drawStore() {
  let s = '曲のファイルはこの端末の中だけに保存されます。元のファイルは消さずに残してください。';
  try { const e = await navigator.storage.estimate(); s += ` 使用量 約${Math.round(e.usage / 1048576)}MB`; } catch {}
  $('store').textContent = s;
}
async function reload() {
  songs = (await db.list()).sort((a, b) => a.title.localeCompare(b.title, 'ja'));
  if (current) current = songs.find(s => s.id === current.id) || current;
  queue = queue.filter(q => songs.some(s => s.id === q.id));
  drawSongs(); draw(); drawStore();
}

/* ---- 操作 ---- */
$('play').onclick = () => player.playing ? pause() : resume();
$('head').onclick = () => { player.seek(0); syncVideo(true); };
$('skip').onclick = finish;
$('mKara').onclick = () => { player.setMode('kara'); draw(); };
$('mOrig').onclick = () => { player.setMode('orig'); draw(); };
$('seek').oninput = e => { dragging = true; $('cur').value = time(+e.target.value); };
$('seek').onchange = e => { dragging = false; player.seek(+e.target.value); syncVideo(true); };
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
  db.save(current).catch(() => {});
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
  const song = { key: 0, tempo: 100, offOrig: 0, offVideo: 0, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...editing, title, artist: $('fArtist').value.trim(), files };
  $('ok').disabled = true; $('ok').textContent = '保存中…';
  try {
    navigator.storage?.persist?.().catch(() => {});
    await db.save(song, changes);
    $('dlg').close(); await reload(); toast(`「${title}」を保存しました`);
  } catch (x) {
    $('err').textContent = x?.name === 'QuotaExceededError' ? '端末の空き容量が足りません。' : '保存できませんでした。プライベートブラウズを使っている場合は、通常のタブで開いてください。';
  }
  $('ok').disabled = false; $('ok').textContent = '保存';
};
$('del').onclick = async () => {
  if ($('del').textContent !== '本当に削除') { $('del').textContent = '本当に削除'; return; }
  const id = editing.id;
  try { await db.remove(id); } catch { $('err').textContent = '削除できませんでした。'; return; }
  queue = queue.filter(q => q.id !== id);
  if (current?.id === id) finish();
  $('dlg').close(); await reload(); toast('削除しました');
};

video.hidden = true;
draw();
try { await db.open(); await reload(); } catch { drawSongs(); toast('この端末では保存領域を使えません。通常のタブで開いてください'); }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
