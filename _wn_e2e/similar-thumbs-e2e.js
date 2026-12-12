/* ファイル詳細の「関連」「類似」と「関連ファイルを追加」の検索結果を、サムネ付き2列カード（B案）で出す検証
   （バックエンドなし・APIモック）

   確認すること:
   - 「関連・類似ファイル」の見出しが無い
   - 類似タブ: 2列カード・類似度バッジ・サムネが入る（サーバー保存サムネ→原画像の順。作れない形式はアイコンのまま）
   - サーバー保存サムネがあるファイルは原ファイル（public-view）を取りに行かない
   - 類似の🔗で関連付け → ✓になり、関連タブにカードが増える
   - 関連タブ: カードに解除ボタンがあり、押すと DELETE が飛ぶ
   - 「ファイルを関連付ける」の検索結果がサムネ付きカード（PCは3列）、押すと関連付けされる
   - スマホ幅でも横にはみ出さない／JSエラーが出ない

   実行: node _wn_e2e/similar-thumbs-e2e.js（WN_ROOT で worktree を指定可。SHOT=1 で shots/sim-*.png） */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const http = require('http');
const fs   = require('fs');
const path = require('path');

const ROOT = path.resolve(process.env.WN_ROOT || path.resolve(__dirname, '..'));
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
  id: 1, file_name: '見積依頼図面_MIM020-0002他_261211.png', mime_type: 'image/png', file_size: 2516582,
  version: 1, created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:00:00Z',
  uploader: { id: 1, name: '平野' }, tags: [], like_count: 0, liked: false, view_count: 1,
  approval_status: 'none', visibility: 'private', can_edit: true,
};
const row = (id, name, mime, extra = {}) => ({
  id, file_name: name, mime_type: mime, file_size: 1800000, version: 1,
  created_at: '2026-11-02T00:00:00Z', updated_at: '2026-11-02T00:00:00Z', ...extra,
});
const SIMILAR = [
  row(21, '06-0254見積依頼図面_天井枠.png', 'image/png', { similarity: 0.83, match: ['name'] }),
  row(22, '見積依頼図面_MIM020-0002他_250611.pdf', 'application/pdf', { similarity: 0.83, match: ['name', 'look'] }),
  row(23, '2161236-020BE_容器受金具_現物.jpg', 'image/jpeg', { similarity: 0.80, match: ['look'] }),
  row(24, '06-0195見積依頼_数量表.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { similarity: 0.78 }),
];
const SEARCH = [
  row(41, '見積依頼図面_MIM021-0004.pdf', 'application/pdf'),
  row(42, '見積依頼図面_IG-541_架台.png', 'image/png'),
  row(43, '見積依頼_現物写真.jpg', 'image/jpeg'),
  row(44, '見積回答_一覧.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
];
const SERVER_THUMB = new Set([22, 23, 41, 43]);   // 一覧で作られてサーバーに保存済みの想定

async function mockApi(page) {
  const relations = [ { ...row(31, '天井枠_改訂2.png', 'image/png'), relation_id: 501 } ];
  const calls = { add: [], del: [], publicView: new Set(), thumb: new Set() };
  await page.route('**/api/wn/**', r => r.fulfill({ json: { data: [] } }));
  await page.route('**/api/wn/files?**', r => r.fulfill({ json: { data: SEARCH, meta: { current_page: 1, last_page: 1, total: SEARCH.length } } }));
  await page.route('**/api/wn/files/1', r => r.fulfill({ json: { data: FILE } }));
  await page.route('**/api/wn/files/*/view*', r => r.fulfill({ json: { url: `http://127.0.0.1:${PORT}/__png` } }));
  await page.route('**/__png', r => r.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/wn/files/*/public-view*', r => {
    const id = Number(new URL(r.request().url()).pathname.split('/').slice(-2)[0]);
    calls.publicView.add(id);
    return r.fulfill({ contentType: 'image/png', body: PNG });
  });
  await page.route('**/api/wn/files/*/thumb*', r => {
    const id = Number(new URL(r.request().url()).pathname.split('/').slice(-2)[0]);
    calls.thumb.add(id);
    return SERVER_THUMB.has(id)
      ? r.fulfill({ contentType: 'image/jpeg', body: PNG })
      : r.fulfill({ status: 404, json: { message: 'not found' } });
  });
  await page.route('**/api/wn/files/1/similar', r => r.fulfill({ json: { data: SIMILAR } }));
  await page.route('**/api/wn/files/1/relations/suggest', r => r.fulfill({ json: { data: [] } }));
  await page.route('**/api/wn/files/1/relations/*', r => {
    if (r.request().method() === 'DELETE') {
      const rid = Number(new URL(r.request().url()).pathname.split('/').pop());
      calls.del.push(rid);
      const i = relations.findIndex(x => x.relation_id === rid);
      if (i >= 0) relations.splice(i, 1);
      return r.fulfill({ json: { ok: true } });
    }
    return r.fallback();
  });
  await page.route('**/api/wn/files/1/relations', r => {
    if (r.request().method() === 'POST') {
      const rid = JSON.parse(r.request().postData()).related_id;
      calls.add.push(rid);
      const s = [...SIMILAR, ...SEARCH].find(x => x.id === rid);
      relations.push({ ...s, relation_id: 600 + rid });
      return r.fulfill({ json: { data: { id: 600 + rid } } });
    }
    return r.fulfill({ json: { data: relations } });
  });
  return calls;
}

async function openDetail(browser, viewport) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport,
    ...(viewport.width < 500 ? { isMobile: true, hasTouch: true } : {}) });
  await ctx.addInitScript(() => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', JSON.stringify({
      id: 1, name: '平野', role: 'admin', email: 't@example.com', company_id: 1,
      apps: ['whatsno'], wn_extended_options_enabled: true, wn_storage_mode: 'personal',
    }));
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const calls = await mockApi(page);
  await page.goto(`${BASE}/app/file-detail.html?id=1`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.getElementById('topFileName').textContent.length > 0);
  await page.waitForTimeout(500);
  return { ctx, page, errors, calls };
}

const thumbState = (page, sel) => page.$$eval(sel, els => els.map(el => ({
  id: el.id, img: !!el.querySelector(':scope > img'),
  fit: el.querySelector(':scope > img')?.style.objectFit || '',
  icon: !!el.querySelector(':scope > i') && getComputedStyle(el.querySelector(':scope > i')).display !== 'none',
})));

(async () => {
  await new Promise(r => server.listen(PORT, r));
  const browser = await chromium.launch();

  /* ── PC ── */
  {
    const { ctx, page, errors, calls } = await openDetail(browser, { width: 1600, height: 1000 });

    const heading = await page.evaluate(() => [...document.querySelectorAll('.detail-right .fd-card-h')].map(e => e.textContent.trim()));
    check('「関連・類似ファイル」の見出しが無い', !heading.some(t => t.includes('関連・類似')), heading.join(' / '));
    check('コメントの見出しは残る', heading.some(t => t.includes('コメント')));

    await page.click('#tabSimilarBtn');
    await page.waitForFunction(() => document.querySelectorAll('#similarList .rel-thumb > img').length >= 3, null, { timeout: 8000 }).catch(() => {});
    const cards = await page.$$eval('#similarList .rel-card', els => els.map(e => e.getBoundingClientRect()).map(r => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) })));
    check('類似は4件のカード', cards.length === 4, `${cards.length}件`);
    check('2列に並ぶ（1・2枚目が同じ段、3枚目が次の段）', cards.length === 4 && cards[0].y === cards[1].y && cards[2].y > cards[0].y && cards[0].x < cards[1].x,
      JSON.stringify(cards));
    const pcts = await page.$$eval('#similarList .rel-pct', els => els.map(e => e.textContent.trim()));
    check('類似度がサムネ左上に出る', pcts.join(',') === '類似 83%,類似 83%,類似 80%,類似 78%', pcts.join(','));
    const exts = await page.$$eval('#similarList .rel-ext', els => els.map(e => e.textContent.trim()));
    check('種類ラベル(PNG/PDF/JPG/XLSX)が出る', exts.join(',') === 'PNG,PDF,JPG,XLSX', exts.join(','));
    const metas = await page.$$eval('#similarList .rel-meta', els => els.map(e => e.textContent.trim()));
    check('似ている理由が出る（理由が無い古い応答はサイズ）', metas[0] === '名前が近い' && metas[1] === '名前・見た目が近い' && metas[2] === '見た目が近い' && /MB|KB/.test(metas[3]), metas.join(' / '));

    const st = await thumbState(page, '#similarList .rel-thumb');
    const by = Object.fromEntries(st.map(s => [s.id, s]));
    check('PNG: 原画像でサムネが入る（白地に全体表示）', by['sim-thumb-21']?.img && by['sim-thumb-21'].fit === 'contain', JSON.stringify(by['sim-thumb-21']));
    check('PDF: サーバー保存サムネで入る', by['sim-thumb-22']?.img, JSON.stringify(by['sim-thumb-22']));
    check('PDF: 原ファイル(public-view)は取りに行かない', !calls.publicView.has(22), [...calls.publicView].join(','));
    check('JPG(写真): 枠いっぱい(cover)で入る', by['sim-thumb-23']?.img && by['sim-thumb-23'].fit === 'cover', JSON.stringify(by['sim-thumb-23']));
    check('作れない形式(XLSX・サーバーにも無い)はアイコンのまま', !by['sim-thumb-24']?.img && by['sim-thumb-24']?.icon, JSON.stringify(by['sim-thumb-24']));

    if (process.env.SHOT) await page.locator('.detail-right').screenshot({ path: path.join(SHOTS, 'sim-pc-similar.png') });

    /* 🔗で関連付け */
    await page.click('#similarList .rel-card[data-id="21"] button.rel-btn');
    await page.waitForTimeout(500);
    check('🔗を押すと関連付けのPOST（画面は移らない）', calls.add.includes(21) && /file-detail\.html\?id=1$/.test(page.url()), `${calls.add} ${page.url()}`);
    check('押したカードは✓（関連済み）になる', await page.locator('#similarList .rel-card[data-id="21"] .rel-btn.done').count() === 1);

    await page.click('#tabRelationBtn');
    await page.waitForTimeout(500);
    const relCards = await page.$$eval('#relationList .rel-card', els => els.map(e => e.dataset.id));
    check('関連タブに増える（カード表示）', relCards.join(',') === '31,21', relCards.join(','));
    const relSt = await thumbState(page, '#relationList .rel-thumb');
    check('関連タブのカードにもサムネ', relSt.every(s => s.img), JSON.stringify(relSt));
    check('関連タブのカードに解除ボタン', await page.locator('#relationList .rel-btn.del').count() === 2);

    if (process.env.SHOT) await page.locator('.detail-right').screenshot({ path: path.join(SHOTS, 'sim-pc-relation.png') });

    page.once('dialog', d => d.accept());
    await page.hover('#relationList .rel-card[data-id="31"]');
    await page.click('#relationList .rel-card[data-id="31"] .rel-btn.del');
    await page.waitForTimeout(500);
    check('解除ボタンで DELETE（画面は移らない）', calls.del.includes(501) && /id=1$/.test(page.url()), `${calls.del}`);
    check('解除したカードが消える', await page.locator('#relationList .rel-card[data-id="31"]').count() === 0);

    /* 関連ファイルを追加（検索） */
    await page.click('#addRelationBtn');
    await page.fill('#relationSearchInput', '見積');
    await page.waitForSelector('#relationSearchResults .rel-card', { timeout: 5000 });
    await page.waitForTimeout(800);
    const sCards = await page.$$eval('#relationSearchResults .rel-card', els => els.map(e => e.getBoundingClientRect()).map(r => Math.round(r.top)));
    check('検索結果がカードで出る', sCards.length === 4, `${sCards.length}件`);
    check('PCは3列', sCards[0] === sCards[1] && sCards[1] === sCards[2] && sCards[3] > sCards[0], sCards.join(','));
    const sSt = await thumbState(page, '#relationSearchResults .rel-thumb');
    check('検索結果にもサムネ（PDF・PNG・JPG）', sSt.filter(s => s.img).length === 3, JSON.stringify(sSt));
    if (process.env.SHOT) await page.locator('#relationModal .modal').screenshot({ path: path.join(SHOTS, 'sim-pc-modal.png') });
    await page.click('#relationSearchResults .rel-card[data-id="42"]');
    await page.waitForTimeout(600);
    check('検索結果のカードを押すと関連付けされモーダルが閉じる', calls.add.includes(42) && await page.locator('#relationModal.hidden').count() === 1, `${calls.add}`);

    check('JSエラーなし(PC)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  /* ── スマホ ── */
  {
    const { ctx, page, errors } = await openDetail(browser, { width: 390, height: 844 });
    await page.evaluate(() => document.getElementById('tabSimilarBtn').scrollIntoView());
    await page.tap('#tabSimilarBtn');
    await page.waitForTimeout(1200);
    const m = await page.evaluate(() => {
      const cs = [...document.querySelectorAll('#similarList .rel-card')].map(e => e.getBoundingClientRect());
      return { n: cs.length, sameRow: cs[0] && cs[1] && Math.round(cs[0].top) === Math.round(cs[1].top),
               w: cs[0] ? Math.round(cs[0].width) : 0, maxRight: Math.max(...cs.map(r => r.right)),
               vw: innerWidth, scroll: document.documentElement.scrollWidth };
    });
    check('スマホでも2列', m.n === 4 && m.sameRow && m.w >= 130, JSON.stringify(m));
    check('スマホで横にはみ出さない', m.maxRight <= m.vw && m.scroll <= m.vw, JSON.stringify(m));
    check('スマホでは解除ボタンが常に見える（触れる前提）', await page.evaluate(() => {
      document.getElementById('tabRelationBtn').click();
      const b = document.querySelector('#relationList .rel-btn.del');
      return b && getComputedStyle(b).opacity === '1';
    }));
    if (process.env.SHOT) {
      await page.evaluate(() => document.getElementById('tabSimilarBtn').click());
      await page.waitForTimeout(300);
      await page.locator('.detail-right .fd-card').first().screenshot({ path: path.join(SHOTS, 'sim-mobile.png') });
    }
    check('JSエラーなし(スマホ)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  await browser.close();
  server.close();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
