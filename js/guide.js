// お手本メロディ:原曲とカラオケの差(=歌声)を取り出し、音の高さの並びにする
const HOP_HZ = 50, W = 1024, M = 2048, LOW = 40, STEP = 0.25, STATES = 176, HARM = 8;

// 採点用に約12kHzへ落とす。x=左右の平均(主役の歌は中央にある)、side=左右の差(広がったコーラスが出る)
export function shrink(track) {
  const [l, r] = track.ch, f = Math.max(1, Math.round(track.rate / 12000)), T = f * 4, win = new Float32Array(T);
  let sum = 0;
  for (let i = 0; i < T; i++) sum += win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / T);
  const out = new Float32Array(Math.floor(track.len / f)), side = new Float32Array(out.length);
  for (let n = 0; n < out.length; n++) {
    let v = 0, u = 0; const b = n * f - (T >> 1);
    for (let i = 0; i < T; i++) { const p = l[b + i] | 0, q = r[b + i] | 0; v += win[i] * (p + q); u += win[i] * (p - q); }
    out[n] = v / sum / 65536; side[n] = u / sum / 65536;
  }
  return { x: out, side, rate: track.rate / f };
}

const tables = new Map();
function table(M) {
  if (!tables.has(M)) tables.set(M, [new Float64Array(M / 2).map((_, i) => Math.cos(2 * Math.PI * i / M)), new Float64Array(M / 2).map((_, i) => -Math.sin(2 * Math.PI * i / M))]);
  return tables.get(M);
}
function fft(re, im) {
  const M = re.length, [cos, sin] = table(M);
  for (let i = 1, j = 0; i < M; i++) {
    let b = M >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let n = 2; n <= M; n <<= 1) for (let s = M / n, h = n >> 1, i = 0; i < M; i += n) for (let k = 0; k < h; k++) {
    const c = cos[k * s], d = sin[k * s], a = i + k, b = a + h, x = re[b] * c - im[b] * d, y = re[b] * d + im[b] * c;
    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
}

// 原曲がカラオケより何サンプル遅れて始まるか(前後8秒)。score=一致の強さ(0〜1)
// 曲は同じリズムを繰り返すので、曲中6か所の波形そのものを比べ、同程度なら元の位置に近い方を選ぶ
export function align(o, k, rate, around = 0) {
  const S = 1 << 18, L = Math.min(1 << 16, k.length >> 2), base = Math.round(around * rate), half = (S - L) >> 1, sum = new Float64Array(2 * half), AT = [0.05, 0.2, 0.35, 0.5, 0.65, 0.75];
  for (const at of AT) {
    const s0 = Math.floor(k.length * at), o0 = s0 + base - half;
    const re = new Float64Array(S), im = new Float64Array(S), e = new Float64Array(S + 1);
    let kk = 1e-9;
    for (let i = 0; i < S; i++) { re[i] = o[o0 + i] || 0; e[i + 1] = e[i] + re[i] ** 2; }
    for (let i = 0; i < L; i++) { im[i] = k[s0 + i]; kk += im[i] ** 2; }
    fft(re, im);
    // 2つの実信号を1回のFFTで変換し、相互相関 O×conj(K) を作る
    const x = new Float64Array(S), y = new Float64Array(S);
    for (let i = 0; i < S; i++) {
      const j = (S - i) % S, or = (re[i] + re[j]) / 2, oi = (im[i] - im[j]) / 2, kr = (im[i] + im[j]) / 2, ki = (re[j] - re[i]) / 2;
      x[i] = or * kr + oi * ki; y[i] = -(oi * kr - or * ki);
    }
    fft(x, y);
    const floor = (e[S] / S) * L * 0.05 + 1e-9;
    for (let d = 0; d < sum.length; d++) sum[d] += x[d] / S / Math.sqrt(kk * Math.max(floor, e[d + L] - e[d])) / AT.length;
  }
  const near = d => Math.abs(sum[d]) * (1 - 0.05 * Math.abs(d - half) / rate);
  let m = half; for (let d = 0; d < sum.length; d++) if (near(d) > near(m) * 1.001) m = d;
  return { shift: base + m - half, score: Math.abs(sum[m]) };
}

// 主役の歌ではない声を分ける。info[i]={level:声の大きさ, center:中央にある割合}。戻り値は省く音の番号
// コーラスは左右に広がり、BGMの声は主役より小さい。掛け声はぽつんと短く入る
export function notLead(notes, info) {
  const out = new Set(), len = i => notes[i][1] - notes[i][0], rank = (key, q, list) => { const a = list.map(i => [info[i][key], len(i)]).sort((x, y) => x[0] - y[0]), all = a.reduce((s, x) => s + x[1], 0); let s = 0; for (const [v, w] of a) if ((s += w) >= all * q) return v; return 0; };
  if (!notes.length) return out;
  const ids = notes.map((_, i) => i), mid = rank('center', 0.5, ids), top = rank('level', 0.75, ids);
  const wide = (c, by) => c < mid - by;
  for (const i of ids) if (info[i].center < 0.68 && wide(info[i].center, 0.15)) out.add(i);
  // 息継ぎまでのひとまとまりごとに、大きさと長さを見る
  const groups = [];
  for (const i of ids) { if (out.has(i)) continue; const g = groups[groups.length - 1]; if (g && notes[i][0] - notes[g[g.length - 1]][1] < 0.6) g.push(i); else groups.push([i]); }
  const drop = g => g.forEach(i => out.add(i));
  for (const g of groups) { const l = rank('level', 0.5, g); if (l < top * 0.04 || (l < top * 0.12 && wide(rank('center', 0.5, g), 0.07))) drop(g); }
  const rest = groups.filter(g => !out.has(g[0]));
  rest.forEach((g, j) => {
    const a = rest[j - 1], b = rest[j + 1], before = a ? notes[g[0]][0] - notes[a[a.length - 1]][1] : Infinity, after = b ? notes[b[0]][0] - notes[g[g.length - 1]][1] : Infinity;
    if (g.reduce((s, i) => s + len(i), 0) < 0.9 && before > 4 && after > 4) drop(g);
  });
  return out;
}

// 戻り値 {ok, notes:[[開始秒, 終了秒, 音の高さ(MIDI)]], extra:主役の歌ではないとみて省いた音}
export function extract(o, k, rate, around = 0, os = null, ks = null) {
  const { shift, score } = align(o, k, rate, around), hop = Math.round(rate / HOP_HZ), F = Math.floor(k.length / hop), fps = rate / hop;
  const hann = new Float32Array(W).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / W));
  const re = new Float64Array(M), im = new Float64Array(M), B = Math.min(M / 2 - 1, Math.floor(5000 * M / rate)), O = new Float32Array(B), K = new Float32Array(B);
  const spec = (f, o_ = o, k_ = k) => {
    re.fill(0); im.fill(0);
    const s = f * hop - W / 2;
    for (let i = 0; i < W; i++) { re[i] = (o_[s + i + shift] || 0) * hann[i]; im[i] = (k_[s + i] || 0) * hann[i]; }
    fft(re, im);
    for (let i = 1; i < B; i++) { const a = re[i], b = im[i], c = re[M - i], d = im[M - i]; O[i] = Math.hypot(a + c, b - d) / 2; K[i] = Math.hypot(b + d, c - a) / 2; }
  };
  // 帯域ごとの音量差を、歌っていない瞬間から推定する
  const band = i => Math.min(23, Math.floor(Math.log2(Math.max(1, i * rate / M / 60)) * 4)), ratios = Array.from({ length: 24 }, () => []);
  for (let f = 0; f < F; f += 7) {
    spec(f);
    const eo = new Float64Array(24), ek = new Float64Array(24);
    for (let i = 1; i < B; i++) { const b = band(i); eo[b] += O[i] ** 2; ek[b] += K[i] ** 2; }
    for (let b = 0; b < 24; b++) if (ek[b] > 1e-4) ratios[b].push(Math.sqrt(eo[b] / ek[b]));
  }
  const all = ratios.flat().sort((a, b) => a - b), mid = all[Math.floor(all.length * 0.2)] || 1;
  const gain = ratios.map(r => r.length > 20 ? r.sort((a, b) => a - b)[Math.floor(r.length * 0.2)] : mid), g = new Float32Array(B).map((_, i) => 1.2 * gain[band(i)]);

  const idx = [], wt = [];
  for (let s = 0; s < STATES; s++) for (let h = 1; h <= HARM; h++) { const b = Math.round(440 * 2 ** ((LOW + s * STEP - 69) / 12) * h * M / rate); idx.push(b < B - 1 ? b : 0); wt.push(0.8 ** (h - 1)); }
  const R = new Float32Array(B + 1), C = new Float32Array(B + 1), back = new Uint8Array(F * STATES), voiced = new Uint8Array(F), power = new Float32Array(F);
  let prev = new Float32Array(STATES), cur = new Float32Array(STATES);
  const sal = new Float32Array(STATES);
  for (let f = 0; f < F; f++) {
    spec(f);
    let eo = 1e-9, er = 0;
    for (let i = 1; i < B; i++) { const r = Math.max(0, O[i] - g[i] * K[i]); R[i] = r; eo += O[i] ** 2; er += r * r; }
    for (let i = 1; i < B - 1; i++) C[i] = Math.sqrt(Math.max(R[i - 1], R[i], R[i + 1]) * 0.3 + R[i] * 0.7);
    let max = 1e-9, mean = 0;
    for (let s = 0; s < STATES; s++) { let v = 0; for (let h = 0; h < HARM; h++) v += wt[s * HARM + h] * C[idx[s * HARM + h]]; sal[s] = v; mean += v / STATES; if (v > max) max = v; }
    power[f] = er;
    voiced[f] = er / eo > 0.08 && max / (mean + 1e-9) > 1.7 && er > 1e-3 ? 1 : 0;
    let pb = 0; for (let s = 1; s < STATES; s++) if (prev[s] > prev[pb]) pb = s;
    const jump = prev[pb] - (voiced[f] && voiced[f - 1] ? 0.5 : 0.1);
    for (let s = 0; s < STATES; s++) {
      let b = jump, from = pb;
      for (let d = Math.max(0, s - 8), e = Math.min(STATES - 1, s + 8); d <= e; d++) { const v = prev[d] - 0.03 * Math.abs(d - s); if (v > b) { b = v; from = d; } }
      cur[s] = b - prev[pb] + (voiced[f] ? sal[s] / max : 0); back[f * STATES + s] = from;
    }
    [prev, cur] = [cur, prev];
  }
  const path = new Float32Array(F); let s = prev.indexOf(Math.max(...prev));
  for (let f = F - 1; f >= 0; f--) { path[f] = LOW + s * STEP; s = back[f * STATES + s]; }
  // 小さすぎる残りかす(消し残り)は歌とみなさない
  const loud = [...power].filter((_, i) => voiced[i]).sort((a, b) => a - b), floor = (loud[Math.floor(loud.length * 0.8)] || 0) * 0.02;
  const on = f => voiced[f] && power[f] > floor;
  const notes = []; let n = null, off = 0, gap = 0;
  const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
  const close = end => { if (n && end - n.f >= 5) notes.push([n.f / fps, end / fps, median(n.p)].map(v => Math.round(v * 100) / 100)); n = null; off = gap = 0; };
  for (let f = 0; f < F; f++) {
    if (!on(f)) { if (n && ++gap > 4) close(f - gap + 1); continue; }
    gap = 0;
    if (n && Math.abs(path[f] - median(n.p.slice(-25))) > 0.7) { if (++off >= 4) { const st = f - off + 1; close(st); n = { f: st, p: [path[f]] }; } continue; }
    off = 0;
    if (!n) n = { f, p: [] };
    n.p.push(path[f]);
  }
  close(F - gap);
  // 各音の高さの成分だけを見て、声の大きさと左右の広がりを測る
  const part = m => { let e = 0; for (let h = 1; h <= HARM && (h + 0.3) * f0(m) * M / rate < B - 2; h++) { const b = Math.round(h * f0(m) * M / rate); let x = 0; for (let j = Math.max(1, b - 2); j <= b + 2; j++) x = Math.max(x, O[j] - g[j] * K[j]); e += x * x; } return e; };
  const f0 = m => 440 * 2 ** ((m - 69) / 12);
  const info = notes.map(([a, b]) => {
    const lv = []; let mid = 1e-9, side = 0;
    for (let f = Math.ceil(a * fps); f < b * fps && f < F; f += 2) { spec(f); const e = part(path[f]); lv.push(e); mid += e; if (os) { spec(f, os, ks); side += part(path[f]); } }
    return { level: lv.length ? median(lv) : 0, center: mid / (mid + side) };
  });
  const drop = notLead(notes, info), extra = notes.filter((_, i) => drop.has(i)), lead = notes.filter((_, i) => !drop.has(i));
  const sung = lead.reduce((a, x) => a + x[1] - x[0], 0);
  return { ok: score > 0.15 && sung > Math.max(5, F / fps * 0.06), notes: lead, extra, score, shift: shift / rate };
}
