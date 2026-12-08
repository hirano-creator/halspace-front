/* ファイル詳細から一覧へ戻ったときに、タグ・検索・開いていたカードの位置が戻ることの検証

   確認すること:
   - タグで絞ってカードを開き、詳細の「一覧」で戻るとタグが選ばれたまま（API にも tag が載る）
   - 2ページ目のカードを開いた場合も、続きを読み込んでそのカードが画面内に来る
   - ブラウザの「戻る」でも同じように戻る
   - 検索語も戻る
   - サイドバー等から普通に開いたとき（戻るではない）は最初の画面のまま
   - JSエラーが出ない

   実行: node _wn_e2e/return-state-e2e.js
   （バックエンド不要。APIはこのスクリプトが route で全部スタブする。
     WN_ROOT で my-programming 以外の作業ツリー（worktree）も指定できる） */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const http = require('http');
const fs   = require('fs');
const path = require('path');

const ROOT = path.resolve(process.env.WN_ROOT || path.resolve(__dirname, '..'));
const PORT = 8793;
const BASE = `http://127.0.0.1:${PORT}`;

const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
               '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml',
               '.png':'image/png', '.json':'application/json' };

const IGNORE_ERR = /39876|localhost:39876|ERR_FAILED|Failed to load resource/;
const noise = e => IGNORE_ERR.test(String(e));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ' — ' + detail : ''}`);
}

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    res.writeHead(404); return res.end('nf');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});

const calls = [];
const TOTAL = 150;   // 60件ずつ3ページ

function fileRow(id) {
  return {
    id, file_name: `図面${id}.zip`, file_size: 1234, mime_type: 'application/zip',
    version: 1, created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
    uploader: { id: 1, name: 'テスト太郎' }, tags: [],
    like_count: 0, liked: false, view_count: 0, comment_count: 0,
    approval_status: 'none', visibility: 'company', owner_user_id: 1, shared_at: null,
    can_edit: true,
  };
}

(async () => {
  await new Promise(r => server.listen(PORT, r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });

  await ctx.addInitScript(() => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', JSON.stringify({
      id: 1, name: 'テスト太郎', email: 't@example.com', role: 'general',
      company: 'テスト社', company_id: 1, apps: ['whatsno'], wn_storage_mode: 'shared',
    }));
  });

  await ctx.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const p   = url.pathname;
    const j   = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (p.endsWith('/wn/files')) {
      const q = Object.fromEntries(url.searchParams);
      calls.push(q);
      const page = parseInt(q.page || '1', 10), per = parseInt(q.per_page || '60', 10);
      const ids = [];
      for (let i = (page - 1) * per + 1; i <= Math.min(page * per, TOTAL); i++) ids.push(i);
      return j({
        data: ids.map(fileRow),
        meta: { current_page: page, last_page: Math.ceil(TOTAL / per), per_page: per, total: TOTAL, storage_mode: 'shared' },
      });
    }
    const m = p.match(/\/wn\/files\/(\d+)$/);
    if (m) return j({ data: fileRow(Number(m[1])) });
    if (p.endsWith('/wn/tags'))      return j({ data: [{ id: 7, name: '治具', files_count: 3 }, { id: 8, name: '金型', files_count: 2 }] });
    if (p.endsWith('/wn/settings'))  return j({ data: { storage_mode: 'shared', my_private_count: 0 } });
    if (p.endsWith('/wn/contact-tags')) return j({ data: [], groups: [] });
    return j({ data: [] });
  });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => { if (!noise(e)) errors.push(String(e)); });
  page.on('console', m => { if (m.type() === 'error' && !noise(m.text())) errors.push(`[${page.url()}] ${m.text()}`); });

  const lastCall = () => calls[calls.length - 1] ?? {};
  const ready = () => page.waitForFunction(() => window.__wnDashboardReady === true, null, { timeout: 15000 });
  const cardInView = (id) => page.evaluate((id) => {
    const el = document.querySelector(`#fileGrid [data-file-id="${id}"]`);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  }, id);
  const openCard = async (id) => {
    await page.evaluate((id) => document.querySelector(`#fileGrid [data-file-id="${id}"]`).scrollIntoView({ block: 'center' }), id);
    await page.locator(`#fileGrid [data-file-id="${id}"]`).click({ position: { x: 20, y: 20 } });
    await page.waitForURL(/file-detail\.html\?id=/);
  };
  const backByLink = async () => {
    await page.locator('a.fd-back').click();
    await page.waitForURL(/dashboard/);
    await ready();
    await page.waitForTimeout(300);
  };

  /* ── 1. タグで絞る → 1ページ目のカードを開く → 「一覧」で戻る ── */
  await page.goto(`${BASE}/whatsno/app/dashboard.html`, { waitUntil: 'domcontentloaded' });
  await ready();
  await page.locator('#wnTagChip').click();
  await page.locator('#tagFilterList .tag[data-tag-id="7"]').click();
  await page.evaluate(() => wnToggleTagPanel(false));
  await page.waitForFunction(() => document.querySelectorAll('#fileGrid [data-file-id]').length > 0);
  await page.waitForTimeout(300);
  check('タグを押すと tag=7 で取得', lastCall().tag === '7', JSON.stringify(lastCall()));

  await openCard(5);
  await backByLink();
  check('「一覧」で戻るとタグが選ばれたまま', await page.locator('#tagFilterList .tag[data-tag-id="7"].active').count() === 1);
  check('戻った直後の取得にも tag=7 が載る', calls.find((c, i) => i >= calls.length - 3 && c.tag === '7') !== undefined, JSON.stringify(lastCall()));
  check('「タグ」チップに絞り込み中の件数が出る', /1件で絞り込み中/.test(await page.textContent('#wnTagChip')));
  check('URL に back=1 が残らない', !/back=1/.test(page.url()), page.url());
  check('開いたカード(5)が画面内', await cardInView(5));

  /* ── 2. 2ページ目のカードを開いて戻る ── */
  await page.evaluate(() => {
    const area = document.getElementById('gridArea');
    if (area) area.scrollTop = area.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForFunction(() => document.querySelector('#fileGrid [data-file-id="100"]'), null, { timeout: 8000 });
  await openCard(100);
  await backByLink();
  check('2ページ目のカード(100)まで読み込んで画面内に戻る', await cardInView(100));
  check('タグはまだ選ばれたまま', await page.locator('#tagFilterList .tag[data-tag-id="7"].active').count() === 1);

  /* ── 3. ブラウザの戻る ── */
  await openCard(100);
  await page.goBack();
  await page.waitForURL(/dashboard/);
  await page.waitForFunction(() => document.querySelector('#tagFilterList .tag[data-tag-id="7"].active'), null, { timeout: 15000 });
  await page.waitForTimeout(800);
  check('ブラウザの戻るでもタグが残る', await page.locator('#tagFilterList .tag[data-tag-id="7"].active').count() === 1);
  check('ブラウザの戻るでもカード(100)が画面内', await cardInView(100));

  /* ── 4. 検索語も戻る ── */
  await page.evaluate(() => clearAllTags());
  await page.fill('#searchInput', '治具図');
  await page.waitForFunction(() => /治具図/.test(document.getElementById('areaTitle').textContent), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await openCard(3);
  await backByLink();
  check('検索語が戻る', await page.inputValue('#searchInput') === '治具図');
  check('見出しが検索結果のまま', /治具図/.test(await page.textContent('#areaTitle')));
  check('検索語が API に載る', lastCall().search === '治具図' || calls.slice(-3).some(c => c.search === '治具図'), JSON.stringify(lastCall()));
  check('解除したタグは戻らない', await page.locator('#tagFilterList .tag.active').count() === 0);

  /* ── 5. 普通に開いたときは最初の画面 ── */
  await page.goto(`${BASE}/whatsno/app/dashboard.html`, { waitUntil: 'domcontentloaded' });
  await ready();
  await page.waitForTimeout(300);
  check('普通に開くと検索語は空', await page.inputValue('#searchInput') === '');
  check('普通に開くと scope=mine・tagなし', lastCall().scope === 'mine' && !lastCall().tag, JSON.stringify(lastCall()));
  check('普通に開くとマイファイルが選択', await page.locator('#navMine.active').count() === 1);

  check('JSエラーが出ない', errors.length === 0, errors.slice(0, 3).join(' | '));

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
