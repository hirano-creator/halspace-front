/* SOLID 案件詳細の制作チーム既読 E2E（ローカルAPI 8000 + 静的 8088）
   引数: tok.txt（1行目=送信者Aのトークン, 2行目=読む人B, 3行目=物件ID） */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const fs = require('fs');
const path = require('path');
const [ta, tb, pid] = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map(s => s.trim());
const API = 'http://127.0.0.1:8000/api';
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
let fail = 0;
const check = (n, ok, d = '') => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' - ' + d : '')); };
const call = (t, p, opt = {}) => fetch(API + p, { ...opt, headers: { Authorization: `Bearer ${t}`, Accept: 'application/json', 'Content-Type': 'application/json' } }).then(r => r.json());

(async () => {
  const me = (await call(ta, '/auth/me')).user;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.addInitScript(([t, u]) => {
    sessionStorage.setItem('space_token', t);
    sessionStorage.setItem('space_user', JSON.stringify(u));
    sessionStorage.setItem('solid_standalone', '1');
  }, [ta, me]);
  await ctx.route(/^https:\/\/(fonts|cdnjs)\./, r => r.abort());
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('  [pageerror]', e.message));
  await page.goto(`http://127.0.0.1:8088/solid/app/project-detail.html?id=${pid}`);
  await page.waitForFunction(() => typeof project !== 'undefined' && project?.id, null, { timeout: 60000 });
  await page.click('#chatTabs .chat-tab[data-ch="modeler"]');
  await page.waitForFunction(() => document.querySelector('#chatTabs .chat-tab.active')?.dataset.ch === 'modeler' && /rd-test/.test(document.getElementById('chatMessages').textContent));

  const label = await page.$$eval('.chat-msg.mine', els => els.map(e => [e.textContent.match(/rd-test-\d|rd-new/)?.[0], e.querySelector('.cr-read')?.textContent.trim() ?? '']));
  check('読まれた自分の発言に「既読 1」', label.some(([b, l]) => b === 'rd-test-1' && l === '既読 1'), JSON.stringify(label));
  check('他人の発言には出ない', (await page.$$('.chat-msg:not(.mine) .cr-read')).length === 0);

  /* 新しく送る → まだ既読なし → B が読む → 自動更新で既読 1 */
  await page.fill('#commentInput', 'rd-new');
  await page.click('#commentSubmit');
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-msg.mine')].some(e => e.textContent.includes('rd-new')));
  const newHas = () => page.$$eval('.chat-msg.mine', els => els.filter(e => e.textContent.includes('rd-new')).map(e => e.querySelector('.cr-read')?.textContent.trim() ?? ''));
  check('送った直後は既読なし', (await newHas()).every(x => x === ''), JSON.stringify(await newHas()));
  await page.waitForTimeout(1500);
  await call(tb, `/projects/${pid}/comments/read`, { method: 'POST', body: JSON.stringify({ channel: 'modeler' }) });
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-msg.mine')].some(e => e.textContent.includes('rd-new') && e.querySelector('.cr-read')), null, { timeout: 15000 }).catch(() => {});
  check('相手が読むと自動更新で既読が付く', (await newHas()).includes('既読 1'), JSON.stringify(await newHas()));

  await page.locator('.chat-msg.mine .cr-read').last().click();
  const pop = await page.textContent('.cr-read-pop').catch(() => '');
  check('押すと読んだ人が出る', /既読 1人/.test(pop) && /山田/.test(pop), pop.replace(/\s+/g, ' '));
  await page.screenshot({ path: path.join(SHOTS, 'solid-detail-read.png') });
  await page.click('#chatMessages', { position: { x: 20, y: 20 } });
  check('外を押すと閉じる', (await page.$$('.cr-read-pop')).length === 0);

  await page.click('#chatTabs .chat-tab[data-ch="client"]');
  await page.waitForTimeout(400);
  check('お客様連絡には既読を出さない', (await page.$$('#chatMessages .cr-read')).length === 0);

  await browser.close();
  console.log(fail ? `${fail} FAILED` : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})();
