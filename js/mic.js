// マイク入力、お手本の準備、音程バー。歌声は録音せず、その場で高さと音量だけを調べる
import { pitch, bleed, voiceBars, pages } from './score.js';
import { inNote, KINDS } from './technique.js';
import { Effects } from './effects.js';
import { shrink } from './guide.js';
import * as db from './db.js';

export class Mic {
  constructor(player, canvas) { Object.assign(this, { player, canvas, fx: new Effects(), icons: Object.fromEntries(KINDS.map(k => [k.id, new Path2D(k.path)])) }); this.reset(); }
  get on() { return !!this.stream; }
  async open() {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('このブラウザではマイクを使えません');
    // iPadでは再生専用のままだとマイクに音が入らない
    try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch {}
    this.plain = false;
    await this.connect({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    this.out = this.player.ctx.createAnalyser(); this.out.fftSize = 16384; this.player.master.connect(this.out);
    this.buf = new Float32Array(2048); this.obuf = new Float32Array(16384);
    this.timer = setInterval(() => this.sample(), 25);
  }
  async connect(audio) {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio }); } catch (e) {
      this.release();
      throw new Error(e.name === 'NotAllowedError' ? 'マイクが許可されていません。iPadの設定 → アプリ → Safari → マイクで許可してください' : e.name === 'NotFoundError' ? 'マイクが見つかりません' : 'マイクを使えませんでした');
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    this.name = track.label || 'マイク';
    track.onended = () => { this.release(); this.onlost?.(); };
    // 再生用とは別に、マイクを開いた後で作る(iPadでは使い回すと無音になることがある)
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume().catch(() => {});
    this.src = ctx.createMediaStreamSource(stream);
    this.an = ctx.createAnalyser(); this.an.fftSize = 2048;
    const mute = ctx.createGain(); mute.gain.value = 0; // 自分の声は流さない
    this.src.connect(this.an).connect(mute).connect(ctx.destination);
    this.level = 0; this.floor = 0.001; this.dead = 0; this.voiceAt = 0;
  }
  drop() {
    this.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    try { this.src?.disconnect(); } catch {}
    this.ctx?.close().catch(() => {});
    this.stream = this.src = this.ctx = null;
  }
  release() {
    clearInterval(this.timer); this.timer = 0; this.plain = false;
    this.drop();
    try { if (this.out) this.player.master.disconnect(this.out); } catch {}
    this.out = null;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  }
  // 完全な無音が続くときは、標準の設定でマイクを開き直す
  async retry() {
    this.plain = true; this.drop();
    try { await this.connect(true); await this.player.unlock(); } catch (e) { this.onfail?.(e); }
  }
  get status() {
    if (!this.ctx) return 'マイクを開き直しています…';
    if (this.ctx.state !== 'running') return 'マイクが止まっています。画面を1回タップしてください';
    if (this.dead > 60) return 'マイクから音が届いていません。ほかのアプリの通話や録音を終え、イヤホンを抜き差ししてください';
    return performance.now() - this.voiceAt < 400 ? '声を認識しています' : '声を出すとここが動きます';
  }
  reset() { this.frames = []; this.seen = new Set(); this.guide = this.all = null; this.fix = null; this.editing = null; this.state = ''; this.checks = []; this.warned = false; this.skills = []; this.doneTo = 0; this.litTo = 0; this.fx.clear(); this.page = null; this.onskill?.(null); }
  sample() {
    const p = this.player;
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.an.getFloatTimeDomainData(this.buf);
    const v = pitch(this.buf, this.ctx.sampleRate, Math.max(0.0006, this.floor * 2));
    this.dead = v.r < 1e-7 ? this.dead + 1 : 0;
    if (this.dead === 60 && !this.plain) { this.retry(); return; }
    // 周りの静かさに合わせて、声とみなす音量を決める
    this.floor = Math.min(0.001, v.r < this.floor ? v.r : this.floor * 1.002 + 1e-7);
    this.level = Math.max(v.r, this.level * 0.85);
    if (v.m !== null) this.voiceAt = performance.now();
    if (!p.playing || p.ctx.state !== 'running') return;
    const t = p.position - (1024 / this.ctx.sampleRate + 0.02) * p.tempo, prev = this.frames[this.frames.length - 1];
    if (t <= 0 || (prev && t <= prev.t)) return;
    this.frames.push({ t, m: v.m === null ? null : v.m - p.key, r: v.r });
    this.seen.add(Math.floor(t * 4));
    if (this.frames.length % 8 === 0) this.detect(t - 0.35);
    if (!this.warned && this.frames.length % 16 === 0) this.check(t, v.r);
  }
  // 歌のない所で、流している伴奏とマイクの音を比べる
  check(t, r) {
    const near = this.guide ? this.guide.some(n => n[0] < t + 0.5 && n[1] > t - 0.5) : t > 12;
    if (near || r < 0.002) return;
    this.out.getFloatTimeDomainData(this.obuf);
    this.checks.push(bleed(this.buf, this.obuf, this.player.ctx.sampleRate / this.ctx.sampleRate) > 0.5);
    if (this.checks.length >= 4) { if (this.checks.filter(Boolean).length >= this.checks.length * 0.6) { this.warned = true; this.onbleed?.(); } this.checks = this.checks.slice(-10); }
  }
  // 歌い終わった音から順に、技法を調べて数える
  detect(until) {
    const since = this.doneTo, near = this.frames.filter(f => f.t > since - 3);
    const list = this.guide || (this.state.startsWith('お手本を準備') ? [] : voiceBars(near, null));
    list.forEach((n, i) => {
      if (n[1] <= since || n[1] > until) return;
      for (const x of inNote(this.guide ? this.frames : near, n, list[i - 1], list[i + 1])) { const s = { ...x, m: n[2] }; this.skills.push(s); this.onskill?.(s); }
      this.doneTo = Math.max(this.doneTo, n[1]);
    });
  }
  count() { return Object.fromEntries(KINDS.map(k => [k.id, this.skills.filter(s => s.k === k.id).length])); }
  // 頭出しや巻き戻しでは、そこから先を歌い直せる
  seek(s) { this.frames = this.frames.filter(f => f.t < s); this.seen = new Set([...this.seen].filter(x => x < Math.floor(s * 4))); this.skills = this.skills.filter(x => x.t < s); this.doneTo = Math.min(this.doneTo, s); this.litTo = s; this.fx.clear(); this.page = null; this.onskill?.(null); }
  heard(t) { return this.seen.has(Math.floor(t * 4)) || this.seen.has(Math.floor(t * 4) + 1); }
  // お手本を用意する。一度作ったら端末に残して使い回す
  async prepare(song, tracks) {
    if (!tracks.kara || !tracks.orig) { this.state = '原曲とカラオケの両方がないため、簡易採点になります'; return; }
    const sign = a => { let h = 0; for (let i = 0; i < a.length; i += 997) h = (h * 31 + a[i]) | 0; return a.length + '.' + h; };
    const key = ['v2', sign(tracks.kara.ch[0]), sign(tracks.orig.ch[0]), song.offOrig].join('/');
    this.job?.terminate(); this.job = null;
    this.state = 'お手本を準備中…';
    const turn = this.turn = {}, saved = await db.file(song.id, 'guide').catch(() => null);
    if (turn !== this.turn) return;
    let g = saved?.key === key ? saved.g : null;
    if (!g) {
      const o = shrink(tracks.orig), k = shrink(tracks.kara);
      g = await new Promise(ok => {
        const w = this.job = new Worker(new URL('./guide-worker.js', import.meta.url), { type: 'module' });
        w.onmessage = e => { w.terminate(); ok(e.data); };
        w.onerror = () => { w.terminate(); ok(null); };
        w.postMessage({ o: o.x, k: k.x, os: o.side, ks: k.side, rate: o.rate, around: song.offOrig }, [o.x.buffer, k.x.buffer, o.side.buffer, k.side.buffer]);
      });
      if (turn !== this.turn) return;
      if (g) db.putGuide(song.id, { key, g }).catch(() => {});
    }
    this.job = null;
    // 省いた音も持っておき、手で戻せるようにする
    this.all = g?.ok ? [...g.notes.map(n => [...n, true]), ...(g.extra || []).map(n => [...n, false])].sort((a, b) => a[0] - b[0]) : null;
    this.apply(song.fix);
    this.state = this.guide ? '' : 'お手本を取り出せない曲のため、簡易採点になります';
  }
  // fix={on:[[開始,終了]], off:[...]}:手で戻した音と外した音
  uses(n) { const c = (n[0] + n[1]) / 2, has = l => (l || []).some(r => c >= r[0] && c <= r[1]); return has(this.fix?.on) || (n[3] && !has(this.fix?.off)); }
  apply(fix) {
    this.fix = fix || { on: [], off: [] };
    const g = (this.all || []).filter(n => this.uses(n)).map(n => n.slice(0, 3));
    this.guide = g.length ? g : null;
  }
  // 選んだ音を採点に使う・使わないに切り替えた、新しいfixを返す
  change(notes, use) {
    const mine = r => notes.some(n => { const c = (n[0] + n[1]) / 2; return c >= r[0] && c <= r[1]; });
    const f = { on: (this.fix.on || []).filter(r => !mine(r)), off: (this.fix.off || []).filter(r => !mine(r)) };
    for (const n of notes) if (use !== n[3]) f[use ? 'on' : 'off'].push([n[0], n[1]]);
    return f;
  }
  // 編集中の画面に出ている音と、押した位置の音
  shown() { const [a, b] = this.view; return (this.all || []).filter(n => (n[0] + n[1]) / 2 >= a && (n[0] + n[1]) / 2 < b); }
  hit(px, py) {
    let best = null, d = 28;
    for (const [n, l, r, y] of this.boxes || []) { const k = Math.hypot(Math.max(l - px, 0, px - r), py - y); if (k < d) { d = k; best = n; } }
    return best;
  }
  turnPage(step) { this.editing = Math.max(0, Math.min(this.cut.at.length - 2, this.editing + step)); }
  cancel() { this.turn = null; this.job?.terminate(); this.job = null; }
  // お手本は動かさず、縦線が左から右へ進む。端まで来たら次の画面に切り替える
  draw() {
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight, d = Math.min(2, devicePixelRatio || 1);
    if (!w) return;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    const end = this.player.duration, now = Math.min(this.player.position, end);
    if (this.cut?.notes !== this.all || this.cut.end !== end) this.cut = { notes: this.all, end, at: pages(this.all, end) };
    const at = this.cut.at; let i = 0;
    while (i < at.length - 2 && now >= at[i + 1]) i++;
    const editing = this.editing !== null; if (editing) i = this.editing;
    this.view = [at[i], at[i + 1]];
    const from = at[i], to = at[i + 1], PAD = 14, x = t => PAD + (t - from) / (to - from) * (w - PAD * 2);
    const notes = (this.guide || []).filter(n => n[1] > from && n[0] < to);
    const voice = voiceBars(this.frames.filter(f => f.t >= from - 0.3 && f.t < to), this.guide && (notes.length ? notes : null)).filter(b => b[1] > from);
    const every = editing ? (this.all || []).filter(n => n[1] > from && n[0] < to) : notes;
    const pool = every.length ? every.map(n => n[2]) : voice.map(b => b[2]), lo = pool.length ? Math.min(...pool) : 62, hi = pool.length ? Math.max(...pool) : 62;
    const mid = (lo + hi) / 2, row = (h - 20) / Math.max(13, hi - lo + 6), y = m => Math.max(8, Math.min(h - 8, h / 2 - (m - mid) * row)), bar = Math.max(7, Math.min(13, row * 1.1));
    const g = c.getContext('2d');
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
    g.fillStyle = '#ffffff1c'; for (let m = Math.ceil(mid) % 2; m * row < h / 2; m += 2) for (const v of [m, -m]) g.fillRect(0, h / 2 + v * row, w, 1);
    const draw = (s, e, m, fill, line) => {
      const l = x(Math.max(s, from)) + 1, len = Math.max(3, x(Math.min(e, to)) - l - 1);
      g.beginPath(); if (g.roundRect) g.roundRect(l, y(m) - bar / 2, len, bar, Math.min(bar, len) / 2); else g.rect(l, y(m) - bar / 2, len, bar);
      g.fillStyle = fill; g.fill();
      if (line) { g.strokeStyle = line; g.lineWidth = 1.5; g.stroke(); }
    };
    const playing = this.player.playing;
    if (playing && this.page && this.page.i !== i && this.page.rate > 0.75) this.fx.page(this.page.rate);
    if (editing) {
      // 白=採点に使う、灰色の枠=使わない
      this.boxes = every.map(n => [n, x(Math.max(n[0], from)), x(Math.min(n[1], to)), y(n[2])]);
      for (const n of every) this.uses(n) ? draw(n[0], n[1], n[2], '#fff') : draw(n[0], n[1], n[2], '#ffffff14', '#ffffff80');
      this.fx.clear(); this.page = null; if (now >= from && now <= to) { g.fillStyle = '#ffd21f'; g.fillRect(x(now) - 1, 4, 2, h - 8); }
      return;
    }
    for (const [s, e, m] of notes) draw(s, e, m, '#fff');
    // 自分の声は青。合っていればお手本を塗りつぶし、外れた音は半音ごとにずれた段に出る
    for (const [s, e, m, hit] of voice) draw(s, e, m, '#1e90ff', hit ? '#fff' : '');
    const hitIn = (s, e) => voice.reduce((a, b) => a + (b[3] ? Math.max(0, Math.min(e, b[1]) - Math.max(s, b[0])) : 0), 0);
    const sung = notes.filter(n => n[1] < now);
    this.page = { i, rate: sung.length ? sung.reduce((a, n) => a + hitIn(n[0], n[1]), 0) / sung.reduce((a, n) => a + n[1] - n[0], 0) : 0 };
    if (playing) {
      const tip = voice[voice.length - 1];
      if (tip && now - tip[1] < 0.25 && (tip[3] || !this.guide)) this.fx.trail(x(tip[1]), y(tip[2]));
      for (const n of notes) if (n[1] > this.litTo && now > n[1] + 0.12) { if (now < n[1] + 0.8 && hitIn(n[0], n[1]) > 0.7 * (n[1] - n[0])) this.fx.note(x(Math.max(n[0], from)), x(Math.min(n[1], to)), y(n[2])); this.litTo = n[1]; }
    }
    const used = [];
    for (const k of this.skills) if (k.t >= from && k.t < to) {
      const kind = KINDS.find(z => z.id === k.k), ix = Math.min(w - 20, Math.max(2, x(k.t) - 7)), up = used.filter(u => Math.abs(u - ix) < 16).length; used.push(ix);
      if (!k.lit) { k.lit = true; if (now - k.t < 3) this.fx.skill(ix + 7, y(k.m) - bar - 8, kind.color); }
      g.save(); g.translate(ix, Math.max(1, y(k.m) - bar / 2 - 17 - up * 15)); g.lineCap = g.lineJoin = 'round';
      g.strokeStyle = '#16040a'; g.lineWidth = 5; g.stroke(this.icons[k.k]); g.strokeStyle = kind.color; g.lineWidth = 2.5; g.stroke(this.icons[k.k]); g.restore();
    }
    this.fx.draw(g, w, h);
    g.fillStyle = '#ffd21f'; g.fillRect(x(now) - 1.5, 4, 3, h - 8);
    if (this.state) { g.font = '600 14px "Hiragino Sans",sans-serif'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText(this.state, 14, 16, w - 28); }
  }
}
