// 歌声の高さの検出と採点。frames: [{t:曲の秒, m:音の高さ(キー変更分を引いたMIDI)かnull, r:音量}]
const clamp = v => Math.max(0, Math.min(1, v));
// 1オクターブ違いは同じ音とみなす(-6〜+6)
export const fold = d => d - 12 * Math.round(d / 12);

// 波形から声の高さを求める(NSDF法)。声でなければ m は null
export function pitch(x, rate, quiet = 0.0006) {
  const f = rate > 30000 ? 2 : 1, n = Math.floor(x.length / f), y = new Float32Array(n), sr = rate / f;
  let avg = 0, e = 0;
  for (let i = 0; i < n; i++) { y[i] = f === 2 ? (x[2 * i] + x[2 * i + 1]) / 2 : x[i]; avg += y[i] / n; }
  for (let i = 0; i < n; i++) { y[i] -= avg; e += y[i] ** 2; }
  const r = Math.sqrt(e / n);
  if (r < quiet) return { m: null, r };
  const lo = Math.floor(sr / 1100), hi = Math.min(Math.ceil(sr / 75), n >> 1), w = n - hi, q = new Float32Array(hi + 1);
  for (let t = lo - 1; t <= hi; t++) { let a = 0, b = 1e-12; for (let i = 0; i < w; i++) { a += y[i] * y[i + t]; b += y[i] ** 2 + y[i + t] ** 2; } q[t] = 2 * a / b; }
  const peaks = []; let max = 0;
  for (let t = lo; t < hi; t++) if (q[t] > 0.3 && q[t] >= q[t - 1] && q[t] > q[t + 1]) { peaks.push(t); max = Math.max(max, q[t]); }
  if (max < 0.75) return { m: null, r };
  const t = peaks.find(p => q[p] >= max * 0.92), a = q[t - 1], b = q[t], c = q[t + 1], d = a - 2 * b + c;
  return { m: 69 + 12 * Math.log2(sr / (t + (d ? (a - c) / 2 / d : 0)) / 440), r };
}

// マイクに伴奏がどれだけ入っているか(0〜1)
// ratio: 再生側とマイク側のサンプリング周波数の比
export function bleed(mic, out, ratio = 1) {
  if (Math.abs(ratio - 1) > 0.001) { const src = out; out = new Float32Array(Math.floor(src.length / ratio) - 1).map((_, i) => { const x = i * ratio, j = Math.floor(x); return src[j] + (src[j + 1] - src[j]) * (x - j); }); }
  const s = (a, n) => { const o = new Float32Array(n); const d = Math.floor(a.length / n); for (let i = 0; i < n; i++) { for (let j = 0; j < d; j++) o[i] += a[i * d + j]; } return o; };
  const a = s(mic, 512), b = s(out, Math.floor(out.length * 512 / mic.length)), eb = new Float64Array(b.length + 1);
  let ea = 1e-12, best = 0;
  for (const v of a) ea += v * v;
  for (let i = 0; i < b.length; i++) eb[i + 1] = eb[i] + b[i] ** 2;
  for (let d = 0; d + 512 <= b.length; d++) { const e = eb[d + 512] - eb[d]; if (e < 1e-4) continue; let v = 0; for (let i = 0; i < 512; i++) v += a[i] * b[d + i]; best = Math.max(best, Math.abs(v) / Math.sqrt(ea * e)); }
  return best;
}

const smooth = (a, n) => a.map((_, i) => { const s = a.slice(Math.max(0, i - n), i + n + 1); return s.reduce((x, y) => x + y, 0) / s.length; });
const dev = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
const at = (fr, t) => { let a = 0, b = fr.length; while (a < b) { const m = (a + b) >> 1; fr[m].t < t ? a = m + 1 : b = m; } return a; };

// 息継ぎや音の変わり目で区切った、ひと続きの声
function runs(fr) {
  const out = []; let r = [];
  for (const f of fr) {
    const p = r[r.length - 1];
    if (f.m === null || (p && (f.t - p.t > 0.15 || Math.abs(f.m - p.m) > 1))) { if (r.length) out.push(r); r = []; }
    if (f.m !== null) r.push(f);
  }
  if (r.length) out.push(r);
  return out;
}
// ビブラートは減点しないよう、速い揺れをならしてから揺れ幅を見る
function stability(list) {
  let sum = 0, w = 0;
  for (const r of list) {
    const d = r[r.length - 1].t - r[0].t; if (d < 0.4) continue;
    const v = smooth(r.map(f => f.m), 4).slice(4, -2); if (v.length < 6) continue;
    sum += d * clamp(1 - (dev(v) - 0.1) / 0.5); w += d;
  }
  return w ? sum / w : 0;
}
function dynamics(fr) {
  const v = smooth(fr.filter(f => f.m !== null).map(f => 20 * Math.log10(f.r + 1e-5)), 4).sort((a, b) => a - b);
  return v.length < 40 ? 0 : clamp((v[Math.floor(v.length * 0.92)] - v[Math.floor(v.length * 0.08)] - 2) / 10);
}

// notes: お手本(なければnull)。seen(t): その時刻を実際に歌う時間があったか
export function grade(frames, notes, seen = () => true) {
  const voiced = frames.filter(f => f.m !== null), pct = v => Math.round(100 * v);
  if (!notes) {
    const S = stability(runs(frames)), D = dynamics(frames), part = clamp(voiced.length / (frames.length * 0.25 || 1));
    return { simple: true, score: pct(Math.pow((0.6 * S + 0.4 * D) * part, 0.85)), S: pct(S * part), D: pct(D * part) };
  }
  const list = notes.filter(n => seen((n[0] + n[1]) / 2));
  const fit = (lag, full) => {
    let sum = 0, w = 0;
    for (const [s, e, m] of list) {
      const i = at(frames, s + lag + 0.03), j = at(frames, e + lag), n = Math.max(3, j - i); let v = 0;
      for (let k = i; k < j; k++) if (frames[k].m !== null) v += clamp((1.3 - Math.abs(fold(frames[k].m - m))) / 0.95);
      sum += (e - s) * Math.min(1, v / n / full); w += e - s;
    }
    return w ? sum / w : 0;
  };
  // マイクやイヤホンの遅れを補正する
  let lag = 0, top = fit(0, 1);
  for (let d = -0.1; d <= 0.351; d += 0.025) { const v = fit(d, 1); if (v > top + 0.002) { top = v; lag = d; } }
  const P = fit(lag, 0.9);
  let T = 0, tn = 0; const held = [];
  list.forEach(([s, e, m], i) => {
    const a = at(frames, s + lag - 0.25), b = at(frames, e + lag), ok = f => f.m !== null && Math.abs(fold(f.m - m)) < 1;
    held.push(frames.slice(at(frames, s + lag + 0.08), b).filter(ok));
    const p = list[i - 1];
    if (p && s - p[1] < 0.15 && Math.abs(fold(p[2] - m)) < 1) return; // 同じ音の続きは入りを判定できない
    tn++;
    for (let k = a; k < b; k++) if (ok(frames[k])) { T += clamp(1 - (Math.abs(frames[k].t - s - lag) - 0.06) / 0.26); break; }
  });
  T = tn ? T / tn : 0;
  const S = stability(held.filter(r => r.length)), D = dynamics(frames), len = list.reduce((a, n) => a + n[1] - n[0], 0);
  const heard = list.reduce((a, n) => a + frames.slice(at(frames, n[0] + lag), at(frames, n[1] + lag)).filter(f => f.m !== null).length, 0), all = list.reduce((a, n) => a + at(frames, n[1] + lag) - at(frames, n[0] + lag), 0);
  const part = len ? clamp(heard / (all * 0.6 || 1)) : 0;
  const raw = 0.6 * P + (0.15 * T + 0.15 * S + 0.1 * D) * part * (0.3 + 0.7 * P);
  return { simple: false, score: pct(Math.pow(raw, 0.85)), P: pct(P), T: pct(T * part), S: pct(S * part), D: pct(D * part), lag };
}

// 履歴をまとめる(端末間の同期でも使う)。新しい50件と、それぞれの最高点を残す
export function mergeScores(a = [], b = []) {
  const all = [...new Map([...a, ...b].map(x => [x.t, x])).values()].sort((x, y) => y.t - x.t), keep = new Set(all.slice(0, 50));
  for (const s of [true, false]) { const t = best(all, s); if (t) keep.add(t); }
  return all.filter(x => keep.has(x));
}
export const best = (list = [], simple = false) => list.filter(x => !!x.simple === simple).reduce((a, x) => !a || x.score > a.score ? x : a, null);

// 歌声を、お手本と同じ「半音単位の段に乗った横長のバー」にする。戻り値 [[開始, 終了, 高さ, 合っているか]]
// 細かい揺れやしゃくりは、ならして1本にまとめる
export function voiceBars(frames, notes) {
  const out = [], groups = [];
  let g = null, i = 0;
  for (const f of frames) {
    if (f.m === null) continue;
    if (notes) while (i < notes.length && notes[i][1] < f.t) i++;
    const n = notes && notes[i] && f.t >= notes[i][0] ? notes[i] : null, p = g?.f[g.f.length - 1];
    if (!g || g.n !== n || f.t - p.t > 0.15) groups.push(g = { n, f: [] });
    g.f.push(f);
  }
  const last = frames.length ? frames[frames.length - 1].t : 0;
  for (const { n, f } of groups) {
    const near = n || (notes || []).reduce((a, b) => !a || Math.abs(b[0] - f[0].t) < Math.abs(a[0] - f[0].t) ? b : a, null);
    const base = near ? near[2] : Math.round(f[0].m), d = f.map(x => near ? fold(x.m - base) : x.m - base);
    let k = null; const runs = [];
    d.forEach((_, j) => {
      const w = d.slice(Math.max(0, j - 4), j + 5).sort((a, b) => a - b), v = w[w.length >> 1];
      if (k === null || Math.abs(v - k) > 0.75) k = Math.round(v);
      const r = runs[runs.length - 1];
      if (r && r.k === k) r.e = f[j].t; else runs.push({ k, s: r ? r.e : f[j].t, e: f[j].t });
    });
    for (let j = 0; j < runs.length && runs.length > 1;) {
      if (runs[j].e - runs[j].s >= 0.15) { j++; continue; }
      const to = runs[j - 1] || runs[j + 1];
      to.s = Math.min(to.s, runs[j].s); to.e = Math.max(to.e, runs[j].e); runs.splice(j, 1);
      if (j && runs[j] && runs[j].k === runs[j - 1].k) { runs[j - 1].e = runs[j].e; runs.splice(j, 1); }
    }
    if (n) { // 歌い出しと終わりのわずかな差は、お手本の端にそろえる
      if (runs[0].s - n[0] < 0.18) runs[0].s = n[0];
      const r = runs[runs.length - 1];
      if (last > n[1] && n[1] - r.e < 0.18) r.e = n[1];
    }
    for (const r of runs) if (r.e - r.s >= (n ? 0.06 : 0.15)) out.push([r.s, r.e, base + r.k, !!n && r.k === 0]);
  }
  return out;
}

// 音程バーの1画面分の区切り。なるべく歌の切れ目で、5〜9秒ごとに分ける
export function pages(notes, end) {
  const cut = [0];
  while (end - cut[cut.length - 1] > 9) {
    const p = cut[cut.length - 1]; let to = p + 8, gap = -1;
    (notes || []).forEach((n, i) => {
      const e = i ? notes[i - 1][1] : 0, g = n[0] - Math.max(e, p), at = n[0] - Math.min(0.4, Math.max(0, n[0] - e) / 2);
      if (at >= p + 5 && at <= p + 9 && g > gap) { gap = g; to = at; }
    });
    cut.push(to);
  }
  return [...cut, end];
}
