// 音声エンジン:原曲とカラオケを同じ時間軸で鳴らし、キーとテンポを独立に変える。
// 2つの音源に同じ伸縮位置(WSOLA)を使うので、途中で切り替えてもずれない。
const N = 2048, H = N / 2, SEEK = 480, CHUNK = 8192;
const FADE = new Float32Array(H).map((_, i) => 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / H));

// AudioBufferをInt16で保持する(長い曲でもiPadのメモリを圧迫しないため)
export function pack(buf) {
  const ch = [];
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
    const f = buf.getChannelData(c), a = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) a[i] = Math.max(-1, Math.min(1, f[i])) * 32767;
    ch.push(a);
  }
  if (ch.length === 1) ch.push(ch[0]);
  return { ch, len: buf.length, rate: buf.sampleRate };
}

// tracks: [{ch:[L,R], shift}] shiftは読み出し位置の補正(サンプル数)
export class Stretcher {
  constructor(tracks, start, tempo, pitch, ref = 0) {
    Object.assign(this, { tracks, tempo, pitch, ref });
    this.direct = tempo === 1 && pitch === 1;
    this.inPos = start;
    this.prev = Math.round(start) - H;
    this.cap = CHUNK * 4;
    this.y = tracks.map(() => [new Float32Array(this.cap), new Float32Array(this.cap)]);
    this.fill = 1;      // 先頭の1サンプルは補間用
    this.read = 1;
  }
  hop() {
    const { tracks, ref } = this, next = this.prev + H;
    let cur = Math.round(this.inPos);
    if (!this.direct) {
      const a = tracks[ref].ch[0], s = tracks[ref].shift;
      const score = (c, step) => {
        let xy = 0, xx = 1;
        for (let i = 0; i < H; i += step) {
          const p = a[next + s + i] | 0, q = a[c + s + i] | 0;
          xy += p * q; xx += q * q;
        }
        return xy / Math.sqrt(xx);
      };
      const base = cur;
      let best = score(base, 8);
      for (let d = -SEEK; d <= SEEK; d += 4) {
        const v = score(base + d, 8);
        if (v > best) { best = v; cur = base + d; }
      }
      const mid = cur;
      best = score(mid, 2);
      for (let d = -3; d <= 3; d++) {
        const v = score(mid + d, 2);
        if (v > best) { best = v; cur = mid + d; }
      }
    }
    tracks.forEach((t, k) => {
      for (let c = 0; c < 2; c++) {
        const a = t.ch[c], o = this.y[k][c];
        for (let i = 0; i < H; i++) {
          const w = FADE[i];
          o[this.fill + i] = ((a[next + t.shift + i] | 0) * (1 - w) + (a[cur + t.shift + i] | 0) * w) / 32768;
        }
      }
    });
    this.fill += H;
    this.prev = cur;
    this.inPos += H * this.tempo / this.pitch;
  }
  // 各トラックにつき[L,R]のCHUNKサンプルを返す
  next() {
    const p = this.pitch;
    while (this.read + CHUNK * p + 3 > this.fill) this.hop();
    const out = this.y.map(st => st.map(y => {
      const o = new Float32Array(CHUNK);
      for (let n = 0; n < CHUNK; n++) {
        const x = this.read + n * p, i = Math.floor(x), f = x - i;
        if (!f) { o[n] = y[i]; continue; }
        const a = y[i - 1], b = y[i], c = y[i + 1], d = y[i + 2];
        o[n] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
      }
      return o;
    }));
    this.read += CHUNK * p;
    const drop = Math.floor(this.read) - 1;
    for (const st of this.y) for (const y of st) y.copyWithin(0, drop, this.fill);
    this.fill -= drop;
    this.read -= drop;
    return out;
  }
}

export class Player {
  constructor() {
    this.key = 0; this.tempo = 1; this.mode = 'kara'; this.volume = 0.9; this.offOrig = 0;
    this.pos0 = 0; this.playing = false; this.tracks = null; this.duration = 0;
    this.onend = () => {};
  }
  // ユーザーのタップ中に呼ぶこと(iPadの自動再生制限)
  async unlock() {
    if (!this.ctx) {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -3; limiter.ratio.value = 12;
      this.master.connect(limiter).connect(this.ctx.destination);
      this.bus = {};
      for (const k of ['kara', 'orig']) {
        this.bus[k] = this.ctx.createGain();
        this.bus[k].connect(this.master);
      }
      this.ctx.onstatechange = () => this.onstate?.(this.ctx.state);
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }
  async decode(blob) {
    return pack(await this.ctx.decodeAudioData(await blob.arrayBuffer()));
  }
  load({ kara, orig }) {
    this.stop();
    this.tracks = { kara, orig };
    this.pos0 = 0;
    const main = kara || orig;
    this.duration = main.len / main.rate;
    this.setMode(kara ? 'kara' : 'orig', true);
  }
  unload() { this.stop(); this.tracks = null; this.duration = 0; this.pos0 = 0; }
  get position() {
    if (!this.playing) return this.pos0;
    const t = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    return Math.min(this.duration, this.pos0 + Math.max(0, t - this.t0) * this.tempo);
  }
  play() {
    if (this.playing || !this.tracks) return;
    if (this.pos0 >= this.duration - 0.05) this.pos0 = 0;
    this.playing = true;
    this.begin();
    this.timer = setInterval(() => this.tick(), 100);
  }
  begin() {
    const rate = this.ctx.sampleRate;
    this.names = ['kara', 'orig'].filter(k => this.tracks[k]);
    const list = this.names.map(k => ({
      ch: this.tracks[k].ch, shift: k === 'orig' && this.tracks.kara ? Math.round(this.offOrig * rate) : 0,
    }));
    this.gen = new Stretcher(list, this.pos0 * rate, this.tempo, 2 ** (this.key / 12), Math.max(0, this.names.indexOf(this.mode)));
    this.run = this.names.map(k => {
      const g = this.ctx.createGain();
      g.connect(this.bus[k]);
      return g;
    });
    this.nodes = new Set();
    this.t0 = null;
    const first = this.gen.next();
    this.t0 = this.when = this.ctx.currentTime + 0.06;
    for (const g of this.run) {
      g.gain.setValueAtTime(0, this.t0);
      g.gain.linearRampToValueAtTime(1, this.t0 + 0.015);
    }
    this.emit(first);
    this.tick();
  }
  emit(chunk) {
    chunk.forEach((st, k) => {
      const b = this.ctx.createBuffer(2, CHUNK, this.ctx.sampleRate);
      st.forEach((d, c) => b.getChannelData(c).set(d));
      const s = this.ctx.createBufferSource(), nodes = this.nodes;
      s.buffer = b; s.connect(this.run[k]); s.start(this.when);
      nodes.add(s);
      s.onended = () => { nodes.delete(s); s.disconnect(); };
    });
    this.when += CHUNK / this.ctx.sampleRate;
  }
  tick() {
    if (!this.playing || this.ctx.state !== 'running') return;
    if (this.position >= this.duration) { this.stop(); this.pos0 = this.duration; this.onend(); return; }
    // 処理落ちで途切れたら、今の位置から組み直す
    if (this.when < this.ctx.currentTime) { this.restart(); return; }
    const ahead = document.hidden ? 3 : 1.2;
    while (this.when < this.ctx.currentTime + ahead) this.emit(this.gen.next());
  }
  halt() {
    const t = this.ctx.currentTime;
    for (const g of this.run) {
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(1, t);
      g.gain.linearRampToValueAtTime(0, t + 0.03);
      setTimeout(() => g.disconnect(), 300);
    }
    for (const s of this.nodes) try { s.stop(t + 0.04); } catch {}
  }
  restart(change = () => {}) {
    if (!this.playing) { change(); return; }
    this.pos0 = this.position;
    this.halt();
    change();
    this.begin();
  }
  pause() {
    if (!this.playing) return;
    this.pos0 = this.position;
    this.stop();
  }
  stop() {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.timer);
    this.halt();
  }
  seek(s) {
    const p = Math.max(0, Math.min(this.duration, s));
    if (this.playing) this.restart(() => { this.pos0 = p; }); else this.pos0 = p;
  }
  setKey(k) { this.restart(() => { this.key = k; }); }
  setTempo(t) { this.restart(() => { this.tempo = t; }); }
  setOffOrig(s) { this.restart(() => { this.offOrig = s; }); }
  setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
  setMode(m, now) {
    if (!this.tracks?.[m]) return;
    this.mode = m;
    for (const k of ['kara', 'orig']) {
      const g = this.bus[k].gain, v = k === m ? 1 : 0;
      if (now) { g.cancelScheduledValues(0); g.value = v; } else g.setTargetAtTime(v, this.ctx.currentTime, 0.025);
    }
  }
}
