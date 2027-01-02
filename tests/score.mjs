// お手本の取り出しと採点の単体テスト。実行: node tests/score.mjs
import assert from 'assert';
import { shrink, extract, notLead } from '../js/guide.js';
import { inNote, bonus } from '../js/technique.js';
import { voiceBars, pages, pitch, grade, mergeScores, best, fold, bleed } from '../js/score.js';
let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 * 2 - 1;
const SR = 48000, hz = m => 440 * 2 ** ((m - 69) / 12);
// 伴奏(和音・低音・打楽器)と、ビブラート付きの倍音を持つ歌声を合成
const scale = [60, 62, 64, 65, 67, 69, 67, 64, 62, 67, 72, 71, 69, 65, 64, 60], notes = [];
for (let t = 4, i = 0; t < 36; i++) { const d = [0.5, 0.5, 1, 0.75][i % 4]; notes.push([t, t + d - 0.06, scale[i % 16]]); t += d; if (i % 8 === 7) t += 1.5; }
const len = 40 * SR, back = new Float32Array(len), voice = new Float32Array(len);
for (let i = 0; i < len; i++) { const t = i / SR, c = [[48, 64, 67, 72], [53, 65, 69, 72], [55, 62, 67, 71], [48, 64, 67, 72]][Math.floor(t / 2) % 4], b = t % 0.5; let v = 0; for (const m of c) v += Math.sin(2 * Math.PI * hz(m) * t) + 0.4 * Math.sin(4 * Math.PI * hz(m) * t); back[i] = 0.05 * v * Math.exp(-(t % 1)) + 0.15 * rnd() * Math.exp(-b * 30); }
for (const [s, e, m] of notes) { let ph = 0; for (let i = Math.round(s * SR); i < e * SR; i++) { const t = i / SR - s, a = Math.min(1, t / 0.03, (e - s - t) / 0.03); ph += 2 * Math.PI * hz(m + 0.25 * Math.sin(2 * Math.PI * 5.5 * t)) / SR; let v = 0; for (let h = 1; h < 9; h++) v += Math.sin(ph * h) / h; voice[i] = 0.12 * a * v; } }
const track = (f) => { const a = new Int16Array(len).map((_, i) => Math.max(-1, Math.min(1, f(i))) * 32767); return { ch: [a, a], len, rate: SR }; };
const check = (name, g, min) => {
  let hit = 0, tot = 0, extra = 0;
  for (let t = 0; t < 40; t += 0.02) { const a = notes.find(n => t >= n[0] && t < n[1]), b = g.notes.find(n => t >= n[0] && t < n[1]); if (a) { tot++; if (b && Math.abs(fold(b[2] - a[2])) < 0.6) hit++; } else if (b) extra++; }
  console.log(name, `一致 ${(hit / tot * 100).toFixed(0)}% 余分 ${(extra / tot * 100).toFixed(0)}% 位置合わせ ${g.shift.toFixed(3)}秒 相関 ${g.score.toFixed(2)}`);
  assert(g.ok && hit / tot > min && extra / tot < 0.15, name);
};
const K = shrink(track(i => back[i])); let t0 = performance.now(), g;
{ const O = shrink(track(i => 0.8 * back[i] + voice[i])); g = extract(O.x, K.x, O.rate); check('同じ頭出し', g, 0.85); console.log('処理', Math.round(performance.now() - t0), 'ms / 40秒の曲'); }
{ const d = Math.round(1.234 * SR), O = shrink(track(i => i < d ? 0 : 0.8 * back[i - d] + voice[i - d] + 0.003 * rnd())); const h = extract(O.x, K.x, O.rate); check('1.234秒ずれ+雑音', h, 0.85); assert(Math.abs(h.shift - 1.234) < 0.005); }
{ const O = shrink(track(i => 0.8 * back[i] + 0.35 * voice[i])); check('歌声が小さい', extract(O.x, K.x, O.rate), 0.7); }
{ const O = shrink(track(i => 0.8 * back[i])); assert(!extract(O.x, K.x, O.rate).ok, '歌のない原曲'); }
{ const O = shrink(track(i => 0.2 * Math.sin(2 * Math.PI * hz(57 + Math.floor(i / SR * 1.7) % 7) * i / SR) + 0.1 * rnd())); const h = extract(O.x, K.x, O.rate); console.log('別の曲 相関', h.score.toFixed(2)); assert(!h.ok, '別の曲'); }

// 主役ではない声を省く:左右に広がるコーラス、小さいBGMの声、ぽつんと入る掛け声
{ const L = new Float32Array(len), R = new Float32Array(len), tone = (out, s, e, m, a, det, ph0) => { let ph = ph0; for (let i = Math.round(s * SR); i < e * SR; i++) { ph += 2 * Math.PI * hz(m + det) / SR; let v = 0; for (let h = 1; h < 8; h++) v += Math.sin(ph * h + h * ph0) / h; out[i] += a * v * Math.min(1, (i / SR - s) / 0.03, (e - i / SR) / 0.03); } };
  const lead = notes.filter(n => n[0] < 20), extras = [];
  for (const [s, m] of [[21, 72], [22, 74], [23, 76]]) { tone(L, s, s + 0.9, m, 0.08, 0.06, 0.3); tone(R, s, s + 0.9, m, 0.08, -0.06, 2.1); extras.push([s, s + 0.9]); } // 広がるコーラス
  for (const [s, m] of [[25, 64], [26, 65], [27, 67]]) { tone(L, s, s + 0.9, m, 0.018, 0, 0); tone(R, s, s + 0.9, m, 0.018, 0, 0); extras.push([s, s + 0.9]); } // 小さいBGMの声
  tone(L, 34, 34.4, 70, 0.1, 0, 0); tone(R, 34, 34.4, 70, 0.1, 0, 0); extras.push([34, 34.4]); // 掛け声
  const inLead = i => i / SR < 20.5, both = (x, pan) => { const a = new Int16Array(len).map((_, i) => Math.max(-1, Math.min(1, 0.8 * back[i] + (inLead(i) ? voice[i] : 0) + x[i])) * 32767); return a; };
  const O = shrink({ ch: [both(L), both(R)], len, rate: SR }), t1 = performance.now(), h = extract(O.x, K.x, O.rate, 0, O.side, K.side);
  const has = (list, n) => list.some(x => Math.min(x[1], n[1]) - Math.max(x[0], n[0]) > 0.5 * (n[1] - n[0]));
  const kept = lead.filter(n => has(h.notes, n)).length, left = extras.filter(n => has(h.notes, n)).length, cut = extras.filter(n => has(h.extra, n)).length;
  console.log(`主役の歌 ${kept}/${lead.length} 残る、BGMの声 ${left}/${extras.length} 残る(${cut}個は省いた一覧に入る) 処理 ${Math.round(performance.now() - t1)}ms`); assert(h.ok && kept >= lead.length * 0.95 && left === 0 && cut >= 4);
  // 静かなAメロ(-10dB)、音の終わりだけ小さい所、左右に広い録音の曲は残す
  const ns = Array.from({ length: 30 }, (_, i) => [i, i + 0.9, 60]), run = f => [...notLead(ns, ns.map((_, i) => f(i)))];
  assert.deepEqual(run(i => ({ level: i < 10 ? 0.1 : 1, center: 0.9 })), []); assert.deepEqual(run(i => ({ level: i % 5 === 4 ? 0.03 : 1, center: 0.9 })), []); assert.deepEqual(run(() => ({ level: 1, center: 0.55 })), []); assert.deepEqual(run(i => ({ level: 1, center: i === 7 ? 0.5 : 0.9 })), [7]); assert.deepEqual([...notLead([], [])], []); }

// 声の高さの検出
for (const m of [43, 50, 57, 64, 72, 79]) for (const sr of [44100, 48000, 24000]) { const x = new Float32Array(2048).map((_, i) => { let v = 0; for (let h = 1; h < 7; h++) v += Math.sin(2 * Math.PI * hz(m) * h * i / sr) / h; return 0.05 * v + 0.002 * rnd(); }); const p = pitch(x, sr); assert(Math.abs(p.m - m) < 0.15, `${m} ${sr} ${p.m}`); }
{ const x = new Float32Array(2048).map((_, i) => 0.002 * Math.sin(2 * Math.PI * 220 * i / 48000) + 0.0003 * rnd()); assert(Math.abs(pitch(x, 48000).m - 57) < 0.15, '小さな声'); }
assert.equal(pitch(new Float32Array(2048).map(() => 0.1 * rnd()), 48000).m, null); assert.equal(pitch(new Float32Array(2048), 48000).m, null);
// 伴奏の回り込み
{ const out = back.slice(SR * 5, SR * 5 + 8192), mic = new Float32Array(2048).map((_, i) => 0.3 * out[3000 + i] + 0.002 * rnd()), sing = voice.slice(SR * 6, SR * 6 + 2048); assert(bleed(mic, out) > 0.8); { const o2 = new Float32Array(7526).map((_, i) => out[Math.round(i * 48 / 44.1)]); assert(bleed(mic, o2, 44.1 / 48) > 0.7, '周波数が違う場合'); } console.log('回り込み', bleed(mic, out).toFixed(2), '歌だけ', bleed(sing, out).toFixed(2)); }

// 採点:上手な歌ほど高く、無音は0、オクターブ違いとマイクの遅れは減点なし
const sing = (f, on = () => true) => { const a = []; for (let t = 0; t < 40; t += 0.025) { const n = notes.find(x => t >= x[0] && t < x[1]), v = n && on(t) && f(n[2], t, n); a.push({ t, m: v || v === 0 ? v : null, r: v ? 0.03 * (1 + 0.8 * Math.sin(t / 3)) : 0.0005 }); } return a; };
const run = (name, fr, n = g.notes) => { const r = grade(fr, n); console.log(name.padEnd(12, '　'), JSON.stringify(r)); return r; };
const vib = t => 0.3 * Math.sin(2 * Math.PI * 5.5 * t);
const A = run('上手', sing((m, t) => m + vib(t))), B = run('1オクターブ下', sing((m, t) => m - 12 + vib(t))), C = run('0.2秒遅れる機器', sing((m, t) => m + vib(t)).map(f => ({ ...f, t: f.t + 0.2 })));
const late = run('入りがばらばら', sing((m, t, n) => t > n[0] + 0.3 * ((n[0] * 7) % 1) ? m : null)), off = run('やや外れ', sing((m, t) => m + 0.9 * Math.sin(t))), bad = run('でたらめ', sing((m, t) => 55 + 6 * Math.sin(t * 2.3))), mono = run('ずっと同じ音', sing(() => 60)), half = run('半分だけ歌う', sing(m => m, t => t < 20)), none = run('無音', sing(() => null)), simple = run('お手本なし', sing((m, t) => m + vib(t)), null);
assert(A.score >= 90); assert(Math.abs(A.score - B.score) < 3); assert(Math.abs(A.score - C.score) < 5); assert(late.T < A.T - 10); assert(off.score < A.score - 8); assert(bad.score < 45 && mono.score < 45); assert(half.score < 70 && half.score > 35); assert.equal(none.score, 0); assert(simple.simple && simple.score > 50); assert.equal(grade([], g.notes).score, 0); assert.equal(grade([], null).score, 0);
const h = mergeScores(Array.from({ length: 60 }, (_, i) => ({ t: i, score: i === 2 ? 99 : 50 })), [{ t: 5, score: 50 }, { t: 100, score: 60, simple: true }]);
assert.equal(h.length, 51); assert.equal(best(h).score, 99); assert.equal(h[0].t, 100);
// 歌声のバー:揺れは1本にまとまり、外れた音は半音ずれた段に出る
{ const N = [[1, 2, 60], [2, 3, 64], [3.5, 5, 62]], fr = f => { const a = []; for (let t = 0; t < 6; t += 0.025) a.push({ t, m: f(t), r: 0.02 }); return a; }, inN = t => N.find(n => t >= n[0] + 0.08 && t < n[1] - 0.05);
  const good = voiceBars(fr(t => inN(t) ? inN(t)[2] - 12 + 0.5 * Math.sin(2 * Math.PI * 5.5 * t) - 2 * Math.max(0, 1 - (t - inN(t)[0]) / 0.12) : null), N);
  assert.deepEqual(good, N.map(n => [...n, true]));
  const miss = voiceBars(fr(t => t >= 1 && t < 2 ? 59 : t >= 2 && t < 2.5 ? 64 : t >= 2.5 && t < 3 ? 66.1 : null), N);
  assert.deepEqual(miss.map(b => [b[2], b[3]]), [[59, false], [64, true], [66, false]]); assert(Math.abs(miss[1][1] - 2.5) < 0.1);
  assert.equal(voiceBars(fr(() => null), N).length, 0); assert.equal(voiceBars(fr(t => t < 2 ? 60.2 : 65), null).length, 2);
  const c = pages(notes, 40); assert(c[0] === 0 && c[c.length - 1] === 40); c.slice(1).forEach((v, i) => assert(v - c[i] <= 9.01 && v > c[i])); assert.equal(pages(null, 30).length, 5); }
// 技法の判定。読み取り誤差(±0.08半音)とコマ間隔のばらつきを入れて50回ずつ調べる
{ const N = [1, 2.2, 60], make = (f, from = 1, to = 2.2, step = 0.025) => { const a = []; for (let t = 0.5; t < 3; t += step + 0.004 * rnd()) { const m = t >= from && t < to ? f(t) : null; a.push({ t, m: m === null ? null : m + 0.08 * rnd(), r: 0.02 }); } return a; };
  const rate = (name, kind, f, from, to, prev, next, min = 0.94, step) => { let ok = 0, other = 0; for (let i = 0; i < 50; i++) { const r = inNote(make(f, from, to, step), N, prev, next).map(x => x.k); if (kind ? r.includes(kind) : !r.length) ok++; if (kind && r.some(k => k !== kind)) other++; } console.log(name.padEnd(14, '　'), `${ok}/50`, kind ? `余分 ${other}` : ''); assert(ok / 50 >= min && other <= 3, name); };
  const up = t => 60 - 2 * Math.max(0, 1 - (t - 1) / 0.18), vib = (w, h) => t => 60 + w * Math.sin(2 * Math.PI * h * t);
  rate('しゃくり', 'scoop', up); rate('しゃくり(1音域下)', 'scoop', t => up(t) - 12);
  rate('フォール', 'fall', t => 60 - 3 * Math.max(0, (t - 2.05) / 0.25), 1, 2.3);
  rate('こぶし', 'turn', t => 60 + (Math.abs(t - 1.6) < 0.08 ? 1.8 * Math.cos((t - 1.6) / 0.16 * Math.PI) : 0));
  rate('ビブラート5Hz', 'vibrato', vib(0.4, 5)); rate('ビブラート6.5Hz', 'vibrato', vib(0.6, 6.5)); rate('大きいビブラート', 'vibrato', vib(1, 5.5));
  rate('粗い:歌い直すしゃくり', 'scoop', t => t < 0.93 ? 58 : t < 1 ? null : up(t), 0.5, 2.2, [0.5, 0.95, 58], null, 0.8, 0.045); rate('粗い:ビブラート', 'vibrato', vib(0.5, 5.5), 1, 2.2, null, null, 0.8, 0.045); rate('粗い:続けて上がる', null, t => t < 1.12 ? 57 : 60, 0.8, 2.2, [0.5, 0.98, 57], null, 0.94, 0.045);
  rate('出だしを読み違えるしゃくり', 'scoop', t => t < 1.03 ? 59.1 : up(t)); rate('消え際を読み違えるフォール', 'fall', t => t > 2.27 ? 59.3 : 60 - 3 * Math.max(0, (t - 2.05) / 0.25), 1, 2.3);
  rate('まっすぐ', null, () => 60); rate('低い音から続けて上がる', null, t => t < 1.12 ? 57 : 60, 0.8, 2.2, [0.5, 0.98, 57]); rate('切って歌い直すしゃくり', 'scoop', t => t < 0.93 ? 58 : t < 1 ? null : up(t), 0.5, 2.2, [0.5, 0.95, 58]); rate('次の低い音へ続く', null, t => t < 2.1 ? 60 : 55, 1, 2.6, null, [2.22, 3, 55]);
  rate('ゆっくり揺れる', null, vib(0.35, 1.2)); rate('外れたまま', null, () => 58); rate('遅れて入る', null, () => 60, 1.25, 2.2); rate('早く切る', null, () => 60, 1, 1.7); }
// 加点:最大5点、数を増やしても上限まで、基本の点が低ければ付かない
{ const many = { vibrato: 99, scoop: 99, turn: 99, fall: 99 }; assert.equal(bonus(many, 90, 240), 5); assert.equal(bonus(many, 25, 240), 0); assert(bonus(many, 50, 240) === 3); assert.equal(bonus({}, 90, 240), 0); assert.equal(bonus({ vibrato: 99 }, 90, 240), 2); assert.equal(bonus({ vibrato: 4, scoop: 4 }, 80, 240), 2); }
console.log('採点テスト すべて合格');
