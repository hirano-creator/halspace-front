/* What'sNo 一覧の「フォルダーを選んで保存」のE2E検証（バックエンドなし・APIモック）
   フォルダー選択画面は自動操作できないので、showDirectoryPicker をブラウザ内の仮フォルダー（OPFS）に差し替え、
   実際に書き込んで読み戻す。WN_BASE でサーバーを変えられる */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const path = require('path');
const fs = require('fs');

const ORIGIN = process.env.WN_BASE || 'http://127.0.0.1:8765';
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, total = 0;
function check(name, ok, detail = '') {
  total++; if (ok) pass++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ' — ' + detail : ''}`);
}

async function open(browser, { ctxOpts = {}, picker = true } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1500, height: 900 }, ...ctxOpts });
  await ctx.addInitScript(picker => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', JSON.stringify({ id: 1, name: 'テスト', role: 'admin', email: 't@example.com', wn_extended_options_enabled: true }));
    if (!picker) { delete window.showDirectoryPicker; return; }
    window.showDirectoryPicker = async opts => {
      window.__pickerOpts = opts;
      window.__activation = navigator.userActivation.isActive;
      if (window.__cancel) throw new DOMException('cancel', 'AbortError');
      return (await navigator.storage.getDirectory()).getDirectoryHandle('図面', { create: true });
    };
  }, picker);
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGE ERROR:', e.message));
  await page.route('**/api/wn/**', r => r.fulfill({ json: { data: [] } }));
  for (const id of [1, 2, 3, 4, 5]) {
    await page.route(`**/api/wn/files/${id}/view`, r => r.fulfill({ json: { url: `${ORIGIN}/__save_${id}` } }));
    await page.route(`**/__save_${id}`, r => id === 5 ? r.fulfill({ status: 500, body: 'x' })
      : r.fulfill({ contentType: 'application/octet-stream', body: `body-${id}` }));
  }
  await page.goto(`${ORIGIN}/whatsno/app/dashboard.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    window.__toasts = [];
    const t = window.wnShowToast;
    window.wnShowToast = (m, k) => { window.__toasts.push([m, k]); return t(m, k); };
    allFiles = [['1', 'a.pdf'], ['2', 'b.dxf'], ['3', 'c.xlsx'], ['4', 'a.pdf'], ['5', 'ng.pdf']]
      .map(([id, file_name]) => ({ id, file_name, mime_type: '', size: 10, updated_at: '2026-07-01', tags: [] }));
    renderFiles();
    if (!selectMode) toggleSelectMode();
  });
  return { ctx, page };
}

const reset = (page, seed) => page.evaluate(async seed => {
  window.__toasts.length = 0;
  const root = await navigator.storage.getDirectory();
  await root.removeEntry('図面', { recursive: true }).catch(() => {});
  const d = await root.getDirectoryHandle('図面', { create: true });
  for (const n of seed) { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write('old'); await w.close(); }
}, seed);
const files = page => page.evaluate(async () => {
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('図面', { create: true });
  const out = {};
  for await (const [n, h] of d.entries()) out[n] = await (await h.getFile()).text();
  return out;
});
const select = (page, ids) => page.evaluate(ids => { [...selectedIds].forEach(toggleMergeSelect); ids.forEach(toggleMergeSelect); }, ids);
async function save(page) {
  await page.click('#mabOutLabel');
  await page.click('#saveDirSelBtn');
  await page.waitForFunction(() => !downloadBusy, null, { timeout: 15000 });
  return page.evaluate(() => ({ toasts: window.__toasts, label: document.getElementById('mabOutLabel').textContent }));
}
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) });
  const { ctx, page } = await open(browser);

  check('未選択では無効', await page.evaluate(() => document.getElementById('saveDirSelBtn').disabled));
  await select(page, ['1', '2', '3']);
  await page.click('#mabOutLabel');
  await page.screenshot({ path: path.join(SHOTS, 'save-to-folder-menu.png') });
  await page.keyboard.press('Escape');

  await reset(page, []);
  let r = await save(page), f = await files(page);
  check('3件がファイルのまま保存される', same(f, { 'a.pdf': 'body-1', 'b.dxf': 'body-2', 'c.xlsx': 'body-3' }), JSON.stringify(f));
  check('完了の知らせにフォルダー名、ボタンは「出力」に戻る', r.toasts.some(([m, k]) => m === '3件を「図面」フォルダーに保存しました' && k === 'success') && r.label === '出力', JSON.stringify(r));
  const p = await page.evaluate(() => ({ o: window.__pickerOpts, a: window.__activation }));
  check('クリック直後に書き込み許可つきで開く', p.a && p.o.mode === 'readwrite', JSON.stringify(p));

  await reset(page, ['A.PDF']);
  await select(page, ['1', '4']);
  await save(page); f = await files(page);
  check('既存（大文字違い）は変わらず (2)(3) が増える', same(f, { 'A.PDF': 'old', 'a (2).pdf': 'body-1', 'a (3).pdf': 'body-4' }), JSON.stringify(f));

  await reset(page, []);
  await select(page, ['1', '5', '2']);
  r = await save(page); f = await files(page);
  check('1件失敗しても残りは保存・空ファイルなし', same(f, { 'a.pdf': 'body-1', 'b.dxf': 'body-2' }), JSON.stringify(f));
  check('失敗した名前を知らせる', r.toasts.some(([m, k]) => /2件を.*1件は保存できませんでした（ng\.pdf）/.test(m) && k === 'warning'), JSON.stringify(r.toasts));

  // 書き込みの途中で失敗（容量不足など）→ 作りかけを残さず、既存も消さない
  await reset(page, ['a.pdf']);
  await select(page, ['1']);
  await page.evaluate(() => { window.__w = FileSystemWritableFileStream.prototype.write; FileSystemWritableFileStream.prototype.write = async () => { throw new Error('disk full'); }; });
  r = await save(page);
  await page.evaluate(() => { FileSystemWritableFileStream.prototype.write = window.__w; });
  f = await files(page);
  check('書き込み失敗でも作りかけが残らず既存は無事', same(f, { 'a.pdf': 'old' }) && r.toasts.some(([, k]) => k === 'danger'), JSON.stringify([f, r.toasts]));

  await reset(page, []);
  await page.evaluate(() => { window.__cancel = true; });
  r = await save(page); f = await files(page);
  check('キャンセルでは何も保存せず知らせも出さない', same(f, {}) && r.toasts.length === 0 && r.label === '出力', JSON.stringify([f, r]));
  check('キャンセル後もう一度押せる', !(await page.evaluate(() => document.getElementById('saveDirSelBtn').disabled)));

  const names = await page.evaluate(() => ['CON.pdf', 'x\\y.pdf', 'abc. ', '', '図面.pdf'].map(wnLocalFileName));
  check('Windowsで使えない名前を直す', JSON.stringify(names) === JSON.stringify(['_CON.pdf', 'x_y.pdf', 'abc', 'file', '図面.pdf']), JSON.stringify(names));
  await ctx.close();

  const hidden = async o => { const { ctx, page } = await open(browser, o);
    const h = await page.evaluate(() => getComputedStyle(document.getElementById('saveDirSelBtn')).display === 'none' && getComputedStyle(document.getElementById('downloadSelBtn')).display !== 'none');
    await ctx.close(); return h; };
  check('非対応ブラウザでは出さない（ダウンロードは残る）', await hidden({ picker: false }));
  check('スマホ（タッチ）では出さない', await hidden({ ctxOpts: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } }));

  await browser.close();
  console.log(`\n${pass}/${total} passed`);
  process.exit(pass === total ? 0 : 1);
})();
