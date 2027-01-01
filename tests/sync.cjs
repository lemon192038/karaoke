// サーバー同期のテスト(Supabaseの代わりに同じ形の応答を返す模擬サーバーを使う)
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..'), types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const wav = (hz, sec = 3) => { const n = 8000 * sec, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(9000 * Math.sin(2 * Math.PI * hz * i / 8000), 44 + i * 2); return b; };
(async () => {
  const srv = http.createServer((q, r) => { const p = path.join(root, q.url.split('?')[0].replace(/\/$/, '/index.html')); fs.readFile(p, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(p)] || 'text/plain' }); r.end(d); }); }).listen(0);
  const url = `http://localhost:${srv.address().port}/`, rows = new Map(), files = new Map(), errors = [];
  let refreshes = 0, down = false, denied = false, downloads = 0, life = 3600;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const browser = await chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8' }, args: ['--autoplay-policy=no-user-gesture-required'] });
  const device = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' });
    await ctx.route('https://*.supabase.co/**', async rt => {
      const q = rt.request(), u = new URL(q.url()), m = q.method(), send = (status, body) => rt.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
      if (down) return rt.abort();
      if (m === 'OPTIONS') return rt.fulfill({ status: 200, headers: cors });
      const ses = () => ({ access_token: 'T', refresh_token: 'R', expires_in: life, user: { id: 'U', email: 'me@test.invalid' } });
      if (u.pathname === '/auth/v1/token') {
        if (u.search.includes('refresh')) { refreshes++; life = 3600; return send(200, ses()); }
        return q.postDataJSON().password === 'password1' ? send(200, ses()) : send(400, { error_code: 'invalid_credentials' });
      }
      if (u.pathname === '/auth/v1/signup') return send(200, { id: 'U' });
      if (u.pathname === '/auth/v1/user') return send(200, { id: 'U', email: 'me@test.invalid' });
      if (u.pathname.startsWith('/auth')) return send(200, {});
      assert.equal(q.headers().authorization, 'Bearer T');
      if (u.pathname === '/rest/v1/songs') {
        if (m === 'GET') return send(200, [...rows.values()]);
        if (denied) return send(403, { code: '42501' });
        const b = q.postDataJSON(); assert(!JSON.stringify(b).includes('trash')); rows.set(b.id, b); return send(201);
      }
      if (m === 'DELETE') { q.postDataJSON().prefixes.forEach(p => files.delete(p)); return send(200, []); }
      if (m === 'POST') { if (denied) return send(400, { message: 'new row violates row-level security policy' }); const p = u.pathname.split('/object/songs/')[1]; assert(p.startsWith('U/')); files.set(p, q.postDataBuffer() || Buffer.alloc(1)); return send(200, {}); }
      downloads++; const d = files.get(u.pathname.split('/authenticated/songs/')[1]);
      return d ? rt.fulfill({ status: 200, headers: cors, contentType: 'audio/wav', body: d }) : send(404, {});
    });
    const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); await p.goto(url); return p;
  };
  const sync = async p => { await p.evaluate(() => { document.getElementById('aMsg').textContent = ''; document.getElementById('aSync').click(); }); await p.waitForFunction(() => /^同期しました/.test(document.getElementById('aMsg').textContent)); };
  const login = async (p, pw = 'password1') => { await p.click('#server'); await p.fill('#aMail', 'me@test.invalid'); await p.fill('#aPass', pw); await p.click('#aLogin'); };
  const ok = p => p.waitForFunction(() => /^同期しました/.test(document.getElementById('aMsg').textContent));
  const add = async (p, title, hz) => { await p.click('#add'); await p.setInputFiles('#fMany', [{ name: title + '.wav', mimeType: 'audio/wav', buffer: wav(hz) }, { name: title + '_カラオケ.wav', mimeType: 'audio/wav', buffer: wav(hz + 100) }]); await p.click('#ok'); await p.waitForSelector('#dlg', { state: 'hidden' }); };
  const titles = p => p.$$eval('#songs b', x => x.map(e => e.textContent));
  const sing = async p => { await p.getByText('歌う', { exact: true }).first().click(); await p.waitForFunction(() => document.getElementById('play').textContent === '一時停止'); };

  // ログイン前に登録した旧形式の曲も、ログイン後に送られる
  const a = await device(); await add(a, 'きょく1', 400);
  await a.evaluate(() => new Promise(ok => { const r = indexedDB.open('karaoke'); r.onsuccess = () => { const t = r.result.transaction('songs', 'readwrite'), o = t.objectStore('songs'); o.getAll().onsuccess = e => { const s = e.target.result[0]; for (const k of ['updated', 'dirty', 'cloud', 'have', 'pend']) delete s[k]; o.put(s); }; t.oncomplete = () => { r.result.close(); ok(); }; }; }));
  await a.reload(); await a.waitForSelector('#songs b');
  await login(a, 'wrongpass'); await a.waitForFunction(() => document.getElementById('aMsg').textContent.includes('違います'));
  await a.fill('#aPass', 'password1'); await a.click('#aLogin'); await ok(a); await a.click('#aClose');
  assert.equal(rows.size, 1); assert.equal(files.size, 2); assert.match(await a.textContent('.where'), /^サーバーに保存済み$/);

  // 別の端末:一覧はすぐ出て、ファイルは歌うときに1回だけ取得
  const b = await device(); await login(b); await ok(b); await b.click('#aClose');
  assert.deepEqual(await titles(b), ['きょく1']); assert.equal(downloads, 0); assert.match(await b.textContent('.where'), /取得/);
  await sing(b); assert.equal(downloads, 2); await b.click('[data-k=key][data-d="1"]'); await b.click('#skip');
  await sing(b); assert.equal(downloads, 2); await b.click('#skip'); await sync(b);
  await sync(a); await sing(a); assert.equal(await a.textContent('#key'), '+1'); await a.click('#skip');

  // ファイルの差し替え:古いファイルは消え、他の端末は新しい版を取り直す
  await a.getByText('編集').click(); await a.setInputFiles('#f-orig', { name: '新.wav', mimeType: 'audio/wav', buffer: wav(700) }); await a.click('#ok'); await a.waitForSelector('#dlg', { state: 'hidden' });
  await sync(a); assert.equal(files.size, 2); await sync(b); await sing(b); assert.equal(downloads, 3); await b.click('#skip');

  // オフラインで追加し、復帰後に送る。両端末の変更が残る
  down = true; await add(a, 'きょく2', 500); await a.click('#server'); await a.click('#aSync'); await a.waitForFunction(() => document.getElementById('aMsg').textContent.includes('接続できません')); await a.click('#aClose');
  down = false; await add(b, 'きょく3', 300); await sync(b); await sync(a); await sync(b);
  assert.equal((await titles(a)).length, 3); assert.deepEqual(await titles(a), await titles(b)); assert.equal(files.size, 6);

  // 50MB超は送らず端末に残す(上限判定を確認)
  await b.click('#add'); await b.evaluate(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(51 * 1024 * 1024)], '大.mp4', { type: 'video/mp4' })); const i = document.getElementById('f-video'); i.files = d.files; i.dispatchEvent(new Event('change')); }); await b.click('#ok'); await b.waitForSelector('#dlg', { state: 'hidden' });
  await sync(b); assert.equal(files.size, 6); assert.match(await b.locator('#songs li', { hasText: '大' }).locator('.where').textContent(), /未保存/);

  // 両方の端末で付いた点数は、どちらも残る
  const score = (p, t, n) => p.evaluate(async ([t, n]) => { const db = await import('./js/db.js'), c = await import('./js/sync.js'); await db.patch((await db.list()).find(s => s.title === 'きょく2').id, s => { s.scores = [...(s.scores || []), { t, score: n }]; c.touch(s); }); }, [t, n]);
  await score(a, 1000, 80); await score(b, 2000, 91); await sync(a); await sync(b); await sync(a); await sync(b);
  for (const p of [a, b]) { assert.match(await p.locator('#songs li', { hasText: 'きょく2' }).locator('.top').textContent(), /91/); await p.locator('#songs li', { hasText: 'きょく2' }).locator('.top').click(); assert.equal(await p.locator('#hist li').count(), 2); await p.click('#resOk'); }

  // 削除は全端末とサーバーに反映
  const li = a.locator('#songs li', { hasText: 'きょく1' }); await li.getByText('編集').click(); await a.click('#del'); await a.click('#del'); await a.waitForSelector('#dlg', { state: 'hidden' });
  await sync(a); assert.equal(files.size, 4); await sync(b); assert(!(await titles(b)).includes('きょく1')); await sync(a); assert(!(await titles(a)).includes('きょく1'));

  // 期限切れの更新、許可なし、新規登録、再設定リンク
  await a.evaluate(() => { const s = JSON.parse(localStorage.session); s.exp = 0; localStorage.session = JSON.stringify(s); }); await a.reload(); await ok(a); assert.equal(refreshes, 1);
  denied = true; await add(a, 'だめ', 350); await a.click('#server'); await a.click('#aSync'); await a.waitForFunction(() => document.getElementById('aMsg').textContent.includes('許可がありません'));
  await a.click('#aExit'); assert(await a.isVisible('#aOut')); await a.click('#aClose'); assert((await titles(a)).includes('だめ')); denied = false;
  const c = await device(); await c.click('#server'); await c.fill('#aMail', 'me@test.invalid'); await c.fill('#aPass', 'password1'); await c.click('#aNew'); await c.waitForFunction(() => document.getElementById('aMsg').textContent.includes('確認メール'));
  if (process.argv[2]) await c.screenshot({ path: path.join(process.argv[2], 'account.png') });
  await c.goto('about:blank'); await c.goto(url + '#access_token=T&refresh_token=R&expires_in=3600&type=recovery'); await c.waitForFunction(() => document.getElementById('aLogin').textContent === 'パスワードを変更');
  assert.equal(new URL(c.url()).hash, ''); await c.fill('#aPass', 'password2'); await c.click('#aLogin'); await ok(c);
  assert.deepEqual(errors, []); await browser.close(); srv.close(); console.log('同期テスト すべて合格');
})().catch(e => { console.error(e); process.exit(1); });
