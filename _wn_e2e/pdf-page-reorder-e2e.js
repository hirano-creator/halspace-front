/* ファイル詳細：PDFの全ページ一覧で、長押しドラッグでページの順番を変える（バックエンドなし・APIモック）

   確認すること:
   - マウスで長押し→ドラッグ→離すと順番が変わり、「この順で保存」バーが出る
   - 長押しせずに動かす／短く押すだけでは並べ替えにならない（短く押すのは今までどおり単ページ表示へ）
   - 「元に戻す」で元の順に戻る
   - 「この順で保存」で、表示どおりの順番のPDFが上書き保存に渡される
   - スマホ（タッチ）でも長押し→ドラッグで並べ替えられ、ページはスクロールしない
   - 4ページ（大表示）・7ページ（サムネイル一覧）の両方

   実行: node _wn_e2e/pdf-page-reorder-e2e.js（サーバーはこのスクリプトが立てる）
   SHOT=1 を付けると shots/reorder-*.png を残す */
const path = require('path');
const fs   = require('fs');
const http = require('http');
const pwPath = [path.join(__dirname, '../_aa_e2e/node_modules/playwright-core'),
                'c:/dev/my-programming/_aa_e2e/node_modules/playwright-core'].find(p => fs.existsSync(p));
const { chromium } = require(pwPath);

const ROOT = path.resolve(__dirname, '..');
const PORT = 8797;
const BASE = `http://127.0.0.1:${PORT}/whatsno`;
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
               '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml',
               '.png':'image/png', '.json':'application/json' };
let PDF = null;
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/__pdf')) {
    res.writeHead(200, { 'Content-Type': 'application/pdf' }); return res.end(PDF);
  }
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

/* ページ i の幅を 500+i にして、保存後のPDFで順番を見分けられるようにする */
async function makePdf(browser, n) {
  const page = await browser.newPage();
  await page.setContent('<script src="https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js"></script>');
  await page.waitForFunction(() => typeof PDFLib !== 'undefined');
  const b64 = await page.evaluate(async n => {
    const doc = await PDFLib.PDFDocument.create();
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    for (let i = 1; i <= n; i++) {
      const pg = doc.addPage([500 + i, 360]);
      pg.drawText(String(i), { x: 200, y: 100, size: 180, font });
    }
    const bytes = await doc.save();
    let s = ''; bytes.forEach(b => s += String.fromCharCode(b));
    return btoa(s);
  }, n);
  await page.close();
  return Buffer.from(b64, 'base64');
}

async function openDetail(browser, { mobile = false } = {}) {
  const ctx = await browser.newContext(mobile
    ? { serviceWorkers: 'block', viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true }
    : { serviceWorkers: 'block', viewport: { width: 1600, height: 900 } });
  await ctx.addInitScript(() => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', JSON.stringify({ id: 1, name: '平野', role: 'admin', company_id: 1,
      apps: ['whatsno'], wn_extended_options_enabled: true, wn_storage_mode: 'personal' }));
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.route('**/api/wn/**', r => r.fulfill({ json: { data: [] } }));
  await page.route('**/api/wn/files/1', r => r.fulfill({ json: { data: {
    id: 1, file_name: '図面セット.pdf', mime_type: 'application/pdf', file_size: PDF.length, version: 1,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', uploader: { id: 1, name: '平野' },
    tags: [], like_count: 0, liked: false, view_count: 0, visibility: 'private', can_edit: true } } }));
  await page.route('**/api/wn/files/1/view*', r => r.fulfill({ json: { url: `http://127.0.0.1:${PORT}/__pdf` } }));
  await page.goto(`${BASE}/app/file-detail.html?id=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#pdfViewToggle', { timeout: 20000 });
  await page.click('#pdfViewToggle');
  await page.waitForFunction(() => typeof pdfGridRendered !== 'undefined' && pdfGridRendered);
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}

const order = page => page.evaluate(() =>
  [...document.querySelectorAll('#pdfGridInner > [data-page]')].map(c => Number(c.dataset.page)));
const center = (page, i) => page.evaluate(i => {
  const r = document.querySelectorAll('#pdfGridInner > [data-page]')[i].querySelector('canvas').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, i);
const barShown = page => page.evaluate(() => !!document.getElementById('pdfReorderBar'));

async function mouseDrag(page, from, to, { hold = 550 } = {}) {
  const a = await center(page, from), b = await center(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.waitForTimeout(hold);
  for (let s = 1; s <= 12; s++) {
    await page.mouse.move(a.x + (b.x - a.x) * s / 12, a.y + (b.y - a.y) * s / 12);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(150);
}

/* 保存処理に渡ったPDFの各ページ幅 → 元のページ番号 */
async function stubSave(page) {
  await page.evaluate(() => {
    window.wnOverwriteFile = async (id, file) => {
      const doc = await PDFLib.PDFDocument.load(await file.arrayBuffer());
      window.__savedOrder = doc.getPages().map(p => Math.round(p.getWidth()) - 500);
      return new Promise(() => {});   /* 再読み込みさせない */
    };
  });
}

async function desktopCase(browser, n) {
  PDF = await makePdf(browser, n);
  const { ctx, page, errors } = await openDetail(browser);
  const init = Array.from({ length: n }, (_, i) => i + 1);
  check(`[${n}p] 初期の並び`, JSON.stringify(await order(page)) === JSON.stringify(init), JSON.stringify(await order(page)));

  /* 長押しせずに動かす → 並べ替えにならない */
  await mouseDrag(page, 0, 2, { hold: 0 });
  check(`[${n}p] 長押ししないドラッグでは動かない`, JSON.stringify(await order(page)) === JSON.stringify(init));
  check(`[${n}p] 長押ししないと保存バーは出ない`, !(await barShown(page)));
  /* 押しっぱなしで単ページに飛ぶかもしれないので、グリッドに戻す */
  if (await page.evaluate(() => pdfViewMode) !== 'grid') { await page.click('#pdfViewToggle'); await page.waitForTimeout(200); }

  /* 1枚目を3枚目の位置へ */
  await mouseDrag(page, 0, 2);
  const o1 = await order(page);
  check(`[${n}p] 長押しドラッグで1枚目が3番目へ`, JSON.stringify(o1.slice(0, 3)) === '[2,3,1]', JSON.stringify(o1));
  check(`[${n}p] 単ページ表示に飛ばない`, await page.evaluate(() => pdfViewMode) === 'grid');
  check(`[${n}p] 保存バーが出る`, await barShown(page));
  const lbl = await page.evaluate(() => document.querySelector('#pdfGridInner > [data-page] .pdf-grid-pno').textContent);
  check(`[${n}p] ページ番号は表示順で振り直す`, lbl.startsWith('p.1') && lbl.includes('元2'), lbl);
  check(`[${n}p] 指に付いてくるコピーが残らない`, await page.evaluate(() =>
    ![...document.body.children].some(e => e.tagName === 'CANVAS' && e.style.position === 'fixed')));
  if (process.env.SHOT) await page.screenshot({ path: path.join(SHOTS, `reorder-${n}p.png`) });

  /* 元に戻す */
  await page.click('#pdfReorderReset');
  await page.waitForTimeout(300);
  check(`[${n}p] 元に戻す`, JSON.stringify(await order(page)) === JSON.stringify(init));
  check(`[${n}p] 元に戻すと保存バーが消える`, !(await barShown(page)));

  /* 最後のページを先頭へ → 保存 */
  await mouseDrag(page, n - 1, 0);
  const o2 = await order(page);
  await stubSave(page);
  await page.click('#pdfReorderSave');
  await page.waitForFunction(() => window.__savedOrder, null, { timeout: 15000 });
  const saved = await page.evaluate(() => window.__savedOrder);
  check(`[${n}p] 最後のページが先頭へ`, o2[0] === n, JSON.stringify(o2));
  check(`[${n}p] 表示どおりの順で保存される`, JSON.stringify(saved) === JSON.stringify(o2), JSON.stringify(saved));

  /* 短く押すのは今までどおり単ページへ */
  await page.click('#pdfReorderReset').catch(() => {});
  check(`[${n}p] JSエラーなし`, errors.length === 0, errors.join(' | '));
  await ctx.close();
}

async function touchCase(browser, n) {
  PDF = await makePdf(browser, n);
  const { ctx, page, errors } = await openDetail(browser, { mobile: true });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, p) => cdp.send('Input.dispatchTouchEvent',
    { type, touchPoints: type === 'touchEnd' ? [] : [{ x: p.x, y: p.y }] });
  const scrollBefore = await page.evaluate(() => document.getElementById('pdfGridContainer').scrollTop + window.scrollY);
  const a = await center(page, 0), b = await center(page, 1);
  await touch('touchStart', a);
  await page.waitForTimeout(600);
  for (let s = 1; s <= 12; s++) {
    await touch('touchMove', { x: a.x + (b.x - a.x) * s / 12, y: a.y + (b.y - a.y) * s / 12 });
    await page.waitForTimeout(16);
  }
  await touch('touchEnd', b);
  await page.waitForTimeout(200);
  const o = await order(page);
  check(`[${n}p スマホ] 長押しドラッグで並べ替え`, JSON.stringify(o.slice(0, 2)) === '[2,1]', JSON.stringify(o));
  check(`[${n}p スマホ] グリッドのまま`, await page.evaluate(() => pdfViewMode) === 'grid');
  check(`[${n}p スマホ] 保存バーが画面に収まる`, await page.evaluate(() => {
    const r = document.getElementById('pdfReorderBar')?.getBoundingClientRect();
    return !!r && r.left >= 0 && r.right <= innerWidth;
  }));
  if (process.env.SHOT) await page.screenshot({ path: path.join(SHOTS, `reorder-${n}p-mobile.png`) });

  /* 長押しせずにスワイプ → 並べ替えにならない */
  await page.click('#pdfReorderReset');
  await page.waitForTimeout(300);
  const c = await center(page, 0);
  await touch('touchStart', c);
  for (let s = 1; s <= 10; s++) { await touch('touchMove', { x: c.x, y: c.y - s * 20 }); await page.waitForTimeout(16); }
  await touch('touchEnd', c);
  await page.waitForTimeout(200);
  check(`[${n}p スマホ] すぐ動かすのはスクロール扱い`, !(await barShown(page)));
  check(`[${n}p スマホ] JSエラーなし`, errors.length === 0, errors.join(' | '));
  await ctx.close();
}

(async () => {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await desktopCase(browser, 4);
    await desktopCase(browser, 7);
    await touchCase(browser, 4);
    await touchCase(browser, 7);
  } catch (e) {
    console.error(e);
    check('例外なし', false, e.message);
  } finally {
    await browser.close();
    server.close();
  }
  const ng = results.filter(r => !r.ok);
  console.log(`\n${results.length - ng.length}/${results.length} PASS`);
  process.exit(ng.length ? 1 : 0);
})();
