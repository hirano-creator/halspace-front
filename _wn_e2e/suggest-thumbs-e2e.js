/* ファイル詳細の関連「候補」をサムネ付きカード（A案、関連カードは1列・候補は2列）にしたE2E検証（バックエンドなし・APIモック）

   確認すること:
   - 候補が関連・類似と同じ2列カードで出て、サムネ（サーバー保存済みの thumb）が入る
   - 理由（名前が近い／中身が近い）が名前の下に出る。reason が無い旧APIでは日付、どちらも無ければ空
   - 「関連に追加」を押しても詳細へ移らず、関連に入って候補から消える
   - 「×」で候補から外れ、詳細へは移らない
   - 画面幅の境目（861〜1920px）とスマホで、候補は2列のまま「関連に追加」の文字が切れず、×がファイル種別の札と重ならない

   実行: node _wn_e2e/suggest-thumbs-e2e.js
   別の作業コピーを確かめるときは WN_ROOT=<my-programming相当のフォルダ> を付ける。SHOT=1 で shots/sug-*.png を残す */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const http = require('http');
const fs   = require('fs');
const path = require('path');

const ROOT = process.env.WN_ROOT ? path.resolve(process.env.WN_ROOT) : path.resolve(__dirname, '..');
const PORT = 8797;
const BASE = `http://127.0.0.1:${PORT}/whatsno`;
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
               '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml',
               '.png':'image/png', '.json':'application/json' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    res.writeHead(404); return res.end('nf');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ' — ' + detail : ''}`);
}

const PNG = fs.readFileSync(path.join(ROOT, 'solid', 'icon-512.png'));
const FILE = {
  id: 1, file_name: '【見積】日本ドライケミカル新規案件_261211_annotated.pdf', mime_type: 'image/png', file_size: 2516582,
  version: 1, created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:00:00Z',
  uploader: { id: 1, name: '平野' }, tags: [], like_count: 0, liked: false, view_count: 1,
  approval_status: 'none', visibility: 'private', can_edit: true,
};
const SUGG0 = [
  { id: 41, file_name: '【見積】日本ドライケミカル新規案件_261211.png', mime_type: 'image/png', version: 1, reason: 'name',
    created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T01:00:00Z' },
  { id: 42, file_name: '日本ドライケミカル新規案件_見積回答_261205.png', mime_type: 'image/png', version: 1, reason: 'name',
    created_at: '2026-12-05T00:00:00Z', updated_at: '2026-12-05T00:00:00Z' },
  { id: 43, file_name: '260410_胎内第二発電所_消火設備_架台.png', mime_type: 'image/png', version: 1, reason: 'content',
    created_at: '2026-04-10T00:00:00Z', updated_at: '2026-04-10T00:00:00Z' },
  /* 旧API（reason・日付なし）でも崩れないこと */
  { id: 44, file_name: '260410_胎内第二発電所_容器弁用容器枠.png', mime_type: 'image/png', version: 1 },
];

async function mockApi(page) {
  const relations = [];
  let sugg = [...SUGG0];
  const calls = { addRelation: 0, thumb: 0 };
  await page.route('**/api/wn/**', r => r.fulfill({ json: { data: [] } }));
  await page.route('**/api/wn/files/1', r => r.fulfill({ json: { data: FILE } }));
  await page.route('**/api/wn/files/1/view*', r => r.fulfill({ json: { url: `http://127.0.0.1:${PORT}/__png` } }));
  await page.route('**/__png', r => r.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/wn/files/*/public-view*', r => r.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/wn/files/*/thumb*', r => { calls.thumb++; return r.fulfill({ contentType: 'image/png', body: PNG }); });
  await page.route('**/api/wn/files/1/relations/suggest', r =>
    r.fulfill({ json: { data: sugg.filter(s => !relations.some(x => x.id === s.id)) } }));
  await page.route('**/api/wn/files/1/relations', r => {
    if (r.request().method() === 'POST') {
      calls.addRelation++;
      const rid = JSON.parse(r.request().postData()).related_id;
      const s = SUGG0.find(x => x.id === rid);
      relations.push({ ...s, relation_id: 600 + rid });
      return r.fulfill({ json: { data: { id: 600 + rid } } });
    }
    return r.fulfill({ json: { data: relations } });
  });
  return calls;
}

const USER = JSON.stringify({
  id: 1, name: '平野', role: 'admin', email: 't@example.com', company_id: 1,
  apps: ['whatsno'], wn_extended_options_enabled: true, wn_storage_mode: 'personal',
});

async function openDetail(browser, viewport) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport });
  await ctx.addInitScript(u => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', u);
  }, USER);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const calls = await mockApi(page);
  await page.goto(`${BASE}/app/file-detail.html?id=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.relation-suggest-section .rel-card-suggest', { timeout: 8000 });
  await page.waitForTimeout(600);
  return { ctx, page, errors, calls };
}

(async () => {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    /* ── PC ── */
    const { ctx, page, errors, calls } = await openDetail(browser, { width: 1600, height: 1000 });
    const info = await page.evaluate(() => {
      const sec = document.querySelector('.relation-suggest-section');
      const cards = [...sec.querySelectorAll('.rel-card-suggest')];
      const grid = sec.querySelector('.rel-grid');
      return {
        count: cards.length,
        cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        imgs: cards.filter(c => c.querySelector('.rel-thumb img')).length,
        metas: cards.map(c => c.querySelector('.rel-meta')?.textContent || ''),
        label: sec.querySelector('.relation-suggest-label').textContent.replace(/\s+/g, ' ').trim(),
        dashed: getComputedStyle(cards[0]).borderTopStyle,
      };
    });
    check('候補が4件のカードで出る', info.count === 4, `count=${info.count}`);
    check('候補は2列', info.cols === 2, `cols=${info.cols}`);
    check('全カードにサムネ画像が入る', info.imgs === 4, `imgs=${info.imgs}, thumb要求=${calls.thumb}`);
    check('名前の下に理由が出る（旧APIは空）',
      JSON.stringify(info.metas) === JSON.stringify(['名前が近い', '名前が近い', '中身が近い', '']), JSON.stringify(info.metas));
    check('見出しに件数', /候補 4件/.test(info.label), info.label);
    check('候補は点線の枠', info.dashed === 'dashed', info.dashed);
    if (process.env.SHOT) await page.locator('#relationList').screenshot({ path: path.join(SHOTS, 'sug-pc.png') });

    /* 関連に追加 */
    const url0 = page.url();
    await page.click('.rel-card-suggest[data-id="43"] .suggest-add-btn');
    await page.waitForSelector('#relationList > .rel-grid .rel-card[data-id="43"]', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => ({
      rel: [...document.querySelectorAll('#relationList > .rel-grid .rel-card')].map(c => +c.dataset.id),
      sug: [...document.querySelectorAll('.rel-card-suggest')].map(c => +c.dataset.id),
      relImg: !!document.querySelector('#relationList > .rel-grid .rel-card[data-id="43"] .rel-thumb img'),
    }));
    check('「関連に追加」で詳細へ移らない', page.url() === url0, page.url());
    check('追加APIが1回呼ばれる', calls.addRelation === 1, `calls=${calls.addRelation}`);
    check('関連に入り、サムネも出る', after.rel.includes(43) && after.relImg, JSON.stringify(after));
    const relCols = await page.evaluate(() =>
      getComputedStyle(document.querySelector('#relationList > .rel-grid')).gridTemplateColumns.split(' ').length);
    check('関連カードも1列', relCols === 1, `cols=${relCols}`);
    check('候補から消える', !after.sug.includes(43) && after.sug.length === 3, JSON.stringify(after.sug));

    /* × で外す */
    await page.click('.rel-card-suggest[data-id="42"] .suggest-ignore-btn');
    await page.waitForTimeout(300);
    const after2 = await page.evaluate(() => [...document.querySelectorAll('.rel-card-suggest')].map(c => +c.dataset.id));
    check('「×」で候補から外れ、詳細へ移らない', page.url() === url0 && !after2.includes(42) && after2.length === 2, JSON.stringify(after2));
    if (process.env.SHOT) await page.locator('#relationList').screenshot({ path: path.join(SHOTS, 'sug-pc-after.png') });
    check('PCでJSエラーなし', errors.length === 0, errors.join(' | '));
    await ctx.close();

    /* ── 画面幅の境目ごとに、候補カードが崩れないか ── */
    const PROBE = () => {
      const cards = [...document.querySelectorAll('.rel-card-suggest')];
      const grid = document.querySelector('.relation-suggest-section .rel-grid');
      const bad = [];
      cards.forEach(c => {
        const btn = c.querySelector('.rel-suggest-add');
        if (btn.scrollWidth > btn.clientWidth + 1) bad.push('追加ボタンの文字切れ');
        const x = c.querySelector('.rel-suggest-ignore').getBoundingClientRect();
        const ext = c.querySelector('.rel-ext')?.getBoundingClientRect();
        if (ext && !(x.bottom <= ext.top || x.left >= ext.right)) bad.push('×と種別札が重なる');
        const cr = c.getBoundingClientRect();
        if (x.right > cr.right + 0.5) bad.push('×がはみ出す');
      });
      const lbl = cards[0].querySelector('.lbl-long').offsetParent ? '関連に追加' : '追加';
      return {
        cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        relCols: getComputedStyle(document.querySelector('#relationList > .rel-grid, #relationList > p') ).display === 'grid'
          ? getComputedStyle(document.querySelector('#relationList > .rel-grid')).gridTemplateColumns.split(' ').length : 0,
        w: Math.round(cards[0].getBoundingClientRect().width), lbl, bad: [...new Set(bad)],
        hscroll: document.documentElement.scrollWidth > window.innerWidth,
      };
    };
    for (const width of [1920, 1500, 1499, 1300, 1181, 1180, 1000, 861]) {
      const n = await openDetail(browser, { width, height: 900 });
      const r = await n.page.evaluate(PROBE);
      check(`幅${width}px: 候補2列・崩れなし`, r.cols === 2 && r.bad.length === 0 && !r.hscroll,
        `カード幅=${r.w}px 表示=「${r.lbl}」 ${r.bad.join(',')}`);
      if (process.env.SHOT && (width === 1181 || width === 1180 || width === 1920))
        await n.page.locator('#relationList').screenshot({ path: path.join(SHOTS, `sug-${width}.png`) });
      await n.ctx.close();
    }

    /* ── スマホ ── */
    const m = await openDetail(browser, { width: 390, height: 844 });
    const mi = await m.page.evaluate(() => {
      const cards = [...document.querySelectorAll('.rel-card-suggest')];
      const over = [];
      cards.forEach(c => {
        const cr = c.getBoundingClientRect();
        c.querySelectorAll('.rel-suggest-add, .rel-suggest-ignore').forEach(el => {
          const r = el.getBoundingClientRect();
          if (r.right > cr.right + 0.5 || r.left < cr.left - 0.5) over.push(el.className);
          if (el.scrollWidth > el.clientWidth + 1) over.push(el.className + '(文字)');
        });
      });
      return { over, hscroll: document.documentElement.scrollWidth > window.innerWidth, n: cards.length };
    });
    check('スマホでボタン・札がカードからはみ出さない', mi.n === 4 && mi.over.length === 0, JSON.stringify(mi.over));
    const mp = await m.page.evaluate(PROBE);
    check('スマホでも候補は2列・崩れなし', mp.cols === 2 && mp.bad.length === 0, `カード幅=${mp.w}px 表示=「${mp.lbl}」 ${mp.bad.join(',')}`);
    check('スマホで横スクロールが出ない', !mi.hscroll);
    if (process.env.SHOT) {
      await m.page.locator('.relation-suggest-section').scrollIntoViewIfNeeded();
      await m.page.locator('#relationList').screenshot({ path: path.join(SHOTS, 'sug-mobile.png') });
    }
    check('スマホでJSエラーなし', m.errors.length === 0, m.errors.join(' | '));
    await m.ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
  const ng = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - ng}/${results.length} PASS`);
  process.exit(ng ? 1 : 0);
})();
