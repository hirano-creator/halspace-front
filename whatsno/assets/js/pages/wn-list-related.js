/* What'sNo 一覧（リスト表示）の関連資料
   ファイル名とコメントの間に、関連付け済みの資料と自動で見つけた候補をサムネイルで並べる。
   - 中身はファイル詳細の「関連」「類似」と同じ（API: GET /wn/files/related）。AI は使わない
   - 実線の枠＝関連付け済み、点線の枠＝候補（詳細画面と同じ約束）
   - 見えている行の近くだけ、20件ずつ順番に取りに行く（一覧全部を一度に頼むと API が重い）
   - サムネイルは保存済みのものだけを使い、ここでは生成しない（無ければ種類のアイコンのまま）
   wn-dashboard.js の後に読み込む。 */

const WN_REL_CHUNK   = 20;
const WN_REL_CARD_W  = 132;   // カードの幅。wn-app.css の .rowrel-card と合わせる
const WN_REL_GAP     = 8;
const WN_REL_MORE_W  = 58;    // 「ほか○件」の幅
const WN_REL_PAD     = 24;    // 欄の左右の余白の合計
const WN_REL_NAME_W  = 240;   // ファイル名の欄に必ず残す幅
const WN_REL_MAX     = 4;     // 1行に並べる最大枚数

const wnRelData  = new Map(); // fileId → items（取得済みのもの）
let wnRelQueue    = [];
let wnRelBusy     = false;
let wnRelGen      = 0;        // 描き直しの世代。古い応答で今の一覧を触らないため
let wnRelObserver = null;
let wnRelThumbObserver = null;
let wnRelLayout   = null;     // PC: { width, all, some } / スマホ: null

/* ── 取得 ── */
function wnLoadRowRelated(files, { reset = false } = {}) {
  if (reset) {
    wnRelGen++;
    wnRelQueue = [];
    wnRelData.clear();
    wnRelObserver?.disconnect();
    wnRelThumbObserver?.disconnect();
    wnRelObserver = null;
    wnRelThumbObserver = null;
    wnRelClosePop();
    document.getElementById('listArea')?.classList.remove('rowrel-off');
    document.querySelectorAll('#fileListRows .file-row-related').forEach(el => { el.innerHTML = ''; });
  }
  wnRelApplyLayout();
  if (typeof IntersectionObserver !== 'function') {
    wnRelEnqueue(files.map(f => String(f.id)));
    return;
  }
  wnRelObserver ??= new IntersectionObserver((entries, obs) => {
    const ids = [];
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      obs.unobserve(e.target);
      ids.push(e.target.dataset.fileId);
    });
    if (ids.length) wnRelEnqueue(ids);
  }, { root: wnRelScrollRoot(), rootMargin: '600px 0px' });
  files.forEach(f => {
    const row = document.getElementById(`row-related-${f.id}`)?.closest('[data-file-id]');
    if (row) wnRelObserver.observe(row);
  });
}

/* PC は #listArea の中がスクロールする。root に指定しないと先読みの余白が効かない */
function wnRelScrollRoot() {
  const area = document.getElementById('listArea');
  return area && getComputedStyle(area).overflowY === 'auto' ? area : null;
}

function wnRelEnqueue(ids) {
  if (document.getElementById('listArea')?.classList.contains('rowrel-off')) return;   // 取得できない間は頼み直さない
  wnRelQueue.push(...ids);
  wnRelPump();
}

async function wnRelPump() {
  if (wnRelBusy) return;
  wnRelBusy = true;
  try {
    while (wnRelQueue.length) {
      const gen  = wnRelGen;
      const ids  = wnRelQueue.splice(0, WN_REL_CHUNK);
      const data = await wnGetRelatedBulk(ids);
      if (gen !== wnRelGen) continue;          // 待つ間に一覧が作り直された
      if (!data) {                             // 失敗: 空の欄を残さず、元の見た目に戻す
        wnRelQueue = [];
        wnRelObserver?.disconnect();
        if (!wnRelData.size) document.getElementById('listArea')?.classList.add('rowrel-off');
        return;
      }
      ids.forEach(id => {
        wnRelData.set(id, data[id] ?? []);
        wnRelRender(id);
      });
    }
  } finally {
    wnRelBusy = false;
  }
}

/* ── 幅の計算（全行の欄の左端をそろえるため、幅は一覧で1つに決める） ── */
function wnRelApplyLayout() {
  const list = document.getElementById('listArea');
  if (!list) return false;
  const before = JSON.stringify(wnRelLayout);
  if (isMobileViewport()) {
    wnRelLayout = null;
  } else {
    const row   = list.querySelector('.file-row');
    if (!row) return false;
    const thumb = row.querySelector('.file-row-thumb');
    const cmt   = row.querySelector('.file-row-comments');
    const mt    = getComputedStyle(thumb);
    const room  = row.clientWidth - thumb.offsetWidth - parseFloat(mt.marginLeft) - (cmt?.offsetWidth || 0) - WN_REL_NAME_W - WN_REL_PAD;
    const step  = WN_REL_CARD_W + WN_REL_GAP;
    const all   = Math.max(0, Math.min(WN_REL_MAX, Math.floor((room + WN_REL_GAP) / step)));
    const some  = Math.max(0, Math.min(WN_REL_MAX - 1, Math.floor((room - WN_REL_MORE_W) / step)));
    const width = Math.max(all * step - WN_REL_GAP, some ? some * step + WN_REL_MORE_W : 0);
    /* 1枚も置けない幅では「関連資料○件」のボタンだけにする */
    wnRelLayout = { all, some, width: (width || 84) + WN_REL_PAD };
    list.style.setProperty('--rowrel-w', wnRelLayout.width + 'px');
  }
  return JSON.stringify(wnRelLayout) !== before;
}

let wnRelResizeTimer = null;
window.addEventListener('resize', () => {
  wnRelClosePop();
  clearTimeout(wnRelResizeTimer);
  wnRelResizeTimer = setTimeout(() => {
    if (layoutView !== 'list' || !wnRelApplyLayout()) return;
    wnRelData.forEach((_, id) => wnRelRender(id));
  }, 150);
});

/* ── 描画 ── */
function wnRelReason(item) {
  if (item.linked) return '関連付け済み';
  const m = Array.isArray(item.match) ? item.match : [];
  if (m.includes('name') && m.includes('look')) return '候補：名前・見た目が近い';
  return m.includes('look') ? '候補：見た目が近い' : '候補：名前が近い';
}

function wnRelCardHtml(item) {
  const { icon, cls } = wnFileIcon(item.file_name, item.mime_type);
  const ext  = (item.file_name || '').includes('.') ? item.file_name.split('.').pop() : '';
  const name = h(item.file_name);
  return `<div class="rowrel-card${item.linked ? '' : ' is-suggest'}">
    <a href="file-detail.html?id=${encodeURIComponent(item.id)}" title="${name}（${wnRelReason(item)}）">
      <span class="rowrel-thumb" data-rel-thumb="${item.id}">
        <i class="fa-solid ${icon} ${cls}"></i>
        ${ext && ext.length <= 5 ? `<span class="rowrel-ext">${h(ext.toUpperCase())}</span>` : ''}
      </span>
      <span class="rowrel-name">${name}</span>
    </a>
    ${item.linked ? '' : `<button type="button" class="rowrel-add" data-rel-add="${item.id}" aria-label="${name}を関連に追加">＋関連</button>`}
  </div>`;
}

function wnRelHeadHtml(items, inPop = false) {
  const sug = items.filter(x => !x.linked).length;
  const tight = wnRelLayout && wnRelLayout.all < 2 && !inPop;   // カード1枚分の幅には内訳まで入らない
  const note = !sug || tight ? '' : (sug === items.length ? '（候補）' : `（うち候補${sug}件）`);
  return `<div class="rowrel-head">関連資料 <span>${items.length}件${note}</span></div>`;
}

function wnRelRender(fileId) {
  const el    = document.getElementById(`row-related-${fileId}`);
  const items = wnRelData.get(String(fileId));
  if (!el || !items) return;
  wnRelBind(el, fileId);

  if (!items.length) {
    el.innerHTML = `<div class="rowrel-none">関連資料はありません</div>
      <a class="rowrel-pick" href="file-detail.html?id=${encodeURIComponent(fileId)}&relate=1">＋ ファイルを関連付ける</a>`;
    return;
  }
  const L = wnRelLayout;
  if (L && !L.all) {
    el.innerHTML = `<button type="button" class="rowrel-more is-only" data-rel-more>関連資料<br>${items.length}件</button>`;
    return;
  }
  const show = !L || items.length <= L.all ? items.length : L.some;
  el.innerHTML = `${wnRelHeadHtml(items)}
    <div class="rowrel-cards">
      ${items.slice(0, show).map(wnRelCardHtml).join('')}
      ${items.length > show ? `<button type="button" class="rowrel-more" data-rel-more>${show ? `ほか<br>${items.length - show}件` : `${items.length}件を<br>見る`}</button>` : ''}
    </div>`;
  wnRelWatchThumbs(el);
}

/* ── 操作 ──
   行そのものが「押すと詳細を開く」なので、カードやボタンを押したときは行へ伝えない。
   選択モードの間は行の選択を優先する（リンクだけ止めて、クリックは行へ通す）。 */
function wnRelBind(el, fileId) {
  if (el.dataset.relBound) return;
  el.dataset.relBound = '1';
  el.addEventListener('click', e => {
    const hit = e.target.closest('a, button');
    if (!hit) return;
    if (selectMode) { e.preventDefault(); return; }
    e.stopPropagation();
    wnRelHandle(e, hit, fileId);
  });
}

function wnRelHandle(e, hit, fileId) {
  if (hit.dataset.relAdd) { wnRelAdd(fileId, hit.dataset.relAdd, hit); return; }
  if ('relMore' in hit.dataset) { wnRelOpenPop(fileId, hit); return; }
  /* 詳細から「一覧」で戻ったとき、押した行の位置に戻す */
  if (hit.tagName === 'A') wnLastOpenedFileId = String(fileId);
}

async function wnRelAdd(fileId, relatedId, btn) {
  btn.disabled = true;
  const ok = await wnAddRelation(fileId, parseInt(relatedId, 10));
  if (!ok) {
    btn.disabled = false;
    wnShowToast('追加に失敗しました（すでに関連付けられているかもしれません）', 'danger');
    return;
  }
  wnShowToast('関連ファイルに追加しました', 'success');
  wnRelMarkLinked(String(fileId), String(relatedId));
  wnRelMarkLinked(String(relatedId), String(fileId));   // 関連付けは双方向。相手の行も出ていれば直す
}

function wnRelMarkLinked(fileId, relatedId) {
  const items = wnRelData.get(fileId);
  if (!items) return;
  let item = items.find(x => String(x.id) === relatedId);
  if (!item) {
    const f = allFiles.find(x => String(x.id) === relatedId);
    if (!f) return;
    item = { ...f, match: [] };
    items.push(item);
  }
  item.linked = true;
  /* 関連付け済みを先に。それぞれの中の順番は変えない */
  wnRelData.set(fileId, [...items.filter(x => x.linked), ...items.filter(x => !x.linked)]);
  wnRelRender(fileId);
  if (wnRelPop && wnRelPop.dataset.for === fileId) wnRelFillPop(fileId);
}

/* ── 「ほか○件」の小窓 ── */
let wnRelPop = null;
let wnRelPopOpener = null;
let wnRelPopTop = 0;

function wnRelOpenPop(fileId, btn) {
  const wasFor = wnRelPop?.dataset.for;
  wnRelClosePop();
  if (wasFor === String(fileId)) return;   // もう一度押したら閉じる
  const rect = btn.getBoundingClientRect();
  wnRelPop = document.createElement('div');
  wnRelPop.className = 'rowrel-pop';
  wnRelPop.dataset.for = String(fileId);
  wnRelPop.setAttribute('role', 'dialog');
  wnRelPop.setAttribute('aria-label', '関連資料');
  wnRelPop.tabIndex = -1;
  wnRelPop.addEventListener('click', e => {
    const hit = e.target.closest('a, button');
    if (!hit) return;
    if ('relClose' in hit.dataset) { wnRelClosePop(true); return; }
    wnRelHandle(e, hit, fileId);
  });
  document.body.appendChild(wnRelPop);
  wnRelFillPop(String(fileId));

  const w = wnRelPop.offsetWidth, ht = wnRelPop.offsetHeight, m = 12;
  const below = rect.bottom + 6;
  const top   = below + ht <= innerHeight - m ? below : rect.top - 6 - ht;   // 下に入らなければ上へ
  wnRelPop.style.left = Math.max(m, Math.min(rect.right - w, innerWidth - w - m)) + 'px';
  wnRelPop.style.top  = Math.max(m, Math.min(top, innerHeight - ht - m)) + 'px';
  wnRelPopOpener = fileId;
  wnRelPopTop = rect.top;
  wnRelPop.focus({ preventScroll: true });
}

function wnRelFillPop(fileId) {
  const items = wnRelData.get(fileId) ?? [];
  wnRelPop.innerHTML = `<div class="rowrel-pop-top">${wnRelHeadHtml(items, true)}
      <button type="button" class="rowrel-pop-x" data-rel-close aria-label="閉じる"><i class="fa-solid fa-xmark"></i></button></div>
    <div class="rowrel-grid">${items.map(wnRelCardHtml).join('')}</div>`;
  wnRelWatchThumbs(wnRelPop);
}

function wnRelClosePop(refocus = false) {
  if (!wnRelPop) return;
  wnRelPop.remove();
  wnRelPop = null;
  if (refocus) document.querySelector(`#row-related-${wnRelPopOpener} [data-rel-more]`)?.focus({ preventScroll: true });
}

document.addEventListener('pointerdown', e => {
  if (wnRelPop && !wnRelPop.contains(e.target) && !e.target.closest('[data-rel-more]')) wnRelClosePop();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && wnRelPop) wnRelClosePop(true); });
document.addEventListener('scroll', e => {
  if (!wnRelPop || wnRelPop.contains(e.target)) return;
  /* 開いた元の行が動いたときだけ閉じる（ほかの場所のスクロールでは閉じない） */
  const row = document.getElementById(`row-related-${wnRelPopOpener}`)?.querySelector('[data-rel-more]');
  if (!row || Math.abs(row.getBoundingClientRect().top - wnRelPopTop) > 4) wnRelClosePop();
}, true);

/* ── サムネイル（保存済みのものを使う） ── */
const wnRelThumbUrls = new Map();   // キャッシュ鍵 → Promise<objectURL|null>。同じ資料が何行にも出るため

function wnRelThumbUrl(item) {
  const gen = (typeof WN_THUMB_GEN !== 'undefined') ? WN_THUMB_GEN : '';
  const key = `thumb_${item.id}_${item.updated_at ?? item.created_at ?? ''}_${THUMB_VER}_${gen}`;   // loadOneThumbnail と同じ鍵
  if (thumbMemCache[key]) return Promise.resolve(thumbMemCache[key]);
  if (!wnRelThumbUrls.has(key)) {
    const job = (async () => {
      let blob = await ThumbCache.get(key).catch(() => null);
      if (!blob) {
        await wnRelThumbSem.acquire();
        try { blob = await wnFetchServerThumb(item.id, item.updated_at ?? item.created_at); }
        finally { wnRelThumbSem.release(); }
        if (blob) await ThumbCache.set(key, blob).catch(() => {});
      }
      if (!blob) { wnRelThumbUrls.delete(key); return null; }   // 後で生成されるかもしれないので覚えない
      return (thumbMemCache[key] = URL.createObjectURL(blob));
    })();
    wnRelThumbUrls.set(key, job);
  }
  return wnRelThumbUrls.get(key);
}
const wnRelThumbSem = wnMakeSemaphore(4);

function wnRelWatchThumbs(root) {
  const els = root.querySelectorAll('[data-rel-thumb]');
  if (typeof IntersectionObserver !== 'function') { els.forEach(wnRelLoadThumb); return; }
  wnRelThumbObserver ??= new IntersectionObserver((entries, obs) => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      obs.unobserve(e.target);
      wnRelLoadThumb(e.target);
    });
  }, { rootMargin: '300px' });
  els.forEach(el => wnRelThumbObserver.observe(el));
}

async function wnRelLoadThumb(el) {
  const owner = el.closest('.rowrel-pop')?.dataset.for ?? el.closest('[data-file-id]')?.dataset.fileId;
  const item  = wnRelData.get(String(owner))?.find(x => String(x.id) === el.dataset.relThumb);
  if (!item || !wnThumbEligible(item)) return;
  const url = await wnRelThumbUrl(item);
  if (!url || !el.isConnected) return;
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  /* 写真は枠いっぱい、図面・書類は切れないように全体を見せる */
  if (/\.(jpe?g|heic|heif|webp|mp4|mov|avi|webm)$/i.test(item.file_name)) img.className = 'is-photo';
  img.onload = () => { el.querySelector('i')?.remove(); el.prepend(img); };
  img.src = url;
}
