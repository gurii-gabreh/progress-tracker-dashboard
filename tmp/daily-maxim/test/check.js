// 確認テスト: ローカルで配信し、Playwrightで「今日の格言」と一覧を確かめる
const { chromium, devices } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const fixture = { quotes: Array.from({ length: 30 }, (_, i) => ({ id: `q${i + 1}`, text: `格言${i + 1}の文言 <b>x</b>`, author: `発言者${i + 1}`, note: `解説${i + 1}` })) };

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': p.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8' }); res.end(d); } });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/`;
  const b = await chromium.launch(); let fail = 0;
  const check = (ok, msg) => { console.log((ok ? 'OK  ' : 'NG  ') + msg); if (!ok) fail++; };

  async function open(opt, url, time, data = fixture) {
    const ctx = await b.newContext(opt); const pg = await ctx.newPage(); const errs = [];
    pg.on('pageerror', e => errs.push(e.message));
    await pg.route('**/data/quotes.json', r => r.fulfill({ json: data }));
    await pg.clock.setFixedTime(new Date(time));
    await pg.goto(base + url); await pg.waitForTimeout(300);
    return { pg, ctx, errs };
  }
  const todayText = async (time) => { const o = await open({}, '', time); const t = await o.pg.locator('.quote .text').allTextContents(); await o.ctx.close(); return t.join('|'); };

  for (const [name, opt] of [['pc', { viewport: { width: 1280, height: 800 } }], ['iphone', devices['iPhone 13']]]) {
    const t = await open(opt, '', '2026-12-27T00:30:00+09:00');
    const n = await t.pg.locator('.quote').count();
    check(n === 1, `${name}: 今日の格言が1件だけ表示される(${n}件)`);
    check(await t.pg.locator('.quote .text').count() === 1 && await t.pg.locator('.quote .author').count() === 1 && await t.pg.locator('.quote .note').count() === 1, `${name}: 文言・発言者・解説が表示される`);
    check(await t.pg.locator('.quote .text b').count() === 0, `${name}: 文言の記号がHTMLとして動かない`);
    check(!(await t.pg.locator('.quote .note').isVisible()), `${name}: 最初は閉じていて、補足説明は見えない`);
    await t.pg.locator('.quote .text').click();
    check(await t.pg.locator('.quote .note').isVisible() && await t.pg.locator('.quote .author').isVisible(), `${name}: タイトルをタップすると発言者と補足説明が開く`);
    await t.pg.locator('.quote .text').click();
    check(!(await t.pg.locator('.quote .note').isVisible()), `${name}: もう一度タップすると閉じる`);
    const ov = await t.pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check(!ov && !t.errs.length, `${name}: 横はみ出し無し・エラー無し(エラー${t.errs.length}件)`);
    await t.pg.screenshot({ path: `${OUT}/${name}-today.png` });
    await t.pg.locator('a.to-list').click(); await t.pg.waitForTimeout(300);
    const ln = await t.pg.locator('.quote').count();
    check(ln === 30, `${name}: 一覧ページに全件表示(${ln}/30)`);
    check(await t.pg.locator('details.quote[open]').count() === 0, `${name}: 一覧も最初は全部閉じている`);
    const ov2 = await t.pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check(!ov2, `${name}: 一覧で横はみ出し無し`);
    await t.pg.screenshot({ path: `${OUT}/${name}-list.png`, fullPage: false });
    await t.pg.locator('a.to-today').click(); await t.pg.waitForTimeout(300);
    check(await t.pg.locator('.quote').count() === 1, `${name}: 一覧から今日の格言に戻れる`);
    await t.ctx.close();
  }
  check(await todayText('2026-12-27T00:30:00+09:00') === await todayText('2026-12-27T23:30:00+09:00'), '同じ日(日本時間)は何度開いても同じ格言');
  const set = new Set(); for (let i = 0; i < 10; i++) set.add(await todayText(Date.UTC(2027, 0, 1 + i, 3)));
  check(set.size >= 5, `日付が変わると格言が変わる(10日間で${set.size}種)`);
  const e = await open({}, '', '2026-12-27T09:00:00+09:00', { quotes: [] });
  check((await e.pg.textContent('body')).includes('まだ格言が登録されていません') && !e.errs.length, 'データが0件でもエラーにならない');
  await e.ctx.close();
  // 実データの形式チェック
  const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/quotes.json'), 'utf8'));
  const ids = real.quotes.map(q => q.id);
  check(Array.isArray(real.quotes) && new Set(ids).size === ids.length && real.quotes.every(q => q.id && q.text && q.author && 'note' in q), `data/quotes.jsonの形式が正しい(${real.quotes.length}件、ID重複なし)`);
  await b.close(); server.close();
  console.log(fail ? `\n${fail}件 失敗` : '\nすべて成功'); process.exit(fail ? 1 : 0);
})();
