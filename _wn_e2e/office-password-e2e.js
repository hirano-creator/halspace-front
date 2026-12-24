/* パスワード付き Office ファイル（PowerPoint / Excel / Word）のプレビュー（ファイル詳細）のE2E検証（バックエンドなし・APIモック）

   確認すること:
   - サーバーが 423 を返したら、再試行を繰り返さずパスワード入力欄を出す
   - 違うパスワードはその場で知らせ、正しいパスワードでスライドが表示される
   - 開いたあとの印刷は、もう一度聞かずに同じパスワードで取りに行く
   - パスワードがブラウザの保存領域に残らない・再読み込みするとまた聞く
   - 普通の PowerPoint は今までどおり（GET 1回・入力欄は出ない）
   - Excel / Word も同じ入力欄で開き、中身が描画され、印刷もできる
   - スマホ幅でも入力欄がはみ出さず 16px 以上

   実行: node _wn_e2e/office-password-e2e.js（サーバーはこのスクリプトが立てる）
   SHOT=1 を付けると shots/file-lock-*.png を残す */
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../_aa_e2e/node_modules/playwright-core');
const http = require('http');
const fs   = require('fs');
const path = require('path');

const ROOT  = path.resolve(__dirname, '..');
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

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ' — ' + detail : ''}`);
}

/* 2ページの最小PDF */
function tinyPdf() {
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 960 540]/Contents 5 0 R>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 960 540]/Contents 5 0 R>>',
    '<</Length 36>>stream\n0.2 0.4 0.8 rg 100 100 700 300 re f \nendstream',
  ];
  let out = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj${o}endobj\n`; });
  const x = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('')}`;
  return Buffer.from(out + `trailer<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
}
const PDF = tinyPdf();
const PW  = 'ひみつ 12&"';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };

async function open(browser, base, { locked = true, mode = '', viewport = { width: 1600, height: 900 } } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport });
  await ctx.addInitScript(() => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', JSON.stringify({ id: 1, name: '平野', role: 'admin', email: 't@example.com',
      company_id: 1, apps: ['whatsno', 'solid'], wn_extended_options_enabled: true, wn_storage_mode: 'personal' }));
  });
  const page  = await ctx.newPage();
  const calls = { get: 0, post: [], errors: [] };
  page.on('pageerror', e => calls.errors.push(e.message));
  await page.route('**/api/wn/**', r => r.fulfill({ headers: cors, json: { data: [] } }));
  await page.route('**/api/wn/files/1', r => r.fulfill({ headers: cors, json: { data: {
    id: 1, file_name: '【提出用】係数再検討.pptx', file_size: 1000, version: 1, tags: [], uploader: { id: 1, name: '平野' },
    mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    created_at: '2026-12-22T00:00:00Z', updated_at: '2026-12-22T00:00:00Z', can_edit: true, visibility: 'company',
  } } }));
  await page.route('**/api/wn/files/1/preview-pdf', r => {
    const m = r.request().method();
    if (m === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const pdf = () => r.fulfill({ headers: cors, contentType: 'application/pdf', body: PDF });
    const ng  = (status, code, error) => r.fulfill({ status, headers: cors, json: { code, error } });
    if (m === 'GET') { calls.get++; return locked ? ng(423, 'password_required', 'このファイルはパスワードで保護されています') : pdf(); }
    const pw = JSON.parse(r.request().postData()).password;
    calls.post.push(pw);
    if (mode === '429') return r.fulfill({ status: 429, headers: cors, json: { message: 'Too Many Attempts.' } });
    if (mode === 'unsupported') return ng(423, 'password_unsupported', 'この保護方式には対応していません');
    return pw === PW ? pdf() : ng(422, 'password_incorrect', 'パスワードが違います');
  });
  await page.goto(`${base}/whatsno/app/file-detail.html?id=1`, { waitUntil: 'domcontentloaded' });
  return { ctx, page, calls };
}
const submit = async (page, pw) => { await page.fill('#fileLockInput', pw); await page.click('#fileLockForm button[type=submit]'); };
const shown  = page => page.waitForFunction(() => document.getElementById('pdfContainer').style.display === 'flex'
  && document.getElementById('pdfPageLabel')?.textContent === '1 / 2', null, { timeout: 15000 });
const shot   = (page, name) => process.env.SHOT ? page.screenshot({ path: path.join(SHOTS, `file-lock-${name}.png`) }) : null;

async function mainFlow(browser, base) {
  const { ctx, page, calls } = await open(browser, base);
  await page.waitForSelector('#fileLockInput', { timeout: 15000 });
  await page.waitForTimeout(2500);   /* 以前の自動再試行（2秒後）が走らないこと */
  check('パスワード入力欄が出て、再試行を繰り返さない', calls.get === 1, `GET ${calls.get}回`);
  await shot(page, 'pc');
  await page.click('#fileLockEye');
  check('目のボタンで文字が見える', await page.getAttribute('#fileLockInput', 'type') === 'text');

  await submit(page, 'ちがう');
  await page.waitForFunction(() => document.querySelector('.file-lock-error')?.textContent);
  check('違うパスワードはその場で知らせる', (await page.textContent('.file-lock-error')) === 'パスワードが違います');
  await shot(page, 'wrong');

  await submit(page, PW);
  await shown(page);
  check('正しいパスワードで2枚のスライドが表示される', calls.post.at(-1) === PW);
  await shot(page, 'opened');

  const before = calls.post.length;
  await page.evaluate(() => { window.printPdfBlob = b => { window.__printed = b.size; }; return printOfficeFile('pptx'); });
  check('印刷はもう一度聞かずに開ける', calls.post.length === before + 1 && await page.evaluate(() => window.__printed > 0));
  const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }));
  check('パスワードが保存領域に残らない', !stored.includes('ひみつ'));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#fileLockInput', { timeout: 15000 });
  check('再読み込みするとまた聞く', true);
  check('画面のエラーなし', calls.errors.length === 0, calls.errors.join(' / '));
  await ctx.close();
}
async function plainFlow(browser, base) {
  const { ctx, page, calls } = await open(browser, base, { locked: false });
  await shown(page);
  check('普通のPowerPointは今までどおり開く', calls.get === 1 && calls.post.length === 0 && !await page.$('#fileLockForm'));
  await ctx.close();
}
async function limitFlow(browser, base) {
  const { ctx, page } = await open(browser, base, { mode: '429' });
  await page.waitForSelector('#fileLockInput', { timeout: 15000 });
  await submit(page, 'x');
  await page.waitForFunction(() => /1分ほど待って/.test(document.querySelector('.file-lock-error')?.textContent || ''));
  check('入力しすぎは待つよう案内する', true);
  await ctx.close();
}
async function unsupportedFlow(browser, base) {
  const { ctx, page } = await open(browser, base, { mode: 'unsupported' });
  await page.waitForSelector('#fileLockInput', { timeout: 15000 });
  await submit(page, 'x');
  await page.waitForFunction(() => /画面で開けません/.test(document.querySelector('.file-lock-desc')?.textContent || ''));
  check('非対応の保護方式はダウンロードを案内する', !await page.$('#fileLockInput') && !!await page.$('#fileLockDownload'));
  await ctx.close();
}
async function mobileFlow(browser, base) {
  const { ctx, page } = await open(browser, base, { viewport: { width: 375, height: 740 } });
  await page.waitForSelector('#fileLockInput', { timeout: 15000 });
  const m = await page.evaluate(() => {
    const area = document.getElementById('previewArea').getBoundingClientRect();
    const f = document.getElementById('fileLockForm').getBoundingClientRect();
    return { inside: f.left >= area.left && f.right <= area.right && f.top >= area.top && f.bottom <= area.bottom,
      font: parseFloat(getComputedStyle(document.getElementById('fileLockInput')).fontSize),
      over: document.documentElement.scrollWidth > innerWidth };
  });
  check('スマホ幅で入力欄が収まり16px以上', m.inside && m.font >= 16 && !m.over, JSON.stringify(m));
  await page.locator('#fileLockForm').scrollIntoViewIfNeeded();
  await shot(page, 'sp');
  await ctx.close();
}

/* Excel / Word: 本物の暗号化ファイルを配り、decrypt は解除済みファイルを返す */
const FX = path.join(__dirname, 'fixtures', 'office-password');
const officeFlow = (ext, title, text) => async function (browser, base) {
  const locked = path.join(FX, `locked.${ext}`), plain = path.join(FX, `plain.${ext}`);
  if (!fs.existsSync(locked)) { console.log(`SKIP: ${ext}（fixtures なし）`); return; }
  for (const isLocked of [true, false]) {
    const { ctx, page, calls } = await open(browser, base);
    const body = fs.readFileSync(isLocked ? locked : plain);
    let decrypts = 0;
    await page.route('**/api/wn/files/1', async r => r.fulfill({ headers: cors, json: { data: {
      id: 1, file_name: `係数再検討.${ext}`, file_size: 1000, version: 1, tags: [], uploader: { id: 1, name: '平野' },
      mime_type: 'application/octet-stream', created_at: '2026-12-22T00:00:00Z', updated_at: '2026-12-22T00:00:00Z',
      can_edit: true, visibility: 'company' } } }));
    await page.route('**/api/wn/files/1/view*', r => r.fulfill({ headers: cors, json: { url: `${base}/__file` } }));
    await page.route('**/__file', r => r.fulfill({ body, contentType: 'application/octet-stream' }));
    await page.route('**/api/wn/files/1/decrypt', r => {
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      decrypts++;
      return JSON.parse(r.request().postData()).password === PW
        ? r.fulfill({ headers: cors, contentType: 'application/octet-stream', body: fs.readFileSync(plain) })
        : r.fulfill({ status: 422, headers: cors, json: { code: 'password_incorrect', error: 'パスワードが違います' } });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const rendered = () => page.waitForFunction(t => {
      const c = document.getElementById('officeContainer');
      return c.style.display === 'block' && c.textContent.includes(t);
    }, text, { timeout: 15000 });
    if (!isLocked) {
      await rendered();
      check(`普通の${title}(.${ext})は今までどおり開く`, decrypts === 0 && !await page.$('#fileLockForm'));
      await ctx.close();
      continue;
    }
    await page.waitForSelector('#fileLockInput', { timeout: 15000 });
    const head = await page.textContent('.file-lock-title');
    await submit(page, 'ちがう');
    await page.waitForFunction(() => document.querySelector('.file-lock-error')?.textContent === 'パスワードが違います');
    await submit(page, PW);
    await rendered();
    check(`パスワード付き${title}(.${ext})が開いて中身が見える`, head === `パスワード付きの${title}です`, head);
    await shot(page, ext);
    const html = await page.evaluate(async e => {
      let out = ''; window.printHtmlDoc = x => { out = x; }; await printOfficeFile(e); return out;
    }, ext);
    check(`${title}(.${ext})の印刷も解除した中身で動く`, html.includes(text) && decrypts === 3, `decrypt ${decrypts}回`);
    check(`${title}(.${ext}) 画面のエラーなし`, calls.errors.length === 0, calls.errors.join(' / '));
    await ctx.close();
  }
};

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const flows = [mainFlow, plainFlow, limitFlow, unsupportedFlow, mobileFlow,
    officeFlow('xlsx', 'Excel', 'パスワード確認 Excel'), officeFlow('docx', 'Word', 'パスワード確認 Word'),
    officeFlow('xls', 'Excel', process.env.XLS_TEXT || '')];
  const done  = await Promise.allSettled(flows.map(f => f(browser, base)));
  done.forEach((d, i) => { if (d.status === 'rejected') check(flows[i].name, false, d.reason.message.split('\n')[0]); });
  await browser.close();
  server.close();
  console.log(failed ? `\n${failed}件 失敗` : '\nすべて成功');
  process.exit(failed ? 1 : 0);
})();
