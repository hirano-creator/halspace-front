/* What'sNo 一覧の「形式を変換」（選択したPDF・画像を JPG/PNG/TIF/PDF/WebP へ）のE2E検証（バックエンドなし・APIモック）
   環境変数: WN_BASE=配信元 / OUT_DIR=変換結果の書き出し先（別ソフトで開けるか確かめる用） */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const path = require('path');
const fs = require('fs');

const ORIGIN = process.env.WN_BASE || 'http://127.0.0.1:8765';
const SHOTS = path.join(__dirname, 'shots');
const OUT = process.env.OUT_DIR || SHOTS;
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ' — ' + detail : ''}`);
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1920, height: 950 } });
  await ctx.addInitScript(() => {
    sessionStorage.setItem('space_token', 'mock-token-e2e');
    sessionStorage.setItem('space_user', JSON.stringify({ id: 1, name: 'テスト', role: 'admin', email: 't@example.com', wn_extended_options_enabled: true }));
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let accept = true; const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); return accept ? d.accept() : d.dismiss(); });
  await page.route('**/api/wn/**', r => r.fulfill({ json: { data: [] } }));
  await page.goto(`${ORIGIN}/whatsno/app/dashboard.html`, { waitUntil: 'load' });
  await page.waitForTimeout(800);

  /* 素材: 2ページPDF（1枚目は白黒・2枚目はカラー）、写真風JPEG、透過PNG */
  const src = await page.evaluate(async () => {
    const doc = await PDFLib.PDFDocument.create();
    doc.addPage([842, 595]).drawLine({ start: { x: 50, y: 50 }, end: { x: 800, y: 500 }, thickness: 1 });
    doc.addPage([595, 842]).drawRectangle({ x: 100, y: 100, width: 200, height: 200, color: PDFLib.rgb(1, 0, 0) });
    const c = document.createElement('canvas'); c.width = 900; c.height = 700;
    const g = c.getContext('2d'), im = g.createImageData(900, 700);
    let s = 1; for (let i = 0; i < im.data.length; i++) { s = (s * 16807) % 2147483647; im.data[i] = i % 4 === 3 ? 255 : s & 255; }
    g.putImageData(im, 0, 0);
    const p = document.createElement('canvas'); p.width = 300; p.height = 200;
    p.getContext('2d').fillRect(0, 0, 100, 200);
    return { pdf: await doc.saveAsBase64(), jpg: c.toDataURL('image/jpeg', 0.9).split(',')[1], png: p.toDataURL().split(',')[1] };
  });
  const tif = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multi.tiff'));
  const bodies = { 1: Buffer.from(src.pdf, 'base64'), 2: Buffer.from(src.jpg, 'base64'), 3: Buffer.from(src.png, 'base64'), 4: tif, 5: Buffer.from('x'), 6: Buffer.from('broken') };
  for (const id of Object.keys(bodies)) {
    await page.route(`**/api/wn/files/${id}/view`, r => r.fulfill({ json: { url: `${ORIGIN}/__cv_${id}` } }));
    await page.route(`**/__cv_${id}`, r => r.fulfill({ contentType: 'application/octet-stream', body: bodies[id] }));
  }
  await page.evaluate(() => {
    window.__saved = []; window.__up = []; window.__toasts = [];
    window.wnSaveBlob = (blob, name) => window.__saved.push({ blob, name });
    window.wnUploadFile = async (file, o) => { if (window.__upFail) return undefined; window.__up.push({ file, name: file.name, type: file.type, ...o }); return { data: { id: 900 + window.__up.length } }; };
    window.__del = [];
    window.wnDeleteFile = async id => { if (window.__delFail) return false; window.__del.push(String(id)); return true; };
    window.loadFiles = async () => {};
    window.wnShowToast = (m, k) => window.__toasts.push([m, k]);
    /* 保存先（フォルダー7）に photo.tif がすでにある */
    window.wnGetFiles = async p => ({ data: String(p.folder) === '7' && p.search === 'photo.tif' ? [{ file_name: 'photo.tif' }] : [], error: null });
    const f = (id, file_name, extra = {}) => ({ id, file_name, mime_type: '', updated_at: '2026-12-01', tags: [], ...extra });
    allFiles = [f('1', '図面.pdf'), f('2', 'photo.JPEG', { folder_id: 7 }), f('3', 'logo.png'), f('4', 'fax.tiff'), f('5', 'a.xlsx'), f('6', 'broken.png')];
    renderFiles();
    toggleSelectMode();
  });
  /* channel:'chrome' では page.click が届かないことがあるため DOM の click を使う（表示・有効は確かめる） */
  const click = sel => page.$eval(sel, el => {
    if (el.disabled || !el.getClientRects().length) throw new Error('押せない: ' + el.id);
    el.click();
  });
  const openConvert = async () => { await click('.mab-group:has(#convertSelBtn) .mab-gbtn'); await click('#convertSelBtn'); };
  const pick = ids => page.evaluate(ids => {
    if (!selectMode) toggleSelectMode();
    [...selectedIds].forEach(i => toggleMergeSelect(i)); ids.forEach(i => toggleMergeSelect(i));
    window.__saved = []; window.__up = []; window.__toasts = [];
  }, ids);
  const run = async (ids, target, dest) => {
    await pick(ids);
    await openConvert();
    await click(`#bulkConvertTargets [data-target="${target}"]`);
    await click(`input[name="bulkConvertDest"][value="${dest}"]`);
    await click('#bulkConvertExecBtn');
    await page.waitForFunction(() => !bulkConvertBusy && window.__toasts.length, null, { timeout: 60000 });
    return page.evaluate(() => ({ toasts: window.__toasts, saved: window.__saved.map(s => s.name),
      up: window.__up.map(({ name, type, folderId }) => ({ name, type, folderId })), open: !document.getElementById('bulkConvertModal').classList.contains('hidden') }));
  };
  const dump = async (expr, name) => {
    const b64 = await page.evaluate(async e => { const u = new Uint8Array(await eval(e).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); }, expr);
    fs.writeFileSync(path.join(OUT, name), Buffer.from(b64, 'base64'));
  };

  check('未選択では無効', await page.isDisabled('#convertSelBtn'));
  await pick(['5']);
  check('Excelだけでは無効', await page.isDisabled('#convertSelBtn'));

  await pick(['1', '2', '4', '5']);
  await page.screenshot({ path: path.join(SHOTS, 'convert-bar.png') });
  await openConvert();
  await click('#bulkConvertTargets [data-target="tif"]');
  const rows = await page.$$eval('#bulkConvertList .cv-row > span:last-child', e => e.map(x => x.textContent));
  check('一覧に変換後・変換済み・対象外を出す', JSON.stringify(rows) === '["→ .tif","→ .tif","すでにTIF","変換できません"]', JSON.stringify(rows));
  await page.screenshot({ path: path.join(SHOTS, 'convert-modal.png') });
  await click('#bulkConvertCancelBtn');

  let r = await run(['1', '2', '3', '5'], 'tif', 'save');
  check('TIFで保存: 複数ページPDFも1ファイル・同名は(2)・元のフォルダーへ',
    JSON.stringify(r.up) === JSON.stringify([
      { name: '図面.tif', type: 'image/tiff', folderId: null },
      { name: 'photo (2).tif', type: 'image/tiff', folderId: 7 },
      { name: 'logo.tif', type: 'image/tiff', folderId: null }]) && !r.open, JSON.stringify(r));
  await dump('window.__up[0].file', 'cv-pdf.tif');
  await dump('window.__up[1].file', 'cv-noise.tif');
  await dump('window.__up[2].file', 'cv-alpha.tif');
  const back = await page.evaluate(async () => {
    const o = []; await wnConvertEachPage('tif', await window.__up[0].file.arrayBuffer(), 'png', async (cv, n, t, dpi) => o.push([cv.width, cv.height, t, Math.round(dpi)])); return o; });
  check('作ったTIFをWhat\'sNo自身が2ページとも読める（解像度200dpiも保つ）', back.length === 2 && back.every(b => b[3] === 200) && back[0][0] > back[0][1] && back[1][0] < back[1][1], JSON.stringify(back));
  /* 画素が元と完全に一致（LZWは可逆） */
  const same = await page.evaluate(async () => {
    const get = async (ext, buf) => { let d; await wnConvertEachPage(ext, buf, 'tif', async cv => { d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; }); return d; };
    const a = await get('jpg', await wnFetchFileBuffer('2')), b = await get('tif', await window.__up[1].file.arrayBuffer());
    return a.length === b.length && a.every((v, i) => v === b[i]);
  });
  check('ノイズ写真のTIFが元と1画素も違わない', same);

  r = await run(['1', '4'], 'jpg', 'download');
  const zip = await page.evaluate(async () => Object.keys((await JSZip.loadAsync(window.__saved[0].blob)).files));
  check('JPGは1ページ1ファイルでZIP', zip.includes('図面_p001.jpg') && zip.includes('図面_p002.jpg') && zip.filter(n => /^fax/.test(n)).length >= 2, r.saved[0] + ' ' + JSON.stringify(zip));
  r = await run(['3'], 'jpg', 'download');
  check('1ファイルならZIPにしない', JSON.stringify(r.saved) === '["logo.jpg"]');
  r = await run(['4'], 'pdf', 'download');
  const pdfPages = await page.evaluate(async () => (await PDFLib.PDFDocument.load(await window.__saved[0].blob.arrayBuffer())).getPageCount());
  check('複数ページTIF→1つのPDF', pdfPages >= 2 && r.saved[0] === 'fax.pdf', String(pdfPages));
  r = await run(['6', '3'], 'webp', 'save');
  check('壊れたファイルは名前つきで知らせ、残りは保存する', r.up.length === 1 && r.toasts[0][1] === 'warning' && /broken\.png/.test(r.toasts[0][0]), r.toasts[0][0]);
  r = await run(['6'], 'jpg', 'save');
  check('全部失敗ならモーダルを閉じない', r.open && r.toasts[0][1] === 'danger');
  await click('#bulkConvertCancelBtn');

  /* 元の図面を残す・残さない */
  const del = () => page.evaluate(() => { const d = window.__del; window.__del = []; return d.join(); });
  check('「残す」・ダウンロードでは1件も削除せず確認も出さない', (await del()) === '' && !dialogs.length);
  r = await run(['1', '3'], 'tif', 'replace');
  check('「残さない」は確認のうえ元を削除', (await del()) === '1,3' && dialogs.length === 1 && /元の図面2件を削除/.test(dialogs[0]) && /2件は削除しました/.test(r.toasts[0][0]), r.toasts[0][0]);
  await pick(['3']); await openConvert();
  check('開き直すと「残す」に戻る', await page.evaluate(() => bulkConvertDest() === 'save'));
  await click('input[name="bulkConvertDest"][value="replace"]');
  await page.screenshot({ path: path.join(SHOTS, 'convert-modal-replace.png') });
  accept = false; await click('#bulkConvertExecBtn'); accept = true;
  check('確認で「いいえ」なら何もしない', await page.evaluate(() => !bulkConvertBusy && !window.__up.length && !window.__del.length));
  await click('#bulkConvertCancelBtn');
  r = await run(['6', '3'], 'webp', 'replace');
  check('変換に失敗したファイルの元は消さない', (await del()) === '3');
  await page.evaluate(() => { window.__upFail = true; });
  r = await run(['3'], 'tif', 'replace');
  check('保存を確認できないときは元を消さない', (await del()) === '' && r.toasts[0][1] === 'danger', r.toasts[0][0]);
  await click('#bulkConvertCancelBtn');
  await page.evaluate(() => { window.__upFail = false; allFiles.find(f => f.id === '3').can_edit = false; });
  r = await run(['3', '2'], 'tif', 'replace');
  check('ほかの人のファイルは残す', (await del()) === '2');
  await page.evaluate(() => { window.__delFail = true; });
  r = await run(['1'], 'tif', 'replace');
  check('元を削除できなければ知らせる', r.toasts.length === 1 && /削除できず残って/.test(r.toasts[0][0]), r.toasts[0][0]);

  /* 中止 */
  await pick(['1', '2', '3']);
  await openConvert();
  await page.evaluate(() => { document.getElementById('bulkConvertExecBtn').click(); document.getElementById('bulkConvertCancelBtn').click(); });
  await page.waitForFunction(() => !bulkConvertBusy && window.__toasts.length);
  check('中止できる', await page.evaluate(() => /中止/.test(window.__toasts[0][0]) && !window.__up.length));
  await click('#bulkConvertCancelBtn');

  /* 下部バーの4つのまとめメニュー */
  await pick([]);
  check('未選択ではまとめボタンも押せない', await page.$$eval('.mab-gbtn', b => b.length === 4 && b.every(x => x.disabled)));
  await pick(['1', '2']);
  for (const w of [1920, 1500, 1280, 1024, 768, 390]) {
    await page.setViewportSize({ width: w, height: 850 });
    await page.waitForTimeout(200);
    const m = await page.evaluate(() => {
      const box = e => e.getBoundingClientRect(), vis = e => e.getClientRects().length;
      const g = [...document.querySelectorAll('.mab-gbtn')];
      const bad = r => r.left < 0 || r.right > innerWidth + .5 || r.top < 0 || r.bottom > innerHeight + .5;
      const ng = g.filter(e => bad(box(e))).length;
      const hidden = [];
      g.forEach(b => {
        b.click();
        const menu = b.parentElement.querySelector('.mab-menu');
        if (bad(box(menu))) hidden.push('はみ出し:' + b.textContent.trim());
        [...menu.querySelectorAll('.mab-mi')].filter(vis).forEach(x => {
          const r = box(x); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!x.contains(top) || x.scrollWidth > x.clientWidth + 1) hidden.push(x.id);
        });
        if (document.querySelectorAll('.mab-group.open').length !== 1) hidden.push('複数開いた');
      });
      wnCloseBarMenus();
      return { ng, hidden, lines: new Set(g.map(e => Math.round(box(e).top))).size };
    });
    check(`幅${w}: まとめボタンは1段・メニューの全項目が見えて押せる`, !m.ng && m.lines === 1 && !m.hidden.length, JSON.stringify(m));
    if (w === 1920 || w === 390) for (const [k, id] of [['tidy', 'moveSelBtn'], ['out', 'convertSelBtn']]) {
      await click(`.mab-group:has(#${id}) .mab-gbtn`);
      await page.screenshot({ path: path.join(SHOTS, `bar-${k}-${w}.png`) });
      await click(`.mab-group:has(#${id}) .mab-gbtn`);
    }
  }
  await click('.mab-group:has(#emailSelBtn) .mab-gbtn');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  check('Escで閉じる', !(await page.$('.mab-group.open')));
  await click('.mab-group:has(#emailSelBtn) .mab-gbtn');
  await page.evaluate(() => document.getElementById('mergeSelCount').click());
  check('外側を押すと閉じる', !(await page.$('.mab-group.open')));
  await page.setViewportSize({ width: 1920, height: 950 });
  await click('.mab-group:has(#bulkTagBtn) .mab-gbtn'); await click('#bulkTagBtn');
  await page.waitForTimeout(200);
  check('タグの小窓が開き、メニューは閉じる', await page.evaluate(() => {
    const r = document.getElementById('bulkTagPickerPanel').getBoundingClientRect();
    return r.width > 0 && r.top >= 0 && r.right <= innerWidth && !document.querySelector('.mab-group.open');
  }));
  await page.evaluate(() => document.getElementById('mergeSelCount').click());
  const pin = await page.evaluate(() => {
    document.querySelector('.mab-group:has(#pinSelBtn) .mab-gbtn').click(); document.getElementById('pinSelBtn').click();
    const e = document.querySelector('[data-wn-act="pinsel-me"]'); const r = e.getBoundingClientRect(); wnCloseMenu();
    return { x: Math.round(r.left), y: Math.round(r.top) };
  });
  check('ピン留めの小窓は押した位置の近くに出る', pin.x > 900 && pin.y > 300, JSON.stringify(pin));
  /* 進み具合はメニューが閉じても「出力」ボタンに出る */
  const prog = await page.evaluate(async () => {
    const seen = new Set(), el = document.getElementById('mabOutLabel');
    const mo = new MutationObserver(() => seen.add(el.textContent)); mo.observe(el, { childList: true });
    await downloadSelectedFiles(); await Promise.resolve(); mo.disconnect();
    return { seen: [...seen], end: el.textContent };
  });
  check('ダウンロードの進み具合が「出力」に出て、終わると戻る', prog.seen.includes('準備中 1/2') && prog.end === '出力', JSON.stringify(prog));
  check('使える項目がないまとめボタンは出さない', await page.evaluate(() => {
    const ids = ['compareSelBtn', 'alignSelBtn']; const g = document.getElementById(ids[0]).closest('.mab-group');
    ids.forEach(i => document.getElementById(i).style.display = 'none'); updateMergeActionBar(); const off = g.style.display === 'none';
    ids.forEach(i => document.getElementById(i).style.display = ''); updateMergeActionBar(); return off && g.style.display === '';
  }));
  await pick(['1', '2', '3']);
  await page.setViewportSize({ width: 390, height: 850 });
  await openConvert();
  await page.screenshot({ path: path.join(SHOTS, 'convert-modal-sp.png') });

  /* ファイル詳細: 変換先に TIF がある */
  const dp = await ctx.newPage();
  dp.on('pageerror', e => errors.push('detail: ' + e.message));
  await dp.route('**/api/wn/**', r => r.fulfill({ json: { data: [] } }));
  await dp.route('**/api/wn/files/1', r => r.fulfill({ json: { data: { id: 1, file_name: '図面.pdf', mime_type: 'application/pdf', file_size: 100, version: 1, tags: [], can_edit: true, updated_at: '2026-12-01' } } }));
  await dp.route('**/api/wn/files/1/view', r => r.fulfill({ json: { url: `${ORIGIN}/__cv_1` } }));
  await dp.route('**/__cv_1', r => r.fulfill({ contentType: 'application/pdf', body: bodies[1] }));
  await dp.goto(`${ORIGIN}/whatsno/app/file-detail.html?id=1`, { waitUntil: 'load' });
  await dp.waitForFunction(() => document.querySelectorAll('#convertTarget option').length > 0, null, { timeout: 15000 });
  await dp.evaluate(() => {
    window.downloadBlob = (b, n) => { window.__dl = { n, size: b.size, type: b.type }; };
    const s = document.getElementById('convertTarget'); s.value = 'tif'; s.dispatchEvent(new Event('change'));
    document.getElementById('convertBtn').click();
  });
  await dp.waitForFunction(() => window.__dl, null, { timeout: 30000 });
  const dl = await dp.evaluate(() => window.__dl);
  check('ファイル詳細でもTIFにできる', dl.n === '図面.tif' && dl.type === 'image/tiff', JSON.stringify(dl));

  check('画面のエラーなし', !errors.length, errors.join(' | '));
  await browser.close();
  const ng = results.filter(x => !x.ok).length;
  console.log(`\n${results.length - ng}/${results.length} passed`);
  process.exit(ng ? 1 : 0);
})();
