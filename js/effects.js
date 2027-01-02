// 音程バーの光の演出。光の粒は先に描いた絵を使い回し、数に上限を付けて軽くする
const MAX = 220;
const sprites = new Map();
function sprite(color) {
  if (!sprites.has(color)) {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'), r = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    r.addColorStop(0, '#fff'); r.addColorStop(0.25, color); r.addColorStop(1, color + '00');
    g.fillStyle = r; g.fillRect(0, 0, 32, 32); sprites.set(color, c);
  }
  return sprites.get(color);
}
export class Effects {
  constructor() { this.list = []; this.sweep = null; this.last = 0; this.calm = matchMedia('(prefers-reduced-motion: reduce)'); }
  clear() { this.list = []; this.sweep = null; }
  add(x, y, color, n, speed, size, life) {
    if (this.calm.matches) return;
    for (let i = 0; i < n && this.list.length < MAX; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.3 + Math.random());
      this.list.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, color, size: size * (0.5 + Math.random()), life: life * (0.6 + Math.random() * 0.4), age: 0 });
    }
  }
  // 歌っている先端の光
  trail(x, y) { this.add(x, y, '#5ab8ff', 1, 26, 11, 0.5); if (Math.random() < 0.3) this.add(x, y, '#ffffff', 1, 50, 6, 0.4); }
  // 1つの音を歌いきったとき
  note(x1, x2, y) { const n = Math.max(4, Math.min(12, (x2 - x1) / 12)); for (let i = 0; i < n; i++) this.add(x1 + (x2 - x1) * (i + 0.5) / n, y, i % 2 ? '#ffd21f' : '#8fd0ff', 1, 45, 12, 0.7); }
  skill(x, y, color) { this.add(x, y, color, 16, 75, 15, 0.9); }
  // 1画面をうまく歌えたとき、光が横切る
  page(good) { if (!this.calm.matches) this.sweep = { age: 0, good }; }
  draw(g, w, h) {
    const now = performance.now(), dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (!this.list.length && !this.sweep) return;
    g.save(); g.globalCompositeOperation = 'lighter';
    this.list = this.list.filter(p => (p.age += dt) < p.life);
    for (const p of this.list) {
      p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 1 - 2 * dt; p.vy *= 1 - 2 * dt;
      const k = 1 - p.age / p.life, s = p.size * (0.5 + k); g.globalAlpha = k;
      g.drawImage(sprite(p.color), p.x - s, p.y - s, s * 2, s * 2);
    }
    if (this.sweep) {
      const k = (this.sweep.age += dt) / 0.9;
      if (k >= 1) this.sweep = null;
      else {
        const x = k * (w + 400) - 200, l = g.createLinearGradient(x - 200, 0, x + 60, 0), a = 0.5 * Math.sin(Math.PI * k) * this.sweep.good;
        l.addColorStop(0, 'rgba(30,110,255,0)'); l.addColorStop(0.7, `rgba(90,190,255,${a})`); l.addColorStop(0.92, `rgba(255,255,255,${a})`); l.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalAlpha = 1; g.fillStyle = l; g.fillRect(x - 200, 0, 260, h);
        if (k > 0.1 && k < 0.9) this.add(x, h * (0.2 + Math.random() * 0.6), Math.random() < 0.5 ? '#ffd21f' : '#c58bff', 1, 40, 12, 0.8);
      }
    }
    g.restore();
  }
}
