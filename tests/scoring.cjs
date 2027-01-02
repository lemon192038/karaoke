// 採点の画面テスト。マイクの代わりに、お手本どおりに歌う(または伴奏が混ざる)合成音を入れる
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..'), types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }, SR = 24000, SEC = 15;
const hz = m => 440 * 2 ** ((m - 69) / 12), notes = [];
[60, 62, 64, 65, 67, 69, 67, 64, 62, 60].forEach((m, i) => notes.push([4 + i, 4.9 + i, m]));
const back = new Float32Array(SR * SEC), voice = new Float32Array(SR * SEC);
for (let i = 0; i < back.length; i++) { const t = i / SR, c = [[48, 64, 67], [53, 65, 69], [55, 62, 71]][Math.floor(t) % 3]; back[i] = 0.06 * c.reduce((a, m) => a + Math.sin(2 * Math.PI * hz(m) * t), 0) * Math.exp(-(t % 1)) + 0.12 * (Math.random() - 0.5) * Math.exp(-(t % 0.5) * 25); }
for (const [s, e, m] of notes) for (let i = Math.round(s * SR); i < e * SR; i++) { const t = i / SR; for (let h = 1; h < 8; h++) voice[i] += 0.15 * Math.sin(2 * Math.PI * hz(m) * h * t) / h * Math.min(1, (t - s) / 0.03, (e - t) / 0.03); }
const wav = f => { const n = back.length, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-1, Math.min(1, f(i))) * 32767, 44 + i * 2); return b; };
const ORIG = wav(i => 0.8 * back[i] + voice[i]), KARA = wav(i => back[i]);
(async () => {
  const srv = http.createServer((q, r) => { const p = path.join(root, q.url.split('?')[0].replace(/\/$/, '/index.html')); fs.readFile(p, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(p)] || 'text/plain' }); r.end(d); }); }).listen(0);
  const url = `http://localhost:${srv.address().port}/`, browser = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8' }, args: ['--autoplay-policy=no-user-gesture-required'] });
  // how: sing=お手本どおり / leak=歌わず伴奏だけ入る / deny=拒否
  const open = async (how, shift = 0) => {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' }), p = await ctx.newPage(), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.addInitScript(([how, notes, base]) => {
      const connect = AudioNode.prototype.connect; let master;
      AudioNode.prototype.connect = function (d, ...a) { if (d === this.context.destination && this instanceof DynamicsCompressorNode) master = this; return connect.call(this, d, ...a); };
      window.micOpen = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        if (how === 'deny') throw new DOMException('x', 'NotAllowedError');
        const ctx = how === 'leak' ? master.context : new AudioContext(), dest = ctx.createMediaStreamDestination(); window.micOpen++;
        const stop = dest.stream.getTracks()[0], st = stop.stop.bind(stop); stop.stop = () => { window.micOpen--; st(); };
        if (how === 'dead' && !window.tried) { window.tried = 1; return dest.stream; }
        if (how === 'leak') { const g = ctx.createGain(); g.gain.value = 0.3; connect.call(master, g); g.connect(dest); return dest.stream; }
        const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'triangle'; g.gain.value = 0.00005; o.connect(g).connect(dest); o.start();
        let last = 0, sungAt = 0;
        const go = () => {
          const v = +document.getElementById('seek').value;
          if (v > 0.3 && Math.abs(v - last) > 0.01 && (!sungAt || v < last || v - last > 2)) {
            sungAt = v; const t0 = ctx.currentTime - v; o.frequency.cancelScheduledValues(0); g.gain.cancelScheduledValues(0);
            for (let [s, e, m] of notes) if (t0 + s > ctx.currentTime) { const shift = window.miss && s % 3 === 0 ? window.miss : base; o.frequency.setValueAtTime(440 * 2 ** ((m + shift - 69) / 12), t0 + s);
              if (how === 'deco') { const i = s - 4, kind = [0, 3, 1, 9, 0, 3, 1, 9, 0, 2][i]; // 0=しゃくり 1=こぶし 2=フォール 3=ビブラート
                for (let u = 0; u < (kind === 2 ? 1.05 : 0.9); u += 0.005) { let d = 0; if (kind === 0) d = -2.2 * Math.max(0, 1 - u / 0.22); if (kind === 1 && Math.abs(u - 0.45) < 0.08) d = 1.8 * Math.cos((u - 0.45) / 0.16 * Math.PI); if (kind === 2) d = -3.5 * Math.max(0, (u - 0.75) / 0.3); if (kind === 3) d = 0.6 * Math.sin(2 * Math.PI * 5.5 * u); o.frequency.setValueAtTime(440 * 2 ** ((m + d - 69) / 12), t0 + s + u); } if (kind === 2) e += 0.15; } g.gain.setTargetAtTime((how === 'dead' ? 0.04 : 1) * (0.05 + 0.1 * (s % 3)), t0 + s, 0.01); g.gain.setTargetAtTime(0.00005, t0 + e - 0.03, 0.01); }
          }
          last = v; setTimeout(go, 10);
        };
        go(); return dest.stream;
      };
    }, [how, notes, shift]);
    await p.goto(url); assert.match(await p.textContent('#ver'), /v\d+\.\d+/); return { p, errors };
  };
  const add = async (p, title, both = true) => { await p.click('#add'); await p.setInputFiles('#fMany', [...(both ? [{ name: 'o.wav', mimeType: 'audio/wav', buffer: ORIG }] : []), { name: 'inst.wav', mimeType: 'audio/wav', buffer: KARA }]); await p.fill('#fTitle', title); await p.click('#ok'); await p.waitForSelector('#dlg', { state: 'hidden' }); };
  const row = (p, t) => p.locator('#songs li', { hasText: t }), sing = (p, t) => row(p, t).getByText('歌う', { exact: true }).click();
  const shot = (p, n) => process.argv[2] ? p.screenshot({ path: path.join(process.argv[2], n) }) : null;
  const result = async p => { await p.waitForSelector('#res[open]', { timeout: 30000 }); return { score: parseInt(await p.textContent('#resScore')), note: await p.textContent('#resNote'), bars: await p.locator('#resBars div').count() }; };

  await Promise.all([
    (async () => { // お手本どおり(1オクターブ下)→記録→予約の次の曲へ自動で進み、簡易採点
      const { p, errors } = await open('sing', -12); await add(p, 'うた'); await add(p, '伴奏のみ', false);
      await p.click('#scoring'); await sing(p, 'うた'); await p.waitForFunction(() => +document.getElementById('seek').value > 1); await row(p, '伴奏のみ').getByText('予約').click();
      await p.waitForFunction(() => +document.getElementById('seek').value > 7.5); assert(await p.isVisible('#bar')); await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(100); await shot(p, 'bar.png');
      const r = await result(p); console.log('お手本どおり', r); assert(r.score >= 80 && r.bars === 4); assert((await p.textContent('#resSum')).includes('技法 0点')); assert(r.note.includes('初めて')); await shot(p, 'result.png');
      await p.click('#resOk'); await p.waitForFunction(() => document.getElementById('nowTitle').textContent === '伴奏のみ');
      const s = await result(p); console.log('伴奏のみ', s); assert(s.note.includes('簡易採点') && s.bars === 2); await p.click('#resOk');
      assert.equal(await p.evaluate(() => micOpen), 0, '終わったらマイクを切る'); assert(await p.isHidden('#bar'));
      await p.reload(); await p.waitForSelector('#songs b'); assert((await row(p, 'うた').locator('.top').textContent()).includes(String(r.score)));
      await row(p, 'うた').locator('.top').click(); assert.equal(await p.locator('#hist li').count(), 1); await p.click('#resOk'); assert.deepEqual(errors, []);
    })(),
    (async () => { // 伴奏の回り込みを知らせる。途中でやめると記録しない
      const { p, errors } = await open('leak'); await add(p, 'うた'); await p.click('#scoring'); await sing(p, 'うた');
      await p.waitForFunction(() => document.getElementById('toast').textContent.includes('イヤホン'), null, { timeout: 15000 });
      await p.click('#skip'); await p.waitForTimeout(200); assert(!await p.evaluate(() => document.getElementById('res').open)); assert.equal(await p.textContent('#nowTitle'), '停止中'); assert.equal(await row(p, 'うた').locator('.top').count(), 0);
      await sing(p, 'うた'); await p.waitForFunction(() => +document.getElementById('seek').value > 9.5, null, { timeout: 20000 }); await p.click('#skip');
      const r = await result(p); console.log('歌わず伴奏だけ', r); assert(r.note.includes('残りません') && r.score < 55); assert.deepEqual(errors, []);
    })(),
    (async () => { // 最初は無音しか届かず、開き直すと小さな声が入る(iPadの想定)
      const { p, errors } = await open('dead'); await add(p, 'うた'); await p.click('#scoring');
      await p.waitForFunction(() => window.micOpen === 1 && window.tried && document.getElementById('micState').textContent.includes('声を出すと'), null, { timeout: 6000 }); await p.waitForTimeout(2000);
      await sing(p, 'うた'); await p.waitForFunction(() => document.getElementById('micState').textContent === '声を認識しています', null, { timeout: 12000 }); await p.evaluate(() => scrollTo(0, 0)); await shot(p, 'mic.png');
      const r = await result(p); console.log('開き直し+小さな声', r); assert(r.score >= 80); await p.click('#resOk'); assert.equal(await p.evaluate(() => micOpen), 0); assert.deepEqual(errors, []);
    })(),
    (async () => { // 一部を1〜2音外して歌うと、ずれた段にバーが出る(見た目の確認用)
      const { p, errors } = await open('sing'); await p.evaluate(() => { window.miss = -1; }); await add(p, 'うた'); await p.click('#scoring'); await sing(p, 'うた');
      await p.waitForFunction(() => +document.getElementById('seek').value > 7.3, null, { timeout: 20000 }); await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(100); await shot(p, 'miss.png'); await p.click('#skip'); assert.deepEqual(errors, []);
    })(),
    (async () => { // 技法を付けて歌うと、回数と印が出て、巻き戻すと減る
      const { p, errors } = await open('deco'); await add(p, 'うた'); await p.click('#scoring'); await sing(p, 'うた');
      const n = () => p.$$eval('#tech b', x => x.map(e => +e.textContent));
      await p.waitForFunction(() => +document.getElementById('seek').value > 6.35, null, { timeout: 20000 }); await p.evaluate(() => scrollTo(0, 0)); await shot(p, 'tech1.png');
      await p.waitForFunction(() => +document.getElementById('seek').value > 10.7, null, { timeout: 20000 }); await shot(p, 'tech2.png');
      const r = await result(p), list = await p.$$eval('#resTech b', x => x.map(e => +e.textContent)); console.log('技法', list, r.score); await shot(p, 'tech3.png');
      assert.deepEqual(list, [3, 2, 1, 2]); { const [, b, k] = (await p.textContent('#resSum')).match(/基本 (\d+)点 ＋ 技法 (\d+)点/).map(Number); assert(k === 5 && r.score === Math.min(100, b + k)); } assert.deepEqual(await n(), [0, 0, 0, 0]); await p.click('#resOk');
      await p.setViewportSize({ width: 375, height: 800 }); await sing(p, 'うた'); await p.waitForFunction(() => +document.getElementById('tech').querySelector('b').textContent > 0, null, { timeout: 20000 }); await p.evaluate(() => scrollTo(0, 0)); await shot(p, 'tech4.png');
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await p.click('#head'); await p.waitForTimeout(100); assert.deepEqual(await n(), [0, 0, 0, 0]); await p.click('#skip'); assert.deepEqual(errors, []);
    })(),
    (async () => { // お手本を手で直す:1本外す→画面ごと外す→自動に戻す→保存と採点への反映
      const { p, errors } = await open('sing'); await add(p, 'うた'); await p.click('#scoring'); await sing(p, 'うた'); await p.waitForSelector('#fixOpen', { state: 'visible', timeout: 15000 });
      await p.click('#fixOpen'); assert(await p.isVisible('#fixBox')); assert.equal(await p.textContent('#play'), '再生'); await p.waitForTimeout(150);
      const fix = () => p.evaluate(async () => (await (await import('./js/db.js')).list())[0].fix), box = await p.locator('#bar').boundingBox();
      while (!await p.evaluate(() => document.getElementById('fixNext').disabled)) { await p.click('#fixNext'); await p.waitForTimeout(60); }
      await p.click('#fixPrev'); await p.waitForTimeout(100); await p.evaluate(() => scrollTo(0, 0));
      // 白いバーの位置を絵から探して押す
      const spot = await p.evaluate(() => { const c = document.getElementById('bar'), g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data, s = c.width / c.clientWidth; for (let y = 0; y < c.height; y++) for (let x = Math.round(c.width * 0.3); x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250 && d[i + 3] > 250) return [x / s + 8, y / s + 4]; } });
      const b2 = await p.locator('#bar').boundingBox(); await p.mouse.click(b2.x + spot[0], b2.y + spot[1]); await p.waitForTimeout(150); assert.equal((await fix()).off.length, 1); await shot(p, 'fix.png');
      await p.mouse.click(b2.x + spot[0], b2.y + spot[1]); await p.waitForTimeout(150); assert.equal((await fix()).off.length, 0);
      await p.click('#fixAll'); await p.waitForTimeout(150); const n = (await fix()).off.length; assert(n >= 2); assert((await p.textContent('#fixAll')).includes('戻す'));
      await p.click('#fixDone'); assert(await p.isHidden('#fixBox')); await p.click('#skip'); await p.reload(); await sing(p, 'うた'); await p.waitForSelector('#fixOpen', { state: 'visible' }); assert.equal((await fix()).off.length, n);
      await p.click('#fixOpen'); await p.waitForTimeout(150); await p.click('#fixAuto'); await p.waitForTimeout(150); assert.equal((await fix()).off.length, 0); await p.click('#play'); assert(await p.isHidden('#fixBox')); assert.equal(await p.textContent('#play'), '一時停止'); await p.click('#skip'); assert.deepEqual(errors, []);
    })(),
    (async () => { // マイクを拒否しても歌える。採点オフでは何も出ない
      const { p, errors } = await open('deny'); await add(p, 'うた'); await p.click('#scoring'); await sing(p, 'うた');
      await p.waitForFunction(() => document.getElementById('toast').textContent.includes('許可されていません')); await p.waitForFunction(() => +document.getElementById('seek').value > 1);
      assert((await p.textContent('#scoring')).includes('オフ')); assert(await p.isHidden('#bar'));
      await p.waitForFunction(() => document.getElementById('nowTitle').textContent === '停止中', null, { timeout: 25000 }); assert(!await p.evaluate(() => document.getElementById('res').open)); assert.deepEqual(errors, []);
    })(),
  ]);
  await browser.close(); srv.close(); console.log('採点の画面テスト すべて合格');
})().catch(e => { console.error(e); process.exit(1); });
