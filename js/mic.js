// マイク入力、お手本の準備、音程バー。歌声は録音せず、その場で高さと音量だけを調べる
import { pitch, bleed, fold } from './score.js';
import { shrink } from './guide.js';
import * as db from './db.js';
const SPAN = 7, HEAD = 0.3; // 画面に出す秒数と、現在位置の割合

export class Mic {
  constructor(player, canvas) { Object.assign(this, { player, canvas, frames: [], guide: null, seen: new Set(), last: null }); }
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
  reset() { this.frames = []; this.seen = new Set(); this.guide = null; this.state = ''; this.checks = []; this.warned = false; this.last = null; }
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
  // 頭出しや巻き戻しでは、そこから先を歌い直せる
  seek(s) { this.frames = this.frames.filter(f => f.t < s); this.seen = new Set([...this.seen].filter(x => x < Math.floor(s * 4))); }
  heard(t) { return this.seen.has(Math.floor(t * 4)) || this.seen.has(Math.floor(t * 4) + 1); }
  // お手本を用意する。一度作ったら端末に残して使い回す
  async prepare(song, tracks) {
    if (!tracks.kara || !tracks.orig) { this.state = '原曲とカラオケの両方がないため、簡易採点になります'; return; }
    const sign = a => { let h = 0; for (let i = 0; i < a.length; i += 997) h = (h * 31 + a[i]) | 0; return a.length + '.' + h; };
    const key = ['v1', sign(tracks.kara.ch[0]), sign(tracks.orig.ch[0]), song.offOrig].join('/');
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
        w.postMessage({ o: o.x, k: k.x, rate: o.rate, around: song.offOrig }, [o.x.buffer, k.x.buffer]);
      });
      if (turn !== this.turn) return;
      if (g) db.putGuide(song.id, { key, g }).catch(() => {});
    }
    this.job = null;
    this.guide = g?.ok ? g.notes : null; this.mid = undefined;
    this.state = this.guide ? '' : 'お手本を取り出せない曲のため、簡易採点になります';
  }
  cancel() { this.turn = null; this.job?.terminate(); this.job = null; }
  draw() {
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight, d = Math.min(2, devicePixelRatio || 1);
    if (!w) return;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    const g = c.getContext('2d'), now = this.player.position, from = now - SPAN * HEAD, x = t => (t - from) / SPAN * w;
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
    g.font = '600 14px "Hiragino Sans",sans-serif'; g.textBaseline = 'middle';
    const fr = this.frames.slice(-Math.ceil(SPAN * HEAD * 42)).filter(f => f.t > from), near = (this.guide || []).filter(n => n[1] > from - 4 && n[0] < from + SPAN + 4);
    const pool = near.length ? near.map(n => n[2]) : fr.filter(f => f.m !== null).map(f => f.m);
    const want = pool.length ? (Math.min(...pool) + Math.max(...pool)) / 2 : 62, need = pool.length ? Math.max(14, Math.max(...pool) - Math.min(...pool) + 6) : 14;
    this.mid = this.mid === undefined || Math.abs(this.mid - want) > 12 ? want : this.mid + (want - this.mid) * 0.04; this.range = (this.range || need) + (need - (this.range || need)) * 0.04;
    const y = m => h / 2 - (m - this.mid) / this.range * (h - 16);
    g.fillStyle = '#ffffff26'; for (let i = 1; i < 4; i++) g.fillRect(0, h * i / 4, w, 1);
    const bar = Math.max(6, Math.min(12, h / 12));
    const noteAt = t => near.find(n => t >= n[0] - 0.05 && t <= n[1] + 0.05);
    for (const [s, e, m] of near) { g.fillStyle = e < now ? '#ffffff99' : '#fff'; g.beginPath(); (g.roundRect ? g.roundRect(x(s), y(m) - bar / 2, Math.max(3, x(e) - x(s) - 1), bar, bar / 2) : g.rect(x(s), y(m) - bar / 2, x(e) - x(s) - 1, bar)); g.fill(); }
    let prev = null;
    for (const f of fr) {
      if (f.m === null) { prev = null; continue; }
      const n = noteAt(f.t), ref = n || near.reduce((a, b) => !a || Math.abs(b[0] - f.t) < Math.abs(a[0] - f.t) ? b : a, null), m = ref ? ref[2] + fold(f.m - ref[2]) : f.m;
      const hit = n && Math.abs(m - n[2]) < 0.8, p = [x(f.t), y(m)];
      // 自分の声は青。合っている所は太くする
      g.strokeStyle = '#1e90ff'; g.lineWidth = hit ? bar * 0.75 : 4; g.lineCap = 'round';
      g.beginPath(); if (prev && Math.abs(prev[1] - p[1]) < h / 4 && p[0] - prev[0] < 30) g.moveTo(...prev); else g.moveTo(p[0] - 1, p[1]); g.lineTo(...p); g.stroke(); prev = p;
    }
    g.fillStyle = '#ffd21f'; g.fillRect(w * HEAD, 0, 2, h);
    if (this.state) { g.fillStyle = '#fff'; g.fillText(this.state, 14, 16, w - 130); }
  }
}
