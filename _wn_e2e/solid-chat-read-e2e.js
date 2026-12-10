/* SOLID チャットの既読表示 E2E（ローカルAPI 127.0.0.1:8000 + 静的 8088）
   引数: tokens.txt のパス（行=「id:token:name」、1行目=送信者A）、グループのルームキー、物件のルームキー */
const { chromium } = require('../_aa_e2e/node_modules/playwright-core');
const fs = require('fs');
const path = require('path');

const [tokFile, groupKey, projectKey] = process.argv.slice(2);
const FRONT = 'http://127.0.0.1:8088/solid/app';
const API = 'http://127.0.0.1:8000/api';
const tokenA = fs.readFileSync(tokFile, 'utf8').trim().split('\n')[0].split(':')[1].trim();
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

let fail = 0;
const check = (name, ok, d = '') => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (d ? ' - ' + d : '')); };

(async () => {
  const me = (await (await fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${tokenA}`, Accept: 'application/json' } })).json()).user;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.addInitScript(([t, u]) => {
    sessionStorage.setItem('space_token', t);
    sessionStorage.setItem('space_user', JSON.stringify(u));
    sessionStorage.setItem('solid_standalone', '1');
  }, [tokenA, me]);
  /* 外部CDN（フォント等）で止まらないようにする */
  await ctx.route(/^https:\/\/(fonts|cdnjs|cdn)\./, r => r.abort());
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('  [pageerror]', e.message));

  await page.goto(`${FRONT}/chat.html`);
  await page.waitForSelector(`.cr-room[data-key="${groupKey}"]`);
  await page.waitForTimeout(800); // 起動時の先頭ルーム自動オープンが終わるのを待つ
  await page.click(`.cr-room[data-key="${groupKey}"]`);
  await page.waitForFunction(() => /read test/.test(document.getElementById('convTitle')?.textContent ?? ''));
  await page.waitForSelector('.cr-msg.mine');

  const labels = await page.$$eval('.cr-msg.mine .cr-read', els => els.map(e => e.textContent.trim()));
  check('グループ: 読まれた自分の発言に「既読 1」', labels.includes('既読 1'), JSON.stringify(labels));
  const slots = await page.$$eval('.cr-msg.mine .cr-read-slot', els => els.map(e => e.textContent.trim()));
  check('グループ: まだ読まれていない発言には出ない', slots.includes(''), JSON.stringify(slots));
  check('他人の発言には出ない', (await page.$$('.cr-msg:not(.mine) .cr-read')).length === 0);

  await page.click('.cr-msg.mine .cr-read');
  const pop = await page.textContent('.cr-read-pop');
  check('押すと既読/未読の人が出る', /既読 1人/.test(pop) && /未読 1人/.test(pop), pop.replace(/\s+/g, ' '));
  await page.screenshot({ path: path.join(SHOTS, 'solid-chat-read-group.png') });
  await page.click('#msgList', { position: { x: 30, y: 30 } });
  check('外を押すと閉じる', (await page.$$('.cr-read-pop')).length === 0);

  /* 物件チャット: client チャンネルの自分の発言に既読、制作チーム側には出ない */
  await page.click(`.cr-room[data-key="${projectKey}"]`);
  await page.waitForSelector('.cr-chtab');
  await page.click('.cr-chtab[data-ch="client"]');
  await page.waitForFunction(() => document.querySelector('.cr-chtab.on')?.dataset.ch === 'client');
  await page.waitForTimeout(500);
  const clientHas = await page.$$eval('.cr-msg.mine', els => els.some(e => e.textContent.includes('rt-client') && e.querySelector('.cr-read')));
  check('物件 client: 読まれた発言に既読', clientHas);
  await page.screenshot({ path: path.join(SHOTS, 'solid-chat-read-project.png') });
  await page.click('.cr-chtab[data-ch="modeler"]');
  await page.waitForFunction(() => document.querySelector('.cr-chtab.on')?.dataset.ch === 'modeler');
  await page.waitForTimeout(500);
  const modelerHas = await page.$$eval('.cr-msg.mine', els => els.some(e => e.textContent.includes('rt-modeler') && e.querySelector('.cr-read')));
  check('物件 modeler: 相手が見ていないので既読なし', !modelerHas);

  await browser.close();
  console.log(fail ? `${fail} FAILED` : 'ALL PASS');
  process.exit(fail ? 1 : 0);
})();
