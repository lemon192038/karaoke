// 実行: node tests/e2e.cjs (playwrightとffmpegが必要)
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process'), assert = require('assert');
const root = path.join(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kara-')), shots = process.argv[2];
const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/json' };
(async () => {
  const f = n => path.join(tmp, n);
  ff('-f', 'lavfi', '-i', 'sine=440:d=12', f('テスト曲.wav'));
  ff('-f', 'lavfi', '-i', 'sine=660:d=12', f('テスト曲_カラオケ.wav'));
  ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=12', '-f', 'lavfi', '-i', 'sine=550:d=12', '-c:v', 'libvpx', '-c:a', 'libopus', f('テスト曲.webm'));
  const srv = http.createServer((q, r) => {
    const p = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    fs.readFile(p, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(p)] || 'text/plain' }); r.end(d); });
  }).listen(0);
  const url = `http://localhost:${srv.address().port}/`;
  const browser = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8' }, args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // 出力の周波数を測るため、最終出力に測定器をつなぐ
  await page.addInitScript(() => {
    const c = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (d, ...a) {
      if (d === this.context.destination && !window.__an) { window.__an = this.context.createAnalyser(); __an.fftSize = 16384; __an.smoothingTimeConstant = 0; c.call(this, __an); }
      return c.call(this, d, ...a);
    };
  });
  const hz = () => page.evaluate(() => { const a = new Float32Array(__an.frequencyBinCount); __an.getFloatFrequencyData(a); let m = 0; a.forEach((v, i) => { if (v > a[m]) m = i; }); return m * __an.context.sampleRate / __an.fftSize; });
  const near = async (want, msg) => { await page.waitForTimeout(900); const h = await hz(); console.log(msg, h.toFixed(1), 'Hz / 期待', want.toFixed(1)); assert(Math.abs(h - want) < 6, msg); };
  const drift = () => page.evaluate(() => Math.abs(+document.getElementById('seek').value - document.getElementById('video').currentTime));

  // 1. 伸縮エンジン単体:音程とテンポが独立していること、2トラックが一致すること
  await page.goto(url);
  const unit = await page.evaluate(async () => {
    const { Stretcher } = await import('./js/engine.js'), sr = 48000, out = [];
    const mk = hz => { const a = new Int16Array(sr * 10); for (let i = 0; i < a.length; i++) a[i] = 12000 * Math.sin(2 * Math.PI * hz * i / sr); return { ch: [a, a], shift: 0 }; };
    for (const [t, k] of [[1, 0], [1, 3], [1, -5], [0.7, 0], [1.3, 4], [0.5, 7], [1.5, -7]]) {
      const p = 2 ** (k / 12), t1 = mk(440), g = new Stretcher([t1, t1], 0, t, p);
      let n = 0, zero = 0, last = 0, same = true, jump = 0;
      const t00 = performance.now();
      for (let c = 0; c < 20; c++) { const [[a], [b]] = g.next(); for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) same = false; if (n > 4000) { if (last < 0 && a[i] >= 0) zero++; jump = Math.max(jump, Math.abs(a[i] - last)); } last = a[i]; n++; } }
      const buffered = (g.fill - g.read) / p;
      out.push({ t, k, hz: zero / ((n - 4000) / sr), want: 440 * p, used: g.inPos / (n + buffered), same, jump, limit: 0.37 * 2 * Math.PI * 440 * p / sr * 1.6, ms: performance.now() - t00 });
    }
    return out;
  });
  for (const u of unit) { assert(Math.abs(u.hz - u.want) < 4, JSON.stringify(u)); assert(Math.abs(u.used - u.t) < 0.02, JSON.stringify(u)); assert(u.same && u.jump < u.limit, JSON.stringify(u)); }
  console.log('伸縮エンジン OK 最大', Math.max(...unit.map(u => u.ms)).toFixed(0), 'ms / 3.4秒分');
  if (shots) await page.screenshot({ path: path.join(shots, 'empty.png') });

  // 2. 登録(自動振り分け)
  await page.click('#add');
  await page.click('#ok'); assert(await page.isVisible('#dlg'));
  await page.setInputFiles('#fMany', [f('テスト曲.wav'), f('テスト曲_カラオケ.wav'), f('テスト曲.webm')]);
  assert.equal(await page.inputValue('#fTitle'), 'テスト曲');
  assert.deepEqual(await page.$$eval('.slot span', x => x.map(e => e.textContent)), ['テスト曲.wav', 'テスト曲_カラオケ.wav', 'テスト曲.webm']);
  await page.fill('#fArtist', '<b>歌手</b>');
  if (shots) await page.screenshot({ path: path.join(shots, 'dialog.png') });
  await page.click('#ok'); await page.waitForSelector('#dlg', { state: 'hidden' });
  // 動画だけの曲
  await page.click('#add'); await page.setInputFiles('#f-video', f('テスト曲.webm')); await page.fill('#fTitle', '動画だけ'); await page.click('#ok'); await page.waitForSelector('#dlg', { state: 'hidden' });
  await page.reload(); await page.waitForSelector('#songs b');
  assert.equal(await page.locator('#songs b').count(), 2);
  assert.equal(await page.locator('#songs small b').count(), 0);

  // 3. 再生・切り替え・キー・テンポ・同期
  const row = t => page.locator('#songs li', { has: page.locator('b', { hasText: t }) });
  await row('テスト曲').getByText('歌う').click();
  await page.waitForFunction(() => document.getElementById('play').textContent === '一時停止');
  await near(660, 'カラオケ');
  await page.click('#mOrig'); await near(440, '原曲');
  await page.click('[data-k=key][data-d="1"]'); await page.click('[data-k=key][data-d="1"]'); await near(440 * 2 ** (2 / 12), 'キー+2');
  for (let i = 0; i < 4; i++) await page.click('[data-k=tempo][data-d="-5"]');
  await near(440 * 2 ** (2 / 12), 'キー+2 テンポ80%');
  const d = await drift(); console.log('映像のずれ', d.toFixed(2), '秒'); assert(d < 0.35);
  if (shots) await page.screenshot({ path: path.join(shots, 'play.png') });
  await page.click('#play'); const p0 = await page.inputValue('#seek'); await page.waitForTimeout(500);
  assert(await page.evaluate(() => document.getElementById('video').paused)); assert(Math.abs(await page.inputValue('#seek') - p0) < 0.3);
  await page.click('#play');
  // 4. 予約から自動で次の曲へ、動画の音を使う
  await row('動画だけ').getByText('予約').click(); assert.equal(await page.textContent('#qn'), '1曲');
  await page.locator('#seek').evaluate(e => { e.value = 11.5; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); });
  await page.waitForFunction(() => document.getElementById('nowTitle').textContent === '動画だけ' && document.getElementById('play').textContent === '一時停止', null, { timeout: 8000 });
  await near(550, '動画の音声'); assert(await page.isDisabled('#mOrig'));
  // 5. 全画面、設定の保存、検索、削除
  await page.click('#full'); assert(await page.evaluate(() => document.getElementById('stage').classList.contains('theater')));
  await page.click('#full'); await page.click('#skip'); assert.equal(await page.textContent('#nowTitle'), '停止中');
  await page.reload(); await row('テスト曲').getByText('歌う').click(); await page.waitForFunction(() => document.getElementById('play').textContent === '一時停止');
  assert.equal(await page.textContent('#key'), '+2'); assert.equal(await page.textContent('#tempo'), '80%'); await page.click('#skip');
  await page.fill('#find', 'どうが'); assert.equal(await page.locator('#songs b').count(), 0); await page.fill('#find', 'てすと'); assert.equal(await page.locator('#songs b').count(), 1);
  await row('テスト曲').getByText('編集').click(); await page.click('#del'); await page.click('#del'); await page.waitForSelector('#dlg', { state: 'hidden' });
  await page.fill('#find', ''); assert.equal(await page.locator('#songs b').count(), 1);
  // 6. 狭い画面とオフライン
  await page.setViewportSize({ width: 375, height: 800 }); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (shots) await page.screenshot({ path: path.join(shots, 'phone.png'), fullPage: true });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => 1)); await ctx.setOffline(true); srv.closeAllConnections(); srv.close();
  await page.reload(); await page.waitForSelector('#songs b'); console.log('オフライン起動 OK');
  assert.deepEqual(errors, []);
  await browser.close(); fs.rmSync(tmp, { recursive: true }); console.log('すべて合格');
})().catch(e => { console.error(e); process.exit(1); });
