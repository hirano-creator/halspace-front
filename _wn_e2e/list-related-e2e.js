/* 一覧（リスト表示）の関連資料の検証

   確認すること:
   - 画面幅ごとに並ぶ枚数が変わり、名前・関連資料・コメントが重ならない／はみ出さない
   - 関連付け済み→候補の順。候補は「＋関連」で関連付けでき、相手の行にも反映される
   - カードはその資料の詳細、行の余白はその行の詳細を開く。選択モード中は行の選択になる
   - 「ほか○件」の小窓が画面内に収まり、Esc・外側クリックで閉じる
   - API が失敗したら欄ごと消えて元の一覧に戻る
   - 60行あっても、見えている近くの分だけ20件ずつ取りに行く

   実行: node _wn_e2e/list-related-e2e.js
   別の作業ツリーを見るとき: WN_ROOT=<my-programming相当のパス> node _wn_e2e/list-related-e2e.js
   ONLY=0,2 で一部だけ（jobs の番号）
   SHOT=1 で shots/list-related-*.png を保存 */
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require(process.env.PW || '../_aa_e2e/node_modules/playwright-core');
const ROOT  = path.resolve(process.env.WN_ROOT || path.join(__dirname, '..'));
const SHOTS = process.env.SHOT_DIR || path.join(__dirname, 'shots');
const MIME  = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.json':'application/json' };

let ng = 0;
const check = (name, ok, detail = '') => { if (!ok) ng++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail !== '' ? ' — ' + detail : ''}`); };
const WAIT = 8000;   // 待ちすぎて全体が長引かないように

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});

const file = (id, name, o = {}) => ({
  id, file_name: name, file_size: 123456, mime_type: '', version: 1,
  created_at: new Date(Date.now() - 86400e3).toISOString(), updated_at: '2026-12-01T00:00:00Z',
  uploader: { id: 1, name: '平野' }, tags: [], like_count: 0, liked: false, view_count: 1, comment_count: 0,
  approval_status: 'none', visibility: 'private', owner_user_id: 1, can_edit: true, folder_id: null, ...o });
const FILES = [
  file(1, 'DMW1504-01D_ケーブル受金物_見積回答.pdf'),
  file(2, 'ケーブル受金物1000J_DMW1504-01D.tif'),
  file(3, 'MIM020-0002_天井枠_とても長い名前のファイルでも二行までに収まることを確かめるための図面_rev3.pdf'),
  file(4, '朝礼メモ.docx'),
  file(5, '<img src=x onerror=window.__xss=1>.pdf'),
];
const EXTRA = [file(11, 'DMW1504-01D_ケーブル受金物.step'), file(12, '見積依頼_DMW1504-01D.xlsx'), file(13, 'DMW1504-02D_ケーブル受金物.pdf'), file(14, 'ケーブル受金物_現物.jpg')];
const byId = id => [...FILES, ...EXTRA].find(f => f.id === id);
const item = (id, linked) => ({ ...byId(id), linked: !!linked, match: ['name'] });
const related = () => ({
  1: [item(2, 1), item(11), item(12), item(13), item(14)],
  2: [item(1, 1), item(11), item(13)],
  3: [item(5)], 4: [], 5: [item(3)],
});
const svg = id => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="283"><rect width="400" height="283" fill="#fff"/><path d="M40 60h260v40L160 150 110 200H40z" fill="none" stroke="#223" stroke-width="3"/><text x="300" y="260" font-size="24">${id}</text></svg>`;

(async () => {
  await new Promise(r => server.listen(0, r));
  const BASE = `http://127.0.0.1:${server.address().port}`;

  async function open(browser, { w, h = 900, mobile = false, files = FILES, relStatus = 200, url = '/whatsno/app/dashboard.html' }) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await ctx.addInitScript(() => {
      sessionStorage.setItem('space_token', 'mock-token-e2e');
      sessionStorage.setItem('space_user', JSON.stringify({ id: 1, name: '平野', email: 't@example.com', role: 'admin', company: 'テスト社', company_id: 1, apps: ['whatsno'], wn_storage_mode: 'personal' }));
    });
    const calls = { related: [], post: [] }, errors = [];
    await ctx.route('**/api/**', route => {
      const u = new URL(route.request().url()), p = u.pathname;
      const j = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (p.endsWith('/wn/files/related')) {
        const ids = u.searchParams.get('ids').split(',').map(Number); calls.related.push(ids);
        const r = related();
        return j({ data: Object.fromEntries(ids.map(i => [i, r[i] ?? []])) }, relStatus);
      }
      if (/\/relations$/.test(p) && route.request().method() === 'POST') { calls.post.push([p, route.request().postDataJSON()]); return j({ data: { relation_id: 9 } }, 201); }
      const t = p.match(/\/files\/(\d+)\/thumb$/);
      if (t) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg(t[1]) });
      if (p.endsWith('/wn/files')) return j({ data: files, meta: { current_page: 1, last_page: 1, per_page: 60, total: files.length, storage_mode: 'personal' } });
      if (p.endsWith('/wn/settings')) return j({ data: { storage_mode: 'personal', my_private_count: 3 } });
      const one = p.match(/\/wn\/files\/(\d+)$/); if (one) return j({ data: byId(+one[1]) });
      if (/view|preview|download/.test(p)) return route.fulfill({ status: 404, body: '' });
      return j({ data: [] });
    });
    const page = await ctx.newPage(); page.setDefaultTimeout(WAIT);
    page.on('pageerror', e => { if (!/pdf|PDF/.test(e.message)) errors.push(e.message); });
    page.on('dialog', d => d.dismiss());
    await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
    return { ctx, page, calls, errors };
  }
  const shot = async (page, name) => { if (process.env.SHOT) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `list-related-${name}.png`) }); } };
  /* channel:'chrome' では並行実行中にクリックがページへ届かないことがある（document にも来ない）。
     そこで要素を直接クリックし、代わりに「中心がほかの要素に隠れていない」ことを毎回確かめる */
  const press = async (page, sel) => {
    await page.waitForSelector(sel);
    const covered = await page.evaluate(s => {
      const el = document.querySelector(s); el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const b = el.getBoundingClientRect(), top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      const bad = !(top && el.contains(top)); if (!bad) top.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return bad ? (top?.className || 'なし') : '';
    }, sel);
    if (covered) check(`押せる: ${sel}`, false, `${covered} に隠れている`);
  };
  /* 初期化が終わる前（ボタンの準備前）に押すと効かないので、目印を待つ */
  const toList = async page => {
    await page.waitForFunction(() => window.__wnDashboardReady);
    if (!(await page.locator('#listArea').isVisible())) await press(page, '#viewList');
  };

  /* 行の中で 名前・関連・コメント が重ならず、カードが欄からはみ出していないか */
  const overlaps = page => page.evaluate(() => [...document.querySelectorAll('.file-row')].flatMap(row => {
    const q = s => row.querySelector(s)?.getBoundingClientRect(), out = [];
    const rel = q('.file-row-related'), cmt = q('.file-row-comments'), name = q('.file-row-name');
    if (name.right > rel.left + 1) out.push('name>rel');
    if (cmt?.width && rel.right > cmt.left + 1) out.push('rel>cmt');
    if (row.scrollWidth > row.clientWidth + 1) out.push('row');
    row.querySelectorAll('.rowrel-card,.rowrel-more,.rowrel-head').forEach(c => { if (c.getBoundingClientRect().right > rel.right + 1) out.push('card'); });
    row.querySelectorAll('.file-row-meta > *').forEach(c => { const b = c.getBoundingClientRect(); if (b.width && b.right > name.right + 1) out.push('meta'); });
    if (name.width < 200) out.push('name' + Math.round(name.width));
    return out;
  }));

  async function pc(b, w, want) {
    const t = `PC ${w}px`, { ctx, page, calls, errors } = await open(b, { w });
    await toList(page);
    await page.waitForSelector('#row-related-4 .rowrel-none');
    await page.waitForFunction(() => document.querySelectorAll('#row-related-1 .rowrel-thumb img').length === document.querySelectorAll('#row-related-1 .rowrel-card').length);
    const n = await page.locator('#row-related-1 .rowrel-card').count();
    check(`${t}: 5件の行に${want}枚`, n === want, n);
    const o = await overlaps(page); check(`${t}: 重なり・はみ出しなし`, !o.length, o.join(','));
    const lefts = await page.evaluate(() => new Set([...document.querySelectorAll('.file-row-related')].map(e => Math.round(e.getBoundingClientRect().left))).size);
    check(`${t}: 欄の左端が全行そろう`, lefts === 1);
    await shot(page, w);
    if (w === 1900) {
      check('取得は1回にまとまる', calls.related.length === 1, JSON.stringify(calls.related));
      check('関連付け済みが先頭で実線', !(await page.locator('#row-related-1 .rowrel-card').first().getAttribute('class')).includes('is-suggest'));
      check('見出しに件数と候補数', (await page.textContent('#row-related-1 .rowrel-head')) === '関連資料 5件（うち候補4件）', await page.textContent('#row-related-1 .rowrel-head'));
      check('ファイル名はエスケープされる', !(await page.evaluate(() => window.__xss)) && (await page.textContent('#row-related-3 .rowrel-name')).includes('<img'));
    }
    /* 小窓 */
    await press(page, '#row-related-1 [data-rel-more]');
    const box = await page.locator('.rowrel-pop').boundingBox();
    check(`${t}: 小窓に全5件・画面内`, await page.locator('.rowrel-pop .rowrel-card').count() === 5 && box.x >= 0 && box.y >= 0 && box.x + box.width <= w && box.y + box.height <= 900);
    await shot(page, w + '-pop');
    check(`${t}: 押しても詳細へ移らない`, page.url().includes('dashboard.html'));
    if (w === 1900) {
      await press(page, '.rowrel-pop [data-rel-add="13"]');
      await page.waitForFunction(() => document.querySelectorAll('.rowrel-pop .is-suggest').length === 3);
      check('小窓から関連付け（POSTの中身）', JSON.stringify(calls.post) === '[["/api/wn/files/1/relations",{"related_id":13}]]', JSON.stringify(calls.post));
      check('行の側も更新される', (await page.textContent('#row-related-1 .rowrel-head')).includes('うち候補3件'));
      await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); check('Escで閉じる', await page.locator('.rowrel-pop').count() === 0);
      await press(page, '#row-related-1 [data-rel-more]'); await page.evaluate(() => document.getElementById('areaTitle').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      check('外側クリックで閉じる', await page.locator('.rowrel-pop').count() === 0);
      /* 行のカードから関連付け → 相手(3)の行にも反映 */
      await press(page, '#row-related-5 [data-rel-add="3"]');
      await page.waitForSelector('#row-related-5 .rowrel-card:not(.is-suggest)');
      check('相手の行も関連付け済みになる', await page.locator('#row-related-3 .is-suggest').count() === 0);
      /* 選択モード */
      await press(page, '#selectModeBtn'); await press(page, '#row-related-2 .rowrel-card a');
      check('選択モード中は行の選択になる', page.url().includes('dashboard.html') && await page.evaluate(() => selectedIds.has?.('2') || [...selectedIds].map(String).includes('2')));
      await page.evaluate(() => { document.getElementById('selectModeBtn').click(); });
      /* 幅を変えると枚数が変わる */
      await page.setViewportSize({ width: 1366, height: 900 }); await page.waitForTimeout(400);
      const o2 = await overlaps(page); check('幅を縮めても崩れない', !o2.length, o2.join(','));
      await page.setViewportSize({ width: 1900, height: 900 }); await page.waitForTimeout(400);
      /* 遷移 */
      await press(page, '#row-related-1 .rowrel-card a'); await page.waitForURL(/file-detail\.html\?id=2$/);
      check('カードはその資料の詳細を開く', true);
      await page.goBack({ waitUntil: 'domcontentloaded' }); await toList(page); await page.waitForSelector('#row-related-4 .rowrel-pick');
      await press(page, '#row-related-4 .rowrel-pick'); await page.waitForURL(/file-detail\.html\?id=4/);
      await page.waitForSelector('#relationModal:not(.hidden)');
      check('「ファイルを関連付ける」で選ぶ画面が開く', !page.url().includes('relate'), page.url().split('/').pop());
    }
    check(`${t}: JSエラーなし`, !errors.length, errors.join(' | '));
    await ctx.close();
  }

  const jobs = [
    b => pc(b, 1900, 3), b => pc(b, 1366, 2),
    async b => {   // 1枚も置けない〜置ける境目でも崩れない
      for (const w of [1500, 1280, 1100, 1030, 900, 768]) {
        const { ctx, page, errors } = await open(b, { w }); await toList(page); await page.waitForSelector('#row-related-4 .rowrel-none');
        const o = await overlaps(page), n = await page.locator('#row-related-1 .rowrel-card').count();
        check(`幅 ${w}px: 崩れなし`, !o.length && !errors.length, `${n}枚 ${o.join(',')}${errors.join()}`); await shot(page, w); await ctx.close();
      }
    },
    async b => {
      const { ctx, page, errors } = await open(b, { w: 390, h: 844, mobile: true }); await toList(page);
      await page.waitForSelector('#row-related-1 .rowrel-thumb img', { state: 'attached' });
      check('スマホ: 5件すべて横送りで見られる', await page.locator('#row-related-1 .rowrel-card').count() === 5 && await page.evaluate(() => { const c = document.querySelector('#row-related-1 .rowrel-cards'); return c.scrollWidth > c.clientWidth; }));
      check('スマホ: ページが横にはみ出さない', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator('#row-related-1').scrollIntoViewIfNeeded(); await page.waitForTimeout(200); await shot(page, 390);
      await press(page, '#row-related-1 [data-rel-add="11"]'); await page.waitForFunction(() => document.querySelectorAll('#row-related-1 .is-suggest').length === 3);
      check('スマホ: タップで関連付け', page.url().includes('dashboard.html'));
      check('スマホ: JSエラーなし', !errors.length, errors.join(' | ')); await ctx.close();
    },
    async b => {
      const { ctx, page, calls, errors } = await open(b, { w: 1900, relStatus: 500 }); await toList(page);
      await page.waitForSelector('#listArea.rowrel-off');
      check('API失敗: 欄を消して元の一覧のまま', await page.locator('.file-row-related').first().isHidden() && !errors.length, `${calls.related.length}回 ${errors.join()}`); await ctx.close();
    },
    async b => {
      const many = Array.from({ length: 60 }, (_, i) => file(100 + i, `図面${i}.pdf`));
      const { ctx, page, calls } = await open(b, { w: 1900, files: many }); await toList(page); await page.waitForSelector('#row-related-100 .rowrel-none');
      await page.waitForTimeout(500); const first = calls.related.flat().length;
      check('60行: 最初は近くの分だけ', first < 30, `${first}件`);
      await page.evaluate(() => { const a = document.getElementById('listArea'); a.scrollTop = a.scrollHeight; }); await page.waitForSelector('#row-related-159 .rowrel-none');
      check('60行: 下まで送ると続きを取る・1回20件まで・重複なし', calls.related.every(c => c.length <= 20) && new Set(calls.related.flat()).size === calls.related.flat().length, calls.related.map(c => c.length).join('+')); await ctx.close();
    },
    async b => {   // グリッド表示では取りに行かない → リストに切り替えたら取る
      const { ctx, page, calls } = await open(b, { w: 1900 }); await toList(page); await press(page, '#viewGrid'); await page.waitForTimeout(200);
      await page.reload(); await page.waitForSelector('.file-card'); await page.waitForTimeout(400); calls.related.length = 0;
      await page.reload(); await page.waitForSelector('.file-card'); await page.waitForTimeout(400);
      const before = calls.related.length; await press(page, '#viewList'); await page.waitForSelector('#row-related-4 .rowrel-none');
      check('グリッドでは取得せず、リストへ切り替えると出る', before === 0 && calls.related.length === 1, `${before}→${calls.related.length}`); await ctx.close();
    },
  ];
  /* 同時に動かすのは3つまで（多すぎるとメモリ不足でページが落ちる）。
     ブラウザは項目ごとに分ける（1つを使い回すと、重い画面のあとに Page crashed になることがある） */
  const only = process.env.ONLY?.split(',').map(Number);
  const queue = jobs.filter((_, i) => !only || only.includes(i));
  await Promise.all([1, 2, 3].map(async () => {
    while (queue.length) {
      const job = queue.shift(), b = await chromium.launch({ channel: 'chrome' });
      await job(b).catch(e => check('途中で停止', false, e.message.split('\n').slice(0, 4).join(' ')));
      await b.close();
    }
  }));
  server.close();
  console.log(ng ? `\n${ng}件 失敗` : '\nすべて合格'); process.exit(ng ? 1 : 0);
})();
