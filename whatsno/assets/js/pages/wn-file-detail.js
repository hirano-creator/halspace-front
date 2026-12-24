'use strict';
/* What'sNo ファイル詳細ページ */

let currentUser = null;
let fileData    = null;
const fileId    = new URLSearchParams(location.search).get('id');

/* ── PDF プレビュー回転状態 ── */
let pdfPreviewDoc  = null;
let pdfPreviewPage = 1;
let pdfPreviewRot  = 0;   // ビューア側追加回転: 0 | 90 | 180 | 270
let pdfViewMode    = 'single';  // 'single' | 'grid'
let pdfGridRendered = false;    // グリッド描画済みフラグ（回転時に無効化）

/* ── グリッド：ページ選択モード ── */
let pdfGridSelectMode = false;
let pdfGridSelectedPages = new Set();  // 1-indexed ページ番号
let pdfGridCellRefs = new Map();       // n -> { box, chk } （全選択トグル用）

/* ── グリッド：長押しドラッグでページの並べ替え ── */
let pdfGridOrder = null;        // 表示順（元のページ番号の配列）。null = 元の順
let pdfGridDragEndAt = 0;       // 直後の click を無視するための時刻

let _activePdfRenderTask = null;  // 現在実行中のPDFレンダリングタスク（タイムアウト制御用）
let _filePassword         = null;  // パスワード付きOfficeファイルを開いたときの { id, value }（メモリ上だけ）
let _pdfLoadGeneration   = 0;     // loadPdfPreview の呼び出し世代番号（古い呼び出しを無効化）

/* ── ズーム状態 ── */
let pdfZoomFactor    = 1.0;
let pdfBaseCssW      = 0;
let pdfBaseCssH      = 0;
let imgZoomFactor    = 1.0;
let imgPanX          = 0;   // 画像ドラッグ移動オフセット(px)
let imgPanY          = 0;
let imgPreviewRot    = 0;   // 画像ビューア回転: 0 | 90 | 180 | 270
let pdfPanX          = 0;   // PDFドラッグ移動オフセット(px)
let pdfPanY          = 0;
let officeZoomFactor = 1.0; // Excel/Word (クライアント側レンダリング) ズーム倍率

/* ── Ctrl+ホイール：ブラウザズーム防止＋in-appズームを一本化 ── */
window.addEventListener('wheel', e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();                 // ブラウザズームを常時ブロック

  const pdfContainer  = document.getElementById('pdfContainer');
  const previewArea   = document.getElementById('previewArea');
  const factor        = e.deltaY < 0 ? 1.1 : 0.9;

  /* PDF ズーム */
  if (pdfContainer && pdfContainer.style.display !== 'none' && pdfContainer.contains(e.target)) {
    pdfZoomFactor = Math.max(0.25, Math.min(4.0, pdfZoomFactor * factor));
    if (pdfZoomFactor <= 1.0) { pdfPanX = 0; pdfPanY = 0; }
    const canvas = document.getElementById('pdfCanvas');
    if (canvas && pdfBaseCssW) {
      applyPdfTransform(canvas);
      showPreviewZoomLabel(Math.round(pdfZoomFactor * 100) + '%');
      updatePdfPanCursor();
    }
    return;
  }

  /* 画像ズーム */
  if (previewArea) {
    const img = previewArea.querySelector('img');
    if (img) {
      zoomImg(img, factor);
      return;
    }
  }

  /* Excel/Word クライアント側レンダリングズーム (officeContainer が表示中) */
  const officeContainer = document.getElementById('officeContainer');
  if (officeContainer && officeContainer.style.display !== 'none') {
    officeZoomFactor = Math.max(0.25, Math.min(4.0, officeZoomFactor * factor));
    officeContainer.style.zoom = officeZoomFactor;
    showPreviewZoomLabel(Math.round(officeZoomFactor * 100) + '%');
  }
}, { passive: false, capture: true });

/* 画像をズーム（倍率を乗算。ホイール／ボタン共通） */
function zoomImg(img, factor) {
  imgZoomFactor = Math.max(0.25, Math.min(4.0, imgZoomFactor * factor));
  if (imgZoomFactor <= 1.0) { imgPanX = 0; imgPanY = 0; }  // 等倍以下は再センタリング
  img.style.transformOrigin = 'center center';
  img.style.cursor          = imgZoomFactor > 1.0 ? 'grab' : '';
  applyImgTransform(img);
  showPreviewZoomLabel(Math.round(imgZoomFactor * 100) + '%');
}

/* 画像の transform（移動＋回転＋拡大）を適用 */
function applyImgTransform(img) {
  /* 90°/270° 回転時は縦横が入れ替わるため、エリアに収まるよう補正倍率をかける */
  let rotFit = 1;
  if (imgPreviewRot === 90 || imgPreviewRot === 270) {
    const area = document.getElementById('previewArea');
    if (area && img.offsetWidth && img.offsetHeight) {
      const ar = area.getBoundingClientRect();
      rotFit = Math.min(1, ar.width / img.offsetHeight, ar.height / img.offsetWidth);
    }
  }
  img.style.transformOrigin = 'center center';
  img.style.transform = `translate(${imgPanX}px, ${imgPanY}px) rotate(${imgPreviewRot}deg) scale(${imgZoomFactor * rotFit})`;
}

/* PDF の transform（移動＋拡大）を適用（クランプ込み） */
function applyPdfTransform(canvas) {
  clampPdfPan();
  canvas.style.transform       = `translate(${pdfPanX}px, ${pdfPanY}px) scale(${pdfZoomFactor})`;
  canvas.style.transformOrigin = 'center center';
}

/* PDFのパン移動量をコンテナ内に制限 */
function clampPdfPan() {
  const c = document.getElementById('pdfContainer');
  if (!c || !pdfBaseCssW) return;
  const maxX = Math.max(0, (pdfBaseCssW * pdfZoomFactor - c.clientWidth)  / 2);
  const maxY = Math.max(0, (pdfBaseCssH * pdfZoomFactor - c.clientHeight) / 2);
  pdfPanX = Math.max(-maxX, Math.min(maxX, pdfPanX));
  pdfPanY = Math.max(-maxY, Math.min(maxY, pdfPanY));
}

/* PDFがパン可能なら grab カーソルに */
function updatePdfPanCursor() {
  const c = document.getElementById('pdfContainer');
  if (!c) return;
  const pannable = pdfBaseCssW * pdfZoomFactor > c.clientWidth ||
                   pdfBaseCssH * pdfZoomFactor > c.clientHeight;
  c.style.cursor = pannable ? 'grab' : '';
}

document.addEventListener('DOMContentLoaded', async () => {
  if (!fileId) { location.href = 'dashboard.html'; return; }
  currentUser = requireSpaceAuth();
  if (!currentUser) return;
  wnApplyExtendedOptionsUi();
  applyMobileCommentPosition();
  window.addEventListener('resize', applyMobileCommentPosition);
  await loadFile();
  initActions();
  initComments();
  initTags();
  initQrModal();
  initRejectModal();
  initViewers();
  initShareModal();
  initConvert();
  initBottomNav();
  initRightPanelTabs();
  initRelations();
  initEmailModal();
  initAaPostModal();
  initOfficeEditBack();
  initAnnotMode();
  initPhotoSave();     /* ダウンロードをメニュー化するので initDetailMenus より前 */
  initDetailMenus();   /* 各ボタンの表示条件が決まった後に呼ぶ（変換可否などを見るため） */
});

/* モバイル時、コメントパネル(.detail-right)を .detail-info-section の前に
   移動する（PCに戻ったら元の位置に戻す） */
function applyMobileCommentPosition() {
  const isMobile     = window.innerWidth <= 768;
  const detailRight  = document.querySelector('.detail-right');
  const detailLeft   = document.querySelector('.detail-left');
  const detailBody   = document.querySelector('.detail-body');
  const infoSection  = document.querySelector('.detail-info-section');
  if (!detailRight || !detailLeft || !detailBody || !infoSection) return;

  const movedToLeft = detailRight.parentElement === detailLeft;
  if (isMobile && !movedToLeft) {
    detailLeft.insertBefore(detailRight, infoSection);
  } else if (!isMobile && movedToLeft) {
    detailBody.appendChild(detailRight);
  }
}

/* ────────────────────────────────
   ファイルデータ取得・描画
   ──────────────────────────────── */
async function loadFile() {
  fileData = await wnGetFile(fileId);
  if (!fileData) {
    wnShowToast('ファイルが見つかりません', 'danger');
    setTimeout(() => location.href = 'dashboard.html', 1500);
    return;
  }
  renderAll();
}

function renderAll() {
  renderHeader();
  renderActionBar();
  renderApproval();
  renderPreview();
  renderInfo();
  renderTags();
  renderVersions();
  loadComments();
  loadSimilarFiles();
}

function renderHeader() {
  document.title = `${fileData.file_name} | What'sNo`;
  document.getElementById('topFileName').textContent = fileData.file_name;
  initRename();
}

function initRename() {
  const label = document.getElementById('topFileName');
  const input = document.getElementById('topFileNameInput');
  if (!label || !input || label.dataset.renameInit) return;
  label.dataset.renameInit = '1';

  const enterEdit = () => {
    input.value = fileData.file_name;
    label.style.display = 'none';
    input.style.display = '';
    input.focus();
    input.select();
  };

  const commitEdit = async () => {
    const newName = input.value.trim();
    input.style.display = 'none';
    label.style.display = '';
    if (!newName || newName === fileData.file_name) return;

    const data = await wnRenameFile(fileId, newName);
    if (data) {
      fileData = { ...fileData, ...data };
      document.title = `${fileData.file_name} | What'sNo`;
      label.textContent = fileData.file_name;
      wnShowToast('ファイル名を変更しました', 'success');
    } else {
      wnShowToast('ファイル名の変更に失敗しました', 'danger');
    }
  };

  label.addEventListener('click', enterEdit);
  input.addEventListener('blur', commitEdit);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { input.value = fileData.file_name; input.blur(); }
  });
}

function renderActionBar() {
  if (fileData.version > 1) {
    const vBadge = document.getElementById('fileVersionBadge');
    vBadge.textContent = `v${fileData.version}`;
    vBadge.style.display = '';
  }
  const likeBtn = document.getElementById('likeBtn');
  likeBtn.classList.toggle('liked', !!fileData.liked);
  likeBtn.querySelector('i').className = `fa-${fileData.liked ? 'solid' : 'regular'} fa-heart`;
  document.getElementById('likeCount').textContent = fileData.like_count ?? 0;
}

/* ────────────────────────────────
   承認ワークフロー
   ──────────────────────────────── */
function renderApproval() {
  const status  = fileData.approval_status ?? 'none';
  const badge   = wnApprovalBadge(status);
  const isOwner = currentUser && fileData.uploader && fileData.uploader.id === currentUser.id;
  const isAdmin = currentUser && ['admin','super_admin'].includes(currentUser.role);

  // アクションバーのバッジ
  const badgeEl = document.getElementById('approvalBadge');
  if (status !== 'none') {
    badgeEl.innerHTML = `<span style="font-size:12px;font-weight:700;padding:3px 10px;border-radius:20px;
      color:${badge.color};background:${badge.bg};">
      ${badge.label}
    </span>`;
  } else {
    badgeEl.innerHTML = '';
  }

  // アクションバーのボタン
  const actionsEl = document.getElementById('approvalActions');
  let btns = '';
  if (status === 'none' || status === 'rejected') {
    if (isOwner || isAdmin) {
      btns = `<button class="btn btn-outline btn-sm" id="submitApprovalBtn" style="color:#F57C00;border-color:#F57C00;">
        <i class="fa-solid fa-paper-plane"></i> 承認申請
      </button>`;
    }
  } else if (status === 'pending') {
    if (isAdmin) {
      btns = `
        <button class="btn btn-sm" id="approveBtn" style="background:#2E7D32;color:#fff;">
          <i class="fa-solid fa-check"></i> 承認
        </button>
        <button class="btn btn-outline btn-sm" id="rejectBtn" style="color:#C62828;border-color:#C62828;">
          <i class="fa-solid fa-rotate-left"></i> 差し戻し
        </button>`;
    }
    if (isOwner) {
      btns += `<button class="btn btn-ghost btn-sm" id="cancelApprovalBtn">
        <i class="fa-solid fa-xmark"></i> 申請取消
      </button>`;
    }
  } else if (status === 'approved') {
    if (isAdmin) {
      btns = `<button class="btn btn-ghost btn-sm" id="cancelApprovalBtn">
        <i class="fa-solid fa-xmark"></i> 承認取消
      </button>`;
    }
  }
  actionsEl.innerHTML = btns;

  // イベント登録
  document.getElementById('submitApprovalBtn')?.addEventListener('click', async () => {
    const data = await wnSubmitApproval(fileId);
    if (data) { fileData = { ...fileData, ...data }; renderApproval(); wnShowToast('承認を申請しました', 'success'); }
    else wnShowToast('申請に失敗しました', 'danger');
  });

  document.getElementById('approveBtn')?.addEventListener('click', async () => {
    if (!confirm('このファイルを承認しますか？')) return;
    const data = await wnApprove(fileId);
    if (data) { fileData = { ...fileData, ...data }; renderApproval(); wnShowToast('承認しました', 'success'); }
    else wnShowToast('承認に失敗しました', 'danger');
  });

  document.getElementById('rejectBtn')?.addEventListener('click', () => {
    document.getElementById('rejectComment').value = '';
    document.getElementById('rejectModal').classList.remove('hidden');
  });

  document.getElementById('cancelApprovalBtn')?.addEventListener('click', async () => {
    if (!confirm('承認申請を取り消しますか？')) return;
    const data = await wnCancelApproval(fileId);
    if (data) { fileData = { ...fileData, ...data }; renderApproval(); wnShowToast('申請を取り消しました', 'info'); }
    else wnShowToast('操作に失敗しました', 'danger');
  });

  // 承認ワークフローカード（サイドカード）
  const cardBody = document.getElementById('approvalCardBody');
  const statusLabels = { none: '未申請', pending: '承認申請中', approved: '承認済み', rejected: '差し戻し' };
  let cardHtml = `<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
    <span style="font-size:13px;font-weight:700;padding:4px 12px;border-radius:20px;
      color:${badge.color};background:${badge.bg};">${badge.label}</span>
  </div>`;

  if (status === 'approved' || status === 'rejected') {
    cardHtml += `<div style="font-size:12px;color:var(--muted);line-height:1.8;">
      <div>処理日時: ${fileData.approved_at ? new Date(fileData.approved_at).toLocaleString('ja-JP') : '—'}</div>
    </div>`;
  }
  if (fileData.approval_comment) {
    cardHtml += `<div style="margin-top:8px;padding:8px 10px;background:${badge.bg};border-radius:6px;
      font-size:12px;color:${badge.color};line-height:1.6;">
      <i class="fa-solid fa-comment-dots"></i> ${h(fileData.approval_comment)}
    </div>`;
  }
  if (status === 'none') {
    cardHtml += `<p style="font-size:12px;color:var(--muted);">承認申請すると、管理者が承認・差し戻しできるようになります。</p>`;
  }
  cardBody.innerHTML = cardHtml;

  /* 「その他 → 承認」の説明に今の状況を出す（承認はヘッダーに出さないので、ここで気づけるように） */
  const menuDesc = document.getElementById('fdApprovalMenuDesc');
  if (menuDesc) menuDesc.textContent = status === 'none' ? '承認の申請・状況の確認' : `現在：${statusLabels[status] ?? badge.label}`;
}

/* 差し戻しモーダル初期化 */
function initRejectModal() {
  document.getElementById('rejectModalClose').addEventListener('click', () => {
    document.getElementById('rejectModal').classList.add('hidden');
  });
  document.getElementById('rejectCancelBtn').addEventListener('click', () => {
    document.getElementById('rejectModal').classList.add('hidden');
  });
  document.getElementById('rejectSubmitBtn').addEventListener('click', async () => {
    const comment = document.getElementById('rejectComment').value.trim();
    const btn = document.getElementById('rejectSubmitBtn');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 処理中…';
    const data = await wnReject(fileId, comment);
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-rotate-left"></i> 差し戻す';
    document.getElementById('rejectModal').classList.add('hidden');
    if (data) { fileData = { ...fileData, ...data }; renderApproval(); wnShowToast('差し戻しました', 'info'); }
    else wnShowToast('差し戻しに失敗しました', 'danger');
  });
}

function renderPreview() {
  const { icon, cls } = wnFileIcon(fileData.file_name, fileData.mime_type);
  document.getElementById('previewIcon').className = `fa-solid ${icon} ${cls}`;

  const ext  = fileData.file_name.split('.').pop().toLowerCase();
  const mime = fileData.mime_type ?? '';
  console.log('[renderPreview] fileId=' + fileId, 'name=' + fileData.file_name, 'ext=' + ext, 'mime=' + mime, 'size=' + fileData.file_size);

  const showImg = (src) => {
    const img = document.createElement('img');
    img.src = src;
    img.onload = () => {
      document.getElementById('previewPlaceholder').style.display = 'none';
      document.getElementById('previewArea').appendChild(img);
      initImgWheelZoom(img);
    };
    img.onerror = () => { document.getElementById('previewHint').textContent = 'プレビューを読み込めませんでした'; };
  };

  /* ファイル種別判定: 拡張子を最優先。DB の mime_type が誤登録されているケースに耐える */
  if (ext === 'pdf' || mime === 'application/pdf') {
    document.getElementById('previewHint').textContent = 'PDF読み込み中…';
    loadPdfPreview(1);
  } else if (wnIsTiff(fileData.file_name, mime)) {
    /* Safari 以外は <img> で TIFF を表示できないので UTIF.js で PNG 化して表示 */
    document.getElementById('previewHint').textContent = 'TIFFを変換中…';
    (async () => {
      try {
        const cached = await (window.WnPreviewCache?.get(fileId, fileData.updated_at) ?? null);
        if (cached) { showImg(URL.createObjectURL(cached)); return; }
        const buffer = await wnFetchFileBuffer(fileId, {
          onProgress: pct => { document.getElementById('previewHint').textContent = `読み込み中… ${pct}%`; },
        });
        if (!buffer) throw new Error('ファイル取得失敗');
        const canvas = await wnTiffToCanvas(buffer);
        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error('画像化に失敗');
        window.WnPreviewCache?.set(fileId, fileData.updated_at, blob).catch(() => {});
        showImg(URL.createObjectURL(blob));
      } catch (e) {
        console.error('TIFF preview error:', e);
        document.getElementById('previewHint').textContent = 'TIFFのプレビューに失敗しました: ' + e.message;
      }
    })();
  } else if (['html', 'htm'].includes(ext) || mime === 'text/html') {
    showHtmlPreview();
  } else if (['heic', 'heif'].includes(ext) || mime === 'image/heic' || mime === 'image/heif') {
    document.getElementById('previewHint').textContent = 'HEICを変換中…';
    (async () => {
      try {
        if (typeof heic2any === 'undefined') throw new Error('heic2any未読み込み');
        /* キャッシュに変換済み JPEG があれば即表示 */
        const cached = await (window.WnPreviewCache?.get(fileId, fileData.updated_at) ?? null);
        if (cached) {
          showImg(URL.createObjectURL(cached));
          return;
        }
        const buffer = await wnFetchFileBuffer(fileId);
        if (!buffer) throw new Error('ファイル取得失敗');
        let blob = await heic2any({ blob: new Blob([buffer], { type: 'image/heic' }), toType: 'image/jpeg', quality: 0.85 });
        if (Array.isArray(blob)) blob = blob[0];
        /* 変換済み JPEG をキャッシュ保存（次回は変換不要） */
        window.WnPreviewCache?.set(fileId, fileData.updated_at, blob).catch(() => {});
        showImg(URL.createObjectURL(blob));
      } catch(e) {
        console.error('HEIC preview error:', e);
        document.getElementById('previewHint').textContent = 'HEICのプレビューに失敗しました: ' + e.message;
      }
    })();
  } else if (['png','jpg','jpeg','gif','webp','svg'].includes(ext) || mime.startsWith('image/')) {
    document.getElementById('previewHint').textContent = 'プレビュー読み込み中…';
    showImg(wnPublicViewUrl(fileId));
  } else if (mime.startsWith('video/') || ['mp4','mov','avi'].includes(ext)) {
    document.getElementById('previewHint').textContent = '';
    wnGetViewUrl(fileId).then(url => {
      if (!url) { document.getElementById('previewHint').textContent = 'プレビューを読み込めませんでした'; return; }
      const video = document.createElement('video');
      video.src = url;
      video.controls = true;
      video.style.cssText = 'width:100%;height:100%;object-fit:contain;';
      document.getElementById('previewPlaceholder').parentElement.appendChild(video);
      document.getElementById('previewPlaceholder').style.display = 'none';
    });
  } else if (['pptx','ppt','pptm'].includes(ext)) {
    /* サーバー側で PDF に変換し、既存の PDF.js ビューアで表示 */
    document.getElementById('previewHint').textContent = 'スライドを変換中…';
    loadPdfPreview(1);
  } else if (wnIsOfficeFile(fileData.file_name)) {
    showOfficePreview();
  } else if (['dxf'].includes(ext)) {
    loadSheetEyeEmbed(fileId, fileData.file_name);
  } else if (['stl', 'stp', 'step'].includes(ext)) {
    showModel3dPreview(ext);
  } else {
    document.getElementById('previewHint').textContent = 'このファイル形式はブラウザプレビュー非対応です';
  }

  /* 注釈ボタン：PDF・画像のみ表示（PowerPoint・TIFFは対象外） */
  /* 拡張オプション未契約の会社では出さない（wnApplyExtendedOptionsUi で隠した後にここで再表示していた） */
  const annotatable = wnIsAnnotatable(fileData.file_name, mime)
    && (typeof wnHasExtendedOptions !== 'function' || wnHasExtendedOptions());
  const annotBtn = document.getElementById('annotateBtn');
  if (annotBtn) annotBtn.style.display = annotatable ? '' : 'none';
}

/* ────────────────────────────────
   HTML プレビュー
   - 利用者がアップロードした HTML なので sandbox（スクリプト・フォーム・ポップアップ不可、
     別オリジン扱い）の iframe に srcdoc で流し込む。トークン等には一切触れられない。
   - 相対パスの画像・CSS は単体ファイルでは解決できないため表示されない。
   ──────────────────────────────── */
function wnDecodeHtmlBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  /* BOM → <meta charset> → UTF-8 厳密デコード → Shift_JIS の順で判定 */
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return new TextDecoder('utf-8').decode(bytes);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const m = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i);
  if (m) {
    try { return new TextDecoder(m[1].toLowerCase()).decode(bytes); } catch { /* 不明なラベル → 下へ */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('shift_jis').decode(bytes); }
}

async function showHtmlPreview() {
  const placeholder = document.getElementById('previewPlaceholder');
  const hint        = document.getElementById('previewHint');
  const frame       = document.getElementById('previewFrame');
  hint.textContent = 'HTML読み込み中…';
  try {
    const buffer = await wnFetchFileBuffer(fileId, {
      onProgress: pct => { hint.textContent = `読み込み中… ${pct}%`; },
    });
    if (!buffer) throw new Error('ファイル取得失敗');
    /* デコード済みの文字列を渡すので、元の charset 宣言（Shift_JIS 等）は外す。
       残すと srcdoc(UTF-8) と食い違って再読み込みが走り、白紙になる */
    const html = wnDecodeHtmlBuffer(buffer)
      .replace(/<meta[^>]+charset\s*=[^>]*>/gi, '');
    frame.setAttribute('sandbox', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.style.background = '#fff';
    frame.onload = () => { placeholder.style.display = 'none'; };
    frame.srcdoc = html;
    frame.style.display = 'block';
  } catch (e) {
    console.error('HTML preview error:', e);
    hint.textContent = 'HTMLのプレビューに失敗しました: ' + e.message;
  }
}

/* ────────────────────────────────
   3Dモデル (STL / STEP) プレビュー
   - 表示は app/model3d.html（SOLID と同じ model-viewer.js）を iframe で埋め込む。
     このページは DXF 用に three@0.160 を読んでいて、STL/STEP 用の 0.128 と同居できないため分けている
   - ファイル本体はここで取得して iframe に渡す（iframe 側は API に触らない）
   ──────────────────────────────── */
async function showModel3dPreview(ext) {
  const placeholder = document.getElementById('previewPlaceholder');
  const hint        = document.getElementById('previewHint');
  const frame       = document.getElementById('previewFrame');
  hint.textContent = '3Dモデルを読み込み中…';
  try {
    const ready = new Promise(r => { frame.onload = r; });
    frame.src = 'model3d.html?v=20261117';
    const buffer = await wnFetchFileBuffer(fileId, {
      timeoutMs: 300000,
      onProgress: pct => { hint.textContent = `読み込み中… ${pct}%`; },
    });
    if (!buffer) throw new Error('ファイル取得失敗');
    await ready;
    placeholder.style.display = 'none';
    frame.style.display = 'block';
    const ok = await frame.contentWindow.wnOpenModel(buffer, ext);
    if (ok) { await saveModel3dThumbIfMissing(frame); initModel3dDims(frame); }
  } catch (e) {
    console.error('3D preview error:', e);
    frame.style.display = 'none';
    placeholder.style.display = '';
    hint.textContent = '3Dモデルのプレビューに失敗しました: ' + e.message;
  }
}

/* 3Dモデルの寸法。モデルのファイルは書き換えず、寸法と「横に並べる図面」をファイルごとに保存する。
   画面の部品は iframe 側（assets/js/wn-model-measure.js）にあり、API にはこちらだけが触る。
   寸法の取得に失敗したとき（API が古い等）は、寸法のボタン自体を出さない */
async function initModel3dDims(frame) {
  try {
    const win = frame.contentWindow;
    if (!win || !win.wnModelDimsInit) return;
    const res = await wnFetch(`/wn/files/${fileId}/dims`);
    if (!res || !res.ok) return;
    const data = await res.json();
    const baseName = (fileData?.file_name || '').replace(/\.[^.]+$/, '');
    win.wnModelDimsInit({
      dims: Array.isArray(data.dims) ? data.dims : [],
      drawing: data.drawing || null,
      async save(payload) {
        const r = await wnFetch(`/wn/files/${fileId}/dims`, { method: 'PUT', body: JSON.stringify(payload) });
        return !!(r && r.ok);
      },
      /* 図面の候補。何も入れていないときは、関連ファイルと「同じ名前のPDF」を先に出す */
      async searchPdfs(q) {
        const isPdf = f => /\.pdf$/i.test(f.file_name || '');
        const out = [], seen = new Set();
        const add = f => { if (isPdf(f) && !seen.has(f.id)) { seen.add(f.id); out.push({ id: f.id, file_name: f.file_name }); } };
        if (!q) (typeof relationsCache !== 'undefined' ? relationsCache : []).forEach(add);
        const term = q || baseName;
        if (term) ((await wnGetFiles({ search: term })).data ?? []).forEach(add);
        return out;
      },
      fetchBuffer: id => wnFetchFileBuffer(id),
    });
  } catch (e) {
    console.error('3D dims init error:', e);
  }
}

/* 3D表示ができたら、その場で一覧用サムネイルを撮ってサーバーに保存する（まだ無いときだけ）。
   ファイルはもう読み込み済みなので追加の通信はほぼ無い。一覧では重いファイルやスマホでは作らないので、
   ここが確実に作れる場所になる */
async function saveModel3dThumbIfMissing(frame) {
  try {
    const res = await fetch(wnThumbUrl(fileId, fileData.updated_at ?? fileData.created_at));
    if (res.status !== 404) return;
    const blob = await frame.contentWindow.wnModelThumb();
    if (blob) await wnUploadThumb(fileId, blob);
  } catch (e) { console.warn('3D thumb save skipped:', e); }
}

/* ────────────────────────────────
   Office (Excel / Word) プレビュー
   - クライアント側で直接レンダリング（Microsoft Office Online Viewerに依存しない）
   - Excel(.xlsx/.xls/.xlsm): SheetJS で全シートをHTMLテーブル化
   - Word(.docx): mammoth.js でHTML化
   - PowerPoint / 旧 .doc: クライアント側レンダラー無し → ダウンロード導線を表示
   ──────────────────────────────── */
async function showOfficePreview() {
  const placeholder = document.getElementById('previewPlaceholder');
  const hint        = document.getElementById('previewHint');
  const container   = document.getElementById('officeContainer');
  const frame       = document.getElementById('previewFrame');
  const ext         = fileData.file_name.split('.').pop().toLowerCase();

  officeZoomFactor = 1.0;
  container.style.zoom = '';

  const showFallback = (title, desc) => {
    container.style.display = 'none';
    frame.style.display = 'none';
    placeholder.style.display = '';
    placeholder.innerHTML = `
      <i class="fa-solid fa-file-lines" id="previewIcon" style="font-size:48px;color:#888;"></i>
      <p style="margin:12px 0 4px;font-weight:600;">${title}</p>
      <p style="margin:0 0 16px;color:#666;font-size:13px;">${desc}</p>
      <button id="officeDownloadBtn" class="btn btn-primary" style="padding:8px 18px;">
        <i class="fa-solid fa-download"></i> ダウンロードして開く
      </button>
    `;
    document.getElementById('officeDownloadBtn')?.addEventListener('click', () => wnDownload(fileId));
  };

  /* 本番環境 + Excel: Microsoft Office Online Viewer を iframe で埋め込み
     Word (.docx/.docm) は mammoth.js レンダリングを使う（Ctrl+ホイールズームのため）
     パスワード付きは API が URL を発行しない（null）ので、下のブラウザ内描画に進む */
  const useOnline = ['xlsx','xls','xlsm'].includes(ext) && !_filePassword;
  const officeUrl = useOnline ? await wnOfficeViewerUrl(fileId) : null;
  if (officeUrl) {
    hint.textContent = 'Office Online 読み込み中…';
    placeholder.style.display = '';
    container.style.display = 'none';
    frame.src = officeUrl;
    frame.style.display = 'block';
    frame.onload = () => { placeholder.style.display = 'none'; };
    return;
  }

  /* Word / ローカル環境: クライアント側レンダリング (SheetJS / mammoth.js) */

  /* PowerPoint と旧 .doc はクライアント側で簡単に描画できないためダウンロード導線 */
  if (['pptx','ppt','pptm','doc'].includes(ext)) {
    showFallback(
      'ブラウザプレビュー非対応',
      'この形式はダウンロードしてご確認ください。',
    );
    return;
  }

  hint.textContent = 'Officeファイル読み込み中…';

  try {
    const buffer = await wnFetchOfficeBuffer(fileId, ext, {
      onProgress: pct => { hint.textContent = `読み込み中… ${pct}%`; },
    });

    if (['xlsx','xls','xlsm'].includes(ext)) {
      if (typeof XLSX === 'undefined') throw new Error('SheetJS未読み込み');
      hint.textContent = 'Excel描画中…';
      renderExcelToContainer(buffer, container);
    } else if (ext === 'docx' || ext === 'docm') {
      if (typeof mammoth === 'undefined') throw new Error('mammoth.js未読み込み');
      hint.textContent = 'Word描画中…';
      const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
      container.innerHTML = `<div class="docx-body" style="max-width:820px;margin:0 auto;line-height:1.7;color:#222;">${result.value}</div>`;
    } else {
      throw new Error('未対応の拡張子: ' + ext);
    }

    placeholder.style.display = 'none';
    container.style.display = 'block';
  } catch (e) {
    if (e.fileLock) { showFilePasswordForm(e); return; }
    console.error('Office preview error:', e);
    showFallback('プレビューを読み込めませんでした', (e.message || 'エラーが発生しました') + ' — ダウンロードしてご確認ください。');
  }
}

/* Excelワークブックを全シートHTMLテーブルとしてcontainerへ描画 */
function renderExcelToContainer(arrayBuffer, container) {
  const wb = XLSX.read(new Uint8Array(arrayBuffer), { type: 'array', cellStyles: true });
  const parts = [];
  /* SheetJS のインライン color / background は薄くなりがちなので !important で強制上書き。
     セルの実値の有無や結合セル等もできるだけ素直に表示。 */
  parts.push(`<style>
    .xlsx-sheet-tabs{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:12px;border-bottom:2px solid #1976d2;padding-bottom:0;}
    .xlsx-sheet-tab{padding:8px 16px;background:#f5f5f5;border:1px solid #ccc;border-bottom:none;border-radius:6px 6px 0 0;cursor:pointer;font-size:13px;color:#444;}
    .xlsx-sheet-tab:hover{background:#eaeaea;}
    .xlsx-sheet-tab.active{background:#1976d2;color:#fff;border-color:#1976d2;font-weight:600;}
    .xlsx-sheet{display:none;}
    .xlsx-sheet.active{display:block;}
    .xlsx-sheet table{border-collapse:collapse;font-size:13px;font-family:"Yu Gothic","Hiragino Sans","Meiryo",sans-serif;color:#111 !important;background:#fff;}
    .xlsx-sheet td,.xlsx-sheet th{
      border:1px solid #bbb !important;
      padding:6px 10px !important;
      color:#111 !important;
      background:#fff;
      vertical-align:middle;
      min-width:48px;
      white-space:nowrap;
    }
    .xlsx-sheet td:empty{background:#fafafa;}
    .xlsx-sheet tr:first-child td{background:#e3f2fd !important;font-weight:600;color:#0d47a1 !important;}
    /* SheetJS が出力する <html><body> ラッパーをブロック化 */
    .xlsx-sheet > html, .xlsx-sheet > body{display:block;}
  </style>`);
  parts.push('<div class="xlsx-sheet-tabs">');
  wb.SheetNames.forEach((name, i) => {
    parts.push(`<div class="xlsx-sheet-tab${i===0?' active':''}" data-idx="${i}">${escapeHtml(name)}</div>`);
  });
  parts.push('</div>');
  wb.SheetNames.forEach((name, i) => {
    const ws = wb.Sheets[name];
    /* header / footer を空にして <html><body> ラッパーを抑止 */
    let html = XLSX.utils.sheet_to_html(ws, { editable: false, header: '', footer: '' });
    /* 念のため <html>...<body>...</body></html> ラッパーを剥がす */
    html = html.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
    /* インライン color / background-color の薄色（#999, #ccc 等）を除去して !important を効かせる */
    html = html.replace(/\scolor\s*:\s*[^;"']+/gi, '');
    parts.push(`<div class="xlsx-sheet${i===0?' active':''}" data-idx="${i}" style="overflow:auto;max-width:100%;">${html}</div>`);
  });
  container.innerHTML = parts.join('');
  container.querySelectorAll('.xlsx-sheet-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const idx = tab.dataset.idx;
      container.querySelectorAll('.xlsx-sheet-tab').forEach(t => t.classList.toggle('active', t.dataset.idx === idx));
      container.querySelectorAll('.xlsx-sheet').forEach(s => s.classList.toggle('active', s.dataset.idx === idx));
    });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/* PowerPoint: サーバー側で変換した PDF を ArrayBuffer で取得
   （表示は loadPdfPreview の PDF.js ビューアに合流） */
async function wnFetchPptxPdfBuffer(id) {
  if (_filePassword?.id === id) return wnFetchUnlocked(id, 'preview-pdf');
  const res = await wnFetch(`/wn/files/${id}/preview-pdf`);
  if (!res) throw new Error('認証エラー');
  if (!res.ok) throw await wnFileLockError(res, 'スライド変換に失敗しました');
  return await res.arrayBuffer();
}

/* Excel / Word の中身。パスワード付きなら、入力済みのパスワードでサーバーが解除したものを受け取る */
async function wnFetchOfficeBuffer(id, ext, opts) {
  if (_filePassword?.id === id) return wnFetchUnlocked(id, 'decrypt');
  const buffer = await wnFetchFileBuffer(id, opts);
  if (!buffer) throw new Error('ファイルを取得できませんでした');
  if (wnIsLockedOffice(buffer, ext)) throw wnPasswordRequired();
  return buffer;
}

/* 新しい形式は本来 ZIP。中身が OLE 形式なら暗号化されている。
   旧 .xls はもともと OLE なので、SheetJS に読ませて判断する
   （エラー文は暗号化方式で違う: "password-protected" / "Encryption Flags/AlgID mismatch" など） */
function wnIsLockedOffice(buffer, ext) {
  const ole = [0xD0, 0xCF, 0x11, 0xE0].every((b, i) => new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))[i] === b);
  if (!ole) return false;
  if (ext !== 'xls') return true;
  try { XLSX.read(new Uint8Array(buffer), { type: 'array', bookSheets: true }); return false; }
  catch (e) { return /password|encrypt/i.test(e.message); }
}

function wnPasswordRequired() {
  const e = new Error('このファイルはパスワードで保護されています');
  e.fileLock = 'password_required';
  return e;
}

async function wnFetchUnlocked(id, action) {
  const res = await wnFetch(`/wn/files/${id}/${action}`, {
    method: 'POST', body: JSON.stringify({ password: _filePassword.value }),
  });
  if (!res) throw new Error('認証エラー');
  if (res.ok) return await res.arrayBuffer();
  const e = await wnFileLockError(res, 'ファイルを開けませんでした');
  if (res.status === 429) {
    e.message  = '入力の回数が多すぎます。1分ほど待ってからもう一度お試しください';
    e.fileLock = 'too_many';
  }
  if (e.fileLock) _filePassword = null;
  throw e;
}

async function wnFileLockError(res, fallback) {
  const err = await res.json().catch(() => ({}));
  const e = new Error(err.error || `${fallback} (HTTP ${res.status})`);
  if (String(err.code || '').startsWith('password_')) e.fileLock = err.code;
  return e;
}

/* パスワード付き Office ファイル（PowerPoint / Excel / Word）の入力欄。パスワードはこの画面を開いている間だけ覚える
   （印刷でも使う）。sessionStorage などには保存しない。 */
function showFilePasswordForm(err) {
  const placeholder = document.getElementById('previewPlaceholder');
  const unsupported = err.fileLock === 'password_unsupported';
  const firstTime   = err.fileLock === 'password_required';
  const ext         = fileData.file_name.split('.').pop().toLowerCase();
  const app         = ext.startsWith('ppt') ? 'PowerPoint' : ext.startsWith('xls') ? 'Excel' : 'Word';
  placeholder.style.display = '';
  placeholder.innerHTML = `
    <form class="file-lock" id="fileLockForm">
      <i class="fa-solid fa-lock"></i>
      <p class="file-lock-title">パスワード付きの${app}です</p>
      <p class="file-lock-desc">${unsupported
        ? `この保護方式は画面で開けません。ダウンロードして ${app} で開いてください。`
        : 'ファイルに設定されたパスワードを入力すると、ここで開けます。'}</p>
      ${unsupported ? '' : `
      <div class="file-lock-row">
        <input type="password" id="fileLockInput" aria-label="ファイルのパスワード" placeholder="パスワード"
               autocomplete="off" maxlength="255" required>
        <button type="button" id="fileLockEye" aria-label="パスワードを表示"><i class="fa-solid fa-eye"></i></button>
      </div>
      <p class="file-lock-error" role="alert">${firstTime ? '' : h(err.message)}</p>
      <button type="submit" class="btn btn-accent btn-sm">開く</button>`}
      <button type="button" id="fileLockDownload" class="btn btn-ghost btn-sm">
        <i class="fa-solid fa-download"></i> ダウンロードして確認
      </button>
    </form>`;
  document.getElementById('fileLockDownload').addEventListener('click', () => wnDownload(fileId));
  if (unsupported) return;

  const input = document.getElementById('fileLockInput');
  document.getElementById('fileLockEye').addEventListener('click', e => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    e.currentTarget.setAttribute('aria-label', show ? 'パスワードを隠す' : 'パスワードを表示');
    e.currentTarget.querySelector('i').className = `fa-solid ${show ? 'fa-eye-slash' : 'fa-eye'}`;
  });
  document.getElementById('fileLockForm').addEventListener('submit', e => {
    e.preventDefault();
    _filePassword = { id: fileId, value: input.value };
    placeholder.innerHTML = `
      <i class="fa-regular fa-file-${app.toLowerCase()}"></i>
      <p id="previewHint">ファイルを開いています…</p>`;
    if (app === 'PowerPoint') loadPdfPreview(1);
    else showOfficePreview();
  });
  if (!firstTime) input.focus();
}

/* PDF ページナビゲーション */
function renderPdfNav(pdfDoc, _page, canvas, ctx, area, currentPageNum) {
  /* 既存のナビがあれば削除 */
  document.getElementById('pdfNavBar')?.remove();

  const total = pdfDoc.numPages;
  const nav = document.createElement('div');
  nav.id = 'pdfNavBar';
  nav.style.cssText = `
    position:absolute; bottom:12px; left:50%; transform:translateX(-50%);
    background:rgba(0,0,0,.6); backdrop-filter:blur(4px);
    color:#fff; border-radius:20px; padding:5px 14px;
    display:flex; align-items:center; gap:10px; font-size:13px; z-index:10;
  `;
  nav.innerHTML = `
    <button id="pdfPrev" style="background:none;border:none;color:#fff;cursor:pointer;font-size:14px;padding:0 4px;">&#8249;</button>
    <span id="pdfPageLabel">${currentPageNum} / ${total}</span>
    <button id="pdfNext" style="background:none;border:none;color:#fff;cursor:pointer;font-size:14px;padding:0 4px;">&#8250;</button>
  `;
  document.getElementById('previewArea').appendChild(nav);

  async function goTo(n) {
    if (n < 1 || n > total) return;
    pdfPreviewPage = n;
    const pg = await pdfDoc.getPage(n);
    const areaW = area.clientWidth  - 24;
    const areaH = area.clientHeight - 24;
    const dpr   = Math.max(window.devicePixelRatio || 1, 2);
    const _defVP  = pg.getViewport({ scale: 1 });
    const _totRot = (_defVP.rotation + pdfPreviewRot) % 360;
    const baseVP  = pg.getViewport({ scale: 1, rotation: _totRot });
    const scale   = Math.min(areaW / baseVP.width, areaH / baseVP.height);
    const vp = pg.getViewport({ scale: scale * dpr, rotation: _totRot });
    canvas.width  = vp.width;
    canvas.height = vp.height;
    pdfBaseCssW = baseVP.width  * scale;
    pdfBaseCssH = baseVP.height * scale;
    pdfZoomFactor = 1.0; pdfPanX = 0; pdfPanY = 0;
    canvas.style.width  = pdfBaseCssW + 'px';
    canvas.style.height = pdfBaseCssH + 'px';
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    applyPdfTransform(canvas);
    updatePdfPanCursor();
    document.getElementById('pdfPageLabel').textContent = `${n} / ${total}`;
  }

  nav.querySelector('#pdfPrev').addEventListener('click', () => goTo(pdfPreviewPage - 1));
  nav.querySelector('#pdfNext').addEventListener('click', () => goTo(pdfPreviewPage + 1));
}

/* ────────────────────────────────
   PDF グリッド表示（全ページ一覧）
   ──────────────────────────────── */

/* 単ページ⇔グリッドの表示切り替え */
async function setPdfViewMode(mode) {
  pdfViewMode = mode;
  const single = document.getElementById('pdfContainer');
  const nav    = document.getElementById('pdfNavBar');
  const toggle = document.getElementById('pdfViewToggle');

  if (mode === 'grid') {
    await renderPdfGrid();
    single.style.display = 'none';
    if (nav) nav.style.display = 'none';
    document.getElementById('pdfGridContainer').style.display = 'block';
    updatePdfReorderBar();
    if (toggle) {
      toggle.innerHTML = '<i class="fa-regular fa-square"></i>';
      toggle.title = '単ページ表示に戻る';
    }
  } else {
    const grid = document.getElementById('pdfGridContainer');
    if (grid) grid.style.display = 'none';
    document.getElementById('pdfReorderBar')?.remove();
    single.style.display = 'flex';
    if (nav) nav.style.display = 'flex';
    if (toggle) {
      toggle.innerHTML = '<i class="fa-solid fa-table-cells"></i>';
      toggle.title = '全ページを一覧表示';
    }
    /* 単ページ表示に戻る際は選択モードも解除 */
    if (pdfGridSelectMode) {
      pdfGridSelectMode = false;
      pdfGridSelectedPages.clear();
      document.getElementById('pdfGridSelectBar')?.remove();
      updateGridSelectToggleBtn();
    }
  }
}

/* 選択トグルボタンのアクティブ表示を更新 */
function updateGridSelectToggleBtn() {
  const btn = document.getElementById('pdfGridSelectToggle');
  if (!btn) return;
  btn.style.color = pdfGridSelectMode ? '#4FC3F7' : '#fff';
  btn.title = pdfGridSelectMode ? '選択モードを終了' : 'ページを選択';
}

/* 選択モードのON/OFF切り替え */
async function togglePdfGridSelectMode() {
  if (pdfViewMode !== 'grid') {
    await setPdfViewMode('grid');
  }
  pdfGridSelectMode = !pdfGridSelectMode;
  if (!pdfGridSelectMode) pdfGridSelectedPages.clear();
  pdfGridRendered = false;
  await renderPdfGrid();
  /* renderPdfGrid() は再構築のたびに display:none から書き直すため、
     既にグリッド表示中だった場合はここで block に戻す必要がある */
  const grid = document.getElementById('pdfGridContainer');
  if (grid) grid.style.display = 'block';
  updateGridSelectToggleBtn();
  updateGridSelectToolbar();
  updatePdfReorderBar();
}

/* 全ページをグリッド描画（ページ数が少ない場合は高さフィットの大表示） */
async function renderPdfGrid() {
  if (!pdfPreviewDoc) return;
  const area = document.getElementById('previewArea');

  let grid = document.getElementById('pdfGridContainer');
  if (!grid) {
    grid = document.createElement('div');
    grid.id = 'pdfGridContainer';
    area.appendChild(grid);
  }
  if (pdfGridRendered) return;
  pdfGridCellRefs.clear();

  const total   = pdfPreviewDoc.numPages;
  const areaW   = area.clientWidth  || 900;
  const areaH   = area.clientHeight || 600;
  /* ≤4ページ: 高さをフルに使った大表示モード */
  const bigMode = total <= 4;

  if (bigMode) {
    /* スクロール不要・高さフィット */
    grid.style.cssText =
      'display:none;width:100%;height:100%;overflow:hidden;background:#525659;' +
      'box-sizing:border-box;';
    /* 4ページは 2×2、それ以外は横一列 */
    const cols = total === 4 ? 2 : total;
    const rows = total === 4 ? 2 : 1;
    const colTemplate = `repeat(${cols}, 1fr)`;
    const rowTemplate = rows > 1 ? `repeat(${rows}, 1fr)` : '';
    /* 表示可能な最大サイズ（padding 12px×2 = 24px） */
    const maxH = Math.floor((areaH - 24 - (rows - 1) * 12) / rows);
    const maxW = Math.floor((areaW - 24 - (cols - 1) * 12) / cols);
    /* 高さ基準でレンダリング（Retina×2）、横長ページでも maxW 内に収まるよう両辺を渡す */
    const RENDER_H = maxH * 2;
    grid.innerHTML =
      `<div id="pdfGridInner" style="display:grid;grid-template-columns:${colTemplate};` +
      (rowTemplate ? `grid-template-rows:${rowTemplate};` : '') +
      `gap:12px;height:100%;padding:12px;box-sizing:border-box;align-items:center;"></div>`;
    const inner = grid.querySelector('#pdfGridInner');

    for (const n of getPdfGridOrder()) {
      /* セル自体は透明・サイズなし — ページコンテンツにぴったり合う wrap div に白背景を乗せる */
      const cell = document.createElement('div');
      cell.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:center;' + PDF_GRID_CELL_NOSELECT;
      cell.dataset.page = n;
      const wrap = document.createElement('div');
      wrap.style.cssText =
        'position:relative;line-height:0;background:#fff;border-radius:4px;' +
        'overflow:hidden;box-shadow:0 4px 16px rgba(0,0,0,.45);transition:outline .1s;';
      wrap.innerHTML =
        `<canvas style="display:block;max-width:${maxW}px;max-height:${maxH}px;width:auto;height:auto;"></canvas>` +
        `<span class="pdf-grid-pno" style="position:absolute;bottom:6px;right:8px;background:rgba(0,0,0,.6);` +
        `color:#fff;font-size:11px;border-radius:10px;padding:2px 8px;line-height:1.4;">p.${n}</span>`;
      cell.appendChild(wrap);
      const chk = createGridSelectCheckbox(n);
      wrap.appendChild(chk);
      pdfGridCellRefs.set(n, { box: wrap, chk });
      const selected = pdfGridSelectedPages.has(n);
      if (selected) wrap.style.outline = '3px solid #1976d2';
      cell.addEventListener('mouseenter', () => wrap.style.outline = '3px solid #1976d2');
      cell.addEventListener('mouseleave', () =>
        wrap.style.outline = pdfGridSelectedPages.has(n) ? '3px solid #1976d2' : 'none');
      cell.addEventListener('click', async () => {
        if (Date.now() - pdfGridDragEndAt < 400) return;  /* 長押しドラッグの直後 */
        if (pdfGridSelectMode) {
          setGridPageSelected(n, !pdfGridSelectedPages.has(n));
          return;
        }
        pdfPreviewPage = n;
        await setPdfViewMode('single');
        await reRenderPdfPreviewPage();
        const label = document.getElementById('pdfPageLabel');
        if (label) label.textContent = `${n} / ${total}`;
      });
      inner.appendChild(cell);

      const page    = await pdfPreviewDoc.getPage(n);
      const _defVP  = page.getViewport({ scale: 1 });
      const _totRot = (_defVP.rotation + pdfPreviewRot) % 360;
      const baseVP  = page.getViewport({ scale: 1, rotation: _totRot });
      const scale   = RENDER_H / baseVP.height;
      const vp      = page.getViewport({ scale, rotation: _totRot });
      const canvas  = wrap.querySelector('canvas');
      canvas.width  = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    }
  } else {
    /* 多ページ: サムネイルグリッド */
    grid.style.cssText =
      'display:none;width:100%;height:100%;overflow:auto;background:#525659;' +
      'padding:12px;box-sizing:border-box;';
    const cols        = total <= 9 ? 3 : total <= 12 ? 4 : 0;
    const colTemplate = cols > 0
      ? `repeat(${cols}, 1fr)`
      : 'repeat(auto-fit,minmax(240px,1fr))';
    const THUMB_RENDER_W = cols > 0
      ? Math.round((areaW - 24 - (cols - 1) * 12) / cols) * 2
      : 480;
    grid.innerHTML =
      `<div id="pdfGridInner" style="display:grid;grid-template-columns:${colTemplate};gap:12px;"></div>`;
    const inner = grid.querySelector('#pdfGridInner');

    for (const n of getPdfGridOrder()) {
      const cell = document.createElement('div');
      cell.dataset.page = n;
      cell.style.cssText =
        'position:relative;cursor:pointer;background:#fff;border-radius:4px;' +
        'overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.4);transition:outline .1s;' + PDF_GRID_CELL_NOSELECT;
      cell.innerHTML =
        '<canvas style="display:block;width:100%;height:auto;"></canvas>' +
        `<span class="pdf-grid-pno" style="position:absolute;bottom:6px;right:8px;background:rgba(0,0,0,.6);` +
        `color:#fff;font-size:11px;border-radius:10px;padding:2px 8px;">p.${n}</span>`;
      const chk = createGridSelectCheckbox(n);
      cell.appendChild(chk);
      pdfGridCellRefs.set(n, { box: cell, chk });
      const selected = pdfGridSelectedPages.has(n);
      if (selected) cell.style.outline = '3px solid #1976d2';
      cell.addEventListener('mouseenter', () => cell.style.outline = '3px solid #1976d2');
      cell.addEventListener('mouseleave', () =>
        cell.style.outline = pdfGridSelectedPages.has(n) ? '3px solid #1976d2' : 'none');
      cell.addEventListener('click', async () => {
        if (Date.now() - pdfGridDragEndAt < 400) return;  /* 長押しドラッグの直後 */
        if (pdfGridSelectMode) {
          setGridPageSelected(n, !pdfGridSelectedPages.has(n));
          return;
        }
        pdfPreviewPage = n;
        await setPdfViewMode('single');
        await reRenderPdfPreviewPage();
        const label = document.getElementById('pdfPageLabel');
        if (label) label.textContent = `${n} / ${total}`;
      });
      inner.appendChild(cell);

      const page    = await pdfPreviewDoc.getPage(n);
      const _defVP  = page.getViewport({ scale: 1 });
      const _totRot = (_defVP.rotation + pdfPreviewRot) % 360;
      const baseVP  = page.getViewport({ scale: 1, rotation: _totRot });
      const scale   = THUMB_RENDER_W / baseVP.width;
      const vp      = page.getViewport({ scale, rotation: _totRot });
      const canvas  = cell.querySelector('canvas');
      canvas.width  = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    }
  }   /* end if(bigMode)/else */
  pdfGridRendered = true;
  renumberPdfGridCells();
  attachPdfGridReorder(grid);
}

/* ────────────────────────────────
   グリッド：長押しドラッグでページを並べ替え
   ──────────────────────────────── */
const PDF_GRID_CELL_NOSELECT =
  '-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;';
const PDF_GRID_LONGPRESS_MS = 400;

function getPdfGridOrder() {
  const total = pdfPreviewDoc?.numPages || 0;
  if (!pdfGridOrder || pdfGridOrder.length !== total) {
    pdfGridOrder = Array.from({ length: total }, (_, i) => i + 1);
  }
  return pdfGridOrder;
}

function isPdfGridReordered() {
  return !!pdfGridOrder && pdfGridOrder.some((n, i) => n !== i + 1);
}

/* 並べ替えを上書き保存できるのは実PDFのみ（PowerPoint 変換表示は対象外） */
function canReorderPdfPages() {
  const ext = (fileData?.file_name?.split('.').pop() || '').toLowerCase();
  return ext === 'pdf' || fileData?.mime_type === 'application/pdf';
}

/* 表示順に p.1, p.2 … を振り直す（並べ替え後も「何枚目か」が分かるように） */
function renumberPdfGridCells() {
  const inner = document.getElementById('pdfGridInner');
  if (!inner) return;
  [...inner.children].forEach((cell, i) => {
    const lbl = cell.querySelector('.pdf-grid-pno');
    if (!lbl) return;
    const n = Number(cell.dataset.page);
    lbl.textContent = n === i + 1 ? `p.${i + 1}` : `p.${i + 1}（元${n}）`;
  });
}

/* グリッドに長押しドラッグを仕込む（グリッドを描き直すたびに呼ぶ。二重登録はしない） */
function attachPdfGridReorder(grid) {
  if (!canReorderPdfPages() || (pdfPreviewDoc?.numPages || 0) < 2) return;
  if (grid._wnReorderBound) return;
  grid._wnReorderBound = true;

  let timer = null, start = null, drag = null, scrollRaf = null;

  const cellAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    const cell = el?.closest?.('#pdfGridInner > [data-page]');
    return cell && grid.contains(cell) ? cell : null;
  };
  const cancelWait = () => { clearTimeout(timer); timer = null; start = null; };

  const begin = (cell, e) => {
    const r = cell.getBoundingClientRect();
    const src = cell.querySelector('canvas');
    /* 指に付いてくる見た目だけのコピー（canvas の中身は cloneNode で写らないので描き写す） */
    const ghost = document.createElement('canvas');
    ghost.width = src.width; ghost.height = src.height;
    ghost.getContext('2d').drawImage(src, 0, 0);
    const cr = src.getBoundingClientRect();
    ghost.style.cssText =
      `position:fixed;left:${cr.left}px;top:${cr.top}px;width:${cr.width}px;height:${cr.height}px;` +
      'z-index:9999;pointer-events:none;background:#fff;border-radius:4px;opacity:.9;' +
      'box-shadow:0 12px 32px rgba(0,0,0,.55);outline:3px solid #4FC3F7;' +
      'transform:scale(1.04);transition:transform .12s;';
    document.body.appendChild(ghost);
    cell.style.opacity = '.3';
    drag = { cell, ghost, dx: e.clientX - cr.left, dy: e.clientY - cr.top, x: e.clientX, y: e.clientY };
    if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
    autoScroll();
  };

  const moveTo = (x, y) => {
    drag.x = x; drag.y = y;
    drag.ghost.style.left = (x - drag.dx) + 'px';
    drag.ghost.style.top  = (y - drag.dy) + 'px';
    const target = cellAt(x, y);
    if (!target || target === drag.cell) return;
    const inner = target.parentNode;
    const kids  = [...inner.children];
    if (kids.indexOf(drag.cell) < kids.indexOf(target)) target.after(drag.cell);
    else target.before(drag.cell);
  };

  /* 一覧の上下の端に持っていくとスクロール（多ページのとき） */
  const autoScroll = () => {
    if (!drag) return;
    const r = grid.getBoundingClientRect();
    const edge = 48;
    let dy = 0;
    if (drag.y < r.top + edge) dy = -12;
    else if (drag.y > r.bottom - edge) dy = 12;
    if (dy && grid.scrollHeight > grid.clientHeight) {
      grid.scrollTop += dy;
      moveTo(drag.x, drag.y);
    }
    scrollRaf = requestAnimationFrame(autoScroll);
  };

  const finish = () => {
    cancelWait();
    if (!drag) return;
    cancelAnimationFrame(scrollRaf);
    drag.ghost.remove();
    drag.cell.style.opacity = '';
    drag = null;
    pdfGridDragEndAt = Date.now();
    const inner = document.getElementById('pdfGridInner');
    pdfGridOrder = [...inner.children].map(c => Number(c.dataset.page));
    renumberPdfGridCells();
    updatePdfReorderBar();
  };

  grid.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('.pdf-grid-chk')) return;
    const cell = cellAt(e.clientX, e.clientY);
    if (!cell) return;
    start = { x: e.clientX, y: e.clientY };
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; begin(cell, e); }, PDF_GRID_LONGPRESS_MS);
  });
  window.addEventListener('pointermove', e => {
    if (drag) { e.preventDefault(); moveTo(e.clientX, e.clientY); return; }
    /* 長押しが成立する前に指が動いたら、スクロールとして扱う */
    if (timer && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) cancelWait();
  });
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  /* ドラッグ中は画面のスクロールを止める（止めないとスマホで pointercancel になる） */
  grid.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', e => { if (drag || timer) e.preventDefault(); });
  grid.addEventListener('dragstart', e => e.preventDefault());
}

/* 並べ替えたときだけ出す「この順で保存／元に戻す」バー */
function updatePdfReorderBar() {
  let bar = document.getElementById('pdfReorderBar');
  if (!isPdfGridReordered() || pdfViewMode !== 'grid') { bar?.remove(); return; }
  /* 下に出す（上はツールボタンと1段目のページに重なる）。選択モードの帯が出ていればその上へ */
  const placeBar = b => {
    const sel = document.getElementById('pdfGridSelectBar');
    b.style.bottom = sel ? (sel.offsetHeight + 28) + 'px' : '16px';
  };
  if (bar) { placeBar(bar); return; }
  bar = document.createElement('div');
  bar.id = 'pdfReorderBar';
  bar.style.cssText = [
    'position:absolute', 'left:50%', 'transform:translateX(-50%)',
    'width:max-content', 'max-width:calc(100% - 24px)', 'box-sizing:border-box',
    'flex-wrap:wrap', 'justify-content:center',
    'background:rgba(0,0,0,.78)', 'backdrop-filter:blur(6px)', 'border-radius:20px',
    'padding:6px 8px 6px 14px', 'display:flex', 'align-items:center', 'gap:6px',
    'z-index:21', 'color:#fff', 'font-size:13px', 'box-shadow:0 4px 20px rgba(0,0,0,.4)',
    'white-space:nowrap',
  ].join(';');
  const b = 'border:none;cursor:pointer;font-size:13px;padding:6px 12px;border-radius:14px;';
  const narrow = (document.getElementById('previewArea')?.clientWidth || 999) < 480;
  bar.innerHTML =
    `<span><i class="fa-solid fa-arrows-up-down-left-right"></i> ${narrow ? '順番を変更' : 'ページの順番を変えました'}</span>` +
    `<button id="pdfReorderSave" style="${b}background:#FFD54F;color:#222;font-weight:600;">` +
    '<i class="fa-solid fa-floppy-disk"></i> この順で保存</button>' +
    `<button id="pdfReorderReset" style="${b}background:none;color:#fff;">元に戻す</button>`;
  document.getElementById('previewArea').appendChild(bar);
  bar.querySelector('#pdfReorderSave').addEventListener('click', () => savePdfPageOrder());
  bar.querySelector('#pdfReorderReset').addEventListener('click', async () => {
    pdfGridOrder = null;
    pdfGridRendered = false;
    await renderPdfGrid();
    document.getElementById('pdfGridContainer').style.display = 'block';
    updatePdfReorderBar();
  });
  placeBar(bar);
}

/* 表示中の並び順で元PDFを組み直して上書き保存 */
async function savePdfPageOrder() {
  if (!isPdfGridReordered()) return;
  if (typeof PDFLib === 'undefined') { wnShowToast('pdf-libが読み込まれていません', 'danger'); return; }
  if (!confirm('今の並び順で元PDFに上書き保存します。よろしいですか？')) return;
  try {
    await _withGridBtnBusy('pdfReorderSave', async () => {
      const buffer = await fetchFileBuffer();
      const srcDoc = await PDFLib.PDFDocument.load(buffer, { ignoreEncryption: true });
      if (srcDoc.getPageCount() !== pdfGridOrder.length) throw new Error('ページ数が変わっています。再読み込みしてください');
      const newDoc = await PDFLib.PDFDocument.create();
      const copied = await newDoc.copyPages(srcDoc, pdfGridOrder.map(n => n - 1));
      copied.forEach(p => newDoc.addPage(p));
      const bytes = await newDoc.save();
      const file  = new File([new Blob([bytes], { type: 'application/pdf' })], fileData.file_name, { type: 'application/pdf' });
      const res   = await wnOverwriteFile(fileId, file);
      if (!res?.data) throw new Error('保存に失敗しました');
      await preGeneratePdfThumb(res.data.updated_at).catch(() => {});
    });
    wnShowToast('ページの順番を保存しました', 'success');
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    console.error('save page order error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
  }
}

/* グリッドセル用のチェックボックス（選択モード時のみ表示） */
function createGridSelectCheckbox(n) {
  const chk = document.createElement('div');
  chk.className = 'pdf-grid-chk';
  chk.dataset.page = n;
  const selected = pdfGridSelectedPages.has(n);
  chk.style.cssText = [
    'position:absolute', 'top:6px', 'left:6px', 'width:22px', 'height:22px',
    'border-radius:5px', 'border:2px solid #1976d2', 'z-index:2', 'cursor:pointer',
    'display:' + (pdfGridSelectMode ? 'flex' : 'none'), 'align-items:center', 'justify-content:center',
    'background:' + (selected ? '#1976d2' : 'rgba(255,255,255,.9)'),
  ].join(';');
  chk.innerHTML = selected ? '<i class="fa-solid fa-check" style="color:#fff;font-size:13px;"></i>' : '';
  return chk;
}

/* ページの選択状態を更新（Set＋見た目の両方） */
function setGridPageSelected(n, selected) {
  if (selected) pdfGridSelectedPages.add(n);
  else pdfGridSelectedPages.delete(n);

  const ref = pdfGridCellRefs.get(n);
  if (ref) {
    ref.box.style.outline = selected ? '3px solid #1976d2' : 'none';
    ref.chk.style.background = selected ? '#1976d2' : 'rgba(255,255,255,.9)';
    ref.chk.innerHTML = selected ? '<i class="fa-solid fa-check" style="color:#fff;font-size:13px;"></i>' : '';
  }
  updateGridSelectToolbar();
}

/* 全選択／全解除トグル */
function selectAllGridPages() {
  const total = pdfPreviewDoc?.numPages || 0;
  const selectAll = pdfGridSelectedPages.size !== total;
  for (let n = 1; n <= total; n++) setGridPageSelected(n, selectAll);
}

/* 選択中フローティングツールバーの生成・更新 */
function updateGridSelectToolbar() {
  let bar = document.getElementById('pdfGridSelectBar');
  if (!pdfGridSelectMode) { bar?.remove(); return; }

  const area = document.getElementById('previewArea');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'pdfGridSelectBar';
    area.appendChild(bar);
  }
  bar.style.cssText = [
    'position:absolute', 'bottom:16px', 'left:50%', 'transform:translateX(-50%)',
    'max-width:calc(100% - 24px)',
    'background:rgba(0,0,0,.78)', 'backdrop-filter:blur(6px)', 'border-radius:20px',
    'padding:8px 12px', 'display:flex', 'align-items:center', 'justify-content:center',
    'flex-wrap:wrap', 'gap:4px 6px',
    'z-index:20', 'color:#fff', 'font-size:13px', 'box-shadow:0 4px 20px rgba(0,0,0,.4)',
  ].join(';');

  const count    = pdfGridSelectedPages.size;
  const total    = pdfPreviewDoc?.numPages || 0;
  const disabled = count === 0;
  const hasSolid = !!getSpaceUser()?.apps?.includes('solid');
  const btnStyle = [
    'background:none', 'border:none', 'color:#fff', 'cursor:pointer', 'font-size:13px',
    'padding:6px 9px', 'border-radius:14px', 'display:inline-flex', 'align-items:center', 'gap:5px',
    'white-space:nowrap', 'transition:background .15s',
  ].join(';');
  const disabledExtra = disabled ? 'opacity:.4;pointer-events:none;' : '';
  const solidExtra    = (disabled || !hasSolid) ? 'opacity:.4;pointer-events:none;' : '';
  const sep = '<span style="width:1px;height:18px;background:rgba(255,255,255,.25);"></span>';

  bar.innerHTML = `
    <span style="white-space:nowrap;">${count} / ${total} 選択中</span>
    <button id="gridSelAll" style="${btnStyle}">${count === total && total > 0 ? '全解除' : 'すべて選択'}</button>
    ${sep}
    <button id="gridSelPrint" style="${btnStyle}${disabledExtra}"><i class="fa-solid fa-print"></i> 印刷</button>
    <button id="gridSelDl" style="${btnStyle}${disabledExtra}"><i class="fa-solid fa-download"></i> DL</button>
    <button id="gridSelSave" style="${btnStyle}${disabledExtra}"><i class="fa-solid fa-floppy-disk"></i> 新規保存</button>
    ${sep}
    <button id="gridSelAa" style="${btnStyle}${disabledExtra}"><i class="fa-solid fa-share-nodes"></i> a.a</button>
    <button id="gridSelSolid" style="${btnStyle}${solidExtra}" title="${hasSolid ? '選択ページでSOLIDに発注' : 'SOLID未契約です'}"><i class="fa-solid fa-cube"></i> SOLID</button>
    <button id="gridSelEmail" style="${btnStyle}${disabledExtra}"><i class="fa-solid fa-envelope"></i> メール</button>
    ${sep}
    <button id="gridSelRotate" style="${btnStyle}${disabledExtra}"><i class="fa-solid fa-rotate-right"></i> 回転</button>
    <button id="gridSelDelete" style="${btnStyle}${disabledExtra}color:#ff8a80;"><i class="fa-solid fa-trash"></i> 削除</button>
    ${sep}
    <button id="gridSelCancel" style="${btnStyle}" title="選択モードを終了"><i class="fa-solid fa-xmark"></i></button>
  `;
  bar.querySelectorAll('button').forEach(b => {
    b.addEventListener('mouseenter', () => b.style.background = 'rgba(255,255,255,.2)');
    b.addEventListener('mouseleave', () => b.style.background = 'none');
  });
  bar.querySelector('#gridSelAll').addEventListener('click', () => selectAllGridPages());
  bar.querySelector('#gridSelPrint').addEventListener('click', () => printSelectedPdfPages());
  bar.querySelector('#gridSelDl').addEventListener('click', () => downloadSelectedPdfPages());
  bar.querySelector('#gridSelSave').addEventListener('click', () => saveSelectedPagesAndOpen());
  bar.querySelector('#gridSelAa').addEventListener('click', () => postSelectedPagesToAa());
  bar.querySelector('#gridSelSolid').addEventListener('click', () => orderSelectedPagesToSolid());
  bar.querySelector('#gridSelEmail').addEventListener('click', () => emailSelectedPages());
  bar.querySelector('#gridSelRotate').addEventListener('click', () => rotateSelectedPdfPages());
  bar.querySelector('#gridSelDelete').addEventListener('click', () => deleteSelectedPdfPages());
  bar.querySelector('#gridSelCancel').addEventListener('click', () => togglePdfGridSelectMode());
}

/* 選択ページを元PDFから完全に削除して上書き保存 */
async function deleteSelectedPdfPages() {
  const total = pdfPreviewDoc?.numPages || 0;
  const selected = [...pdfGridSelectedPages].sort((a, b) => a - b);
  if (!selected.length) return;
  if (selected.length >= total) {
    wnShowToast('全ページは削除できません（最低1ページは残してください）', 'danger');
    return;
  }
  if (typeof PDFLib === 'undefined') { wnShowToast('pdf-libが読み込まれていません', 'danger'); return; }
  if (!confirm(`${selected.length} ページを完全に削除して元PDFに上書き保存します。よろしいですか？\n（削除したページは元に戻せません）`)) return;

  const deleteBtn = document.getElementById('gridSelDelete');
  if (deleteBtn) { deleteBtn.disabled = true; deleteBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; }

  try {
    const buffer = await fetchFileBuffer();
    const srcDoc = await PDFLib.PDFDocument.load(buffer, { ignoreEncryption: true });
    const keepIdx = [];
    for (let i = 0; i < total; i++) {
      if (!pdfGridSelectedPages.has(i + 1)) keepIdx.push(i);
    }
    const newDoc = await PDFLib.PDFDocument.create();
    const copied = await newDoc.copyPages(srcDoc, keepIdx);
    copied.forEach(p => newDoc.addPage(p));
    const bytes = await newDoc.save();
    const blob  = new Blob([bytes], { type: 'application/pdf' });
    const file  = new File([blob], fileData.file_name, { type: 'application/pdf' });

    const res = await wnOverwriteFile(fileId, file);
    if (!res?.data) throw new Error('保存に失敗しました');

    await preGeneratePdfThumb(res.data.updated_at).catch(() => {});
    wnShowToast(`${selected.length} ページを削除しました`, 'success');
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    console.error('pdf delete pages error:', e);
    wnShowToast('削除エラー: ' + e.message, 'danger');
    if (deleteBtn) { deleteBtn.disabled = false; deleteBtn.innerHTML = '<i class="fa-solid fa-trash"></i> 削除'; }
  }
}

/* 選択ページのみを含む新規PDF Blobを生成（元ファイルは変更しない） */
async function buildSelectedPagesPdfBlob() {
  if (typeof PDFLib === 'undefined') throw new Error('pdf-libが読み込まれていません');
  const selected = [...pdfGridSelectedPages].sort((a, b) => a - b);
  if (!selected.length) throw new Error('ページが選択されていません');

  const buffer = await fetchFileBuffer();
  const srcDoc = await PDFLib.PDFDocument.load(buffer, { ignoreEncryption: true });
  const newDoc = await PDFLib.PDFDocument.create();
  const copied = await newDoc.copyPages(srcDoc, selected.map(n => n - 1));
  copied.forEach(p => newDoc.addPage(p));
  const bytes = await newDoc.save();
  return new Blob([bytes], { type: 'application/pdf' });
}

/* 選択ページ番号を "p1-3_5" のようにまとめてラベル化 */
function summarizeSelectedPagesLabel() {
  const pages = [...pdfGridSelectedPages].sort((a, b) => a - b);
  const parts = [];
  let start = pages[0], prev = pages[0];
  for (let i = 1; i <= pages.length; i++) {
    const cur = pages[i];
    if (cur === prev + 1) { prev = cur; continue; }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = cur;
  }
  return 'p' + parts.join('_');
}

/* 選択ページのみダウンロード（元ファイルは変更しない） */
async function downloadSelectedPdfPages() {
  const dlBtn = document.getElementById('gridSelDl');
  const orig  = dlBtn?.innerHTML;
  if (dlBtn) { dlBtn.disabled = true; dlBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; }
  try {
    const blob = await buildSelectedPagesPdfBlob();
    const baseName = fileData.file_name.replace(/\.pdf$/i, '');
    downloadBlob(blob, `${baseName}_${summarizeSelectedPagesLabel()}.pdf`);
  } catch (e) {
    console.error('pdf download selected pages error:', e);
    wnShowToast('ダウンロードエラー: ' + e.message, 'danger');
  } finally {
    if (dlBtn) { dlBtn.disabled = false; dlBtn.innerHTML = orig; }
  }
}

/* PDF の Blob を見えない iframe に読み込んで印刷ダイアログを開く */
function printPdfBlob(blob) {
  const url  = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  iframe.src = url;
  document.body.appendChild(iframe);
  iframe.onload = () => {
    const cleanup = () => { iframe.remove(); URL.revokeObjectURL(url); };
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (e) {
      console.error('print iframe error:', e);
      wnShowToast('印刷ダイアログを開けませんでした', 'danger');
      cleanup();
      return;
    }
    iframe.contentWindow.addEventListener('afterprint', cleanup, { once: true });
    setTimeout(cleanup, 60_000);
  };
}

/* HTML 文書を見えない iframe に描画して印刷ダイアログを開く */
function printHtmlDoc(html) {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  iframe.onload = () => {
    const cleanup = () => iframe.remove();
    /* 画像の読み込みを待つため少し置く */
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (e) {
        console.error('print iframe error:', e);
        wnShowToast('印刷ダイアログを開けませんでした', 'danger');
        cleanup();
        return;
      }
      iframe.contentWindow.addEventListener('afterprint', cleanup, { once: true });
      setTimeout(cleanup, 60_000);
    }, 300);
  };
}

/* Excel を印刷用 HTML にする（サーバーを使わずブラウザ内で完結）。
   - 印刷範囲が設定されていればその範囲だけ、非表示シートは除外
   - 列幅・行の高さ・文字の大きさは用紙の幅に対する比率で指定し、
     Excel の「横1ページに合わせる」と同じく紙の幅いっぱいに収める */
function buildExcelPrintHtml(arrayBuffer) {
  const wb    = XLSX.read(new Uint8Array(arrayBuffer), { type: 'array', cellStyles: true });
  const names = wb.Workbook?.Names || [];
  const sheets = [];
  wb.SheetNames.forEach((name, idx) => {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref'] || wb.Workbook?.Sheets?.[idx]?.Hidden) return;

    let ref = ws['!ref'];
    const pa = names.find(n => n.Name === '_xlnm.Print_Area' && n.Sheet === idx);
    if (pa?.Ref) {
      const r = pa.Ref.split(',')[0].replace(/^.*!/, '').replace(/\$/g, '');
      if (/^[A-Z]+\d+:[A-Z]+\d+$/i.test(r)) ref = r;
    }
    const range = XLSX.utils.decode_range(ref);

    const cols = ws['!cols'] || [];
    const widths = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const col = cols[c] || {};
      widths.push(col.hidden ? 0 : (col.wpx || ((col.width ?? col.wch ?? 8.43) * 7 + 5)));
    }
    const total = widths.reduce((a, b) => a + b, 0) || 1;
    /* 1px（Excel 上）が用紙幅の何 cqw にあたるか */
    const k = 100 / total;

    let html = XLSX.utils.sheet_to_html({ ...ws, '!ref': ref }, { editable: false, header: '', footer: '' });
    html = html.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
    const doc   = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return;

    const colgroup = doc.createElement('colgroup');
    widths.forEach(w => {
      const col = doc.createElement('col');
      col.style.width = (w / total * 100) + '%';
      colgroup.appendChild(col);
    });
    table.prepend(colgroup);

    const rows = ws['!rows'] || [];
    Array.from(table.rows).forEach((tr, i) => {
      const info = rows[range.s.r + i] || {};
      const hpx  = info.hidden ? 0 : (info.hpx || (info.hpt ? info.hpt * 4 / 3 : 20));
      tr.style.height = `calc(${hpx * k}cqw)`;
    });

    /* 横位置: セルの書式が読めればそれに従い、無ければ中央（帳票は中央揃えが多い） */
    table.querySelectorAll('td').forEach(td => {
      const addr = (td.id || '').replace(/^sjs-/, '');
      const h    = ws[addr]?.s?.alignment?.horizontal;
      td.style.textAlign = ['left', 'right', 'center'].includes(h) ? h : 'center';
      td.removeAttribute('id');
    });

    /* 小さい表は紙いっぱいに拡大せず、Excel 上の大きさで止める */
    sheets.push(`<section class="sheet" style="--k:${k};max-width:${Math.round(total)}px">${table.outerHTML}</section>`);
  });

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(fileData.file_name)}</title>
<style>
@page{margin:10mm}
html,body{margin:0;background:#fff;color:#000;}
body{font-family:"Yu Gothic","游ゴシック","YuGothic","MS PGothic","Hiragino Sans","Meiryo",sans-serif;}
.sheet{container-type:inline-size;width:100%;}
.sheet + .sheet{break-before:page;}
table{border-collapse:collapse;table-layout:fixed;width:100%;font-size:calc(var(--k) * 14cqw);}
td{border:1px solid #000;padding:0 1px;overflow:hidden;vertical-align:middle;white-space:pre-wrap;word-break:break-all;line-height:1.2;}
tr{break-inside:avoid;}
</style></head><body>${sheets.join('') || '<p>印刷できる内容がありません</p>'}</body></html>`;
}

/* Office ファイルを印刷する。サーバー側の変換は使わない（費用をかけない）。
   - Excel: SheetJS で印刷用 HTML を作る
   - Word (.docx): mammoth.js で HTML 化
   - PowerPoint: プレビュー用にサーバーが作った PDF（キャッシュ済み）を流用 */
async function printOfficeFile(ext) {
  wnShowToast('印刷の準備をしています…');
  try {
    if (['pptx','ppt','pptm'].includes(ext)) {
      const buf = await wnFetchPptxPdfBuffer(fileId);
      printPdfBlob(new Blob([buf], { type: 'application/pdf' }));
      return;
    }
    if (ext === 'doc') throw new Error('旧形式の .doc は印刷に対応していません');
    const buffer = await wnFetchOfficeBuffer(fileId, ext);
    if (['xlsx','xls','xlsm'].includes(ext)) {
      if (typeof XLSX === 'undefined') throw new Error('SheetJS未読み込み');
      printHtmlDoc(buildExcelPrintHtml(buffer));
    } else {
      if (typeof mammoth === 'undefined') throw new Error('mammoth.js未読み込み');
      const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
      printHtmlDoc(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(fileData.file_name)}</title>
<style>@page{margin:20mm}body{margin:0;font-family:"Yu Mincho","游明朝","MS PMincho","Hiragino Mincho ProN",serif;line-height:1.7;color:#000;}
img{max-width:100%;}table{border-collapse:collapse;}td,th{border:1px solid #000;padding:2px 6px;}</style>
</head><body>${result.value}</body></html>`);
    }
  } catch (e) {
    if (e.fileLock) {
      wnShowToast('パスワード付きのファイルです。画面でパスワードを入力して開いてから印刷してください', 'danger');
      return;
    }
    console.error('office print error:', e);
    wnShowToast('印刷できませんでした（' + e.message + '）。ダウンロードして Excel / Word から印刷してください', 'danger');
  }
}

/* 選択ページのみ印刷（ブラウザの印刷ダイアログを開く、元ファイルは変更しない） */
async function printSelectedPdfPages() {
  const printBtn = document.getElementById('gridSelPrint');
  const orig     = printBtn?.innerHTML;
  if (printBtn) { printBtn.disabled = true; printBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; }
  try {
    printPdfBlob(await buildSelectedPagesPdfBlob());
  } catch (e) {
    console.error('pdf print selected pages error:', e);
    wnShowToast('印刷エラー: ' + e.message, 'danger');
  } finally {
    if (printBtn) { printBtn.disabled = false; printBtn.innerHTML = orig; }
  }
}

/* 選択ページのみを新規What'sNoファイルとしてアップロードし、作成されたファイルデータを返す。
   a.a投稿・SOLID発注・メール共有はいずれも「実在するWhat'sNoファイルID」を起点にするため、
   その土台としてこの関数を共有する。 */
async function saveSelectedPagesAsNewFile() {
  const blob = await buildSelectedPagesPdfBlob();
  const baseName = fileData.file_name.replace(/\.pdf$/i, '');
  const newName  = `${baseName}_${summarizeSelectedPagesLabel()}.pdf`;
  const file = new File([blob], newName, { type: 'application/pdf' });
  const res  = await wnUploadFile(file);
  if (!res?.data) throw new Error('保存に失敗しました');
  return res.data;
}

/* ボタンをスピナー表示にして処理を実行する共通ラッパー */
async function _withGridBtnBusy(btnId, fn) {
  const btn  = document.getElementById(btnId);
  const orig = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; }
  try { return await fn(); }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = orig; } }
}

/* 選択ページを新規ファイルとして保存し、その詳細ページを開くか確認 */
async function saveSelectedPagesAndOpen() {
  const selected = pdfGridSelectedPages.size;
  if (!selected) return;
  try {
    const data = await _withGridBtnBusy('gridSelSave', saveSelectedPagesAsNewFile);
    wnShowToast(`${selected} ページを新規ファイルとして保存しました`, 'success');
    if (confirm('保存したファイルを開きますか？')) {
      location.href = `file-detail.html?id=${data.id}`;
    }
  } catch (e) {
    console.error('save selected pages error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
  }
}

/* 選択ページを新規ファイル化してからa.a投稿モーダルを開く */
async function postSelectedPagesToAa() {
  if (!pdfGridSelectedPages.size) return;
  try {
    const data = await _withGridBtnBusy('gridSelAa', saveSelectedPagesAsNewFile);
    wnShowToast('選択ページを保存しました。a.aへの投稿内容を入力してください', 'info');
    openAaPostModal(data.id, data.file_name);
  } catch (e) {
    console.error('a.a post selected pages error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
  }
}

/* 選択ページを新規ファイル化してからSOLIDの発注画面へ遷移 */
async function orderSelectedPagesToSolid() {
  if (!pdfGridSelectedPages.size) return;
  const hasSolid = !!getSpaceUser()?.apps?.includes('solid');
  if (!hasSolid) {
    wnShowToast('SOLID未契約です（3Dモデル制作の発注にはSOLIDとの契約が必要です）', 'warning');
    return;
  }
  try {
    const data = await _withGridBtnBusy('gridSelSolid', saveSelectedPagesAsNewFile);
    location.href = `../../solid/app/project-new.html?wn_file_id=${data.id}`;
  } catch (e) {
    console.error('solid order selected pages error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
  }
}

/* 選択ページを新規ファイル化してからメール共有モーダルを開く */
async function emailSelectedPages() {
  if (!pdfGridSelectedPages.size) return;
  try {
    const data = await _withGridBtnBusy('gridSelEmail', saveSelectedPagesAsNewFile);
    wnShowToast('選択ページを保存しました。共有先を入力してください', 'info');
    openEmailModal(data.id, data.file_name);
  } catch (e) {
    console.error('email selected pages error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
  }
}

/* 選択ページのみを右90°回転して元PDFに上書き保存（個別ページ回転） */
async function rotateSelectedPdfPages() {
  const selected = [...pdfGridSelectedPages].sort((a, b) => a - b);
  if (!selected.length) return;
  if (typeof PDFLib === 'undefined') { wnShowToast('pdf-libが読み込まれていません', 'danger'); return; }
  if (!confirm(`${selected.length} ページを右90°回転して元PDFに上書き保存します。よろしいですか？`)) return;

  try {
    await _withGridBtnBusy('gridSelRotate', async () => {
      const buffer = await fetchFileBuffer();
      const doc    = await PDFLib.PDFDocument.load(buffer, { ignoreEncryption: true });
      const pages  = doc.getPages();
      selected.forEach(n => {
        const pg  = pages[n - 1];
        const cur = pg.getRotation?.()?.angle ?? 0;
        pg.setRotation(PDFLib.degrees((cur + 90) % 360));
      });
      const bytes = await doc.save();
      const file  = new File([new Blob([bytes], { type: 'application/pdf' })], fileData.file_name, { type: 'application/pdf' });
      const res   = await wnOverwriteFile(fileId, file);
      if (!res?.data) throw new Error('保存に失敗しました');
      await preGeneratePdfThumb(res.data.updated_at).catch(() => {});
    });
    wnShowToast(`${selected.length} ページを回転しました`, 'success');
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    console.error('rotate selected pages error:', e);
    wnShowToast('回転エラー: ' + e.message, 'danger');
  }
}

/* PDF プレビューの現在ページを回転付きで再描画 */
async function reRenderPdfPreviewPage() {
  if (!pdfPreviewDoc) return;
  const page    = await pdfPreviewDoc.getPage(pdfPreviewPage);
  const canvas  = document.getElementById('pdfCanvas');
  const ctx     = canvas.getContext('2d');
  const area    = document.getElementById('previewArea');

  const dpr          = Math.max(window.devicePixelRatio || 1, 2);
  const _defVP       = page.getViewport({ scale: 1 });
  const _totRot      = (_defVP.rotation + pdfPreviewRot) % 360;
  const baseVP       = page.getViewport({ scale: 1, rotation: _totRot });
  const areaW        = Math.max(area.clientWidth  - 24, 100);
  const areaH        = Math.max(area.clientHeight - 24, 100);
  const fitScale     = Math.min(areaW / baseVP.width, areaH / baseVP.height);
  const MIN_SCALE    = 1.5;
  const MAX_DIM      = window.innerWidth <= 768 ? 2048 : 4096;
  let   renderScale  = Math.max(fitScale * dpr, MIN_SCALE);
  if (Math.max(baseVP.width, baseVP.height) * renderScale > MAX_DIM) {
    renderScale = MAX_DIM / Math.max(baseVP.width, baseVP.height);
  }
  const viewport = page.getViewport({ scale: renderScale, rotation: _totRot });

  canvas.width  = viewport.width;
  canvas.height = viewport.height;
  pdfBaseCssW = baseVP.width  * fitScale;
  pdfBaseCssH = baseVP.height * fitScale;
  canvas.style.width  = pdfBaseCssW + 'px';
  canvas.style.height = pdfBaseCssH + 'px';

  _activePdfRenderTask?.cancel();
  const _reRenderTask = page.render({ canvasContext: ctx, viewport });
  _activePdfRenderTask = _reRenderTask;
  const _reRenderTid = setTimeout(() => {
    if (_activePdfRenderTask === _reRenderTask) _reRenderTask.cancel();
  }, 20_000);
  try { await _reRenderTask.promise; }
  catch (e) {
    clearTimeout(_reRenderTid);
    if (_activePdfRenderTask === _reRenderTask) _activePdfRenderTask = null;
    if (e?.name !== 'RenderingCancelledException') throw e;
    return;   // キャンセル（タイムアウトまたは上書き）は黙って終了
  }
  clearTimeout(_reRenderTid);
  if (_activePdfRenderTask === _reRenderTask) _activePdfRenderTask = null;
  applyPdfTransform(canvas);
}

/* PDF プレビューエリアに回転ボタンのオーバーレイを追加 */
function addPdfRotateOverlay() {
  document.getElementById('pdfRotateBar')?.remove();
  const bar = document.createElement('div');
  bar.id = 'pdfRotateBar';
  bar.style.cssText = [
    'position:absolute', 'top:12px', 'left:12px',
    'background:rgba(0,0,0,.55)', 'backdrop-filter:blur(4px)',
    'border-radius:20px', 'padding:3px 6px',
    'display:flex', 'align-items:center', 'gap:2px', 'z-index:10',
  ].join(';');

  const btnStyle = [
    'background:none', 'border:none', 'color:#fff', 'cursor:pointer',
    'font-size:15px', 'padding:4px 7px', 'border-radius:12px',
    'transition:background .15s',
  ].join(';');

  const multiPage = (pdfPreviewDoc?.numPages || 1) > 1;
  /* 回転を上書き保存できるのは実PDFのみ（PowerPoint変換表示は元が.pptxなので対象外） */
  const ext = (fileData?.file_name?.split('.').pop() || '').toLowerCase();
  const rotSavable = ext === 'pdf' || (fileData?.mime_type === 'application/pdf');
  const sepStyle = 'width:1px;height:18px;background:rgba(255,255,255,.25);margin:0 2px;';
  bar.innerHTML = `
    <button id="pdfRotCCW" title="左90°回転" style="${btnStyle}">
      <i class="fa-solid fa-rotate-left"></i>
    </button>
    <button id="pdfRotCW" title="右90°回転" style="${btnStyle}">
      <i class="fa-solid fa-rotate-right"></i>
    </button>
    ${multiPage ? `
    <button id="pdfViewToggle" title="全ページを一覧表示" style="${btnStyle}">
      <i class="fa-solid fa-table-cells"></i>
    </button>
    <button id="pdfGridSelectToggle" title="ページを選択" style="${btnStyle}">
      <i class="fa-regular fa-square-check"></i>
    </button>` : ''}
    ${rotSavable ? `
    <span id="pdfRotSaveSep" style="${sepStyle};display:none;"></span>
    <button id="pdfRotSave" title="回転を上書き保存（全ページ）" style="${btnStyle};display:none;color:#FFD54F;">
      <i class="fa-solid fa-floppy-disk"></i>
    </button>` : ''}
  `;
  document.getElementById('previewArea').appendChild(bar);

  bar.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('mouseenter', () => btn.style.background = 'rgba(255,255,255,.2)');
    btn.addEventListener('mouseleave', () => btn.style.background = 'none');
  });

  /* 回転状態に応じて「保存」ボタンの表示を切り替える */
  const updateSaveBtn = () => {
    const saveBtn = bar.querySelector('#pdfRotSave');
    const saveSep = bar.querySelector('#pdfRotSaveSep');
    if (!saveBtn) return;
    const show = pdfPreviewRot !== 0 ? '' : 'none';
    saveBtn.style.display = show;
    if (saveSep) saveSep.style.display = show;
  };

  async function applyRotate(delta) {
    pdfPreviewRot = (pdfPreviewRot + delta + 360) % 360;
    pdfGridRendered = false;  /* グリッドのサムネイルも回転を反映させるため無効化 */
    if (pdfViewMode === 'grid') {
      await renderPdfGrid();
    } else {
      await reRenderPdfPreviewPage();
    }
    updateSaveBtn();
  }
  bar.querySelector('#pdfRotCCW').addEventListener('click', () => applyRotate(-90));
  bar.querySelector('#pdfRotCW').addEventListener('click', () => applyRotate(90));
  bar.querySelector('#pdfViewToggle')?.addEventListener('click', () =>
    setPdfViewMode(pdfViewMode === 'grid' ? 'single' : 'grid'));
  bar.querySelector('#pdfRotSave')?.addEventListener('click', () => savePdfRotation());
  bar.querySelector('#pdfGridSelectToggle')?.addEventListener('click', () => togglePdfGridSelectMode());
  updateGridSelectToggleBtn();
}

/* 現在のビューア回転を全ページに焼き込んで元PDFを上書き保存する */
async function savePdfRotation() {
  if (pdfPreviewRot === 0) return;
  if (typeof PDFLib === 'undefined') { wnShowToast('pdf-libが読み込まれていません', 'danger'); return; }
  if (!confirm('現在の回転を全ページに焼き込んで元PDFに上書き保存します。よろしいですか？\n（元の向きには戻せません）')) return;

  const saveBtn = document.getElementById('pdfRotSave');
  const origHtml = saveBtn ? saveBtn.innerHTML : '';
  if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; }

  try {
    const buffer = await wnFetchFileBuffer(fileId);
    if (!buffer) throw new Error('ファイルの取得に失敗しました');

    const pdfLibDoc = await PDFLib.PDFDocument.load(buffer, { ignoreEncryption: true });
    pdfLibDoc.getPages().forEach(pg => {
      const cur = pg.getRotation?.()?.angle ?? 0;
      pg.setRotation(PDFLib.degrees((cur + pdfPreviewRot) % 360));
    });
    const bytes = await pdfLibDoc.save();
    const blob  = new Blob([bytes], { type: 'application/pdf' });

    const file = new File([blob], fileData.file_name, { type: 'application/pdf' });
    const res  = await wnOverwriteFile(fileId, file);
    if (!res?.data) throw new Error('保存に失敗しました');

    /* プレビューキャッシュは updated_at をキーに含むため、変化により次回自動ミス→最新PDF取得 */

    /* ダッシュボードのサムネイルを即時反映（回転後の1ページ目で先行生成） */
    await preGeneratePdfThumb(res.data.updated_at).catch(() => {});

    wnShowToast('回転を保存しました', 'success');
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    console.error('pdf rotate save error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = origHtml; }
  }
}

/* 回転後のPDF 1ページ目から、ダッシュボードと同じパイプラインでサムネイルを先行生成 */
async function preGeneratePdfThumb(updatedAt) {
  if (!pdfPreviewDoc) return;
  const page     = await pdfPreviewDoc.getPage(1);
  const _defVP   = page.getViewport({ scale: 1 });
  /* 保存後のPDFは回転が焼き込まれるため、ダッシュボードが描く向き＝intrinsic+pdfPreviewRot */
  const rotation = (_defVP.rotation + pdfPreviewRot) % 360;
  const base     = page.getViewport({ scale: 1, rotation });
  const scale    = Math.min(4, Math.max(1.5, 2600 / Math.max(base.width, base.height)));
  const viewport = page.getViewport({ scale, rotation });
  const canvas   = document.createElement('canvas');
  canvas.width   = Math.round(viewport.width);
  canvas.height  = Math.round(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

  /* ダッシュボードのPDFサムネと同じ順序：余白カット → 高品質縮小 → 線画強調 */
  const trimmed = fdThumbTrim(canvas);
  const out     = fdThumbShrink(trimmed, fdThumbTargetLong());
  fdThumbEnhance(out);
  const blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.90));
  if (blob) await writeThumbToCache(fileId, updatedAt, blob);
}

/* ── Ctrl+ホイール：PDFズーム（window リスナーへ一本化・ここは overscroll とパン初期化） ── */
function initPdfWheelZoom() {
  const container = document.getElementById('pdfContainer');
  if (!container) return;
  container.style.overscrollBehavior = 'contain';
  initPdfPan(container);
}

/* ── Ctrl+ホイール：画像ズーム（window リスナーへ一本化・状態リセットとパン初期化） ── */
function initImgWheelZoom(imgEl) {
  imgZoomFactor = 1.0;
  imgPanX = 0;
  imgPanY = 0;
  imgPreviewRot = 0;
  const area = document.getElementById('previewArea');
  if (area) area.style.overscrollBehavior = 'contain';
  if (imgEl) initImgPan(imgEl);
  if (imgEl) addImgRotateOverlay(imgEl);
}

/* 画像プレビューエリアに拡大・縮小・回転ボタンのオーバーレイを追加 */
function addImgRotateOverlay(imgEl) {
  document.getElementById('imgRotateBar')?.remove();
  const bar = document.createElement('div');
  bar.id = 'imgRotateBar';
  bar.style.cssText = [
    'position:absolute', 'top:12px', 'left:12px',
    'background:rgba(0,0,0,.55)', 'backdrop-filter:blur(4px)',
    'border-radius:20px', 'padding:3px 6px',
    'display:flex', 'align-items:center', 'gap:2px', 'z-index:10',
  ].join(';');

  const btnStyle = [
    'background:none', 'border:none', 'color:#fff', 'cursor:pointer',
    'font-size:15px', 'padding:4px 7px', 'border-radius:12px',
    'transition:background .15s',
  ].join(';');

  /* 回転を焼き込んで上書き保存できる形式のみ「保存」ボタンを出す */
  const ext = (fileData?.file_name?.split('.').pop() || '').toLowerCase();
  const rotSavable = ['png', 'jpg', 'jpeg', 'webp'].includes(ext);

  const sepStyle = 'width:1px;height:18px;background:rgba(255,255,255,.25);margin:0 2px;';
  bar.innerHTML = `
    <button id="imgZoomOut" title="縮小" style="${btnStyle}">
      <i class="fa-solid fa-magnifying-glass-minus"></i>
    </button>
    <button id="imgZoomIn" title="拡大" style="${btnStyle}">
      <i class="fa-solid fa-magnifying-glass-plus"></i>
    </button>
    <button id="imgZoomReset" title="等倍に戻す" style="${btnStyle}">
      <i class="fa-solid fa-expand"></i>
    </button>
    <span style="${sepStyle}"></span>
    <button id="imgRotCCW" title="左90°回転" style="${btnStyle}">
      <i class="fa-solid fa-rotate-left"></i>
    </button>
    <button id="imgRotCW" title="右90°回転" style="${btnStyle}">
      <i class="fa-solid fa-rotate-right"></i>
    </button>
    ${rotSavable ? `
    <span id="imgRotSaveSep" style="${sepStyle};display:none;"></span>
    <button id="imgRotSave" title="回転を上書き保存" style="${btnStyle};display:none;color:#FFD54F;">
      <i class="fa-solid fa-floppy-disk"></i>
    </button>` : ''}
  `;
  document.getElementById('previewArea').appendChild(bar);

  bar.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('mouseenter', () => btn.style.background = 'rgba(255,255,255,.2)');
    btn.addEventListener('mouseleave', () => btn.style.background = 'none');
  });

  /* 回転状態に応じて「保存」ボタンの表示を切り替える */
  const updateSaveBtn = () => {
    const saveBtn = bar.querySelector('#imgRotSave');
    const saveSep = bar.querySelector('#imgRotSaveSep');
    if (!saveBtn) return;
    const show = imgPreviewRot !== 0 ? '' : 'none';
    saveBtn.style.display = show;
    if (saveSep) saveSep.style.display = show;
  };

  const applyRotate = (delta) => {
    imgPreviewRot = (imgPreviewRot + delta + 360) % 360;
    /* 回転後は中央に戻す（パン位置をリセット） */
    imgPanX = 0;
    imgPanY = 0;
    applyImgTransform(imgEl);
    updateSaveBtn();
  };
  bar.querySelector('#imgZoomIn').addEventListener('click', () => zoomImg(imgEl, 1.25));
  bar.querySelector('#imgZoomOut').addEventListener('click', () => zoomImg(imgEl, 0.8));
  bar.querySelector('#imgZoomReset').addEventListener('click', () => {
    imgZoomFactor = 1.0;
    imgPanX = 0;
    imgPanY = 0;
    imgEl.style.cursor = '';
    applyImgTransform(imgEl);
    showPreviewZoomLabel('100%');
  });
  bar.querySelector('#imgRotCCW').addEventListener('click', () => applyRotate(-90));
  bar.querySelector('#imgRotCW').addEventListener('click', () => applyRotate(90));
  bar.querySelector('#imgRotSave')?.addEventListener('click', () => saveImageRotation(ext));
}

/* 現在の回転を焼き込んで元ファイルに上書き保存する（画像のみ） */
async function saveImageRotation(ext) {
  if (imgPreviewRot === 0) return;
  if (!confirm('現在の回転を元ファイルに上書き保存します。よろしいですか？\n（元の向きには戻せません）')) return;

  const saveBtn = document.getElementById('imgRotSave');
  const origHtml = saveBtn ? saveBtn.innerHTML : '';
  if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; }

  try {
    /* canvas へ書き出すため CORS クリーンな画像を別途読み込む（表示中imgはtaintされうる） */
    const src = await new Promise((resolve, reject) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload  = () => resolve(im);
      im.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
      im.src = wnPublicViewUrl(fileId);
    });

    const rot  = imgPreviewRot;
    const swap = (rot === 90 || rot === 270);
    const w = src.naturalWidth, h = src.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width  = swap ? h : w;
    canvas.height = swap ? w : h;
    const ctx = canvas.getContext('2d');
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rot * Math.PI / 180);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, -w / 2, -h / 2, w, h);

    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const quality = mime === 'image/png' ? undefined : 0.92;
    const blob = await new Promise(r => canvas.toBlob(r, mime, quality));
    if (!blob) throw new Error('画像の生成に失敗しました');

    const file = new File([blob], fileData.file_name, { type: mime });
    const res  = await wnOverwriteFile(fileId, file);
    if (!res?.data) throw new Error('保存に失敗しました');

    /* ダッシュボードのサムネイルを即時反映：回転後blobを同じキャッシュキーで先行書き込み
       （画像のサムネイルは元blobそのものなので再利用できる） */
    await writeThumbToCache(fileId, res.data.updated_at, blob).catch(() => {});

    wnShowToast('回転を保存しました', 'success');
    /* 保存後の向きで再読み込み */
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    console.error('rotate save error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = origHtml; }
  }
}

/* ダッシュボードのサムネイルキャッシュ（IndexedDB: wn-thumb-cache / thumbs）へ
   生成済みサムネイルblobを先行書き込みする（画像・PDF共通）。キー形式・バージョンは
   wn-dashboard.js の THUMB_VER と必ず一致させること（不一致だとヒットせず再生成される）。 */
const FD_THUMB_VER = 'v9';
function writeThumbToCache(id, updatedAt, blob) {
  const cacheKey = `thumb_${id}_${updatedAt ?? ''}_${FD_THUMB_VER}`;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('wn-thumb-cache', 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
    };
    req.onsuccess = e => {
      try {
        const db = e.target.result;
        const tx = db.transaction('thumbs', 'readwrite');
        const store = tx.objectStore('thumbs');
        /* 同ファイルの古いサムネイル（旧 updated_at）を一掃 */
        const cur = store.openCursor();
        cur.onsuccess = ev => {
          const c = ev.target.result;
          if (c) {
            if (String(c.key).startsWith(`thumb_${id}_`)) c.delete();
            c.continue();
          }
        };
        store.put(blob, cacheKey);
        tx.oncomplete = () => {
          /* ダッシュボード側のメモリキャッシュを次回表示時に破棄させる */
          localStorage.setItem('wn_thumb_bust', String(id));
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      } catch (err) { reject(err); }
    };
    req.onerror = () => reject(req.error);
  });
}

/* ── サムネイル生成パイプライン（wn-dashboard.js と同実装・PDFサムネ先行生成用） ── */
/* 保存するサムネイルの長辺ピクセル */
function fdThumbTargetLong() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return Math.round(Math.min(1440, Math.max(720, 720 * dpr)));
}

/* 高品質縮小: 1/2ずつ段階縮小して細線がかすれるのを防ぐ */
function fdThumbShrink(src, targetLong) {
  let cur = src;
  while (Math.max(cur.width, cur.height) > targetLong * 2) {
    const next = document.createElement('canvas');
    next.width  = Math.max(1, Math.round(cur.width  / 2));
    next.height = Math.max(1, Math.round(cur.height / 2));
    const ctx = next.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, next.width, next.height);
    cur = next;
  }
  if (Math.max(cur.width, cur.height) > targetLong) {
    const ratio = targetLong / Math.max(cur.width, cur.height);
    const next  = document.createElement('canvas');
    next.width  = Math.max(1, Math.round(cur.width  * ratio));
    next.height = Math.max(1, Math.round(cur.height * ratio));
    const ctx = next.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, next.width, next.height);
    cur = next;
  }
  return cur;
}

/* 余白自動トリミング: 四隅色を背景とみなし、内容の外接矩形+少しの余白で切り出す */
function fdThumbTrim(canvas, pad = 0.03) {
  try {
    const w = canvas.width, h = canvas.height;
    const ctx = canvas.getContext('2d');
    const d = ctx.getImageData(0, 0, w, h).data;
    const idx = (x, y) => (y * w + x) * 4;
    let br = 0, bg = 0, bb = 0;
    for (const [x, y] of [[0,0],[w-1,0],[0,h-1],[w-1,h-1]]) {
      const i = idx(x, y); br += d[i]; bg += d[i+1]; bb += d[i+2];
    }
    br /= 4; bg /= 4; bb /= 4;
    const isBg = i => Math.abs(d[i]-br) + Math.abs(d[i+1]-bg) + Math.abs(d[i+2]-bb) < 48;
    const stepX = Math.max(1, Math.floor(w / 600));
    const stepY = Math.max(1, Math.floor(h / 600));
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        if (!isBg(idx(x, y))) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return canvas;
    minX = Math.max(0, minX - Math.round(w * pad));
    maxX = Math.min(w - 1, maxX + Math.round(w * pad));
    minY = Math.max(0, minY - Math.round(h * pad));
    maxY = Math.min(h - 1, maxY + Math.round(h * pad));
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    if (cw < w * 0.3 || ch < h * 0.3) return canvas;
    if (cw > w * 0.95 && ch > h * 0.95) return canvas;
    const out = document.createElement('canvas');
    out.width = cw; out.height = ch;
    out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
    return out;
  } catch { return canvas; }
}

/* 線画強調: アンシャープマスク＋ガンマで細線をくっきりさせる */
function fdThumbEnhance(canvas, amount = 1.3, gamma = 1.55) {
  try {
    const w = canvas.width, h = canvas.height;
    const ctx  = canvas.getContext('2d');
    const blur = document.createElement('canvas');
    blur.width = w; blur.height = h;
    const bctx = blur.getContext('2d');
    bctx.filter = 'blur(1px)';
    bctx.drawImage(canvas, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const bim = bctx.getImageData(0, 0, w, h);
    const s = img.data, b = bim.data;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, gamma));
    for (let i = 0; i < s.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        let v = s[i+c] + amount * (s[i+c] - b[i+c]);
        v = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
        s[i+c] = lut[v];
      }
    }
    ctx.putImageData(img, 0, 0);
  } catch {}
}

/* ── 1本指ドラッグでPDFをパン、2本指ピンチでズーム ── */
function initPdfPan(container) {
  if (container._panInit) return;
  container._panInit = true;

  const ptrs = new Map();              // pointerId → {x, y}
  let panning = false, panPtrId = null;
  let startX = 0, startY = 0, startPX = 0, startPY = 0;
  let pinching = false, pinchStartDist = 0, pinchStartZoom = 1;

  container.addEventListener('pointerdown', e => {
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (ptrs.size >= 2) {
      /* 2本目が触れたらパン中止してピンチ開始 */
      if (panning) {
        panning = false;
        try { container.releasePointerCapture(panPtrId); } catch (_) {}
        panPtrId = null;
        container.style.cursor = '';
        container.style.userSelect = '';
      }
      if (ptrs.size === 2) {
        pinching = true;
        const [a, b] = [...ptrs.values()];
        pinchStartDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinchStartZoom = pdfZoomFactor;
      }
      return;
    }

    /* 1本指パン（拡大中のみ有効） */
    if (e.button !== 0) return;
    const pannable = pdfBaseCssW * pdfZoomFactor > container.clientWidth ||
                     pdfBaseCssH * pdfZoomFactor > container.clientHeight;
    if (!pannable) return;
    e.preventDefault();
    panning  = true;
    panPtrId = e.pointerId;
    startX   = e.clientX; startY = e.clientY;
    startPX  = pdfPanX;   startPY = pdfPanY;
    container.setPointerCapture(e.pointerId);
    container.style.cursor     = 'grabbing';
    container.style.userSelect = 'none';
  });

  container.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinching && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchStartDist > 0) {
        pdfZoomFactor = Math.max(0.25, Math.min(4.0, pinchStartZoom * (dist / pinchStartDist)));
        if (pdfZoomFactor <= 1.0) { pdfPanX = 0; pdfPanY = 0; }
        const canvas = document.getElementById('pdfCanvas');
        if (canvas && pdfBaseCssW) {
          applyPdfTransform(canvas);
          showPreviewZoomLabel(Math.round(pdfZoomFactor * 100) + '%');
          updatePdfPanCursor();
        }
      }
      return;
    }

    if (!panning) return;
    pdfPanX = startPX + (e.clientX - startX);
    pdfPanY = startPY + (e.clientY - startY);
    const canvas = document.getElementById('pdfCanvas');
    if (canvas) applyPdfTransform(canvas);
  });

  const endPan = e => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinching = false;
    if (!panning || e.pointerId !== panPtrId) return;
    panning  = false;
    panPtrId = null;
    try { container.releasePointerCapture(e.pointerId); } catch (_) {}
    container.style.userSelect = '';
    updatePdfPanCursor();
  };
  container.addEventListener('pointerup', endPan);
  container.addEventListener('pointercancel', endPan);
}

/* ── 1本指ドラッグで画像をパン、2本指ピンチでズーム ── */
function initImgPan(imgEl) {
  imgEl.draggable = false;

  const ptrs = new Map();
  let panning = false, panPtrId = null;
  let startX = 0, startY = 0, startPX = 0, startPY = 0;
  let pinching = false, pinchStartDist = 0, pinchStartZoom = 1;

  imgEl.addEventListener('pointerdown', e => {
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (ptrs.size >= 2) {
      /* 2本目が触れたらパン中止してピンチ開始 */
      if (panning) {
        panning = false;
        try { imgEl.releasePointerCapture(panPtrId); } catch (_) {}
        panPtrId = null;
        imgEl.style.cursor = imgZoomFactor > 1.0 ? 'grab' : '';
      }
      if (ptrs.size === 2) {
        pinching = true;
        const [a, b] = [...ptrs.values()];
        pinchStartDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinchStartZoom = imgZoomFactor;
      }
      return;
    }

    /* 1本指パン（拡大中のみ有効） */
    if (e.button !== 0 || imgZoomFactor <= 1.0) return;
    e.preventDefault();
    panning  = true;
    panPtrId = e.pointerId;
    startX   = e.clientX; startY = e.clientY;
    startPX  = imgPanX;   startPY = imgPanY;
    imgEl.setPointerCapture(e.pointerId);
    imgEl.style.cursor = 'grabbing';
  });

  imgEl.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinching && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchStartDist > 0) {
        imgZoomFactor = Math.max(0.25, Math.min(4.0, pinchStartZoom * (dist / pinchStartDist)));
        if (imgZoomFactor <= 1.0) { imgPanX = 0; imgPanY = 0; }
        applyImgTransform(imgEl);
        showPreviewZoomLabel(Math.round(imgZoomFactor * 100) + '%');
      }
      return;
    }

    if (!panning) return;
    imgPanX = startPX + (e.clientX - startX);
    imgPanY = startPY + (e.clientY - startY);
    clampImgPan(imgEl);
    applyImgTransform(imgEl);
  });

  const endPan = e => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinching = false;
    if (!panning || e.pointerId !== panPtrId) return;
    panning  = false;
    panPtrId = null;
    try { imgEl.releasePointerCapture(e.pointerId); } catch (_) {}
    imgEl.style.cursor = imgZoomFactor > 1.0 ? 'grab' : '';
  };
  imgEl.addEventListener('pointerup', endPan);
  imgEl.addEventListener('pointercancel', endPan);
}

/* 画像が画面外へ完全に消えないよう移動量を制限（はみ出した分だけ動かせる） */
function clampImgPan(imgEl) {
  const area = document.getElementById('previewArea');
  if (!area) return;
  const ar = area.getBoundingClientRect();
  /* 90°/270° 回転時は縦横が入れ替わる＋収まり補正倍率を反映 */
  const rotated = (imgPreviewRot === 90 || imgPreviewRot === 270);
  let rotFit = 1;
  if (rotated && imgEl.offsetWidth && imgEl.offsetHeight) {
    rotFit = Math.min(1, ar.width / imgEl.offsetHeight, ar.height / imgEl.offsetWidth);
  }
  const baseW = rotated ? imgEl.offsetHeight : imgEl.offsetWidth;
  const baseH = rotated ? imgEl.offsetWidth  : imgEl.offsetHeight;
  /* 拡大後の実寸（transform後の見た目サイズ） */
  const dispW = baseW * imgZoomFactor * rotFit;
  const dispH = baseH * imgZoomFactor * rotFit;
  const maxX = Math.max(0, (dispW - ar.width)  / 2);
  const maxY = Math.max(0, (dispH - ar.height) / 2);
  imgPanX = Math.max(-maxX, Math.min(maxX, imgPanX));
  imgPanY = Math.max(-maxY, Math.min(maxY, imgPanY));
}

/* ── ズームレベルを一時表示 ── */
let _zoomLabelTimer = null;
function showPreviewZoomLabel(text) {
  let label = document.getElementById('previewZoomLabel');
  if (!label) {
    label = document.createElement('div');
    label.id = 'previewZoomLabel';
    label.style.cssText = [
      'position:absolute', 'bottom:52px', 'left:50%', 'transform:translateX(-50%)',
      'background:rgba(0,0,0,.65)', 'color:#fff', 'font-size:13px', 'font-weight:700',
      'padding:5px 14px', 'border-radius:14px', 'pointer-events:none', 'z-index:20',
      'transition:opacity .3s',
    ].join(';');
    document.getElementById('previewArea').appendChild(label);
  }
  label.textContent = text;
  label.style.opacity = '1';
  clearTimeout(_zoomLabelTimer);
  _zoomLabelTimer = setTimeout(() => { if (label) label.style.opacity = '0'; }, 1200);
}

/* ────────────────────────────────
   PDF プレビュー（自動リトライ付き）
   ──────────────────────────────── */
async function loadPdfPreview(attempt) {
  const MAX_ATTEMPTS = 3;
  const gen = ++_pdfLoadGeneration;   // この呼び出しの世代番号
  const placeholder = document.getElementById('previewPlaceholder');

  /* previewHint は再試行ごとに再取得（innerHTML 置換後も正しく参照） */
  const hintEl = () => document.getElementById('previewHint');

  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

    if (attempt > 1) {
      hintEl().textContent = `PDF読み込み中… (再試行 ${attempt}/${MAX_ATTEMPTS})`;
    }

    /* IndexedDB キャッシュ確認 */
    let buffer = null;
    const isPpt = ['pptx','ppt','pptm'].includes(fileData.file_name.split('.').pop().toLowerCase());
    const cachedBlob = await (window.WnPreviewCache?.get(fileId, fileData.updated_at) ?? null);
    if (cachedBlob) {
      hintEl().textContent = 'キャッシュから読み込み中…';
      buffer = await cachedBlob.arrayBuffer();
    } else if (isPpt) {
      /* PowerPoint はサーバー側で PDF 変換したものを取得（初回は変換に時間がかかる） */
      hintEl().textContent = _filePassword
        ? 'スライドをPDFに変換中…（1分ほどかかることがあります）'
        : 'スライドをPDFに変換中…（初回は1分ほどかかることがあります）';
      buffer = await wnFetchPptxPdfBuffer(fileId);
    } else {
      buffer = await wnFetchFileBuffer(fileId, {
        onProgress: pct => { hintEl().textContent = `PDF読み込み中… ${pct}%`; },
      });
      if (!buffer) throw new Error('ファイルの取得に失敗しました');
      /* バックグラウンドでキャッシュ保存（描画を待たせない） */
      window.WnPreviewCache?.set(fileId, fileData.updated_at, new Blob([buffer], { type: 'application/pdf' }))
        .catch(() => {});
    }

    hintEl().textContent = 'PDF描画中…';
    pdfPreviewDoc  = await pdfjsLib.getDocument({
      data: buffer,
      cMapUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/standard_fonts/',
    }).promise;
    pdfPreviewPage = 1;
    pdfViewMode    = 'single';
    pdfGridRendered = false;
    pdfGridOrder   = null;
    document.getElementById('pdfReorderBar')?.remove();
    pdfZoomFactor  = 1.0;
    pdfPanX        = 0;
    pdfPanY        = 0;
    pdfBaseCssW    = 0;
    pdfBaseCssH    = 0;
    document.getElementById('pdfGridContainer')?.remove();
    const pdfDoc   = pdfPreviewDoc;
    const page     = await pdfDoc.getPage(1);
    const container = document.getElementById('pdfContainer');
    const canvas    = document.getElementById('pdfCanvas');
    const ctx       = canvas.getContext('2d');
    const area      = document.getElementById('previewArea');

    /* 寸法測定前に container を表示して、parent の高さを正しく確定させる */
    placeholder.style.display = 'none';
    container.style.display = 'flex';

    /* ブラウザに 1 フレーム描画させてから測定（モバイルで height: auto の親が確定するように） */
    await new Promise(r => requestAnimationFrame(r));

    const areaW     = Math.max(area.clientWidth  - 24, 100);
    const areaH     = Math.max(area.clientHeight - 24, 100);
    const dpr       = Math.max(window.devicePixelRatio || 1, 2);
    const _defVP    = page.getViewport({ scale: 1 });
    const _totRot   = (_defVP.rotation + pdfPreviewRot) % 360;
    const baseVP    = page.getViewport({ scale: 1, rotation: _totRot });
    /* 表示用スケール（エリアにフィット） */
    const fitScale  = Math.min(areaW / baseVP.width, areaH / baseVP.height);

    /* レンダリング用スケール：最低でも PDF 等倍解像度を確保（モバイルで小さくならないように）
       MAX_CANVAS_DIM で上限を設けてメモリ枯渇を防止 */
    const MIN_RENDER_SCALE = 1.5;   /* PDF寸法の1.5倍以上で描画 */
    /* モバイルはメモリ節約のため上限を下げる（4096²≈64MB → 2048²≈16MB） */
    const MAX_CANVAS_DIM   = window.innerWidth <= 768 ? 2048 : 4096;
    let renderScale = Math.max(fitScale * dpr, MIN_RENDER_SCALE);
    const maxBaseDim = Math.max(baseVP.width, baseVP.height);
    if (maxBaseDim * renderScale > MAX_CANVAS_DIM) {
      renderScale = MAX_CANVAS_DIM / maxBaseDim;
    }
    const viewport = page.getViewport({ scale: renderScale, rotation: _totRot });

    canvas.width  = viewport.width;
    canvas.height = viewport.height;
    /* CSS表示サイズはエリアにフィット */
    pdfBaseCssW = baseVP.width  * fitScale;
    pdfBaseCssH = baseVP.height * fitScale;
    canvas.style.width  = pdfBaseCssW + 'px';
    canvas.style.height = pdfBaseCssH + 'px';

    /* 旧レンダリングをキャンセルして新しいタスクを開始（タイムアウト20秒） */
    _activePdfRenderTask?.cancel();
    const _renderTask = page.render({ canvasContext: ctx, viewport });
    _activePdfRenderTask = _renderTask;
    let _renderTimedOut = false;
    const _rendTid = setTimeout(() => {
      _renderTimedOut = true;
      if (_activePdfRenderTask === _renderTask) _renderTask.cancel();
    }, 20_000);
    try { await _renderTask.promise; }
    catch (e) {
      clearTimeout(_rendTid);
      if (_activePdfRenderTask === _renderTask) _activePdfRenderTask = null;
      if (e?.name === 'RenderingCancelledException' && _renderTimedOut) {
        throw new Error('PDFのレンダリングがタイムアウトしました（ファイルが大きすぎる可能性があります）');
      }
      throw e;
    }
    clearTimeout(_rendTid);
    if (_activePdfRenderTask === _renderTask) _activePdfRenderTask = null;
    applyPdfTransform(canvas);

    hintEl().textContent = '';

    if (pdfDoc.numPages > 1) {
      renderPdfNav(pdfDoc, page, canvas, ctx, area, 1);
    }
    addPdfRotateOverlay();
    initPdfWheelZoom();
    updatePdfPanCursor();
  } catch (e) {
    /* 新しいロードに追い越された場合はエラー処理をしない */
    if (gen !== _pdfLoadGeneration) return;

    if (e.fileLock) { showFilePasswordForm(e); return; }

    console.error(`PDF preview error (attempt ${attempt}):`, e);

    /* ファイル固有エラー（リトライ不要） */
    const isFileError = ['PasswordException', 'InvalidPDFException', 'MissingPDFException'].includes(e.name);

    if (!isFileError && attempt < MAX_ATTEMPTS) {
      /* ネットワーク系エラー: 自動リトライ */
      const waitSec = attempt * 2;
      hintEl().textContent = `読み込みに失敗しました。${waitSec}秒後に再試行します… (${attempt}/${MAX_ATTEMPTS})`;
      setTimeout(() => loadPdfPreview(attempt + 1), waitSec * 1000);
    } else {
      /* エラー種別に応じたメッセージ */
      let icon      = 'fa-triangle-exclamation';
      let iconColor = '#F57C00';
      let title     = 'PDFを読み込めませんでした';
      let desc      = 'ネットワーク状況をご確認のうえ再試行してください';
      let showRetry = true;

      if (e.name === 'PasswordException') {
        icon      = 'fa-lock';
        iconColor = '#546E7A';
        title     = 'パスワードで保護されたPDFです';
        desc      = 'ダウンロードしてPDFビューアで開き、パスワードを入力してください';
        showRetry = false;
      } else if (e.name === 'InvalidPDFException') {
        icon      = 'fa-file-circle-xmark';
        iconColor = '#E17055';
        title     = 'PDFファイルが破損しているか、非対応の形式です';
        desc      = 'ダウンロードしてPDFビューアで直接ご確認ください';
        showRetry = false;
      }

      placeholder.innerHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;gap:14px;padding:28px 20px;text-align:center;">
          <i class="fa-solid ${icon}" style="font-size:36px;color:${iconColor};"></i>
          <div>
            <p style="font-size:14px;font-weight:700;color:var(--text);margin-bottom:4px;">${title}</p>
            <p style="font-size:12px;color:var(--muted);">${desc}</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
            ${showRetry ? `<button id="pdfRetryManualBtn" class="btn btn-accent btn-sm">
              <i class="fa-solid fa-rotate-right"></i> 再試行
            </button>` : ''}
            <button id="pdfFallbackDownloadBtn" class="btn btn-ghost btn-sm">
              <i class="fa-solid fa-download"></i> ダウンロードして確認
            </button>
          </div>
          <p id="previewHint" style="font-size:11px;color:var(--muted);"></p>
        </div>`;
      document.getElementById('pdfRetryManualBtn')?.addEventListener('click', () => {
        placeholder.style.display = '';
        placeholder.innerHTML = `
          <i class="fa-regular fa-file-pdf" style="font-size:48px;color:#ccc;margin-bottom:8px;"></i>
          <p id="previewHint">PDF読み込み中…</p>`;
        loadPdfPreview(1);
      });
      document.getElementById('pdfFallbackDownloadBtn').addEventListener('click', () => wnDownload(fileId));
    }
  }
}

function renderInfo() {
  const f = fileData;
  const ext = (f.file_name || '').split('.').pop().toUpperCase();
  const rows = [
    ['ファイル名',    h(f.file_name)],
    ['種類',          h(ext)],
    ['サイズ',        wnFormatSize(f.file_size)],
    ['アップロード',  wnFormatDate(f.created_at)],
    ['アップロード者', h(f.uploader?.name ?? '—')],
    ['バージョン',    `v${f.version}`],
    ['閲覧数',        `<i class="fa-solid fa-eye" style="color:var(--muted);font-size:11px;"></i> ${(f.view_count ?? 0).toLocaleString()}回`],
    ['いいね',        `<i class="fa-solid fa-heart" style="color:#e74c3c;font-size:11px;"></i> ${(f.like_count ?? 0).toLocaleString()}`],
  ];
  document.getElementById('fileInfo').innerHTML = rows.map(([l, v]) => `
    <div class="info-row">
      <span class="info-label">${l}</span>
      <span class="info-value">${v}</span>
    </div>
  `).join('');
}

/* タイトル下の付箋：公開範囲（個人保管モードのときだけ）とタグ */
function fdRenderMeta() {
  const meta = document.getElementById('fdMeta');
  if (!meta || !fileData) return;
  const chips = [];
  if (wnIsPersonalMode()) {
    const shared = (fileData.visibility ?? 'company') === 'company';
    chips.push(`<span class="fd-chip"><i class="fa-solid fa-${shared ? 'users' : 'lock'}"></i> ${shared ? '社内共有' : '自分のみ'}</span>`);
  }
  (fileData.tags ?? []).forEach(t => chips.push(`<span class="fd-chip">#${h(t.name)}</span>`));
  meta.innerHTML = chips.join('');
}

function renderTags() {
  fdRenderMeta();
  const list = document.getElementById('tagList');
  const tags = fileData.tags ?? [];
  if (!tags.length) {
    list.innerHTML = '<span style="font-size:13px;color:var(--muted);">タグなし</span>';
    return;
  }
  list.innerHTML = tags.map(t => `
    <span class="tag tag-removable" data-tag-id="${t.id}">
      ${h(t.name)}
      <i class="fa-solid fa-xmark" style="font-size:10px;opacity:.6;margin-left:3px;"></i>
    </span>
  `).join('');

  list.querySelectorAll('.tag-removable').forEach(tag => {
    tag.addEventListener('click', async () => {
      const tagId = tag.dataset.tagId;
      tag.style.opacity = '0';
      tag.style.transition = 'opacity .2s';
      setTimeout(() => tag.remove(), 200);
      await wnRemoveTag(fileId, tagId);
      fileData.tags = (fileData.tags ?? []).filter(t => String(t.id) !== String(tagId));
      fdRenderMeta();
    });
  });
}

async function renderVersions() {
  const list = document.getElementById('versionList');
  list.innerHTML = '<p style="font-size:12px;color:var(--muted);">読み込み中…</p>';
  const versions = await wnGetVersions(fileId);

  if (!versions.length) {
    list.innerHTML = '<p style="font-size:12px;color:var(--muted);">バージョン履歴なし</p>';
    return;
  }
  const ext = fileData.file_name.split('.').pop().toLowerCase();
  const diffable = ['pdf', 'dxf'].includes(ext);

  // 現在版を先頭に、残りは新しい順に並べ替え
  const sorted = [
    ...versions.filter(v => v.id == fileId),
    ...versions.filter(v => v.id != fileId).sort((a, b) => b.version - a.version || b.id - a.id),
  ];

  const LIMIT = 3;
  const visible = sorted.slice(0, LIMIT);
  const hidden  = sorted.slice(LIMIT);

  function renderItem(v) {
    const isCurrent = v.id == fileId;
    const inner = `
      <div class="version-info">
        <div class="name" title="${h(v.file_name)}">
          <span class="ver-label">v${v.version}</span>
          <span class="ver-filename">${h(v.file_name)}</span>
        </div>
        <div class="meta">${wnFormatDate(v.created_at)} · ${wnFormatSize(v.file_size)}</div>
      </div>
      <div class="version-actions">
        ${!isCurrent && diffable
          ? `<a href="diff.html?a=${v.id}&b=${fileId}" class="btn btn-ghost btn-sm" style="padding:3px 7px;font-size:10px;color:var(--accent);" title="この版と現在を比較"><i class="fa-solid fa-left-right"></i></a>`
          : ''
        }
        ${isCurrent
          ? `<span style="font-size:11px;color:var(--accent);font-weight:700;white-space:nowrap;">現在</span>`
          : `<i class="fa-solid fa-chevron-right" style="color:var(--muted);font-size:11px;"></i>`
        }
      </div>`;
    return isCurrent
      ? `<div class="version-item current">${inner}</div>`
      : `<a class="version-item" href="file-detail.html?id=${v.id}">${inner}</a>`;
  }

  let html = visible.map(renderItem).join('');

  if (hidden.length) {
    const btnStyle = `width:100%;margin-top:6px;padding:6px;font-size:11px;color:var(--accent);background:none;border:1px dashed var(--border);border-radius:6px;cursor:pointer;`;
    html += `
      <div id="versionMoreWrap" style="display:none;">
        ${hidden.map(renderItem).join('')}
        <button onclick="
          document.getElementById('versionMoreWrap').style.display='none';
          document.getElementById('versionMoreBtn').style.display='';
        " style="${btnStyle}">
          閉じる <i class="fa-solid fa-chevron-up"></i>
        </button>
      </div>
      <button id="versionMoreBtn" onclick="
        document.getElementById('versionMoreWrap').style.display='';
        this.style.display='none';
      " style="${btnStyle}">
        残り ${hidden.length} 件を表示 <i class="fa-solid fa-chevron-down"></i>
      </button>`;
  }

  list.innerHTML = html;
}

/* ────────────────────────────────
   関連・類似ファイルのカード（B案: サムネを主役にした2列カード）
   「関連」「類似」タブと「関連ファイルを追加」の検索結果で共通に使う。
   サムネは thumbId の枠へ loadOneRelationThumb が後から差し込む。
   ──────────────────────────────── */
function fdRelCardHtml(f, { thumbId, tag = 'a', overlay = '', meta = '', foot = '', cls = '' }) {
  const ext = (f.file_name || '').split('.').pop();
  const extLabel = ext && ext !== f.file_name && ext.length <= 5 ? ext.toUpperCase() : '';
  const cardCls = cls ? `rel-card ${cls}` : 'rel-card';
  const open = tag === 'a'
    ? `<a class="${cardCls}" href="file-detail.html?id=${encodeURIComponent(f.id)}" data-id="${f.id}">`
    : `<div class="${cardCls}" role="button" tabindex="0" data-id="${f.id}">`;
  return `${open}
      <div class="rel-thumb" id="${thumbId}">
        <i class="${wnFileIconClass(f.mime_type)}"></i>
        ${extLabel ? `<span class="rel-ext">${h(extLabel)}</span>` : ''}
        ${overlay}
      </div>
      <div class="rel-cap">
        <div class="rel-name" title="${h(f.file_name)}">${h(f.file_name)}</div>
        ${meta ? `<div class="rel-meta">${meta}</div>` : ''}
      </div>
      ${foot}
    </${tag}>`;
}

const FD_REL_DONE_BTN = '<span class="rel-btn done" title="関連済み"><i class="fa-solid fa-check"></i></span>';

/* 類似として出た理由（API の match: 'name' = 品番・部品名が一致 / 'look' = 図面の見た目が近い） */
function fdSimilarReason(f) {
  const m = Array.isArray(f.match) ? f.match : [];
  if (m.includes('name') && m.includes('look')) return '名前・見た目が近い';
  if (m.includes('name')) return '名前が近い';
  if (m.includes('look')) return '見た目が近い';
  return '';
}

/* ────────────────────────────────
   類似ファイル
   ──────────────────────────────── */
async function loadSimilarFiles() {
  const card = document.getElementById('similarCard');
  const list = document.getElementById('similarList');
  if (!card || !list) return;

  const files = await wnGetSimilarFiles(fileId);
  const badge = document.getElementById('similarBadge');
  if (!files.length) {
    list.innerHTML = '<p class="fd-empty">似ているファイルは見つかりませんでした</p>';
    return;
  }
  if (badge) { badge.textContent = files.length; badge.classList.add('show'); }

  const linked = new Set(relationsCache.map(r => r.id));
  list.innerHTML = `<div class="rel-grid">${files.map(f => fdRelCardHtml(f, {
    thumbId: `sim-thumb-${f.id}`,
    overlay: `<span class="rel-pct">類似 ${Math.round(f.similarity * 100)}%</span>` + (linked.has(f.id)
      ? FD_REL_DONE_BTN
      : `<button type="button" class="rel-btn" data-id="${f.id}" title="関連に追加" aria-label="関連に追加"><i class="fa-solid fa-link"></i></button>`),
    meta: fdSimilarReason(f) || wnFormatSize(f.file_size),
  })).join('')}</div>`;
  files.forEach(f => loadOneRelationThumb(f, `sim-thumb-${f.id}`).catch(() => {}));

  /* 「関連に追加」：類似ファイルをそのまま関連付ける（リンク遷移はさせない） */
  list.querySelectorAll('button.rel-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      btn.disabled = true;
      const result = await wnAddRelation(fileId, parseInt(btn.dataset.id));
      if (result) {
        btn.outerHTML = FD_REL_DONE_BTN;
        await loadRelations();
        wnShowToast('関連ファイルに追加しました', 'success');
      } else {
        btn.disabled = false;
        wnShowToast('追加に失敗しました（既に追加済みかもしれません）', 'danger');
      }
    });
  });
}

/* ────────────────────────────────
   アクションボタン
   ──────────────────────────────── */
function initActions() {
  document.getElementById('likeBtn').addEventListener('click', async () => {
    const res = await wnToggleLike(fileId);
    if (res) {
      const btn = document.getElementById('likeBtn');
      btn.classList.toggle('liked', res.liked);
      btn.querySelector('i').className = `fa-${res.liked ? 'solid' : 'regular'} fa-heart`;
      document.getElementById('likeCount').textContent = res.count;
    }
  });

  document.getElementById('previewBtn').addEventListener('click', async () => {
    const ext = (fileData.file_name || '').split('.').pop().toLowerCase();
    if (ext === 'dxf') {
      openSheetEye(fileId, fileData.file_name);
      return;
    }
    /* Office系 (Excel/Word/PowerPoint) は生URLを開くとブラウザがダウンロードしてしまうため、
       Microsoft Office Online Viewer を新タブで開く */
    if (wnIsOfficeFile(fileData.file_name)) {
      /* 署名URLの取得を待つとクリック由来の扱いが切れてポップアップが止められるため、
         先に空のタブを開いてから行き先を入れる */
      const h = location.hostname;
      if (h === 'localhost' || h === '127.0.0.1' || h.endsWith('.test')) {
        wnShowToast('別タブ表示は本番環境でご利用ください', 'info');
        return;
      }
      const win = window.open('', '_blank');
      const officeUrl = await wnOfficeViewerUrl(fileId);
      if (officeUrl && win) {
        win.location.href = officeUrl;
      } else {
        win?.close();
        wnShowToast('プレビューを開けませんでした', 'danger');
      }
      return;
    }
    const url = await wnGetViewUrl(fileId);
    if (url) window.open(url, '_blank');
    else wnShowToast('プレビューを開けませんでした', 'danger');
  });

  /* 写真に保存できるとき（initPhotoSave）は、ダウンロードはメニューを開くだけ */
  document.getElementById('downloadBtn').addEventListener('click', e => {
    if (e.currentTarget.hasAttribute('data-fd-menu')) return;
    wnDownload(fileId);
  });

  document.getElementById('emailShareBtn')?.addEventListener('click', () => {
    openEmailModal(fileId, fileData?.file_name ?? '');
  });

  document.getElementById('lineShareBtn')?.addEventListener('click', () => {
    openLineModal(fileId, fileData?.file_name ?? '');
  });

  document.getElementById('aaPostBtn')?.addEventListener('click', () => {
    openAaPostModal(fileId, fileData?.file_name ?? '');
  });

  /* 人に渡す（手渡し）。渡せるのは自分が変更できるファイルだけ（共有リンクの発行と同じ条件） */
  const handoffBtn = document.getElementById('handoffBtn');
  if (handoffBtn && fileData?.can_edit !== false) {
    handoffBtn.style.display = '';
    handoffBtn.addEventListener('click', () => {
      wnOpenHandoffModal([{ id: fileData.id, name: fileData.file_name }], {
        onFallbackEmail: () => openEmailModal(fileId, fileData?.file_name ?? ''),
      });
    });
  }

  /* 名刺の写真・PDFから連絡先を登録する。
     読み取りと連絡先フォームはダッシュボード側に一式あるので、
     ここでは対象ファイルを渡して開くだけにする（画面を二重に持たない） */
  const cardBtn = document.getElementById('contactFromCardBtn');
  if (cardBtn) {
    const ext  = (fileData?.file_name ?? '').split('.').pop().toLowerCase();
    const mime = fileData?.mime_type ?? '';
    const canScan = mime.startsWith('image/') || mime === 'application/pdf'
      || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf'].includes(ext);
    if (canScan) {
      cardBtn.style.display = '';
      cardBtn.addEventListener('click', () => {
        location.href = `dashboard.html?scan_file=${fileId}`;
      });
    }
  }

  /* SOLIDへ発注（同一オリジンの兄弟アプリ。space_tokenはsessionStorage共有でそのまま使える） */
  const solidOrderBtn = document.getElementById('solidOrderBtn');
  if (solidOrderBtn) {
    const hasSolid = !!getSpaceUser()?.apps?.includes('solid');
    if (hasSolid) {
      solidOrderBtn.addEventListener('click', () => {
        location.href = `../../solid/app/project-new.html?wn_file_id=${fileId}`;
      });
    } else {
      solidOrderBtn.disabled = true;
      solidOrderBtn.title = 'SOLID未契約です（3Dモデル制作の発注にはSOLIDとの契約が必要です）';
    }
  }

  document.getElementById('printBtn')?.addEventListener('click', async () => {
    const ext = (fileData.file_name || '').split('.').pop().toLowerCase();
    /* Excel / Word / PowerPoint は画像として開けないので専用の印刷処理へ
       （本番の Excel プレビューは Office Online の別オリジン iframe なので、そこからは印刷できない） */
    if (['xlsx','xls','xlsm','docx','docm','doc','pptx','ppt','pptm'].includes(ext)) {
      await printOfficeFile(ext);
      return;
    }
    const url = await wnGetViewUrl(fileId);
    if (!url) { wnShowToast('ファイルを取得できませんでした', 'danger'); return; }
    const win = window.open('', '_blank');
    if (!win) { wnShowToast('ポップアップを許可してください', 'danger'); return; }
    const isPdf = (fileData.file_name || '').split('.').pop().toLowerCase() === 'pdf';
    if (isPdf) {
      win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>印刷</title>
<style>@page{margin:0}body{margin:0}embed{width:100vw;height:100vh}</style></head>
<body><embed src="${url}" type="application/pdf" width="100%" height="100%">
<script>setTimeout(function(){window.focus();window.print();},1500);<\/script></body></html>`);
    } else {
      win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>印刷</title>
<style>@page{margin:10mm}body{margin:0;background:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh}img{max-width:100%;max-height:100vh;object-fit:contain;display:block}@media print{body{display:block}img{max-height:none;width:100%}}</style></head>
<body><img src="${url}" onload="window.focus();window.print();"></body></html>`);
    }
    win.document.close();
  });

  document.getElementById('annotateBtn')?.addEventListener('click', () => {
    /* スマホ幅は右パネルを置く場所がないので、これまで通り注釈編集画面へ移る */
    if (window.matchMedia('(max-width: 860px)').matches) {
      location.href = `annotate.html?id=${fileId}&from=file-detail.html`;
      return;
    }
    fdOpenAnnotMode();
  });

  /* ── 可視範囲の切り替え ──
     全社共有モードでは概念自体が画面に出ないのでボタンごと隠す。
     他人のファイル（can_edit=false）にも出さない。 */
  const visBtn = document.getElementById('visibilityBtn');
  function refreshVisibilityBtn() {
    if (!visBtn) return;
    const show = wnIsPersonalMode() && fileData?.can_edit !== false;
    visBtn.style.display = show ? '' : 'none';
    if (!show) return;
    const shared = (fileData.visibility ?? 'company') === 'company';
    visBtn.querySelector('#visibilityBtnLabel').textContent = shared ? '個人に戻す' : '社内共有にする';
    visBtn.querySelector('i').className = shared ? 'fa-solid fa-lock' : 'fa-solid fa-users';
    visBtn.title = shared
      ? '自分だけが見られる状態に戻します（発行済みの共有リンクは無効になります）'
      : '社内の全員が見られるようにします';
    const desc = visBtn.querySelector('#visibilityBtnDesc');
    if (desc) desc.textContent = visBtn.title;
    fdRenderMeta();
  }
  refreshVisibilityBtn();

  visBtn?.addEventListener('click', async () => {
    const shared = (fileData.visibility ?? 'company') === 'company';
    const next   = shared ? 'private' : 'company';

    if (shared && !confirm(
      `「${fileData.file_name}」を自分だけが見られる状態に戻します。
` +
      `このファイルに発行済みの外部共有リンクは無効になります。よろしいですか？`
    )) return;

    const res = await wnSetFileVisibility(fileId, next);
    if (!res) { wnShowToast('可視範囲を変更できませんでした', 'danger'); return; }

    fileData.visibility = next;
    refreshVisibilityBtn();
    const revoked = res.revoked_share_links ?? 0;
    wnShowToast(
      next === 'company' ? '社内共有にしました'
        : `個人に戻しました${revoked ? `（共有リンク${revoked}件を失効）` : ''}`,
      'success'
    );
  });

  /* 他人のファイルは変更系の操作を出さない（強制は必ずサーバー側） */
  if (fileData?.can_edit === false) {
    ['deleteBtn', 'renameBtn'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
  }

  document.getElementById('deleteBtn').addEventListener('click', async () => {
    const versionCount = fileData.version ?? 1;
    const msg = versionCount > 1
      ? `「${fileData.file_name}」\n全 ${versionCount} バージョンをまとめて削除します。\nこの操作は元に戻せません。`
      : `「${fileData.file_name}」を削除しますか？\nこの操作は元に戻せません。`;
    if (!confirm(msg)) return;
    const ok = await wnDeleteFile(fileId);
    if (ok) {
      wnShowToast('ファイルを削除しました', 'success');
      setTimeout(() => location.href = 'dashboard.html?back=1', 1200);
    } else {
      wnShowToast('削除に失敗しました', 'danger');
    }
  });
}

/* ────────────────────────────────
   タグ追加
   ──────────────────────────────── */
function initTags() {
  let allTagsForPicker = [];

  function renderTagPicker(tags) {
    const list = document.getElementById('tagPickerList');
    const currentIds = new Set((fileData.tags ?? []).map(t => String(t.id)));
    if (!tags.length) {
      list.innerHTML = '<span style="font-size:12px;color:var(--muted);">タグがありません</span>';
      return;
    }
    list.innerHTML = tags.map(t => {
      const already = currentIds.has(String(t.id));
      return `<span class="tag${already ? '' : ' tag-selectable'}"
                    data-tag-id="${t.id}"
                    style="cursor:${already ? 'default' : 'pointer'};opacity:${already ? '.4' : '1'};margin:2px;">
                ${h(t.name)}
              </span>`;
    }).join('');

    list.querySelectorAll('.tag-selectable').forEach(el => {
      el.addEventListener('click', async () => {
        const tagId = Number(el.dataset.tagId);
        const tag = await wnAddTag(fileId, tagId);
        if (!tag) { wnShowToast('タグの追加に失敗しました', 'danger'); return; }
        document.getElementById('tagPickerPanel').style.display = 'none';
        document.getElementById('tagPickerSearch').value = '';
        if (!fileData.tags) fileData.tags = [];
        fileData.tags.push(tag);
        renderTags();
      });
    });
  }

  document.getElementById('addTagBtn').addEventListener('click', async () => {
    const panel = document.getElementById('tagPickerPanel');
    const isOpen = panel.style.display !== 'none' && panel.style.display !== '';
    if (isOpen) { panel.style.display = 'none'; return; }
    if (!allTagsForPicker.length) allTagsForPicker = await wnGetTags();
    document.getElementById('tagPickerSearch').value = '';
    renderTagPicker(allTagsForPicker);
    panel.style.display = 'block';
    document.getElementById('tagPickerSearch').focus();
  });

  document.getElementById('tagPickerSearch').addEventListener('input', () => {
    const q = document.getElementById('tagPickerSearch').value.toLowerCase();
    const filtered = allTagsForPicker.filter(t => t.name.toLowerCase().includes(q));
    renderTagPicker(filtered);
  });

  document.addEventListener('click', e => {
    const panel = document.getElementById('tagPickerPanel');
    const btn   = document.getElementById('addTagBtn');
    if (panel && !panel.contains(e.target) && !btn.contains(e.target)) {
      panel.style.display = 'none';
    }
  });
}

/* ────────────────────────────────
   コメント
   ──────────────────────────────── */
function initComments() {
  document.getElementById('commentSubmitBtn').addEventListener('click', postComment);
  document.getElementById('commentInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) postComment();
  });
}

async function loadComments() {
  const list = document.getElementById('commentList');
  const comments = await wnGetComments(fileId);
  const badge = document.getElementById('commentBadge');
  if (badge) {
    badge.textContent = comments.length ? comments.length : '';
    badge.classList.toggle('show', comments.length > 0);
  }

  if (!comments.length) {
    list.innerHTML = '<p style="font-size:13px;color:var(--muted);">まだコメントはありません</p>';
    return;
  }
  const isAdmin = currentUser && ['admin', 'super_admin'].includes(currentUser.role);
  list.innerHTML = comments.map(c => {
    const isMine  = currentUser && c.user && c.user.id === currentUser.id;
    const canEdit = isMine;
    const canDel  = isMine || isAdmin;
    const actions = (canEdit || canDel) ? `
      <span class="comment-actions">
        ${canEdit ? `<button class="comment-action-btn" data-comment-action="edit" data-id="${c.id}" title="編集"><i class="fa-solid fa-pen"></i></button>` : ''}
        ${canDel  ? `<button class="comment-action-btn danger" data-comment-action="delete" data-id="${c.id}" title="削除"><i class="fa-solid fa-trash"></i></button>` : ''}
      </span>` : '';
    return `
    <div class="comment-item" data-comment-id="${c.id}">
      <div class="comment-avatar">${h((c.user?.name ?? '?').charAt(0))}</div>
      <div class="comment-body-wrap">
        <div class="comment-meta">
          <span class="comment-user">${h(c.user?.name ?? '不明')}</span>
          <span class="comment-date">${wnFormatDate(c.created_at)}</span>
          ${actions}
        </div>
        <div class="comment-text" data-comment-text>${h(c.body).replace(/\n/g, '<br>')}</div>
      </div>
    </div>`;
  }).join('');

  // 編集／削除ボタン
  list.querySelectorAll('[data-comment-action]').forEach(btn => {
    const id     = Number(btn.dataset.id);
    const action = btn.dataset.commentAction;
    const comment = comments.find(c => c.id === id);
    if (action === 'edit') {
      btn.addEventListener('click', () => startEditComment(id, comment?.body ?? ''));
    } else if (action === 'delete') {
      btn.addEventListener('click', () => deleteCommentFlow(id));
    }
  });

  const panelList = document.getElementById('commentList');
  panelList.scrollTop = panelList.scrollHeight;
}

function startEditComment(commentId, currentBody) {
  const item = document.querySelector(`.comment-item[data-comment-id="${commentId}"]`);
  if (!item) return;
  const textEl = item.querySelector('[data-comment-text]');
  if (!textEl || item.querySelector('.comment-edit-area')) return;

  const area = document.createElement('div');
  area.className = 'comment-edit-area';
  area.innerHTML = `
    <textarea rows="3"></textarea>
    <div class="comment-edit-buttons">
      <button class="btn btn-accent btn-sm" data-edit-save>保存</button>
      <button class="btn btn-ghost btn-sm" data-edit-cancel>キャンセル</button>
    </div>`;
  const ta = area.querySelector('textarea');
  ta.value = currentBody;

  textEl.style.display = 'none';
  textEl.after(area);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);

  const cancel = () => { area.remove(); textEl.style.display = ''; };
  area.querySelector('[data-edit-cancel]').addEventListener('click', cancel);
  area.querySelector('[data-edit-save]').addEventListener('click', async () => {
    const body = ta.value.trim();
    if (!body) { wnShowToast('コメントを入力してください', 'danger'); return; }
    if (body === currentBody) { cancel(); return; }
    const res = await wnUpdateComment(fileId, commentId, body);
    if (res) {
      await loadComments();
    } else {
      wnShowToast('コメントの更新に失敗しました', 'danger');
    }
  });
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) area.querySelector('[data-edit-save]').click();
    if (e.key === 'Escape') cancel();
  });
}

async function deleteCommentFlow(commentId) {
  if (!confirm('このコメントを削除しますか？')) return;
  const ok = await wnDeleteComment(fileId, commentId);
  if (ok) {
    await loadComments();
  } else {
    wnShowToast('コメントの削除に失敗しました', 'danger');
  }
}

async function postComment() {
  const input = document.getElementById('commentInput');
  const body = input.value.trim();
  if (!body) return;
  const res = await wnPostComment(fileId, body);
  if (res) {
    input.value = '';
    await loadComments();
  } else {
    wnShowToast('コメントの投稿に失敗しました', 'danger');
  }
}

/* ────────────────────────────────
   QRコードモーダル
   ──────────────────────────────── */
let qrInstance = null;

function initQrModal() {
  const modal    = document.getElementById('qrModal');
  const closeBtn = document.getElementById('qrModalClose');

  const openQr = async () => {
    modal.classList.remove('hidden');
    document.getElementById('qrFileName').textContent = fileData?.file_name ?? '';

    const qrData = await wnIssueQr(fileId);
    if (!qrData) { wnShowToast('QRの発行に失敗しました', 'danger'); return; }

    const qrUrl = qrData.url;
    document.getElementById('qrUrl').textContent = qrUrl;

    const qrWrap = document.getElementById('qrWrap');
    qrWrap.innerHTML = '';
    qrInstance = new QRCode(qrWrap, {
      text: qrUrl, width: 200, height: 200,
      colorDark: '#1E3A5F', colorLight: '#ffffff',
    });

    document.getElementById('qrDownloadBtn').onclick = () => {
      const img = qrWrap.querySelector('img') ?? qrWrap.querySelector('canvas');
      const a = document.createElement('a');
      a.href = img?.src ?? img?.toDataURL?.() ?? '';
      a.download = `qr_${fileData.file_name}.png`;
      a.click();
    };
    document.getElementById('qrCopyBtn').onclick = () => {
      navigator.clipboard.writeText(qrUrl).then(() => wnShowToast('URLをコピーしました', 'success'));
    };
    document.getElementById('qrPrintBtn').onclick = () => window.print();
  };

  document.getElementById('qrBtn').addEventListener('click', openQr);
  document.getElementById('qrBtn2').addEventListener('click', openQr);

  closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden'); });
}

/* ────────────────────────────────
   ボトムナビ
   ──────────────────────────────── */
function initBottomNav() {
  document.getElementById('bnLike')?.addEventListener('click', () =>
    document.getElementById('likeBtn').click()
  );
  document.getElementById('bnDownload')?.addEventListener('click', () =>
    wnDownload(fileId)
  );
  document.getElementById('bnQr')?.addEventListener('click', () =>
    document.getElementById('qrBtn').click()
  );
}

/* ────────────────────────────────
   既読確認
   ──────────────────────────────── */
function initViewers() {
  const header = document.getElementById('viewersCardHeader');
  const body   = document.getElementById('viewersBody');
  const badge  = document.getElementById('viewersBadge');
  if (!header || !body) return;

  let loaded = false;
  header.addEventListener('click', async () => {
    const isOpen = body.style.display !== 'none';
    body.style.display = isOpen ? 'none' : 'block';
    if (!isOpen && !loaded) {
      loaded = true;
      body.innerHTML = '<p style="font-size:12px;color:var(--muted);">読み込み中…</p>';
      const viewers = await wnGetViewers(fileId);
      badge.textContent = viewers.length ? `${viewers.length}人` : '';
      if (!viewers.length) {
        body.innerHTML = '<p style="font-size:12px;color:var(--muted);">まだ誰も閲覧していません</p>';
        return;
      }
      body.innerHTML = viewers.map(v => `
        <div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);">
          <div style="width:26px;height:26px;border-radius:50%;background:var(--accent);color:#fff;
            font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            ${h((v.user_name ?? '?').charAt(0))}
          </div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:12px;font-weight:700;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${h(v.user_name ?? '不明')}</div>
            <div style="font-size:11px;color:var(--muted);">最終閲覧: ${v.last_viewed ? new Date(v.last_viewed).toLocaleDateString('ja-JP') : '—'}</div>
          </div>
          <div style="font-size:11px;color:var(--muted);flex-shrink:0;">${v.view_count ?? 1}回</div>
        </div>
      `).join('');
    }
  });
}

/* ────────────────────────────────
   外部共有リンク
   ──────────────────────────────── */
function initShareModal() {
  const modal      = document.getElementById('shareModal');
  const closeBtn   = document.getElementById('shareModalClose');
  const cancelBtn  = document.getElementById('shareModalCancel');
  const submitBtn  = document.getElementById('shareModalSubmit');
  const createBtn  = document.getElementById('createShareBtn');
  const shareBody  = document.getElementById('shareBody');
  if (!modal || !createBtn || !shareBody) return;

  const openModal = () => {
    document.getElementById('shareExpires').value  = '7';
    document.getElementById('sharePassword').value = '';
    document.getElementById('shareLimit').value    = '';
    modal.classList.remove('hidden');
  };
  const closeModal = () => modal.classList.add('hidden');

  createBtn.addEventListener('click', openModal);
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });

  submitBtn.addEventListener('click', async () => {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 発行中…';

    const expiresDays  = parseInt(document.getElementById('shareExpires').value) || null;
    const password     = document.getElementById('sharePassword').value.trim() || null;
    const accessLimit  = parseInt(document.getElementById('shareLimit').value) || null;

    const data = await wnCreateShare(fileId, { expiresDays, password, accessLimit });

    submitBtn.disabled = false;
    submitBtn.innerHTML = '<i class="fa-solid fa-link"></i> リンクを発行';

    if (!data) { wnShowToast('共有リンクの発行に失敗しました', 'danger'); return; }
    closeModal();
    wnShowToast('共有リンクを発行しました', 'success');
    await renderShares();
  });

  renderShares();
}

async function renderShares() {
  const shareBody = document.getElementById('shareBody');
  if (!shareBody) return;

  const shares = await wnGetShares(fileId);
  if (!shares.length) {
    shareBody.innerHTML = '<p style="font-size:12px;color:var(--muted);">共有リンクなし</p>';
    return;
  }

  shareBody.innerHTML = shares.map(s => {
    const expired = s.expires_at && new Date(s.expires_at) < new Date();
    const expiryLabel = s.expires_at
      ? (expired ? `<span style="color:var(--red);">期限切れ: ${wnFormatDate(s.expires_at)}</span>`
                 : `有効期限: ${wnFormatDate(s.expires_at)}`)
      : '無期限';
    return `
      <div style="padding:8px 0;border-bottom:1px solid var(--border);" data-share-id="${s.id}">
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
          <input type="text" readonly value="${h(s.url)}"
            style="flex:1;font-size:11px;padding:4px 8px;border:1px solid var(--border);border-radius:4px;
              background:var(--bg);color:var(--text);overflow:hidden;text-overflow:ellipsis;min-width:0;">
          <button class="btn btn-ghost btn-sm share-copy-btn" data-url="${h(s.url)}"
            style="padding:4px 8px;font-size:11px;flex-shrink:0;">
            <i class="fa-solid fa-copy"></i>
          </button>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="font-size:11px;color:var(--muted);line-height:1.6;">
            ${expiryLabel}
            ${s.password_hash ? ' · <i class="fa-solid fa-lock" title="パスワードあり"></i>' : ''}
            ${s.access_limit ? ` · ${s.access_count ?? 0}/${s.access_limit}回` : ` · ${s.access_count ?? 0}回アクセス`}
          </div>
          <button class="btn btn-ghost btn-sm share-delete-btn" data-share-id="${s.id}"
            style="padding:3px 7px;font-size:11px;color:var(--red);">
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');

  shareBody.querySelectorAll('.share-copy-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      navigator.clipboard.writeText(btn.dataset.url)
        .then(() => wnShowToast('URLをコピーしました', 'success'));
    });
  });

  shareBody.querySelectorAll('.share-delete-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('この共有リンクを削除しますか？')) return;
      const shareId = btn.dataset.shareId;
      btn.closest('[data-share-id]').style.opacity = '0.4';
      const ok = await wnDeleteShare(fileId, shareId);
      if (ok) { wnShowToast('共有リンクを削除しました', 'success'); await renderShares(); }
      else { btn.closest('[data-share-id]').style.opacity = '1'; wnShowToast('削除に失敗しました', 'danger'); }
    });
  });
}

/* ────────────────────────────────
   ファイル変換
   ──────────────────────────────── */

/* 変換可能マップ: 拡張子 → [{value, label, quality, pdfPage, sheet}] */
const CONVERT_MAP = {
  /* 画像系 */
  png:  [
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'webp', label: 'WebP', quality: true },
    { value: 'tif',  label: 'TIF' },
  ],
  jpg:  [
    { value: 'png',  label: 'PNG' },
    { value: 'webp', label: 'WebP', quality: true },
    { value: 'tif',  label: 'TIF' },
  ],
  jpeg: [
    { value: 'png',  label: 'PNG' },
    { value: 'webp', label: 'WebP', quality: true },
    { value: 'tif',  label: 'TIF' },
  ],
  gif:  [
    { value: 'png',  label: 'PNG' },
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'tif',  label: 'TIF' },
  ],
  webp: [
    { value: 'png',  label: 'PNG' },
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'tif',  label: 'TIF' },
  ],
  svg: [
    { value: 'png',  label: 'PNG' },
    { value: 'tif',  label: 'TIF' },
  ],
  heic: [
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'png',  label: 'PNG' },
    { value: 'webp', label: 'WebP', quality: true },
    { value: 'tif',  label: 'TIF' },
  ],
  heif: [
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'png',  label: 'PNG' },
    { value: 'tif',  label: 'TIF' },
  ],
  tif:  [
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'png',  label: 'PNG' },
    { value: 'pdf',  label: 'PDF' },
  ],
  tiff: [
    { value: 'jpg',  label: 'JPG',  quality: true },
    { value: 'png',  label: 'PNG' },
    { value: 'pdf',  label: 'PDF' },
  ],
  /* PDF */
  pdf: [
    { value: 'split', label: 'PDF分割',        split: true },
    { value: 'png',   label: 'PNG（各ページ）', pdfPage: true },
    { value: 'jpg',   label: 'JPG（各ページ）', pdfPage: true, quality: true },
    { value: 'tif',   label: 'TIF（全ページを1ファイル）' },
  ],
  /* Excel */
  xlsx: [{ value: 'csv', label: 'CSV', sheet: true }],
  xls:  [{ value: 'csv', label: 'CSV', sheet: true }],
  xlsm: [{ value: 'csv', label: 'CSV', sheet: true }],
  csv:  [{ value: 'xlsx', label: 'Excel (.xlsx)' }],
};

function initConvert() {
  const card      = document.getElementById('convertCard');
  const select    = document.getElementById('convertTarget');
  const qualSel   = document.getElementById('convertQuality');
  const pageWrap  = document.getElementById('convertPageWrap');
  const sheetWrap = document.getElementById('convertSheetWrap');
  const sheetSel  = document.getElementById('convertSheet');
  const btn       = document.getElementById('convertBtn');
  if (!card || !select || !btn) return;

  const ext = fileData.file_name.split('.').pop().toLowerCase();
  const targets = CONVERT_MAP[ext];
  if (!targets || !targets.length) return;

  /* カード表示 */
  card.style.display = '';

  /* 選択肢を埋める */
  select.innerHTML = targets.map(t => `<option value="${t.value}">${t.label}</option>`).join('');

  const splitWrap  = document.getElementById('splitWrap');
  const splitCount = document.getElementById('splitPageCount');

  const updateUi = () => {
    const t = targets[select.selectedIndex] ?? targets[0];
    qualSel.style.display   = t.quality ? '' : 'none';
    pageWrap.style.display  = t.pdfPage ? '' : 'none';
    sheetWrap.style.display = t.sheet   ? '' : 'none';
    splitWrap.style.display = t.split   ? '' : 'none';
    btn.innerHTML = t.split
      ? '<i class="fa-solid fa-scissors"></i> 分割してダウンロード'
      : '<i class="fa-solid fa-rotate"></i> 変換してダウンロード';

    if (t.sheet && !sheetSel.dataset.loaded) loadExcelSheets();
    if (t.split) initSplitUi();
  };
  select.addEventListener('change', updateUi);
  updateUi();

  /* ページ指定ラジオ（PNG/JPG変換用） */
  document.querySelectorAll('input[name="pageRange"]').forEach(r => {
    r.addEventListener('change', () => {
      document.getElementById('convertPageNum').style.display =
        r.value === 'single' ? '' : 'none';
    });
  });

  /* 変換ボタン */
  btn.addEventListener('click', async () => {
    const t = targets[select.selectedIndex] ?? targets[0];
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 処理中…';
    setConvertProgress(0, '');

    try {
      if (t.split)               await splitPdf();
      else if (t.value === 'tif' || ['tif', 'tiff'].includes(ext)) await convertWithShared(t.value, parseFloat(qualSel.value));
      else if (t.pdfPage)        await convertPdfToImage(t.value, parseFloat(qualSel.value));
      else if (t.sheet)          await convertExcelToCsv();
      else if (t.value === 'xlsx') await convertCsvToExcel();
      else                       await convertImage(ext, t.value, parseFloat(qualSel.value));
    } catch(e) {
      console.error(e);
      wnShowToast('処理に失敗しました: ' + e.message, 'danger');
    }

    btn.disabled = false;
    const t2 = targets[select.selectedIndex] ?? targets[0];
    btn.innerHTML = t2.split
      ? '<i class="fa-solid fa-scissors"></i> 分割してダウンロード'
      : '<i class="fa-solid fa-rotate"></i> 変換してダウンロード';
    hideConvertProgress();
  });
}

/* ── プログレス ── */
function setConvertProgress(pct, msg) {
  const wrap = document.getElementById('convertProgress');
  const bar  = document.getElementById('convertProgressBar');
  const txt  = document.getElementById('convertProgressMsg');
  if (!wrap) return;
  wrap.style.display = '';
  bar.style.width = pct + '%';
  txt.textContent = msg;
}
function hideConvertProgress() {
  const wrap = document.getElementById('convertProgress');
  if (wrap) wrap.style.display = 'none';
}

/* ── ファイルのArrayBuffer取得（wn-api.js の wnFetchFileBuffer を使用） ── */
async function fetchFileBuffer() {
  const buf = await wnFetchFileBuffer(fileId);
  if (!buf) throw new Error('ファイルの取得失敗');
  return buf;
}

/* ── TIF への変換・TIF からの変換（一覧の一括変換と共通の wn-convert.js を使う） ── */
async function convertWithShared(target, quality) {
  setConvertProgress(5, 'ファイルを読み込み中…');
  const outs = await wnConvertFile(fileData.file_name, await fetchFileBuffer(), target, {
    quality,
    onPage: (n, total) => setConvertProgress(Math.round(10 + n / total * 80), `ページ ${n}/${total} を変換中…`),
  });
  if (outs.length === 1) {
    downloadBlob(outs[0].blob, outs[0].name);
  } else {
    const zip = new JSZip();
    outs.forEach(o => zip.file(o.name, o.blob));
    downloadBlob(await zip.generateAsync({ type: 'blob' }), `${fileData.file_name.replace(/\.[^.]+$/, '')}_images.zip`);
  }
  setConvertProgress(100, '完了');
  wnShowToast('変換が完了しました', 'success');
}

/* ── 画像変換（PNG/JPG/WebP/HEIC/GIF/SVG/WebP → 各形式） ── */
async function convertImage(srcExt, targetExt, quality = 0.80) {
  setConvertProgress(10, 'ファイルを読み込み中…');
  const buffer = await fetchFileBuffer();

  let blob;
  if (['heic', 'heif'].includes(srcExt)) {
    setConvertProgress(30, 'HEICを変換中…');
    if (typeof heic2any === 'undefined') throw new Error('heic2anyが読み込まれていません');
    blob = await heic2any({
      blob: new Blob([buffer], { type: 'image/heic' }),
      toType: targetExt === 'jpg' ? 'image/jpeg' : `image/${targetExt}`,
      quality,
    });
    if (Array.isArray(blob)) blob = blob[0];
  } else {
    setConvertProgress(30, '画像を読み込み中…');
    const srcBlob = new Blob([buffer]);
    const imgUrl  = URL.createObjectURL(srcBlob);
    blob = await imageToBlob(imgUrl, targetExt, quality);
    URL.revokeObjectURL(imgUrl);
  }

  setConvertProgress(90, 'ダウンロード準備中…');
  const baseName = fileData.file_name.replace(/\.[^.]+$/, '');
  downloadBlob(blob, `${baseName}.${targetExt}`);
  setConvertProgress(100, '完了');
  wnShowToast('変換が完了しました', 'success');
}

function imageToBlob(srcUrl, targetExt, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width  = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (targetExt !== 'png') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0);
      const mime = targetExt === 'jpg' ? 'image/jpeg'
                 : targetExt === 'webp' ? 'image/webp'
                 : 'image/png';
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('Canvas変換失敗')), mime, quality);
    };
    img.onerror = () => reject(new Error('画像の読み込み失敗'));
    img.src = srcUrl;
  });
}

/* ── PDF → 画像変換 ── */
async function convertPdfToImage(targetExt, quality = 0.80) {
  if (typeof pdfjsLib === 'undefined') throw new Error('PDF.jsが読み込まれていません');
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  setConvertProgress(5, 'PDFを読み込み中…');
  const buffer = await fetchFileBuffer();
  const pdf    = await pdfjsLib.getDocument({ data: buffer }).promise;
  const total  = pdf.numPages;
  const baseName = fileData.file_name.replace(/\.[^.]+$/, '');

  const pageRange = document.querySelector('input[name="pageRange"]:checked')?.value ?? 'all';

  if (pageRange === 'single') {
    /* 1ページのみ */
    const pageNum = parseInt(document.getElementById('convertPageNum').value) || 1;
    setConvertProgress(20, `ページ ${pageNum} を変換中…`);
    const blob = await pdfPageToBlob(pdf, Math.min(pageNum, total), targetExt, quality);
    downloadBlob(blob, `${baseName}_p${pageNum}.${targetExt}`);
    setConvertProgress(100, '完了');
    wnShowToast('変換が完了しました', 'success');
  } else {
    /* 全ページ ZIP */
    if (typeof JSZip === 'undefined') throw new Error('JSZipが読み込まれていません');
    const zip = new JSZip();
    for (let i = 1; i <= total; i++) {
      setConvertProgress(Math.round(i / total * 85) + 5, `ページ ${i}/${total} を変換中…`);
      const blob = await pdfPageToBlob(pdf, i, targetExt, quality);
      zip.file(`${baseName}_p${String(i).padStart(3,'0')}.${targetExt}`, blob);
    }
    setConvertProgress(95, 'ZIPを作成中…');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    downloadBlob(zipBlob, `${baseName}_images.zip`);
    setConvertProgress(100, '完了');
    wnShowToast(`${total}ページをZIPに変換しました`, 'success');
  }
}

async function pdfPageToBlob(pdf, pageNum, targetExt, quality) {
  const page  = await pdf.getPage(pageNum);
  const scale = 2.0;
  const vp    = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width  = vp.width;
  canvas.height = vp.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return new Promise((resolve, reject) => {
    const mime = targetExt === 'jpg' ? 'image/jpeg' : `image/${targetExt}`;
    canvas.toBlob(b => b ? resolve(b) : reject(new Error('変換失敗')), mime, quality);
  });
}

/* ── Excel → CSV ── */
async function loadExcelSheets() {
  const sheetSel = document.getElementById('convertSheet');
  if (!sheetSel || sheetSel.dataset.loaded) return;
  sheetSel.innerHTML = '<option>読み込み中…</option>';
  try {
    const buffer = await fetchFileBuffer();
    const wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
    sheetSel.innerHTML = wb.SheetNames.map(n => `<option value="${h(n)}">${h(n)}</option>`).join('');
    sheetSel.dataset.loaded = '1';
    sheetSel.dataset.workbook = JSON.stringify(wb.SheetNames);
    window._wnWorkbook = wb;
  } catch(e) {
    sheetSel.innerHTML = '<option>読み込みエラー</option>';
  }
}

async function convertExcelToCsv() {
  if (typeof XLSX === 'undefined') throw new Error('SheetJSが読み込まれていません');
  setConvertProgress(10, 'Excelを読み込み中…');

  let wb = window._wnWorkbook;
  if (!wb) {
    const buffer = await fetchFileBuffer();
    wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
    window._wnWorkbook = wb;
  }

  const sheetSel = document.getElementById('convertSheet');
  const sheetName = sheetSel.value || wb.SheetNames[0];
  setConvertProgress(60, `シート "${sheetName}" を変換中…`);

  const ws  = wb.Sheets[sheetName];
  const csv = XLSX.utils.sheet_to_csv(ws, { FS: ',', RS: '\n' });
  const bom = '﻿'; /* Excel用BOM付きUTF-8 */
  const blob = new Blob([bom + csv], { type: 'text/csv;charset=utf-8;' });
  const baseName = fileData.file_name.replace(/\.[^.]+$/, '');
  downloadBlob(blob, `${baseName}_${sheetName}.csv`);
  setConvertProgress(100, '完了');
  wnShowToast('CSVに変換しました', 'success');
}

/* ── CSV → Excel ── */
async function convertCsvToExcel() {
  if (typeof XLSX === 'undefined') throw new Error('SheetJSが読み込まれていません');
  setConvertProgress(10, 'CSVを読み込み中…');
  const buffer = await fetchFileBuffer();
  const text   = new TextDecoder('utf-8').decode(buffer).replace(/^﻿/, '');
  setConvertProgress(50, 'Excelを生成中…');
  const ws = XLSX.utils.aoa_to_sheet(text.split('\n').map(r => r.split(',')));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const out  = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const baseName = fileData.file_name.replace(/\.[^.]+$/, '');
  downloadBlob(blob, `${baseName}.xlsx`);
  setConvertProgress(100, '完了');
  wnShowToast('Excelに変換しました', 'success');
}

/* ── PDF分割UI初期化 ── */
let pdfSplitDoc = null;   /* pdf-lib でロード済みドキュメント */
let pdfSplitTotal = 0;

async function initSplitUi() {
  const countEl = document.getElementById('splitPageCount');
  if (pdfSplitTotal) {
    countEl.textContent = `全 ${pdfSplitTotal} ページ`;
    return;
  }
  countEl.textContent = 'ページ数を取得中…';
  try {
    if (typeof PDFLib === 'undefined') throw new Error('pdf-lib未読み込み');
    const buffer = await fetchFileBuffer();
    pdfSplitDoc  = await PDFLib.PDFDocument.load(buffer);
    pdfSplitTotal = pdfSplitDoc.getPageCount();
    countEl.textContent = `全 ${pdfSplitTotal} ページ`;
  } catch(e) {
    countEl.textContent = 'ページ数の取得失敗: ' + e.message;
  }

  /* 分割モード切替 */
  document.querySelectorAll('input[name="splitMode"]').forEach(r => {
    r.addEventListener('change', () => {
      document.getElementById('splitRangeWrap').style.display =
        r.value === 'range' ? '' : 'none';
    });
  });

  /* 範囲プレビュー */
  document.getElementById('splitRangeInput')?.addEventListener('input', e => {
    const ranges = parseSplitRanges(e.target.value, pdfSplitTotal);
    const preview = document.getElementById('splitRangePreview');
    if (!ranges) {
      preview.textContent = '入力が正しくありません';
      preview.style.color = 'var(--red)';
    } else {
      preview.textContent = `→ ${ranges.length} 個のPDFを生成`;
      preview.style.color = 'var(--accent)';
    }
  });
}

/* ── PDF分割実行 ── */
async function splitPdf() {
  if (typeof PDFLib === 'undefined') throw new Error('pdf-libが読み込まれていません');
  if (typeof JSZip === 'undefined')  throw new Error('JSZipが読み込まれていません');

  setConvertProgress(5, 'PDFを読み込み中…');
  if (!pdfSplitDoc) {
    const buffer = await fetchFileBuffer();
    pdfSplitDoc   = await PDFLib.PDFDocument.load(buffer);
    pdfSplitTotal = pdfSplitDoc.getPageCount();
  }

  const mode = document.querySelector('input[name="splitMode"]:checked')?.value ?? 'each';
  const baseName = fileData.file_name.replace(/\.pdf$/i, '');

  let ranges;
  if (mode === 'each') {
    /* 1ページずつ */
    ranges = Array.from({ length: pdfSplitTotal }, (_, i) => ({ pages: [i], label: `p${i + 1}` }));
  } else {
    /* 範囲指定 */
    const input  = document.getElementById('splitRangeInput').value.trim();
    const parsed = parseSplitRanges(input, pdfSplitTotal);
    if (!parsed || !parsed.length) throw new Error('ページ範囲の指定が正しくありません');
    ranges = parsed;
  }

  setConvertProgress(10, `${ranges.length} 個のPDFを生成中…`);
  const zip = new JSZip();

  for (let i = 0; i < ranges.length; i++) {
    const { pages, label } = ranges[i];
    setConvertProgress(
      Math.round(10 + (i / ranges.length) * 80),
      `${i + 1} / ${ranges.length} 個目を処理中…`
    );

    const newDoc = await PDFLib.PDFDocument.create();
    const copied = await newDoc.copyPages(pdfSplitDoc, pages);
    copied.forEach(p => newDoc.addPage(p));
    const bytes = await newDoc.save();
    zip.file(`${baseName}_${label}.pdf`, bytes);
  }

  setConvertProgress(95, 'ZIPを作成中…');
  const zipBlob = await zip.generateAsync({ type: 'blob' });

  if (ranges.length === 1) {
    /* 1ファイルのみならZIPなしで直接DL */
    const { pages, label } = ranges[0];
    const newDoc = await PDFLib.PDFDocument.create();
    const copied = await newDoc.copyPages(pdfSplitDoc, pages);
    copied.forEach(p => newDoc.addPage(p));
    const bytes = await newDoc.save();
    downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${baseName}_${label}.pdf`);
  } else {
    downloadBlob(zipBlob, `${baseName}_split.zip`);
  }

  setConvertProgress(100, '完了');
  wnShowToast(`${ranges.length} 個のPDFに分割しました`, 'success');
}

/* ── ページ範囲パーサー ── */
/* 入力例: "1-3, 5, 7-9" → [{pages:[0,1,2], label:'1-3'}, {pages:[4], label:'5'}, ...] */
function parseSplitRanges(input, totalPages) {
  if (!input.trim()) return null;
  const parts = input.split(',').map(s => s.trim()).filter(Boolean);
  const result = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const n = parseInt(part);
      if (n < 1 || (totalPages > 0 && n > totalPages)) return null;
      result.push({ pages: [n - 1], label: String(n) });
    } else if (/^\d+-\d+$/.test(part)) {
      const [a, b] = part.split('-').map(Number);
      if (a < 1 || a > b || (totalPages > 0 && b > totalPages)) return null;
      const pages = [];
      for (let i = a; i <= b; i++) pages.push(i - 1);
      result.push({ pages, label: `${a}-${b}` });
    } else {
      return null;
    }
  }
  return result.length ? result : null;
}

/* ── ダウンロードヘルパー ── */
function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ── HTMLエスケープ ── */
function h(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/* インライン onclick 内でシングルクォート文字列として安全に埋め込む用。
   h() は ' を素通しするためJS文字列を抜けられる（XSS）。詳細は wn-dashboard.js の同名関数参照。 */
function jsq(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, '\\n')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ─────────────────────────────────
   手元のアプリで編集して戻す（Excel・Word・PowerPoint）
   ブラウザでは書き換えられないので、ダウンロード → 手元で編集 → 戻すと新しいバージョンになる。
   API は「同じフォルダーの同じ名前」を新しいバージョンとして扱うので、
   戻したファイルの名前を元にそろえ、元の folder_id を付けて送るだけでよい（所有者・公開範囲も引き継がれる）。
   ───────────────────────────────── */
function initOfficeEditBack() {
  if (!wnIsOfficeFile(fileData?.file_name)) return;
  const ext = fileData.file_name.split('.').pop().toLowerCase();
  const app = ext.startsWith('xl') ? 'Excel' : ext.startsWith('doc') ? 'Word' : 'PowerPoint';
  const modal = document.getElementById('fdOfficeEditModal');
  const drop  = document.getElementById('officeEditDrop');
  const input = document.getElementById('officeEditInput');

  /* 個人保管モードの API は自分の持ち物の中でしか同名を探さないので、
     持ち主以外が戻すと新しいバージョンにならず別ファイルになってしまう */
  const canReturn = !(wnIsPersonalMode() && fileData.can_edit === false);

  document.getElementById('officeEditLabel').textContent = `${app} で編集`;
  document.getElementById('officeEditApp').textContent = app;
  document.getElementById('officeEditExt').textContent = '.' + ext;
  document.getElementById('officeEditNextVer').textContent = `新しいバージョン（v${(fileData.version ?? 1) + 1}）`;
  document.getElementById('officeEditOwnerNote').style.display = canReturn ? 'none' : '';
  drop.style.display = canReturn ? '' : 'none';
  input.accept = '.' + ext;

  const editBtn   = document.getElementById('officeEditBtn');
  const returnBtn = document.getElementById('officeReturnBtn');
  editBtn.style.display = '';
  returnBtn.style.display = canReturn ? '' : 'none';
  const open = () => modal.classList.remove('hidden');
  editBtn.addEventListener('click', () => { wnDownload(fileId); open(); });
  returnBtn.addEventListener('click', open);
  document.getElementById('officeEditDownload').addEventListener('click', () => wnDownload(fileId));

  input.addEventListener('change', () => {
    const f = input.files?.[0];
    input.value = '';
    if (f) uploadEditedVersion(f);
  });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) uploadEditedVersion(f);
  });
}

async function uploadEditedVersion(file) {
  const ext = fileData.file_name.split('.').pop().toLowerCase();
  if (file.name.split('.').pop().toLowerCase() !== ext) {
    wnShowToast(`元と同じ形式（.${ext}）で保存したファイルを選んでください`, 'danger');
    return;
  }

  /* 編集しているあいだに誰かが新しい版を上げていたら、黙って積まずに確認する */
  const versions = await wnGetVersions(fileId).catch(() => []);
  const latest = versions.reduce((m, v) => Math.max(m, v.version || 0), fileData.version ?? 1);
  if (latest > (fileData.version ?? 1) && !confirm(
    `このファイルは編集中に v${latest} が上がっています。\n` +
    `v${latest} の内容は含まれていませんが、v${latest + 1} として保存しますか？`
  )) return;

  const drop = document.getElementById('officeEditDrop');
  const prog = document.getElementById('officeEditProgress');
  drop.classList.add('is-busy');
  prog.style.display = '';
  prog.textContent = '保存しています… 0%';
  try {
    const renamed = new File([file], fileData.file_name, { type: file.type || fileData.mime_type || '' });
    const res = await wnUploadFile(renamed, {
      folderId: fileData.folder_id ?? null,
      onProgress: p => { prog.textContent = `保存しています… ${p}%`; },
    });
    if (!res?.data?.id) throw new Error('保存に失敗しました');
    wnShowToast(`v${res.data.version ?? latest + 1} として保存しました`, 'success');
    setTimeout(() => { location.href = `file-detail.html?id=${res.data.id}`; }, 600);
  } catch (e) {
    console.error('office edit back error:', e);
    wnShowToast('保存エラー: ' + e.message, 'danger');
    drop.classList.remove('is-busy');
    prog.style.display = 'none';
  }
}

/* ─────────────────────────────────
   写真に保存（iPhone・iPad）
   ブラウザから写真アプリへ直接は書けないので、共有シート（Web Share API）にファイルを渡し、
   利用者に「画像を保存」「ビデオを保存」を押してもらう。
   iOS は「押した直後」でないと共有シートを開かせないため、ダウンロードのメニューを開いた時点で
   ファイルを読み込んでおき、「写真に保存」を押したら待たずに共有シートを開く。
   大きな動画はブラウザのメモリに乗り切らないので上限を設ける（超えたら従来のダウンロードのみ）
   ───────────────────────────────── */
const PHOTO_SAVE_MAX_BYTES = 100 * 1024 * 1024;
const PHOTO_SAVE_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime',
};

function wnIsIosDevice() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);   /* iPadOS は Mac を名乗る */
}

function initPhotoSave() {
  const ext  = (fileData?.file_name || '').split('.').pop().toLowerCase();
  const type = PHOTO_SAVE_TYPES[ext];
  if (!type || !wnIsIosDevice() || typeof navigator.canShare !== 'function') return;
  if ((fileData.file_size ?? 0) > PHOTO_SAVE_MAX_BYTES) return;
  if (!navigator.canShare({ files: [new File([''], 'x.' + ext, { type })] })) return;

  const isVideo = type.startsWith('video/');
  const dlBtn = document.getElementById('downloadBtn');
  const btn   = document.getElementById('savePhotoBtn');
  const desc  = document.getElementById('savePhotoDesc');
  const readyText = `次の画面で「${isVideo ? 'ビデオを保存' : '画像を保存'}」を押してください`;
  dlBtn.setAttribute('data-fd-menu', '');   /* initDetailMenus がメニューの開閉を受け持つ */
  dlBtn.dataset.tip = '写真アプリ・ファイルに保存';

  let file = null;
  let loading = false;
  const prepare = async () => {
    if (file || loading) return;
    loading = true;
    btn.disabled = true;
    desc.textContent = '準備しています…';
    const buf = await wnFetchFileBuffer(fileId, {
      timeoutMs: 300000,
      onProgress: p => { desc.textContent = `準備しています… ${p}%`; },
    });
    loading = false;
    if (!buf) { desc.textContent = '準備できませんでした。もう一度メニューを開くか「ファイルに保存」をお使いください'; return; }
    file = new File([buf], fileData.file_name, { type });
    btn.disabled = false;
    desc.textContent = readyText;
  };
  dlBtn.addEventListener('click', prepare);

  btn.addEventListener('click', async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if (e?.name === 'AbortError') return;   /* 共有シートを閉じただけ */
      console.error('photo save share error:', e);
      wnShowToast('写真アプリに保存できませんでした。「ファイルに保存」をお使いください', 'danger');
    }
  });
  document.getElementById('saveFileBtn').addEventListener('click', () => wnDownload(fileId));
}

/* ─────────────────────────────────
   注釈モード
   「注釈を書き込む」で、図面と右パネルの場所に注釈編集画面（annotate.html?embed=1）を重ねる。
   注釈編集画面は図面をここと同じ位置・大きさで描くので、見た目に変わるのは右パネル（注釈メニュー）だけ。
   操作（元に戻す・ページ送り・保存・やめる）は注釈メニューの中にあり、描画・保存は annotate.html 側のまま。
   annotate.html からは window.wnAnnotHost で 準備完了・保存・終了 を知らせてもらう
   ───────────────────────────────── */
let fdAnnotLeaving = false;   /* 保存後の移動では「保存していない書き込み」の確認を出さない */
let fdAnnotTimer = null;

function fdAnnotApi() {
  try { return document.getElementById('fdAnnotFrame').contentWindow.wnEmbedApi || null; } catch { return null; }
}

function fdOpenAnnotMode() {
  if (document.body.classList.contains('fd-annot')) return;
  /* 準備中の表示を右カラムのカードと同じ位置に置く */
  const body  = document.querySelector('.detail-body').getBoundingClientRect();
  const right = document.querySelector('.detail-right');
  const r = right.getBoundingClientRect(), cs = getComputedStyle(right);
  const wait = document.getElementById('fdAnnotWait');
  wait.style.left  = (r.left - body.left + parseFloat(cs.paddingLeft)) + 'px';
  wait.style.right = (body.right - r.right + parseFloat(cs.paddingRight)) + 'px';

  const frame = document.getElementById('fdAnnotFrame');
  frame.src = `annotate.html?id=${encodeURIComponent(fileId)}&from=file-detail.html&embed=1`;
  frame.hidden = false;
  document.body.classList.add('fd-annot');
  /* 図面の読み込みに失敗して知らせが来ないときの保険 */
  clearTimeout(fdAnnotTimer);
  fdAnnotTimer = setTimeout(() => {
    if (document.body.classList.contains('fd-annot-ready')) return;
    fdCloseAnnotMode();
    wnShowToast('注釈メニューを開けませんでした。もう一度お試しください', 'danger');
  }, 30000);
}

function fdCloseAnnotMode() {
  clearTimeout(fdAnnotTimer);
  const frame = document.getElementById('fdAnnotFrame');
  frame.hidden = true;
  frame.src = 'about:blank';
  document.body.classList.remove('fd-annot', 'fd-annot-ready');
}

window.wnAnnotHost = {
  ready() {
    clearTimeout(fdAnnotTimer);
    document.body.classList.add('fd-annot-ready');
    document.getElementById('fdAnnotFrame').focus();
  },
  /* 保存できたら、注釈が焼き込まれたファイル（新バージョンなら新しいID）で開き直す */
  saved(newId) {
    fdAnnotLeaving = true;
    location.replace(`file-detail.html?id=${encodeURIComponent(newId)}&annotated=1`);
  },
  close() {
    const failed = !document.body.classList.contains('fd-annot-ready');
    fdCloseAnnotMode();
    if (failed) wnShowToast('注釈メニューを開けませんでした', 'danger');
  },
};

function initAnnotMode() {
  /* 「一覧」やタブを閉じるときも、書きかけがあれば止める */
  window.addEventListener('beforeunload', e => {
    if (fdAnnotLeaving || !document.body.classList.contains('fd-annot')) return;
    if (fdAnnotApi()?.hasUnsavedWork()) { e.preventDefault(); e.returnValue = ''; }
  });

  /* 保存して開き直したとき */
  const params = new URLSearchParams(location.search);
  if (params.get('annotated')) {
    wnShowToast('注釈を保存しました', 'success');
    params.delete('annotated');
    history.replaceState(null, '', `${location.pathname}?${params}`);
  }
}

/* ─────────────────────────────────
   ヘッダーのメニュー（社外に送る／社内で使う／加工・出力／3D化を発注／その他）と、
   そこから開く画面（ファイル情報・タグ・バージョン・承認・変換・SOLID案内）
   メニューの項目は既存のボタンそのもの（id 同じ）なので、押したときの処理は initActions 等のまま。
   ここでは開閉と、項目の出し分けだけを行う。
   ───────────────────────────────── */
function initDetailMenus() {
  const closeAll = except => {
    document.querySelectorAll('.fd-dd.open').forEach(d => { if (d !== except) d.classList.remove('open'); });
    document.body.classList.toggle('fd-menu-open', !!document.querySelector('.fd-dd.open'));
  };
  document.querySelectorAll('[data-fd-menu]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const dd = btn.closest('.fd-dd');
      dd.classList.toggle('open');
      closeAll(dd);
    });
  });
  /* 外側を押す・項目を押す・Esc で閉じる（項目自体の処理は各ボタンの既存ハンドラが行う） */
  document.addEventListener('click', e => { if (!e.target.closest('.fd-menu')) closeAll(); });
  document.querySelectorAll('.fd-menu .fd-mi').forEach(mi => mi.addEventListener('click', () => closeAll()));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });

  const openModal = id => document.getElementById(id)?.classList.remove('hidden');
  document.querySelectorAll('[data-fd-open]').forEach(b =>
    b.addEventListener('click', () => openModal(b.dataset.fdOpen)));
  document.querySelectorAll('.fd-modal').forEach(m =>
    m.addEventListener('click', e => {
      if (e.target === m || e.target.closest('[data-fd-close]')) m.classList.add('hidden');
    }));
  /* タイトル下のタグを押したらタグ編集を開く */
  document.getElementById('fdMeta')?.addEventListener('click', () => openModal('fdTagModal'));

  /* SOLID：本人のアカウントで有効な人だけヘッダーに出す。未契約の人には「その他」に案内を置く
     （押せないボタンを置くとスマホでは理由が分からないため） */
  const hasSolid = !!getSpaceUser()?.apps?.includes('solid');
  document.getElementById('fdSolidDd').style.display = hasSolid ? '' : 'none';
  document.getElementById('fdSolidInfoBtn').style.display = hasSolid ? 'none' : '';

  /* 形式変換：変換できる形式のときだけ（initConvert がカードを出したかで判定） */
  const conv = document.getElementById('convertCard');
  const canConv = !!conv && conv.style.display !== 'none';
  document.getElementById('fdConvertOpen').style.display = canConv ? '' : 'none';

  /* PDF分割：変換画面の中に埋もれて見つからないので、PDFのときは独立した項目として出す。
     どちらから開いたかで変換画面の初期選択を切り替える */
  const sel = document.getElementById('convertTarget');
  const hasSplit = canConv && !!sel?.querySelector('option[value="split"]');
  document.getElementById('fdSplitOpen').style.display = hasSplit ? '' : 'none';
  const pick = wantSplit => {
    if (!hasSplit) return;
    document.getElementById('fdConvertTitle').innerHTML = wantSplit
      ? '<i class="fa-solid fa-scissors" style="color:var(--accent);"></i> ページを分割'
      : '<i class="fa-solid fa-rotate" style="color:var(--accent);"></i> 形式を変換';
    const opt = [...sel.options].find(o => (o.value === 'split') === wantSplit);
    if (!opt || sel.value === opt.value) return;
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change'));
  };
  document.getElementById('fdSplitOpen').addEventListener('click', () => pick(true));
  document.getElementById('fdConvertOpen').addEventListener('click', () => pick(false));
}

/* ─────────────────────────────────
   右パネル タブ切替
   ───────────────────────────────── */
function initRightPanelTabs() {
  document.querySelectorAll('.right-panel-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.right-panel-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.right-panel-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`pane${capitalize(btn.dataset.tab)}`).classList.add('active');
    });
  });
}
function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

/* ─────────────────────────────────
   関連ファイル
   ───────────────────────────────── */
let relationsCache = [];

function initRelations() {
  loadRelations();

  document.getElementById('addRelationBtn').addEventListener('click', () => {
    openRelationModal();
  });
  /* 一覧の「ファイルを関連付ける」から来たとき（?relate=1）は、そのまま選ぶ画面を開く */
  const relateParams = new URLSearchParams(location.search);
  if (relateParams.has('relate')) {
    relateParams.delete('relate');   /* 再読み込みでまた開かないように消しておく */
    history.replaceState(history.state, '', `${location.pathname}?${relateParams}`);
    openRelationModal();
  }
  document.getElementById('relationModalClose').addEventListener('click', () => {
    document.getElementById('relationModal').classList.add('hidden');
  });
  document.getElementById('relationModal').addEventListener('click', e => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });

  /* 検索入力 */
  let searchTimer;
  document.getElementById('relationSearchInput').addEventListener('input', e => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (!q) {
      document.getElementById('relationSearchResults').innerHTML =
        '<p style="font-size:13px;color:var(--muted);text-align:center;padding:20px 0;">ファイル名を入力してください</p>';
      return;
    }
    searchTimer = setTimeout(() => searchRelationCandidates(q), 300);
  });
}

async function loadRelations() {
  relationsCache = await wnGetRelations(fileId);
  renderRelations();
  /* 初回ロード時にAI提案も取得 */
  loadRelationSuggestions();
}

function renderRelations() {
  const list = document.getElementById('relationList');
  const badge = document.getElementById('relationBadge');

  /* バッジ更新 */
  if (relationsCache.length > 0) {
    badge.textContent = relationsCache.length;
    badge.classList.add('show');
  } else {
    badge.classList.remove('show');
  }

  if (relationsCache.length === 0) {
    list.innerHTML = '<p style="font-size:13px;color:var(--muted);text-align:center;padding:24px 0;">関連ファイルはありません</p>';
    return;
  }

  list.innerHTML = `<div class="rel-grid">${relationsCache.map(r => fdRelCardHtml(r, {
    thumbId: `rel-thumb-${r.id}`,
    overlay: `<button type="button" class="rel-btn del" data-relation-id="${r.relation_id}" title="関連を解除" aria-label="関連を解除"><i class="fa-solid fa-xmark"></i></button>`,
    meta: r.updated_at || r.created_at ? wnFormatDate(r.updated_at || r.created_at) : '',
  })).join('')}</div>`;

  loadRelationThumbnails();

  /* 削除ボタン */
  list.querySelectorAll('.rel-btn.del').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      const relationId = parseInt(btn.dataset.relationId);
      if (!confirm('この関連付けを解除しますか？')) return;
      const ok = await wnRemoveRelation(fileId, relationId);
      if (ok) {
        relationsCache = relationsCache.filter(r => r.relation_id !== relationId);
        renderRelations();
        wnShowToast('関連付けを解除しました', 'success');
      } else {
        wnShowToast('解除に失敗しました', 'danger');
      }
    });
  });
}

/* ─────────────────────────────────
   関連ファイルサムネイル
   ───────────────────────────────── */
const RelationThumbCache = (() => {
  const DB_NAME = 'wn-thumb-cache';
  const STORE_NAME = 'thumbs';
  let db = null;
  function open() {
    if (db) return Promise.resolve(db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = e => { e.target.result.createObjectStore(STORE_NAME); };
      req.onsuccess = e => { db = e.target.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }
  async function get(key) {
    try {
      const d = await open();
      return new Promise(resolve => {
        const req = d.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  }
  async function set(key, blob) {
    try {
      const d = await open();
      return new Promise(resolve => {
        const tx = d.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(blob, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {}
  }
  return { get, set };
})();

const relationThumbMem = {};
const RELATION_THUMB_VER = 'v10';

function loadRelationThumbnails() {
  relationsCache.forEach(r => loadOneRelationThumb(r).catch(() => {}));
}

/* PDF の描画など重い生成を同時に走らせすぎない（類似・関連・検索結果で十数件が一度に来る） */
const fdRelThumbQueue = { running: 0, waiting: [] };
async function fdRelThumbSlot(fn) {
  if (fdRelThumbQueue.running >= 2) await new Promise(r => fdRelThumbQueue.waiting.push(r));
  fdRelThumbQueue.running++;
  try { return await fn(); }
  finally {
    fdRelThumbQueue.running--;
    fdRelThumbQueue.waiting.shift()?.();
  }
}

/* サーバー保存型サムネ（一覧で作られた約400pxのJPEG）。無ければ null */
async function fdFetchServerThumb(id, updatedAt) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(wnThumbUrl(id, updatedAt), { signal: ctl.signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob && blob.size > 0 ? blob : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}

async function loadOneRelationThumb(r, wrapId = `rel-thumb-${r.id}`) {
  const wrapEl = document.getElementById(wrapId);
  if (!wrapEl) return;

  const ext = (r.file_name || '').split('.').pop().toLowerCase();
  const mime = r.mime_type ?? '';
  const cacheKey = `thumb_${r.id}_${r.updated_at ?? r.created_at ?? ''}_${RELATION_THUMB_VER}`;
  const isDoc = mime === 'application/pdf' || ext === 'pdf'
             || ['xlsx','xls','xlsm','docx','docm'].includes(ext);

  /* 写真（JPEG/HEIC）は枠いっぱいに、図面・書類（PDF/PNG/TIFF等）は切らずに全体を見せる */
  const isPhoto = /^image\/(jpe?g|heic|heif)$/.test(mime) || ['jpg','jpeg','heic','heif'].includes(ext);

  function setImg(url) {
    if (wrapEl.querySelector('img')) return;
    if (!isPhoto) wrapEl.style.background = '#fff';
    const img = document.createElement('img');
    img.alt = '';
    img.style.objectFit      = isPhoto ? 'cover' : 'contain';
    img.style.objectPosition = isDoc ? 'top center' : 'center';
    img.onload = () => {
      const icon = wrapEl.querySelector(':scope > i');
      if (icon) icon.style.display = 'none';
      wrapEl.prepend(img);
    };
    img.onerror = () => {};
    img.src = url;
  }

  if (relationThumbMem[cacheKey]) { setImg(relationThumbMem[cacheKey]); return; }

  const cached = await RelationThumbCache.get(cacheKey);
  if (cached) {
    const url = URL.createObjectURL(cached);
    relationThumbMem[cacheKey] = url;
    setImg(url);
    return;
  }

  /* 一覧で作ってサーバーに保存済みの小さいサムネがあれば、それを使う
     （数MBの原画像やPDFを丸ごと取りに行かずに済む） */
  const serverBlob = await fdFetchServerThumb(r.id, r.updated_at ?? r.created_at);
  if (serverBlob) {
    await RelationThumbCache.set(cacheKey, serverBlob);
    const url = URL.createObjectURL(serverBlob);
    relationThumbMem[cacheKey] = url;
    setImg(url);
    return;
  }

  const directUrl = wnPublicViewUrl(r.id);
  let blob = null;

  try { blob = await fdRelThumbSlot(async () => {
    let blob = null;
    if (wnIsTiff(r.file_name, mime)) {
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const canvas = await wnTiffToCanvas(await res.arrayBuffer());
      const out = fdThumbShrink(canvas, fdThumbTargetLong());
      blob = await new Promise(res => out.toBlob(res, 'image/jpeg', 0.90));

    } else if (wnIsHtml(r.file_name, mime)) {
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const canvas = await wnHtmlToCanvas(await res.arrayBuffer());
      if (!canvas) return;
      const out = fdThumbShrink(canvas, fdThumbTargetLong());
      blob = await new Promise(res => out.toBlob(res, 'image/jpeg', 0.90));

    } else if (mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','svg'].includes(ext)) {
      const res = await fetch(directUrl);
      if (!res.ok) return;
      blob = await res.blob();

    } else if (mime === 'application/pdf' || ext === 'pdf') {
      if (typeof pdfjsLib === 'undefined') return;
      const pdf = await pdfjsLib.getDocument({
        url: directUrl,
        cMapUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/standard_fonts/',
      }).promise;
      const page = await pdf.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, Math.max(1.5, 2600 / Math.max(base.width, base.height)));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width  = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      const trimmed = fdThumbTrim(canvas);
      const out = fdThumbShrink(trimmed, fdThumbTargetLong());
      fdThumbEnhance(out);
      blob = await new Promise(res => out.toBlob(res, 'image/jpeg', 0.90));
    }
    return blob;
  }); } catch { return; }

  if (!blob) return;
  await RelationThumbCache.set(cacheKey, blob);
  const url = URL.createObjectURL(blob);
  relationThumbMem[cacheKey] = url;
  setImg(url);
}

let suggestionsCache = [];

async function loadRelationSuggestions() {
  suggestionsCache = await wnSuggestRelations(fileId);
  renderRelationSuggestions();
}

function renderRelationSuggestions() {
  const list = document.getElementById('relationList');
  /* すでにあるサジェストセクションを削除 */
  list.querySelector('.relation-suggest-section')?.remove();

  if (!suggestionsCache.length) return;

  /* 候補（A案）: 類似と同じ2列カード。点線の枠で「まだ関連ではない」ことを示す。
     右カラムが細いとカードは110px前後まで縮むので、×はサムネ右上（類似の🔗と同じ位置）、
     理由は名前の下（類似と同じ）に置き、「関連に追加」はカード幅いっぱいに使う */
  const SUGGEST_REASON = { name: '名前が近い', content: '中身が近い' };
  const section = document.createElement('div');
  section.className = 'relation-suggest-section';
  section.innerHTML = `
    <div class="relation-suggest-label">
      <i class="fa-solid fa-magnifying-glass"></i> 候補
      <span class="relation-suggest-count">${suggestionsCache.length}件</span>
    </div>
    <div class="rel-grid">${suggestionsCache.map(s => fdRelCardHtml(s, {
      thumbId: `sug-thumb-${s.id}`,
      cls: 'rel-card-suggest',
      overlay: `<button type="button" class="rel-btn rel-suggest-ignore suggest-ignore-btn" data-id="${s.id}" title="候補から外す" aria-label="候補から外す"><i class="fa-solid fa-xmark"></i></button>`,
      meta: SUGGEST_REASON[s.reason] || (s.updated_at || s.created_at ? wnFormatDate(s.updated_at || s.created_at) : ''),
      foot: `<div class="rel-suggest-acts">
          <button type="button" class="rel-suggest-add suggest-add-btn" data-id="${s.id}" aria-label="関連に追加"><i class="fa-solid fa-plus"></i><span class="lbl-long">関連に追加</span><span class="lbl-short">追加</span></button>
        </div>`,
    })).join('')}</div>
  `;

  list.appendChild(section);
  suggestionsCache.forEach(s => loadOneRelationThumb(s, `sug-thumb-${s.id}`).catch(() => {}));

  /* 追加ボタン（カードはリンクなので、押しても詳細へ移らないようにする） */
  section.querySelectorAll('.suggest-add-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.disabled) return;
      btn.disabled = true;
      const relatedId = parseInt(btn.dataset.id);
      const result = await wnAddRelation(fileId, relatedId);
      if (result) {
        suggestionsCache = suggestionsCache.filter(s => s.id !== relatedId);
        await loadRelations();
        wnShowToast('関連ファイルを追加しました', 'success');
      } else {
        btn.disabled = false;
        wnShowToast('追加に失敗しました', 'danger');
      }
    });
  });

  /* 無視ボタン */
  section.querySelectorAll('.suggest-ignore-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const id = parseInt(btn.dataset.id);
      suggestionsCache = suggestionsCache.filter(s => s.id !== id);
      renderRelationSuggestions();
    });
  });
}

function openRelationModal() {
  const modal = document.getElementById('relationModal');
  modal.classList.remove('hidden');
  document.getElementById('relationSearchInput').value = '';
  document.getElementById('relationSearchResults').innerHTML =
    '<p style="font-size:13px;color:var(--muted);text-align:center;padding:20px 0;">ファイル名を入力してください</p>';
  setTimeout(() => document.getElementById('relationSearchInput').focus(), 80);
}

async function searchRelationCandidates(query) {
  const results = document.getElementById('relationSearchResults');
  results.innerHTML = '<p style="font-size:13px;color:var(--muted);text-align:center;padding:16px 0;"><i class="fa-solid fa-spinner fa-spin"></i></p>';

  const existingIds = new Set([parseInt(fileId), ...relationsCache.map(r => r.id)]);
  const filesResult = await wnGetFiles({ search: query });
  const files = filesResult.data ?? [];
  const filtered = files.filter(f => !existingIds.has(f.id));

  if (!filtered.length) {
    results.innerHTML = '<p style="font-size:13px;color:var(--muted);text-align:center;padding:16px 0;">該当するファイルがありません</p>';
    return;
  }

  const shown = filtered.slice(0, 20);
  results.innerHTML = `<div class="rel-grid">${shown.map(f => fdRelCardHtml(f, {
    thumbId: `rsr-thumb-${f.id}`,
    tag: 'div',
    overlay: '<span class="rel-btn" aria-hidden="true"><i class="fa-solid fa-plus"></i></span>',
    meta: [f.updated_at || f.created_at ? wnFormatDate(f.updated_at || f.created_at) : '', f.version > 1 ? `v${f.version}` : '']
      .filter(Boolean).join(' · '),
  })).join('')}</div>`;
  shown.forEach(f => loadOneRelationThumb(f, `rsr-thumb-${f.id}`).catch(() => {}));

  results.querySelectorAll('.rel-card').forEach(row => {
    const add = async () => {
      if (row.classList.contains('busy')) return;
      row.classList.add('busy');
      const relatedId = parseInt(row.dataset.id);
      const result = await wnAddRelation(fileId, relatedId);
      row.classList.remove('busy');
      if (result) {
        document.getElementById('relationModal').classList.add('hidden');
        await loadRelations();
        /* 関連タブに切替 */
        document.querySelector('[data-tab="relation"]').click();
        wnShowToast('関連ファイルを追加しました', 'success');
      } else {
        wnShowToast('追加に失敗しました（既に追加済みかもしれません）', 'danger');
      }
    };
    row.addEventListener('click', add);
    row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(); } });
  });
}

/* ────────────────────────────────
   SheetEye 連携
   ──────────────────────────────── */
function openSheetEye(id, fileName) {
  const url = `sheeteye.html?id=${id}&name=${encodeURIComponent(fileName)}`;
  window.open(url, '_blank');
}

async function loadSheetEyeEmbed(fileId, fileName) {
  const placeholder = document.getElementById('previewPlaceholder');
  const hint = document.getElementById('previewHint');
  const container = document.getElementById('sheetEyeContainer');

  hint.textContent = 'DXFを読み込み中…';

  try {
    const text = await wnFetchDxfText(fileId);
    if (!text || text.trim().length < 10) throw new Error('empty');

    // SheetEyeコンテナを表示
    placeholder.style.display = 'none';
    container.style.display = 'flex';

    // SheetEye初期化（wn-sheeteye.jsのグローバル関数を呼ぶ）
    sheetEyeInit();
    sheetEyeLoadText(text, fileName);
  } catch (e) {
    console.error('SheetEye embed error:', e);
    hint.textContent = 'DXFのプレビューに失敗しました';
    placeholder.style.display = '';

    // フォールバック: 別タブで開くボタン
    const openBtn = document.createElement('button');
    openBtn.className = 'btn btn-accent btn-sm';
    openBtn.style.marginTop = '12px';
    openBtn.innerHTML = '<i class="fa-solid fa-arrow-up-right-from-square"></i> 別タブで開く';
    openBtn.addEventListener('click', () => openSheetEye(fileId, fileName));
    placeholder.appendChild(openBtn);
  }
}

/* MIME から FontAwesome クラス文字列を返す（wn-api.js の wnFileIcon を上書きしないよう別名にする） */
function wnFileIconClass(mimeType) {
  if (!mimeType) return 'fa-solid fa-file';
  if (mimeType.startsWith('image/')) return 'fa-solid fa-file-image';
  if (mimeType === 'application/pdf') return 'fa-solid fa-file-pdf';
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel')) return 'fa-solid fa-file-excel';
  if (mimeType.includes('word')) return 'fa-solid fa-file-word';
  if (mimeType.includes('dxf') || mimeType.includes('dwg')) return 'fa-solid fa-drafting-compass';
  if (mimeType.startsWith('video/')) return 'fa-solid fa-file-video';
  return 'fa-solid fa-file';
}

/* ────────────────────────────────
   メール共有モーダル
   ──────────────────────────────── */
let _emailFileId     = null;
let _emailFileName   = '';
let _emailChannel    = 'email';   // 'email' | 'line'（モーダルの見た目と送信ボタンを決める）
let _emailPregenShare = null; // モーダルオープン時に先行発行した共有リンク
let _allContactsCache  = [];  // 登録済み連絡先（オートコンプリート用）
let _allContactsLoaded = false;   // 未取得のまま「未登録です」と誤報告しないためのフラグ
let _emailUnknownConfirmed = false;   // 未登録の宛先ポップアップで確認済み（モーダルを開くたびリセット）
const WN_MAIL_SIG_KEY = 'wn_mail_signature';

// TO/CC/BCC 共通のチップ状態・要素ID定義
const emailFieldChips = { to: [], cc: [], bcc: [] }; // field → { email: string }[]
const EMAIL_FIELD_IDS = {
  to:  { input: 'emailInput',    addBtn: 'emailAddBtn',    chipList: 'emailChipList',    suggest: 'emailSuggestList',    err: 'emailInputError',    errText: 'emailInputErrorText',    label: '送信先' },
  cc:  { input: 'emailCcInput',  addBtn: 'emailCcAddBtn',  chipList: 'emailCcChipList',  suggest: 'emailCcSuggestList',  err: 'emailCcInputError',  errText: 'emailCcInputErrorText',  label: 'CC' },
  bcc: { input: 'emailBccInput', addBtn: 'emailBccAddBtn', chipList: 'emailBccChipList', suggest: 'emailBccSuggestList', err: 'emailBccInputError', errText: 'emailBccInputErrorText', label: 'BCC' },
};

function initEmailModal() {
  const overlay = document.getElementById('emailModal');
  if (!overlay) return;

  document.getElementById('emailModalClose').addEventListener('click', closeEmailModal);
  document.getElementById('emailCancelBtn').addEventListener('click', closeEmailModal);
  overlay.addEventListener('click', e => { if (e.target === overlay) closeEmailModal(); });

  // TO/CC/BCC 共通のチップ入力配線
  for (const field of Object.keys(EMAIL_FIELD_IDS)) {
    const ids   = EMAIL_FIELD_IDS[field];
    const input = document.getElementById(ids.input);

    document.getElementById(ids.addBtn).addEventListener('click', () => addEmailChip(field));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addEmailChip(field); }
      if (e.key === 'Escape') { _emailHideSuggest(field); }
    });
    input.addEventListener('input', () => _emailRenderSuggest(field, input.value.trim()));
    input.addEventListener('focus', () => _emailRenderSuggest(field, input.value.trim()));
    document.addEventListener('click', (e) => {
      if (!e.target.closest(`#${ids.suggest}`) && e.target !== input) _emailHideSuggest(field);
    });
  }

  // CC/BCC欄の表示切り替え（普段は隠す）
  document.getElementById('emailCcBccToggleBtn')?.addEventListener('click', () => {
    document.getElementById('emailCcSection').classList.remove('hidden');
    document.getElementById('emailBccSection').classList.remove('hidden');
    document.getElementById('emailCcBccToggleBtn').classList.add('hidden');
    document.getElementById('emailCcInput')?.focus();
  });

  const msgEl = document.getElementById('emailMessage');
  msgEl.addEventListener('input', () => {
    const count = document.getElementById('emailMsgCount');
    if (count) count.textContent = msgEl.value.length;
    if (msgEl.value.length > 500) { msgEl.value = msgEl.value.slice(0, 500); if (count) count.textContent = 500; }
  });

  document.getElementById('emailCopyLinkBtn')?.addEventListener('click', () => {
    if (!_emailPregenShare?.url) return;
    navigator.clipboard.writeText(_emailPregenShare.url)
      .then(() => wnShowToast('リンクをコピーしました', 'success'))
      .catch(() => wnShowToast('コピーに失敗しました', 'danger'));
  });

  document.getElementById('emailLineBtn')?.addEventListener('click', doSendEmailLine);
  document.getElementById('emailMailtoBtn').addEventListener('click', doSendEmailMailto);
  document.getElementById('emailGmailBtn').addEventListener('click', doSendEmailGmail);

  // スマホ向けの主従入れ替え。iOSはGmailアプリを直接起動する手段がなく、
  // 既定メールアプリを開く mailto の方が「お客様ごとに違うメーラー」に確実に届く
  if (wnIsMobileDevice()) {
    document.getElementById('emailMobileHint')?.classList.remove('hidden');
    document.getElementById('emailMailtoBtn')?.classList.replace('btn-outline', 'btn-accent');
    document.getElementById('emailGmailBtn')?.classList.replace('btn-accent', 'btn-outline');
  }

  // 署名イベント
  document.getElementById('emailSigToggleBtn')?.addEventListener('click', () => {
    const editArea = document.getElementById('emailSigEditArea');
    const open = editArea.style.display === 'none';
    editArea.style.display = open ? 'block' : 'none';
    if (open) document.getElementById('emailSigInput').value = localStorage.getItem(WN_MAIL_SIG_KEY) || '';
  });
  document.getElementById('emailSigSaveBtn')?.addEventListener('click', () => {
    const sig = document.getElementById('emailSigInput').value.trim();
    localStorage.setItem(WN_MAIL_SIG_KEY, sig);
    _emailRenderSigPreview();
    document.getElementById('emailSigEditArea').style.display = 'none';
  });
  document.getElementById('emailSigCancelBtn')?.addEventListener('click', () => {
    document.getElementById('emailSigEditArea').style.display = 'none';
  });
}

function _emailRenderSigPreview() {
  const sig = localStorage.getItem(WN_MAIL_SIG_KEY) || '';
  const el  = document.getElementById('emailSigPreview');
  if (!el) return;
  el.textContent = sig || '（未設定）';
  el.style.color = sig ? 'var(--muted)' : '#bbb';
}

/* 共有モーダルを「LINEで送る」モードで開く。
   中身（共有リンク・メッセージ・署名）はメールと共通で、宛先欄と送信ボタンだけ差し替える。 */
function openLineModal(fileId, fileName) {
  openEmailModal(fileId, fileName, { channel: 'line' });
}

/* 開いた直後に置くフォーカス。LINEは宛先欄が無いのでメッセージ欄に置く */
function _emailFocusFirstField() {
  const id = _emailChannel === 'line' ? 'emailMessage' : 'emailInput';
  document.getElementById(id)?.focus();
}

/* モードに応じてモーダルの見た目と送信ボタンを切り替える */
function _emailApplyChannelUi() {
  const isLine = _emailChannel === 'line';
  const set = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };

  const icon = document.getElementById('emailModalIcon');
  if (icon) {
    icon.className = isLine ? 'fa-brands fa-line' : 'fa-solid fa-envelope';
    icon.style.color = isLine ? '#06C755' : 'var(--accent)';
  }
  const title = document.getElementById('emailModalTitleText');
  if (title) title.textContent = isLine ? 'ファイルをLINEで共有' : 'ファイルをメールで共有';

  // LINEは宛先を指定できないので、TO/CC/BCC はまとめて隠す
  set('emailToSection',  !isLine);
  set('emailHintMail',   !isLine);
  set('emailHintLine',    isLine);
  set('emailLineBtn',     isLine);
  set('emailMailtoBtn',  !isLine);
  set('emailGmailBtn',   !isLine);
  if (isLine) {
    document.getElementById('emailCcSection')?.classList.add('hidden');
    document.getElementById('emailBccSection')?.classList.add('hidden');
  }
  // スマホ向けの案内はメールアプリ／Gmailの話なのでLINEでは出さない
  const hint = document.getElementById('emailMobileHint');
  if (hint) hint.classList.toggle('hidden', isLine || !wnIsMobileDevice());

  /* LINEの案内はPCとスマホで経路が違う。
     PCはLINEアプリを直接開けないため、ブラウザのLINE（要ログイン）を経由する。 */
  const lineText = document.getElementById('emailHintLineText');
  if (lineText && isLine) {
    lineText.textContent = wnIsMobileDevice()
      ? '「LINEで送る」を押すとLINEが開きます。送り先はトーク一覧から選んでください。ファイルはダウンロードリンクで共有されます（添付ではありません）。'
      : '「LINEで送る」を押すとブラウザのLINEが開きます。LINEにログインすると送り先のトークを選べます（パソコンではLINEアプリを直接開けないためです）。';
  }
}

function openEmailModal(fileId, fileName, opts = {}) {
  _emailChannel     = opts.channel === 'line' ? 'line' : 'email';
  _emailFileId      = fileId;
  _emailFileName    = fileName;
  _emailPregenShare = null;
  _emailUnknownConfirmed = false;
  emailFieldChips.to  = [];
  emailFieldChips.cc  = [];
  emailFieldChips.bcc = [];

  document.getElementById('emailModalFileNameText').textContent = fileName;
  document.getElementById('emailMessage').value = '';
  const count = document.getElementById('emailMsgCount');
  if (count) count.textContent = '0';
  document.getElementById('emailCcSection').classList.add('hidden');
  document.getElementById('emailBccSection').classList.add('hidden');
  document.getElementById('emailCcBccToggleBtn').classList.remove('hidden');
  document.getElementById('emailSigEditArea').style.display = 'none';
  for (const field of Object.keys(EMAIL_FIELD_IDS)) {
    const ids = EMAIL_FIELD_IDS[field];
    document.getElementById(ids.input).value = '';
    document.getElementById(ids.err).style.display = 'none';
    renderEmailChips(field);
    _emailHideSuggest(field);
  }
  _emailRenderSigPreview();
  _emailApplyChannelUi();
  wnRenderUnknownContactNotice();   // 未登録の宛先のお知らせを切っているときの「元に戻す」導線
  wnGetContacts().then(list => { _allContactsCache = list; _allContactsLoaded = true; }).catch(() => {});

  // リンク生成中の表示
  _emailLinkShowLoading();
  setEmailBtnsLoading(true);

  // モーダルを開いた瞬間に先行発行（ボタン押下時は同期処理のみにするため）
  wnCreateShare(fileId, { expiresDays: 30 }).then(share => {
    _emailPregenShare = share;
    setEmailBtnsLoading(false);
    if (share?.url) {
      _emailLinkShowReady(share.url);
    } else {
      _emailLinkShowError();
      wnShowToast('共有リンクの発行に失敗しました', 'danger');
    }
  }).catch(() => {
    setEmailBtnsLoading(false);
    _emailLinkShowError();
    wnShowToast('共有リンクの発行に失敗しました', 'danger');
  });

  document.getElementById('emailModal').classList.remove('hidden');
  setTimeout(() => _emailFocusFirstField(), 100);
}

function _emailLinkShowLoading() {
  const el = document.getElementById('emailLinkLoading');
  const rd = document.getElementById('emailLinkReady');
  if (el) el.style.display = 'flex';
  if (rd) rd.style.display = 'none';
}
function _emailLinkShowReady(url) {
  const el  = document.getElementById('emailLinkLoading');
  const rd  = document.getElementById('emailLinkReady');
  const txt = document.getElementById('emailLinkUrl');
  if (el)  el.style.display = 'none';
  if (rd)  rd.style.display = 'flex';
  if (txt) txt.textContent  = url;
}
function _emailLinkShowError() {
  const el = document.getElementById('emailLinkLoading');
  if (el) { el.innerHTML = '<i class="fa-solid fa-triangle-exclamation" style="color:#E17055;"></i> リンクの生成に失敗しました'; }
}

function closeEmailModal() {
  document.getElementById('emailModal').classList.add('hidden');
  _emailChannel     = 'email';
  _emailFileId      = null;
  _emailPregenShare = null;
  emailFieldChips.to  = [];
  emailFieldChips.cc  = [];
  emailFieldChips.bcc = [];
}

/* ────────────────────────────────
   a.aへ投稿（単一ファイル）
   ──────────────────────────────── */
let _aaPostFileId = null;
let _aaPostBusy   = false;

function initAaPostModal() {
  document.getElementById('aaPostModalClose')?.addEventListener('click', closeAaPostModal);
  document.getElementById('aaPostModalCancelBtn')?.addEventListener('click', closeAaPostModal);
  document.getElementById('aaPostExecBtn')?.addEventListener('click', () => {
    const btn = document.getElementById('aaPostExecBtn');
    if (btn.dataset.mode === 'done') closeAaPostModal();
    else executeAaPost();
  });
  document.getElementById('aaPostViewBtn')?.addEventListener('click', wnOpenAaInNewTab);
}

async function openAaPostModal(fileId, fileName) {
  // 事前会員チェック（フロント側のUX目的。バックエンドfromWnも同様のチェックで二重防御）
  const t = await wnGetAaTicket();
  if (!t || !t.is_member) {
    wnShowToast('この会社はまだa.aに参加していません', 'warning');
    return;
  }

  _aaPostFileId = fileId;
  _aaPostBusy   = false;
  document.getElementById('aaPostFileNameText').textContent = fileName;
  document.getElementById('aaPostCategory').value = '';
  document.getElementById('aaPostBody').value = '';
  document.getElementById('aaPostProgressText').style.display = 'none';
  document.getElementById('aaPostErrorText').style.display = 'none';
  document.getElementById('aaPostResultActions').style.display = 'none';
  const exec = document.getElementById('aaPostExecBtn');
  exec.dataset.mode = 'post';
  setAaPostModalBusy(false);
  document.getElementById('aaPostModal').classList.remove('hidden');
}

function closeAaPostModal() {
  if (_aaPostBusy) return;   // 投稿中は閉じない
  document.getElementById('aaPostModal').classList.add('hidden');
}

function setAaPostModalBusy(busy) {
  _aaPostBusy = busy;
  const exec = document.getElementById('aaPostExecBtn');
  exec.disabled = busy;
  if (busy) exec.textContent = '投稿中…';
  document.getElementById('aaPostModalClose').disabled = busy;
  document.getElementById('aaPostModalCancelBtn').disabled = busy;
  document.getElementById('aaPostCategory').disabled = busy;
  document.getElementById('aaPostBody').disabled = busy;
}

async function executeAaPost() {
  if (_aaPostBusy) return;
  const category = document.getElementById('aaPostCategory').value;
  if (!category) {
    wnShowToast('カテゴリを選択してください', 'warning');
    return;
  }
  const body = document.getElementById('aaPostBody').value.trim();

  setAaPostModalBusy(true);
  const progText = document.getElementById('aaPostProgressText');
  const errText  = document.getElementById('aaPostErrorText');
  progText.style.display = 'block';
  progText.textContent = '投稿中…';
  errText.style.display = 'none';

  try {
    await wnPostToAa(_aaPostFileId, { category, body });
    progText.textContent = '投稿が完了しました';
    document.getElementById('aaPostResultActions').style.display = 'block';
    wnShowToast('a.aへの投稿が完了しました', 'success');
    setAaPostModalBusy(false);
    const exec = document.getElementById('aaPostExecBtn');
    exec.textContent = '閉じる';
    exec.dataset.mode = 'done';
  } catch (e) {
    progText.style.display = 'none';
    errText.style.display = 'block';
    errText.textContent = e.message || '投稿に失敗しました';
    wnShowToast(e.message || 'a.aへの投稿に失敗しました', 'danger');
    setAaPostModalBusy(false);
    document.getElementById('aaPostExecBtn').textContent = '投稿する';
  }
}

function addEmailChip(field = 'to') {
  const input = document.getElementById(EMAIL_FIELD_IDS[field].input);
  const val   = input.value.trim().replace(/,$/, '');
  if (!val) return;
  if (_addEmailToChips(field, val)) {
    input.value = '';
    _emailHideSuggest(field);
  }
  input.focus();
}

// バリデーション込みでチップに追加。成功したら true を返す。
function _addEmailToChips(field, val) {
  const ids     = EMAIL_FIELD_IDS[field];
  const chips   = emailFieldChips[field];
  const errEl   = document.getElementById(ids.err);
  const errText = document.getElementById(ids.errText);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
    errText.textContent = '有効なメールアドレスを入力してください';
    errEl.style.display = 'flex';
    return false;
  }
  if (chips.some(c => c.email === val)) {
    errText.textContent = 'すでに追加済みです';
    errEl.style.display = 'flex';
    return false;
  }
  if (chips.length >= 10) {
    errText.textContent = `${ids.label}は最大10件です`;
    errEl.style.display = 'flex';
    return false;
  }

  errEl.style.display = 'none';
  chips.push({ email: val });
  renderEmailChips(field);
  return true;
}

function removeEmailChip(field, email) {
  emailFieldChips[field] = emailFieldChips[field].filter(c => c.email !== email);
  renderEmailChips(field);
}

// 登録済み連絡先のオートコンプリート候補
function _emailRenderSuggest(field, query) {
  const ids = EMAIL_FIELD_IDS[field];
  const box = document.getElementById(ids.suggest);
  if (!box) return;

  const addedEmails = new Set(emailFieldChips[field].map(c => c.email));
  const q = query.toLowerCase();
  const candidates = _allContactsCache.filter(c => !addedEmails.has(c.email));
  const matches = q
    ? candidates.filter(c =>
        (c.name || '').toLowerCase().includes(q) ||
        (c.name_kana || '').toLowerCase().includes(q) ||
        (c.company_name || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q))
    : candidates;

  if (!matches.length) { _emailHideSuggest(field); return; }

  box.innerHTML = matches.slice(0, 8).map(c => `
    <div class="email-suggest-item" data-email="${h(c.email)}"
      style="padding:7px 10px;cursor:pointer;font-size:12px;border-bottom:1px solid var(--border);">
      <div style="font-weight:600;color:var(--primary);">${h(c.name)}${c.company_name ? `　<span style="font-weight:400;color:var(--muted);">${h(c.company_name)}</span>` : ''}</div>
      <div style="color:var(--muted);">${h(c.email)}</div>
    </div>
  `).join('');
  box.querySelectorAll('.email-suggest-item').forEach(el => {
    el.addEventListener('mouseenter', () => { el.style.background = 'rgba(33,150,243,.08)'; });
    el.addEventListener('mouseleave', () => { el.style.background = ''; });
    el.addEventListener('click', () => {
      const input = document.getElementById(ids.input);
      if (_addEmailToChips(field, el.dataset.email)) {
        input.value = '';
        _emailHideSuggest(field);
      }
      input.focus();
    });
  });
  box.classList.remove('hidden');
}

function _emailHideSuggest(field) {
  document.getElementById(EMAIL_FIELD_IDS[field].suggest)?.classList.add('hidden');
}

function renderEmailChips(field) {
  const ids  = EMAIL_FIELD_IDS[field];
  const list = document.getElementById(ids.chipList);
  list.innerHTML = emailFieldChips[field].map(c => `
    <span style="display:inline-flex;align-items:center;gap:5px;background:rgba(33,150,243,.12);
      color:#1565C0;padding:3px 10px 3px 12px;border-radius:20px;font-size:12px;font-weight:600;">
      ${h(c.email)}
      <button onclick="removeEmailChip('${jsq(field)}','${jsq(c.email)}')"
        style="background:none;border:none;cursor:pointer;color:#1565C0;padding:0;font-size:12px;line-height:1;display:flex;align-items:center;">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </span>
  `).join('');
}

function setEmailBtnsLoading(loading) {
  ['emailLineBtn', 'emailMailtoBtn', 'emailGmailBtn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.disabled = loading;
  });
}

/* 宛先・件名・本文を同期で組み立てる（先行発行済みの URL を使用） */
function _buildEmailContent() {
  if (!_emailPregenShare?.url) return null;

  // 「追加」を押さずに入力欄に残っている値も送信直前に取り込む（TO/CC/BCC共通）
  for (const field of Object.keys(EMAIL_FIELD_IDS)) {
    const inputEl = document.getElementById(EMAIL_FIELD_IDS[field].input);
    const pending = inputEl.value.trim().replace(/,$/, '');
    if (pending && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pending) && !emailFieldChips[field].some(c => c.email === pending)) {
      emailFieldChips[field].push({ email: pending });
      inputEl.value = '';
      renderEmailChips(field);
    }
  }

  const message = document.getElementById('emailMessage').value.trim();
  const subject = `【What'sNo】${_emailFileName} を共有します`;
  const sig     = localStorage.getItem(WN_MAIL_SIG_KEY) || '';
  const sigText = sig ? `\r\n\r\n--\r\n${sig}` : '';
  // core（共有リンク部）は mailto が長すぎる場合でも削らない部分
  const core = [
    '▼ ファイルはこちらからご確認ください',
    _emailPregenShare.url,
    '',
    '※ リンクからダウンロードできます（有効期限：発行から30日）',
  ].join('\r\n');
  const body = (message ? `${message}\r\n\r\n` : '') + core + sigText;
  const to   = emailFieldChips.to.map(c => c.email).join(',');
  const cc   = emailFieldChips.cc.map(c => c.email).join(',');
  const bcc  = emailFieldChips.bcc.map(c => c.email).join(',');

  return { to, cc, bcc, subject, body, shareUrls: [_emailPregenShare.url],
           parts: { message, core, signature: sigText } };
}

/* 送信前チェック: TO/CC/BCC に連絡先へ未登録の宛先があればポップアップで報告する。
   ポップアップを出したときは true を返し、送信は確認後（send の再実行）に持ち越す。
   スマホは mailto / 新規タブがタップ直後でないとブロックされるため、
   ポップアップのボタンのクリックハンドラから同期で send() を呼ぶ */
function _emailInterceptUnknownContacts(send) {
  if (_emailUnknownConfirmed || !_allContactsLoaded || wnIsUnknownContactPopupOff()) return false;

  const all = [...emailFieldChips.to, ...emailFieldChips.cc, ...emailFieldChips.bcc].map(c => c.email);
  const unknown = wnFindUnknownEmails(all, _allContactsCache);
  if (unknown.length === 0) return false;

  wnShowUnknownContactsPopup(unknown, (newContacts) => {
    wnSaveNewContactsInBackground(newContacts, () => {
      wnGetContacts().then(list => { _allContactsCache = list; }).catch(() => {});
    });
    _emailUnknownConfirmed = true;
    send();
  });
  return true;
}

/* Gmail の作成画面を開く */
function doSendEmailGmail() {
  if (_emailInterceptUnknownContacts(doSendEmailGmail)) return;
  const m = _buildEmailContent();
  if (!m) { wnShowToast('共有リンクを生成中です。少々お待ちください', 'info'); return; }
  wnOpenGmailCompose(m);   // スマホは同じタブ、PCは新規タブで開く（wn-api.js）
  if (!wnIsMobileDevice()) {
    wnShowToast('Gmailの作成画面を開きました', 'success');
    closeEmailModal();
  }
}

/* 既定のメールアプリ（Outlook等）を mailto で起動 */
function doSendEmailMailto() {
  if (_emailInterceptUnknownContacts(doSendEmailMailto)) return;
  const m = _buildEmailContent();
  if (!m) { wnShowToast('共有リンクを生成中です。少々お待ちください', 'info'); return; }

  const { url, trimmed } = wnBuildMailtoUrl(m);
  if (trimmed) wnShowToast('本文が長いため一部を省略しました（共有リンクは含まれています）', 'warning');

  wnOpenMailto(url, {
    onLaunch: () => closeEmailModal(),
    // メールアプリ未設定の端末では mailto は無反応のまま。
    // モーダルは閉じずに残し、代替手段を案内する
    onFail: () => wnShowToast('メールアプリを起動できませんでした。「Gmailで送る」かリンクのコピーをお試しください', 'danger'),
  });
}

/* LINEの送信画面を開く。
   LINEは宛先を指定できない仕様なので、入力済みのメールアドレスは使わない
   （＝連絡先未登録チェックも通さない）。送り先はLINEのトーク一覧から選んでもらう。 */
function doSendEmailLine() {
  const m = _buildEmailContent();
  if (!m) { wnShowToast('共有リンクを生成中です。少々お待ちください', 'info'); return; }

  const { url, trimmed } = wnBuildLineShareUrl(m);
  if (trimmed) wnShowToast('本文が長いため一部を省略しました（共有リンクは含まれています）', 'warning');

  wnOpenExternalUrl(url);   // standalone PWA でも開けるよう <a target="_blank"> 経由（wn-api.js）
  if (!wnIsMobileDevice()) wnShowToast('LINEの送信画面を開きました', 'success');
  closeEmailModal();
}
