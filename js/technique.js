// 歌い方の技法(しゃくり・こぶし・フォール・ビブラート)を、声の高さの動きから見つける
import { fold } from './score.js';
export const KINDS = [
  { id: 'scoop', name: 'しゃくり', color: '#ff9a2e', path: 'M1 11C6 11 6 2 13 2' },
  { id: 'turn', name: 'こぶし', color: '#4cc3ff', path: 'M1 9C4 9 4 2 7 2S10 9 13 9' },
  { id: 'fall', name: 'フォール', color: '#b98aff', path: 'M1 2C8 2 8 11 13 11' },
  { id: 'vibrato', name: 'ビブラート', color: '#45e063', path: 'M1 9L4 3L7 9L10 3L13 9' },
];
const at = (fr, t) => { let a = 0, b = fr.length; while (a < b) { const m = (a + b) >> 1; fr[m].t < t ? a = m + 1 : b = m; } return a; };
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

// 1つの音について調べる。note=[開始,終了,高さ]。戻り値 [{k:技法, t:秒}]
export function inNote(frames, note, prev, next) {
  const [s, e, base] = note, out = [], joinedP = prev && s - prev[1] < 0.1, joinedN = next && next[0] - e < 0.1;
  const all = frames.slice(at(frames, s - (joinedP ? 0 : 0.15)), at(frames, e + (joinedN ? 0 : 0.3))).filter(f => f.m !== null);
  if (all.length < 6) return out;
  // 1コマだけの読み違いを除く
  const raw = all.map(f => fold(f.m - base)), v = raw.map((_, i) => raw.slice(Math.max(0, i - 1), i + 2).sort((a, b) => a - b)[Math.min(1, raw.length - 1)]), t = all.map(f => f.t);
  const first = v.findIndex(x => Math.abs(x) < 0.45);
  if (first < 0) return out;
  let end = v.length - 1;
  for (let i = v.length - 2; i >= v.length - 3; i--) if (v[i] < -1 && v[i] < v[end]) end = i; // 下がりきった後の読み違いを飛ばす
  while (end > first && Math.abs(v[end]) >= 0.6) end--;

  // しゃくり:低い所から入り、なめらかに正しい音へ上がる。前の音からの移動は数えない
  // (声に切れ目があれば、続けて移動したのではなく歌い直している)
  const join = joinedP ? frames.slice(at(frames, s - 0.15), at(frames, t[0] + 0.01)) : [], legato = joinedP && !join.some((f, i) => f.m === null && join[i + 1] && join[i + 1].t - (join[i - 1]?.t ?? f.t) > 0.055);
  // 声の出だしと消え際は読み違えやすいので、いちばん低い所を基準に動きを見る
  const head = v.slice(0, first), bottom = head.indexOf(Math.min(...head)), low = head.filter((x, i) => x < -0.6 && x > -5 && !(legato && Math.abs(fold(all[i].m - prev[2])) < 0.6));
  if (low.length >= 2 && Math.min(...low) < -0.9 && t[first] - t[0] > 0.05 && t[first] - t[0] < 0.45 && t[bottom] - t[0] < 0.12 && head.every((x, i) => i <= bottom || x >= head[i - 1] - 0.4)
    && v.slice(first, first + 4).filter(x => Math.abs(x) < 0.9).length >= 3) out.push({ k: 'scoop', t: t[first] });

  // フォール:正しい音から、音の終わりで下がって消える。次の音へ続く場合は数えない
  const tail = v.slice(end + 1), deep = tail.lastIndexOf(Math.min(...tail));
  if (!joinedN && tail.length >= 3 && tail[deep] < -1 && tail.length - 1 - deep <= 2 && t[t.length - 1] - t[end] < 0.5 && t[end] - t[first] > 0.1 && tail.every((x, i) => i > deep || x <= (i ? tail[i - 1] : 0) + 0.25)) out.push({ k: 'fall', t: t[end] });

  // ビブラート:1秒に4〜8回の規則的な揺れが3回以上続く
  const from = first + 2, body = v.slice(from, end + 1), bt = t.slice(from, end + 1);
  let vib = null;
  if (body.length > 8 && bt[bt.length - 1] - bt[0] > 0.4) {
    // 読み取り間隔が粗い端末でも見落とさないよう、ならす前の値を、時間を基準に調べる
    const wave = raw.slice(from, end + 1), d = wave.map((x, i) => x - mean(wave.filter((_, j) => Math.abs(bt[j] - bt[i]) < 0.11))), ext = [];
    let sign = 0, peak = 0, pi = 0;
    d.forEach((x, i) => {
      const g = x > 0.06 ? 1 : x < -0.06 ? -1 : 0;
      if (g && g !== sign) { if (sign) ext.push([bt[pi], peak]); sign = g; peak = 0; }
      if (g === sign && Math.abs(x) > Math.abs(peak)) { peak = x; pi = i; }
    });
    if (sign) ext.push([bt[pi], peak]);
    let run = 1, start = 0;
    for (let i = 1; i < ext.length; i++) {
      const gap = ext[i][0] - ext[i - 1][0], big = Math.abs(ext[i][1]) + Math.abs(ext[i - 1][1]);
      if (gap > 0.03 && gap < 0.19 && big > 0.3 && big < 3.5) { const g = (ext[i][0] - ext[start][0]) / run; if (++run >= 6 && g > 0.06 && g < 0.13) vib = { k: 'vibrato', t: ext[start][0] }; } else { run = 1; start = i; }
    }
    if (vib) out.push(vib);
  }

  // こぶし:伸ばしている途中で一瞬だけ音が回り、元に戻る
  if (!vib) {
    for (let i = 3; i < body.length - 3; i++) {
      if (Math.abs(body[i]) < 0.7) continue;
      let a = i, b = i; const g = Math.sign(body[i]);
      while (a > 0 && body[a] * g > 0.4) a--; while (b < body.length - 1 && body[b] * g > 0.4) b++;
      const len = bt[b] - bt[a], calm = x => x.length >= 3 && x.filter(y => Math.abs(y) < 0.45).length >= x.length - 1;
      if (len > 0.06 && len < 0.3 && Math.max(...body.slice(a, b + 1).map(Math.abs)) < 4 && calm(body.slice(Math.max(0, a - 3), a + 1)) && calm(body.slice(b, b + 4))) { out.push({ k: 'turn', t: bt[i] }); break; }
      i = b;
    }
  }
  return out;
}

// 技法の加点(最大5点)。約30秒に1回で各技法が満点になり、それ以上は増えない。
// 音程などの基本の点が低いときは加点も減る(30点以下で0、70点以上で全額)
const POINT = { vibrato: 2, scoop: 1.5, turn: 1, fall: 0.5 };
export function bonus(count, base, seconds) {
  const full = Math.max(2, Math.round(seconds / 30)), sum = Object.entries(POINT).reduce((a, [k, p]) => a + p * Math.min(1, (count[k] || 0) / full), 0);
  return Math.round(sum * Math.max(0, Math.min(1, (base - 30) / 40)));
}
