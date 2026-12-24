'use strict';

const user = requireSpaceAuth();
if (!user) throw new Error('未認証');
renderSidebarUser(user);
if (isAdmin(user)) document.getElementById('adminLink').style.display = '';

const params = new URLSearchParams(location.search);
const projId = Number(params.get('id')) || 1;
/* チャット画面の「プロジェクトを開く」から来たときは、元のチャットへ戻るボタンを出す。
   どのチャットに戻るかはチャット画面側が控えている（chat.js の RETURN_KEY） */
if (params.get('from') === 'chat' && canUseChat(user)) {
  document.getElementById('btnBackToChat').style.display = '';
  document.body.classList.add('from-chat');
}
let project  = null;
let comments = [];
let allModelers = [];
/* チャットのインライン編集中の状態（再描画をまたいで入力を保持する） */
let editingCommentId = null;
let replyTo = null;   // 引用返信の対象コメント（LINEのリプライ）
let editingDraft = '';
let focusEditor = false;

/* タイムライン設定 */
/* 発注者確認（approved）ステップは廃止し、管理者検査 → 納品完了 で確定する。
   approved は既存案件が残っているため「納品待ち」として管理者検査の位置に表示する */
const STEPS = [
  { key:'submitted',      label:'図面提出' },
  { key:'in_progress',    label:'モデリング中' },
  { key:'review_pending', label:'管理者検査' },
  { key:'delivered',      label:'納品完了' },
];
const STATUS_ORDER = ['draft','submitted','in_progress','review_pending',
                      'revision_requested','approved','delivered'];
function statusRank(s) { return STATUS_ORDER.indexOf(s); }

const STATUS_LABEL = {
  draft:'下書き', submitted:'提出済み', in_progress:'モデリング中',
  review_pending:'検査待ち', revision_requested:'修正依頼中',
  approved:'納品待ち', delivered:'納品完了', cancelled:'キャンセル',
  rework:'手直し中',
};

/* ── データ取得 ── */
/* 読み込めなかった場合は画面を「再読み込み」案内に差し替えてfalseを返す。
   以前はモックの案件に差し替えており、通信断のときに架空の案件が表示されていた */
async function loadProject() {
  let data;
  // フォルダ備考は物件と並行して取る（失敗しても物件の表示は止めない）
  const notesReq = loadFolderNotes();
  try {
    data = await api.get(`/projects/${projId}`);
  } catch (err) {
    renderLoadError(err.message);
    return false;
  }
  if (!data?.project) return false;   // 401はapiFetch側でログアウト済み
  await notesReq;
  project  = data.project;
  comments = project.comments ?? [];
  renderAll();
  // What'sNo へ送る（使える人だけボタンが出る）。物件が読めてから1回だけ準備する
  if (typeof initWnSend === 'function' && !wnSendStarted) {
    wnSendStarted = true;
    initWnSend();
  }
  return true;
}
let wnSendStarted = false;

function renderLoadError(message) {
  const body = document.querySelector('.page-body');
  if (!body) return;
  body.innerHTML = `
    <div class="card" style="padding:32px;text-align:center;">
      <i class="fa-solid fa-triangle-exclamation" style="font-size:28px;color:var(--danger);"></i>
      <p style="margin:12px 0 4px;font-weight:700;">プロジェクト情報を読み込めませんでした</p>
      <p class="load-error-msg" style="margin:0 0 16px;font-size:13px;color:var(--muted);"></p>
      <button class="btn btn-primary btn-sm" type="button" onclick="location.reload()">
        <i class="fa-solid fa-rotate-right"></i> 再読み込み
      </button>
    </div>`;
  body.querySelector('.load-error-msg').textContent = message;
}

function renderAll() {
  renderClientDeletedBanner();
  renderTimeline();
  renderInfo();
  renderDeadlinePanel();
  renderFiles();
  initChatTabs();
  renderChat();
}

/* 発注者が削除したプロジェクト。発注者側にはAPIが404を返すので、ここに来るのは社内側だけ */
function renderClientDeletedBanner() {
  const body = document.querySelector('.page-body');
  if (!body) return;
  let el = document.getElementById('clientDeletedBanner');
  if (!project?.client_deleted_at) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'clientDeletedBanner';
    el.className = 'client-deleted-banner';
    body.prepend(el);
  }
  el.innerHTML = '<i class="fa-solid fa-trash-can"></i> <span></span>';
  el.querySelector('span').textContent =
    `このプロジェクトはお客様が削除しました（${project.client_deleted_at}`
    + (project.client_deleted_by_name ? `・${project.client_deleted_by_name}` : '')
    + '）。お客様の画面には表示されません。';
}

/* ── タイムライン描画 ── */
function renderTimeline() {
  const tl = document.getElementById('timeline');
  const isRework = project.status === 'rework';
  // 廃止した発注者確認(approved)の既存案件は「管理者検査を終えた納品待ち」として同じ位置に出す。
  // 手直し中(rework)は納品完了の位置に置き、最後のステップだけ「手直し中」として点灯させる
  const rank = statusRank(project.status === 'approved' ? 'review_pending'
                        : isRework ? 'delivered' : project.status);
  // 1件でも検査依頼中のファイルがあれば「管理者検査」ステップを点灯させる
  // （手直し中の再検査依頼も同じ表示で管理者に知らせる）
  const hasSubmittedFile = (project.files ?? []).some(f =>
    MODEL_TYPES.includes(f.file_type) && f.review_status === 'submitted');
  tl.innerHTML = STEPS.map((s, i) => {
    const stepRank = statusRank(s.key);
    const partialReview = s.key === 'review_pending' && hasSubmittedFile && (rank < stepRank || isRework);
    const isDone   = rank > stepRank && !partialReview;
    const isActive = rank === stepRank
      || (project.status === 'revision_requested' && s.key === 'review_pending')
      || partialReview;
    const reworkStep = isRework && s.key === 'delivered';
    const icon = isDone ? 'fa-check'
      : partialReview ? 'fa-paper-plane'
      : reworkStep ? 'fa-wrench'
      : isActive ? 'fa-spinner' : String(i+1);
    const sub = partialReview
      ? '<br><span style="font-size:10px;font-weight:600;color:var(--accent-strong,#E55A2B);">検査依頼あり</span>'
      : reworkStep
      ? '<br><span style="font-size:10px;font-weight:600;color:var(--s-rework);">手直し中</span>'
      : '';
    return `
      <div class="timeline-step ${isDone?'done':''} ${isActive?'active':''}">
        <div class="timeline-dot">
          <i class="fa-solid ${icon}"></i>
        </div>
        <span class="timeline-label">${s.label}${sub}</span>
      </div>
      ${i < STEPS.length-1 ? `<div style="flex:1;height:2px;background:${isDone?'var(--accent)':'var(--border)'};align-self:flex-start;margin-top:15px;"></div>` : ''}`;
  }).join('');

  // 管理者検査バー: review_pending × 管理者（approved の既存案件も納品確定できるよう表示する）。
  // 手直し中も出し、手直しを終えて納品完了へ戻す操作に使う
  const adminReviewBar = document.getElementById('adminReviewBar');
  adminReviewBar.style.display =
    (['review_pending','approved','rework'].includes(project.status) && isInternalAdmin(user)) ? '' : 'none';

  // 手直し開始バー: 納品完了 × 制作側（社内管理者・モデラー）。
  // 発注者からの要望・社内で見つけた不具合の再作業をここから始める（バックエンドの
  // allowedTransitions で delivered → rework を許可しているロールと揃える）
  const reworkBar = document.getElementById('reworkBar');
  reworkBar.style.display =
    (project.status === 'delivered' && (isInternalAdmin(user) || isModeler(user))) ? '' : 'none';

  // モデラー用アクションバー
  // 検査依頼はファイル単位（一覧の「検査依頼」）に一本化したため、ここには開始／再開のみ置く
  const modelerActionBar = document.getElementById('modelerActionBar');
  const startBtn  = document.getElementById('startModelingBtn');
  const resumeBtn = document.getElementById('resumeModelingBtn');
  if (isModeler(user)) {
    const s = project.status;
    modelerActionBar.style.display = ['submitted','revision_requested'].includes(s) ? '' : 'none';
    startBtn.style.display  = s === 'submitted' ? '' : 'none';
    resumeBtn.style.display = s === 'revision_requested' ? '' : 'none';
    updateModelerDeadlineHint();
  } else {
    modelerActionBar.style.display = 'none';
  }

  /* キャンセルボタン: 発注者・管理者のみ、完了・キャンセル済み以外で表示
     （手直し中は納品済みの案件なのでキャンセルの対象外） */
  const cancelBtn = document.getElementById('cancelBtn');
  const canCancel = (isClient(user) || hasAdminLevelAccess(user))
    && !['delivered', 'cancelled', 'rework'].includes(project.status);
  cancelBtn.style.display = canCancel ? '' : 'none';
}

/* ── モデラーから見た納期の状況 ──
   モデリング開始をブロックする判断には使わない。確定は「管理者→発注者→（要調整なら）
   モデラー」の往復待ちなので、確定するまで着手させないと緊急案件で手が止まる。
   自分で今すぐ解消できる not_replied のときだけ、開始時に一度確認を挟む。 */
function modelerDeadlineState() {
  const replyStatus = project.deadline_reply_status ?? project.deadline_reply?.status;
  const replyDate   = project.deadline_replied      ?? project.deadline_reply?.date;

  if (!project.modeler_deadline_replied_at) return 'not_replied';    // モデラーが未回答
  if (replyStatus === 'negotiating')        return 'negotiating';    // 発注者と調整中
  if (!replyDate)                           return 'awaiting_admin'; // 管理者の回答待ち
  return 'fixed';
}

const MODELER_DEADLINE_HINT = {
  not_replied:    { icon:'fa-triangle-exclamation', color:'var(--warning)', text:'納期回答がまだ管理者へ送られていません' },
  awaiting_admin: { icon:'fa-clock',                color:'var(--muted)',   text:'発注者への回答納期は未確定です（管理者確認中）' },
  negotiating:    { icon:'fa-arrows-rotate',        color:'var(--danger)',  text:'納期を調整中です。日程が変わる可能性があります' },
};

function updateModelerDeadlineHint() {
  const el = document.getElementById('modelerDeadlineHint');
  if (!el) return;

  const hint = isModeler(user) ? MODELER_DEADLINE_HINT[modelerDeadlineState()] : null;
  if (!hint) { el.style.display = 'none'; return; }

  el.style.display = '';
  el.style.color   = hint.color;
  el.innerHTML     = `<i class="fa-solid ${hint.icon}" style="margin-right:4px;"></i>${hint.text}`;
}

/* 納期回答フォームまでスクロールして日付欄にフォーカスする */
function focusDeadlineReply() {
  // 回答済みだとフォームは畳まれているので、先に開いてから運ぶ
  deadlineFormOpen = true;
  renderDeadlinePanel();
  document.getElementById('deadlineCard')?.scrollIntoView({ behavior:'smooth', block:'center' });
  // スムーススクロールの途中でフォーカスすると位置が飛ぶため、着地を待ってから
  setTimeout(() => document.getElementById('replyDateInput')?.focus({ preventScroll:true }), 400);
}

/* ── プロジェクト情報テーブル ── */
function renderInfo() {
  document.getElementById('topBarTitle').textContent = project.title;
  document.getElementById('statusBadge').className   = `badge badge-${project.status}`;
  document.getElementById('statusBadge').textContent  = STATUS_LABEL[project.status];

  const companyName = project.company_name ?? project.company ?? '—';
  const clientName  = project.client_name ?? project.client ?? '—';

  const deadlineRequested = project.deadline_requested || project.deadline_at || '—';
  const deadlineReplied   = project.deadline_replied ?? project.deadline_reply?.date ?? '—';

  const rows = [
    ['プロジェクトコード', `<code style="color:var(--blue)">${project.project_code}</code>`],
    ['会社名', companyName],
    ['担当者名', clientName],
    ['発注日', (project.created_at||'—').slice(0,10)],
    ['希望納期', deadlineRequested],
    ['納期回答', deadlineReplied],
    ['納品日', (project.delivered_at || '—').slice(0, 10)],
    ['優先度', `<span class="priority-${project.priority}">${{urgent:'緊急',high:'高',normal:'通常',low:'低'}[project.priority]||project.priority}</span>`],
  ];
  const longRows = [];
  if (project.description) longRows.push(['説明', `<span style="white-space:pre-wrap;font-size:13px;">${escapeHtml(project.description)}</span>`]);
  if (project.spec_note)   longRows.push(['仕様・備考', `<span style="white-space:pre-wrap;font-size:13px;">${escapeHtml(project.spec_note)}</span>`]);

  const itemHtml = ([k, v]) =>
    `<div class="info-item">
       <div class="info-item-label">${k}</div>
       <div class="info-item-value">${v}</div>
     </div>`;

  document.getElementById('infoTable').innerHTML =
    rows.map(itemHtml).join('') +
    longRows.map(r => `<div class="info-item info-item-wide">
       <div class="info-item-label">${r[0]}</div>
       <div class="info-item-value">${r[1]}</div>
     </div>`).join('');
}

/* ── ファイル一覧 ── */
const TYPE_LABEL = {
  drawing_dxf:'図面（DXF）', drawing_pdf:'図面（PDF）',
  model_3d:'3Dモデル', reference:'参考資料', delivery:'納品データ',
  revision:'修正依頼資料',
};
const DRAWING_TYPES  = ['drawing_dxf', 'drawing_pdf', 'reference'];
const MODEL_TYPES    = ['model_3d', 'delivery'];
const REVISION_TYPES = ['revision'];
/* 3Dモデル・制作データを追加できる案件ステータス（モデリング中〜納品完了後まで）。
   納品後の手直し（rework、および「手直しを開始する」を押す前の delivered）にも対応する。
   approved は廃止した発注者確認の既存案件 */
const MODEL_UPLOAD_STATUSES = ['in_progress', 'revision_requested', 'review_pending', 'approved', 'delivered', 'rework'];

function renderFiles() {
  // ⋯メニューを開いている最中に自動更新で作り直すと操作が中断されるため、
  // メニューが閉じるまで再描画を保留する
  if (document.querySelector('.row-menu-wrap.open') || folderNoteEdit) {
    pendingFileRerender = true;
    return;
  }

  const allFiles     = project.files ?? [];
  const drawingFiles  = allFiles.filter(f => DRAWING_TYPES.includes(f.file_type));
  const modelFiles    = allFiles.filter(f => MODEL_TYPES.includes(f.file_type));

  // アップロードボタン: モデラー・HaLSpace側（社内管理者・運営）ともモデリング中〜納品完了後まで。
  // 納品後に手直しが発生したとき、モデラーが同じフォルダへ修正データを追加できるようにする
  // （以前はモデラーだけ納品完了で閉じていたため、HaLSpace側でしか追加できなかった）。
  // モデラーの追加分は従来どおり pending で登録され、検査依頼→管理者検査→納品を経る
  // （currentReviewOpts も納品完了後まで開けてあるので、この検査フローは納品完了のまま回る）。
  // HaLSpace側が既存フォルダに追加した場合は、そのフォルダの既存ファイルと同じ
  // review_statusで登録される（バックエンド側 initialReviewAttrsFor と揃えること）
  const canUploadModel = canUploadModelNow();
  document.getElementById('uploadModelBtn').style.display = canUploadModel ? '' : 'none';

  // 3Dモデルエリアの表示制御
  const modelArea = document.getElementById('modelFileArea');
  const lockedMsg = document.getElementById('modelFileLockedMsg');
  const opts      = currentReviewOpts();

  // 可視ルールは visibleModelFilesForBulk() と共通（一括DLの対象が画面と必ず一致するように）
  const visibleModelFiles = filterVisibleModelFiles(modelFiles);
  const clientLocked = isClient(user)
    && !['approved','delivered'].includes(project.status)
    && visibleModelFiles.length === 0;

  // 削除・納品などで消えたファイルの選択が残らないようにする
  const visibleIds = new Set(visibleModelFiles.map(f => f.id));
  [...selectedFileIds].forEach(id => { if (!visibleIds.has(id)) selectedFileIds.delete(id); });

  // 状態フィルタ（サマリー行のバッジで絞り込み）
  const shownModelFiles = modelStatusFilter
    ? visibleModelFiles.filter(f => (f.review_status || 'pending') === modelStatusFilter)
    : visibleModelFiles;

  // 選択しても何もできない状態ではチェックボックスを出さない
  // （管理者の検査／モデラーの検査依頼／一括ダウンロードのいずれかがあるとき。
  //   一括ダウンロードは全ロール共通なので、実質「見えるファイルがあれば」選択できる）
  const selectable = opts.showAdminBtns || opts.showModelerBtns || visibleModelFiles.length > 0;
  if (!selectable) selectedFileIds.clear();

  if (clientLocked) {
    lockedMsg.style.display = '';
    modelArea.innerHTML = '';
    document.getElementById('modelFileSummary').style.display = 'none';
    document.getElementById('modelFileGuide').style.display = 'none';
    if (typeof renderWnSendBand === 'function') renderWnSendBand(false);
  } else {
    lockedMsg.style.display = 'none';
    renderModelGuide(visibleModelFiles, opts, modelFiles);
    renderModelSummary(visibleModelFiles, shownModelFiles, selectable);
    // What'sNo の送り先の帯（「まとめて選ぶ」はチェックボックスが出ているときだけ意味がある）
    if (typeof renderWnSendBand === 'function') renderWnSendBand(selectable && visibleModelFiles.length > 0);
    renderFileSection(modelArea, shownModelFiles, {
      canDelete: isInternalAdmin(user) || isModeler(user),
      showAdminBtns: opts.showAdminBtns,
      showModelerBtns: opts.showModelerBtns,
      selectable,
      canUploadToFolder: canUploadModel,
      folderNotes: canUseFolderNotes,
      emptyMsg: modelStatusFilter
        ? `${REVIEW_STATUS_META[modelStatusFilter]?.label ?? ''}のファイルはありません`
        : 'ファイルがありません',
    });
  }
  refreshSelectionUI();

  // 図面・参考資料エリア（全員表示）
  renderFileSection(document.getElementById('drawingFileArea'), drawingFiles, {
    canDelete: isInternalAdmin(user) || isModeler(user),
    saveProgressId: 'drawingFolderSaveProgress',
  });

  // 図面・参考資料の一括ダウンロード（全ロール共通）。発注者からもらった図面・資料を
  // 制作側がまとめて手元に落とせるようにする。図面は元から全ロールに無条件表示なので
  // 3Dモデル側のような可視ルールの絞り込みはない
  const saveDrawingBtn = document.getElementById('saveDrawingFolderBtn');
  const zipDrawingBtn  = document.getElementById('zipDrawingAllBtn');
  const canBulkDrawing = drawingFiles.length > 0;
  saveDrawingBtn.style.display = (canBulkDrawing && 'showDirectoryPicker' in window) ? '' : 'none';
  zipDrawingBtn.style.display = canBulkDrawing ? '' : 'none';

  // 修正依頼ファイルエリア: file_type=revision OR (model_3d && review_status=revision)
  const allRevisionFiles = allFiles.filter(f =>
    REVISION_TYPES.includes(f.file_type) ||
    (MODEL_TYPES.includes(f.file_type) && f.review_status === 'revision')
  );
  const revisionCard = document.getElementById('revisionFileCard');
  if (allRevisionFiles.length > 0) {
    revisionCard.style.display = '';
    renderFileSection(document.getElementById('revisionFileArea'), allRevisionFiles, {
      canDelete: isInternalAdmin(user) || isModeler(user),
    });
  } else {
    revisionCard.style.display = 'none';
  }

  // 管理者検査バーのボタン状態を更新
  updateAdminReviewBarState();

  // 全ロール共通: フォルダごと保存 / zip一括ダウンロード
  // 発注者だけでなくHaLSpace（社内管理者）とPT.HILANO LCZ INDONESIA（モデラー）も、
  // 自分の画面に出ているファイルをまとめて取得できる（対象は visibleModelFilesForBulk()）。
  const saveFolderBtn = document.getElementById('saveFolderBtn');
  const zipAllBtn      = document.getElementById('zipAllBtn');
  const canBulkDownload = visibleModelFiles.length > 0;
  saveFolderBtn.style.display = (canBulkDownload && 'showDirectoryPicker' in window) ? '' : 'none';
  zipAllBtn.style.display = canBulkDownload ? '' : 'none';
  updateSectionMeta();

  /* 図面・参考資料の追加（全ロール共通、ファイル/フォルダ両対応）*/
  const uploadDrawingBtn = document.getElementById('uploadDrawingBtn');
  const uploadDrawingMenu = document.getElementById('uploadDrawingMenu');
  if (uploadDrawingBtn && !uploadDrawingBtn.dataset.bound) {
    uploadDrawingBtn.dataset.bound = '1';
    uploadDrawingBtn.addEventListener('click', e => {
      e.stopPropagation();
      uploadDrawingMenu.classList.toggle('open');
    });
    document.getElementById('uploadDrawingMenuFile').addEventListener('click', () => {
      uploadDrawingMenu.classList.remove('open');
      document.getElementById('drawingFileInput').click();
    });
    document.getElementById('uploadDrawingMenuFolder').addEventListener('click', () => {
      uploadDrawingMenu.classList.remove('open');
      document.getElementById('drawingFolderInput').click();
    });
    document.getElementById('uploadDrawingMenuWn').addEventListener('click', () => {
      uploadDrawingMenu.classList.remove('open');
      openWnPicker({ onConfirm: attachWnFilesAndRefresh });
    });
    document.addEventListener('click', () => uploadDrawingMenu.classList.remove('open'));
  }

  const drawingInput = document.getElementById('drawingFileInput');
  if (drawingInput && !drawingInput.dataset.bound) {
    drawingInput.dataset.bound = '1';
    drawingInput.addEventListener('change', async e => {
      const items = Array.from(e.target.files).map(f => ({ file: f, relativePath: '' }));
      e.target.value = '';
      if (!items.length) return;
      await uploadDrawingItemsAndRefresh(items);
    });
  }

  const drawingFolderInput = document.getElementById('drawingFolderInput');
  if (drawingFolderInput && !drawingFolderInput.dataset.bound) {
    drawingFolderInput.dataset.bound = '1';
    drawingFolderInput.addEventListener('change', async e => {
      const items = filesFromDirectoryInput(e.target);
      e.target.value = '';
      if (!items.length) return;
      await uploadDrawingItemsAndRefresh(items);
    });
  }

  /* アップロードボタン: クリックで「ファイルを選択/フォルダを選択」メニューを開閉 */
  const uploadModelBtn = document.getElementById('uploadModelBtn');
  const uploadModelMenu = document.getElementById('uploadModelMenu');
  if (uploadModelBtn && !uploadModelBtn.dataset.bound) {
    uploadModelBtn.dataset.bound = '1';
    uploadModelBtn.addEventListener('click', e => {
      e.stopPropagation();
      uploadModelMenu.classList.toggle('open');
    });
    document.getElementById('uploadModelMenuFile').addEventListener('click', () => {
      uploadModelMenu.classList.remove('open');
      document.getElementById('modelFileInput').click();
    });
    document.getElementById('uploadModelMenuFolder').addEventListener('click', () => {
      uploadModelMenu.classList.remove('open');
      document.getElementById('modelFolderInput').click();
    });
    document.addEventListener('click', () => uploadModelMenu.classList.remove('open'));
  }

  /* モデラー用ファイルアップロード（アップロードボタンから直接追加する場合）*/
  const modelInput = document.getElementById('modelFileInput');
  if (modelInput && !modelInput.dataset.bound) {
    modelInput.dataset.bound = '1';
    modelInput.addEventListener('change', async e => {
      const items = Array.from(e.target.files).map(f => ({ file: f, relativePath: '' }));
      e.target.value = '';
      if (!items.length) return;
      await uploadModelItemsAndRefresh(items);
    });
  }

  const modelFolderInput = document.getElementById('modelFolderInput');
  if (modelFolderInput && !modelFolderInput.dataset.bound) {
    modelFolderInput.dataset.bound = '1';
    modelFolderInput.addEventListener('change', async e => {
      const picked = filesFromDirectoryInput(e.target);
      e.target.value = '';
      if (!picked.length) return;
      const items = await pickFromFolderModal(picked);
      if (!items?.length) return;
      await uploadModelItemsAndRefresh(items);
    });
  }

  bindModelDropZone();

  const saveFolderBtnEl = document.getElementById('saveFolderBtn');
  if (saveFolderBtnEl && !saveFolderBtnEl.dataset.bound) {
    saveFolderBtnEl.dataset.bound = '1';
    saveFolderBtnEl.addEventListener('click', () =>
      saveFilesToLocalFolder(visibleModelFilesForBulk()));
  }

  const zipAllBtnEl = document.getElementById('zipAllBtn');
  if (zipAllBtnEl && !zipAllBtnEl.dataset.bound) {
    zipAllBtnEl.dataset.bound = '1';
    zipAllBtnEl.addEventListener('click', () => downloadFilesAsZip(visibleModelFilesForBulk()));
  }

  const saveDrawingBtnEl = document.getElementById('saveDrawingFolderBtn');
  if (saveDrawingBtnEl && !saveDrawingBtnEl.dataset.bound) {
    saveDrawingBtnEl.dataset.bound = '1';
    saveDrawingBtnEl.addEventListener('click', () =>
      saveFilesToLocalFolder(drawingFilesForBulk(), 'drawingFolderSaveProgress'));
  }

  const zipDrawingBtnEl = document.getElementById('zipDrawingAllBtn');
  if (zipDrawingBtnEl && !zipDrawingBtnEl.dataset.bound) {
    zipDrawingBtnEl.dataset.bound = '1';
    zipDrawingBtnEl.addEventListener('click', () => downloadFilesAsZip(drawingFilesForBulk()));
  }
}

/* 3Dモデル・制作データを追加できるか（アップロードボタンとドロップ受付で共通） */
function canUploadModelNow() {
  return (isModeler(user) || isInternalAdmin(user))
    && MODEL_UPLOAD_STATUSES.includes(project.status);
}

/* 3Dモデル・制作データカードへのドラッグ&ドロップ。ファイル・フォルダを複数まとめて
   受け付ける（フォルダ選択ダイアログは1回1フォルダしか選べないため、複数フォルダはこちら）。
   フォルダ構造は collectDroppedItems が relativePath に保持するので、ボタンから
   フォルダを選んだときと同じ形で登録される。
   権限・ステータスはドロップのたびに判定する（renderFiles 後に案件ステータスが変わるため） */
function bindModelDropZone() {
  const card = document.getElementById('modelFileCard');
  if (!card || card.dataset.dropBound) return;
  card.dataset.dropBound = '1';

  // 子要素をまたぐたびに dragenter/dragleave が対で飛ぶので、深さで出入りを数える
  let depth = 0;
  const isFileDrag = e => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const reset = () => { depth = 0; card.classList.remove('dragover'); };

  card.addEventListener('dragenter', e => {
    if (!isFileDrag(e) || !canUploadModelNow()) return;
    e.preventDefault();
    depth++;
    card.classList.add('dragover');
  });
  card.addEventListener('dragover', e => {
    if (!isFileDrag(e) || !canUploadModelNow()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  card.addEventListener('dragleave', () => {
    if (depth === 0) return;
    if (--depth === 0) card.classList.remove('dragover');
  });
  card.addEventListener('drop', async e => {
    if (!isFileDrag(e) || !canUploadModelNow()) return;
    e.preventDefault();
    reset();
    const items = await collectDroppedItems(e.dataTransfer);
    if (!items.length) {
      showToast('アップロードできるファイルがありませんでした', 'warning');
      return;
    }
    await uploadModelItemsAndRefresh(items);
  });
  // カード外でドロップ/キャンセルされたときにオーバーレイが残らないように
  window.addEventListener('dragend', reset);
  window.addEventListener('drop', reset);
}

/* フォルダ選択ダイアログで選ばれたフォルダの中身（直下のフォルダ・ファイル）を一覧にし、
   アップロードするものを複数選ばせる。OSのダイアログは1回1フォルダしか選べないため、
   複数フォルダは「それらが入っている親フォルダ」を選んでもらい、ここで絞り込む。
   直下のフォルダを選んだ場合は親フォルダ名を外した相対パスで登録する
   （親フォルダ名が余計な階層として付かず、各フォルダを個別に選んだのと同じ形になる）。
   選んだフォルダ自体を上げたいとき（従来の1フォルダ選択）は先頭の「フォルダごと」行を使う。
   キャンセル時は null を返す */
function pickFromFolderModal(items) {
  const modal   = document.getElementById('folderPickModal');
  const listEl  = document.getElementById('folderPickList');
  const allCb   = document.getElementById('folderPickAll');
  const okBtn   = document.getElementById('folderPickOk');
  const rootName = (items[0].relativePath || '').split('/')[0];
  document.getElementById('folderPickRoot').textContent = rootName;

  // 直下のエントリごとにまとめる（key: 'd:名前' = フォルダ / 'f:名前' = 直下のファイル）
  const groups = new Map();
  for (const item of items) {
    const parts = item.relativePath.split('/');
    const isDir = parts.length > 2;
    const key = (isDir ? 'd:' : 'f:') + parts[1];
    if (!groups.has(key)) groups.set(key, { name: parts[1], isDir, items: [], size: 0 });
    const g = groups.get(key);
    g.items.push(item);
    g.size += item.file.size;
  }
  const entries = [...groups.entries()].sort(([a, ga], [b, gb]) =>
    (ga.isDir === gb.isDir ? ga.name.localeCompare(gb.name, 'ja') : (ga.isDir ? -1 : 1)));
  const totalSize = items.reduce((s, it) => s + it.file.size, 0);
  const hasDir = entries.some(([, g]) => g.isDir);

  listEl.innerHTML = `
    <li class="fp-self"><label>
      <input type="checkbox" class="fp-cb-self" ${hasDir ? '' : 'checked'}>
      <i class="fa-solid fa-folder-open"></i>
      <span class="fp-name">「${escapeHtml(rootName)}」フォルダごとアップロード</span>
      <span class="fp-meta">${items.length}件 · ${formatBytes(totalSize)}</span>
    </label></li>
    ${entries.map(([key, g]) => `
      <li><label>
        <input type="checkbox" class="fp-cb" data-key="${escapeHtml(key)}">
        <i class="fa-solid ${g.isDir ? 'fa-folder' : 'fa-file'}"></i>
        <span class="fp-name">${escapeHtml(g.name)}</span>
        <span class="fp-meta">${g.isDir ? `${g.items.length}件 · ` : ''}${formatBytes(g.size)}</span>
      </label></li>`).join('')}`;

  const selfCb = listEl.querySelector('.fp-cb-self');
  const cbs = [...listEl.querySelectorAll('.fp-cb')];
  const refresh = () => {
    const n = cbs.filter(cb => cb.checked).length;
    allCb.checked = n > 0 && n === cbs.length;
    allCb.indeterminate = n > 0 && n < cbs.length;
    okBtn.disabled = !selfCb.checked && n === 0;
    okBtn.innerHTML = selfCb.checked
      ? '<i class="fa-solid fa-upload"></i> フォルダごとアップロード'
      : `<i class="fa-solid fa-upload"></i> ${n ? `選択した${n}件を` : ''}アップロード`;
  };
  // 「フォルダごと」と個別選択は排他（両方入ると同じファイルが二重に上がるため）
  selfCb.addEventListener('change', () => {
    if (selfCb.checked) cbs.forEach(cb => { cb.checked = false; });
    refresh();
  });
  cbs.forEach(cb => cb.addEventListener('change', () => {
    if (cb.checked) selfCb.checked = false;
    refresh();
  }));
  allCb.onchange = () => {
    cbs.forEach(cb => { cb.checked = allCb.checked; });
    if (allCb.checked) selfCb.checked = false;
    refresh();
  };
  refresh();
  modal.classList.remove('hidden');

  return new Promise(resolve => {
    const close = result => {
      modal.classList.add('hidden');
      okBtn.onclick = null;
      document.getElementById('folderPickCancel').onclick = null;
      document.getElementById('folderPickClose').onclick = null;
      resolve(result);
    };
    document.getElementById('folderPickCancel').onclick = () => close(null);
    document.getElementById('folderPickClose').onclick = () => close(null);
    okBtn.onclick = () => {
      if (selfCb.checked) return close(items);
      const picked = [];
      cbs.filter(cb => cb.checked).forEach(cb => {
        const g = groups.get(cb.dataset.key);
        g.items.forEach(it => picked.push({
          file: it.file,
          relativePath: g.isDir ? it.relativePath.split('/').slice(1).join('/') : '',
        }));
      });
      close(picked);
    };
  });
}

/* 3Dデータをアップロードする。モデラーは検査依頼前(pending)のまま画面へ反映するが、
   HaLSpace側（社内管理者・運営）が追加した場合はバックエンドが即座に納品済みとして登録する */
async function uploadModelItemsAndRefresh(items) {
  const panel = createUploadProgressPanel('3Dデータをアップロード中');
  let uploaded, errors;
  try {
    ({ uploaded, errors } = await uploadItems(projId, items, {
      fileType: 'model_3d',
      onProgress: panel.onProgress,
    }));
  } finally {
    panel.close();
  }
  if (uploaded.length) {
    project.files = [...(project.files ?? []), ...uploaded];
    renderFiles();
    // HaLSpace側は既存フォルダに追加すると、そのフォルダの状態に揃えて登録される
    // （バックエンドの initialReviewAttrsFor）ため、実際に付いたステータスで案内する
    const statusLabel = REVIEW_STATUS_META[uploaded[0]?.review_status]?.label;
    const msg = isInternalAdmin(user) && statusLabel
      ? `${uploaded.length}件のファイルを「${statusLabel}」として追加しました`
      : `${uploaded.length}件のファイルをアップロードしました`;
    showToast(msg, 'success');
  }
  if (errors.length) {
    showToast(`アップロードに失敗しました: ${summarizeFileNames(errors)}`, 'danger');
  }
}

/* 図面・参考資料の拡張子からfile_typeを判定 */
function resolveDrawingFileType(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  return ['dxf', 'dwg'].includes(ext) ? 'drawing_dxf'
       : ext === 'pdf'                ? 'drawing_pdf'
       : 'reference';
}

/* 図面・参考資料をアップロードし、画面へ反映する */
async function uploadDrawingItemsAndRefresh(items) {
  const panel = createUploadProgressPanel('ファイルをアップロード中');
  let uploaded, errors;
  try {
    ({ uploaded, errors } = await uploadItems(projId, items, {
      fileType: item => resolveDrawingFileType(item.file),
      onProgress: panel.onProgress,
    }));
  } finally {
    panel.close();
  }
  if (uploaded.length) {
    project.files = [...(project.files ?? []), ...uploaded];
    renderFiles();
    showToast(`${uploaded.length}件のファイルを追加しました`, 'success');
  }
  if (errors.length) {
    showToast(`アップロードに失敗しました: ${summarizeFileNames(errors)}`, 'danger');
  }
}

/* What'sNoから選択されたファイルをプロジェクトの図面・参考資料として紐付け、画面へ反映する */
async function attachWnFilesAndRefresh(wnFiles) {
  const uploaded = [];
  const errors = [];
  for (const wnFile of wnFiles) {
    try {
      const data = await api.post(`/projects/${projId}/files/from-wn`, {
        wn_file_id: wnFile.id,
        file_type: resolveDrawingFileType({ name: wnFile.file_name }),
      });
      if (data?.file?.id) uploaded.push(data.file);
    } catch {
      errors.push(wnFile.file_name);
    }
  }
  if (uploaded.length) {
    project.files = [...(project.files ?? []), ...uploaded];
    renderFiles();
    showToast(`${uploaded.length}件のファイルを追加しました`, 'success');
  }
  if (errors.length) {
    showToast(`What'sNoファイルの追加に失敗しました: ${errors.join(', ')}`, 'danger');
  }
}

/* ログイン中のロールに見えている3Dモデルファイルだけに絞る。
   発注者には「納品済み」ファイル＋（承認後は）検査OKファイル。
   社内管理者にはモデラーが検査依頼していない(pending)ファイルは見せない
   （ガイド行の「検査依頼が届くとここに表示されます」と矛盾しないように揃える）。
   モデラー自身は検査依頼のためpendingも含め全件見える。 */
function filterVisibleModelFiles(modelFiles) {
  if (isClient(user)) {
    return modelFiles.filter(f =>
      f.review_status === 'delivered' ||
      (['approved','delivered'].includes(project.status) && f.review_status === 'ok'));
  }
  if (isInternalAdmin(user)) {
    return modelFiles.filter(f => (f.review_status || 'pending') !== 'pending');
  }
  return modelFiles;
}

/* 図面・参考資料の一覧（一括DL・全体保存の対象）。
   このエリアは全ロールに無条件表示なのでロールによる絞り込みはない */
function drawingFilesForBulk() {
  return (project.files ?? []).filter(f => DRAWING_TYPES.includes(f.file_type));
}

/* 画面に出ている3Dモデルファイル一覧（一括DL・全体保存の対象） */
function visibleModelFilesForBulk() {
  return filterVisibleModelFiles((project.files ?? []).filter(f => MODEL_TYPES.includes(f.file_type)));
}

/* 指定ファイル群をローカルへ直接保存（Chrome/Edge, File System Access API）。
   「選んだ保存先/relative_path...」にそのまま書き込む。プロジェクトコードの階層は挟まない
   （選んだフォルダがそのまま保存先になるので、余計な入れ子ができないようにするため）。*/
async function saveFilesToLocalFolder(files, progressElId = 'modelFolderSaveProgress') {
  if (!files.length) return;

  let rootHandle;
  try {
    /* startIn/id: 初回はデスクトップを開き（直下はChromeが禁止するのでサブフォルダを作って選ぶ）、
       2回目以降は前回選んだ場所を復元する */
    rootHandle = await window.showDirectoryPicker({
      mode: 'readwrite',
      id: 'solid-model-save',
      startIn: 'desktop',
    });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    showToast('保存先フォルダの選択に失敗しました', 'danger');
    return;
  }

  const progressEl = document.getElementById(progressElId);
  const token = sessionStorage.getItem('space_token');
  if (progressEl) progressEl.style.display = '';

  let done = 0;
  for (const f of files) {
    if (progressEl) progressEl.textContent = `${done} / ${files.length} 件保存中: ${f.file_name}`;
    const segs = (f.relative_path || f.file_name).split('/').filter(Boolean);
    let dirHandle = rootHandle;
    for (const seg of segs.slice(0, -1)) {
      dirHandle = await dirHandle.getDirectoryHandle(seg, { create: true });
    }
    try {
      const res = await fetch(`${API_BASE}/files/${f.id}/raw`, {
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const fileHandle = await dirHandle.getFileHandle(segs.at(-1), { create: true });
      const writable = await fileHandle.createWritable();
      await res.body.pipeTo(writable);
    } catch (err) {
      showToast(`${f.file_name} の保存に失敗しました`, 'danger');
    }
    done++;
  }

  if (progressEl) {
    progressEl.textContent = `${done} / ${files.length} 件保存しました`;
    setTimeout(() => { progressEl.style.display = 'none'; }, 4000);
  }
  showToast('フォルダへの保存が完了しました', 'success');
}

/* 指定ファイル群をzipにまとめてダウンロード（サーバー側でrelative_path構造を保持） */
function downloadFilesAsZip(files) {
  if (!files.length) return;
  const token = sessionStorage.getItem('space_token');
  const ids = files.map(f => f.id).join(',');
  const url = `${API_BASE}/projects/${projId}/files/zip?token=${encodeURIComponent(token || '')}&ids=${ids}`;
  const a = document.createElement('a');
  a.href = url;
  a.click();
}

const REVIEW_STATUS_META = {
  pending:   { cls: 'badge-submitted',          label: '検査依頼前' },
  submitted: { cls: 'badge-review_pending',     label: '検査依頼中' },
  ok:        { cls: 'badge-approved',           label: 'OK' },
  revision:  { cls: 'badge-revision_requested', label: '修正依頼' },
  delivered: { cls: 'badge-delivered',          label: '納品済み', icon: 'fa-truck' },
};

/* review_status のバッジ。count を渡すとフォルダ行用に「（N件）」付きで出す */
function reviewBadge(status, count = null) {
  const m = REVIEW_STATUS_META[status];
  if (!m) return '';
  const icon = m.icon ? `<i class="fa-solid ${m.icon}" style="margin-right:3px;"></i>` : '';
  return `<span class="badge ${m.cls}" style="font-size:11px;margin-right:4px;">${icon}${m.label}${count === null ? '' : `（${count}件）`}</span>`;
}

function fileDirOf(f) {
  return f.relative_path ? f.relative_path.split('/').slice(0, -1).join('/') : '';
}

function fileTopDirOf(f) {
  return f.relative_path ? f.relative_path.split('/')[0] : null;
}

/* トップレベルフォルダ数（フォルダに属さない単発ファイルは1件として数える）。
   renderFileSection() のフォルダ分けと同じ数え方に揃える */
function countTopLevelFolders(files) {
  const tops = new Set();
  let rootCount = 0;
  files.forEach(f => {
    const top = fileTopDirOf(f);
    if (top) tops.add(top); else rootCount++;
  });
  return tops.size + rootCount;
}

/* ── 一覧の表示状態（3秒ポーリングによる再描画をまたいで保持する） ── */
/* フォルダ行の開閉状態（area.id::トップフォルダ名 をキー。初期値は折りたたみ） */
const expandedFolderKeys = new Set();
/* 一括操作の選択状態（ファイルID） */
const selectedFileIds = new Set();
/* 3Dモデルエリアの状態フィルタ（null＝絞り込みなし） */
let modelStatusFilter = null;
/* ⋯メニューを開いている間は自動更新の再描画を保留する */
let pendingFileRerender = false;
/* 一括処理の実行中フラグ（多重実行の防止） */
let bulkBusy = false;

/* 現在のユーザー・プロジェクト状況で出せる検査操作の種別。
   一覧・⋯メニュー・一括バーがすべてこの判定を共有する */
function currentReviewOpts() {
  // 対象ステータスはアップロード可能範囲（MODEL_UPLOAD_STATUSES）と同じ。
  // 納品完了後にモデラーが手直しデータを追加したとき、そのファイルの検査依頼と
  // 管理者の検査・納品が同じ画面で完結するように、納品完了後も開けておく。
  // 納品済み案件に検査依頼が出るとバックエンドが案件を「手直し中」へ切り替え、
  // 手直しデータを全件納品すると「納品完了」へ戻る。納品済みファイル自体は確定状態なので
  // ボタンは出るが fileReviewActions で理由付きの無効になる
  return {
    // 管理者はファイル単位の検査・納品が可能
    showAdminBtns: isInternalAdmin(user) && MODEL_UPLOAD_STATUSES.includes(project.status),
    // モデラーはファイル単位で検査依頼が可能
    showModelerBtns: isModeler(user) && MODEL_UPLOAD_STATUSES.includes(project.status),
  };
}

/* アクション種別 → 遷移先の review_status */
const ACTION_TARGET_STATUS = {
  ok: 'ok', revision: 'revision', deliver: 'delivered',
  // rework は「手直し」ボタン（納品済みファイルを個別に修正対象へ戻す）。
  // 遷移先は revision と同じ review_status を使う（モデラー側の再提出フローをそのまま流用するため）
  rework: 'revision',
  reopen: 'submitted', request: 'submitted', cancel: 'pending',
};

/* 実行後のトースト（1件のときはファイル名、複数のときは件数を差し込む） */
const ACTION_TOAST = {
  ok:       { type: 'success', msg: t => `${t}を検査OKにしました` },
  revision: { type: 'warning', msg: t => `${t}を修正依頼にしました` },
  deliver:  { type: 'success', msg: t => `${t}を納品しました。発注者に公開されます。` },
  rework:   { type: 'warning', msg: t => `${t}を手直し対象にしました。発注者には表示されなくなります。` },
  reopen:   { type: 'warning', msg: t => `${t}の検査結果を取り消し、検査待ちに戻しました` },
  request:  { type: 'success', msg: t => `${t}の検査を依頼しました` },
  cancel:   { type: 'warning', msg: t => `${t}の検査依頼を取り消しました` },
};

/* 一括アクションバーのボタン定義（key は fileReviewActions と対応） */
const BULK_ACTIONS = {
  ok:       { icon: 'fa-check',       label: '検査OK',   cls: 'btn-success' },
  revision: { icon: 'fa-rotate-left', label: '修正依頼', cls: 'btn-outline' },
  deliver:  { icon: 'fa-truck',       label: '納品',     cls: 'btn-primary' },
  // 納品完了後に発注者要望・不具合が見つかったファイルを個別に指定するボタン。
  // 「納品」の隣に置く（案件全体を手直し中にする「手直しを開始する」バーとは別入口）
  rework:   { icon: 'fa-wrench',      label: '手直し',   cls: 'btn-rework' },
  request:  { icon: 'fa-paper-plane', label: '検査依頼', cls: 'btn-success' },
  cancel:   { icon: 'fa-xmark',       label: '依頼取消', cls: 'btn-outline' },
};

/* ファイル1件に対する検査アクションを、実行可否と「できない理由」付きで列挙する。
   ボタンを消さずに理由を見せるため、実行できないものも reason 付きで返す */
function fileReviewActions(f, { showAdminBtns = false, showModelerBtns = false } = {}) {
  const st = f.review_status || 'pending';
  const acts = [];
  const add = (key, icon, label, enabled, reason) =>
    acts.push({ key, icon, label, enabled, reason });

  if (showAdminBtns) {
    add('ok', 'fa-check', '検査OKにする',
      ['submitted','revision'].includes(st),
      st === 'pending' ? 'モデラーがまだ検査依頼していません'
      : st === 'ok'    ? 'すでに検査OKです'
      :                  '納品済みのため変更できません');
    add('revision', 'fa-rotate-left', '修正依頼にする',
      ['submitted','ok'].includes(st),
      st === 'pending'    ? 'モデラーがまだ検査依頼していません'
      : st === 'revision' ? 'すでに修正依頼中です'
      : st === 'delivered' ? '納品済みのため変更できません（手直しは「手直し」から）'
      :                     '納品済みのため変更できません');
    add('deliver', 'fa-truck', '発注者へ納品する',
      st === 'ok',
      st === 'delivered' ? 'すでに納品済みです' : '検査OKにすると納品できます');
    // 納品後の発注者要望・不具合対応。納品済みファイルだけに出す（fileReviewActions と
    // バックエンドFileController::updateReviewStatusの許可条件を揃えること）
    add('rework', 'fa-wrench', '手直しにする',
      st === 'delivered',
      '納品済みのファイルのみ手直しにできます');
    add('reopen', 'fa-arrow-rotate-left', '検査結果を取り消す',
      ['ok','revision'].includes(st),
      st === 'delivered' ? '納品済みのため取り消せません' : '取り消せる検査結果がありません');
  }
  if (showModelerBtns) {
    add('request', 'fa-paper-plane', '検査を依頼する',
      ['pending','revision'].includes(st),
      st === 'submitted' ? 'すでに検査依頼中です'
      : st === 'delivered' ? '納品済みです' : '検査が完了しています');
    add('cancel', 'fa-xmark', '検査依頼を取り消す',
      st === 'submitted',
      st === 'pending' ? 'まだ検査依頼していません'
      : st === 'delivered' ? '納品済みです' : '検査が完了しています');
  }
  return acts;
}

/* そのロールが指定ステータスへ戻せるか（「元に戻す」を出せるかの判定）。
   モデラーはサーバー側で pending / submitted 以外に変更できない */
function canSetStatus(status, opts) {
  if (opts.showAdminBtns)   return status !== 'delivered';
  if (opts.showModelerBtns) return ['pending','submitted'].includes(status);
  return false;
}

/* viewer.html の OFFICE_KIND と揃えること */
const OFFICE_PREVIEW_EXTS = ['xlsx', 'xlsm', 'xls', 'csv', 'docx', 'docm', 'doc', 'pptx', 'pptm', 'ppt'];

/* ファイル一覧の並び順。同じフォルダの中では STL・STEP → PDF → 3D PDF（名前が「3D.PDF」で終わるもの）
   → その他（SLDPRT 等）の順に上へ並べ、同じ種類どうしは名前順。
   3D PDF は中身を読まないと判定できないので、一覧ではファイル名で見分ける。
   サブフォルダの中身がばらけないよう、まずフォルダのパスで分ける */
const FILE_LIST_EXT_RANK = { stl: 0, step: 0, stp: 0, pdf: 1 };
function compareFilesForList(a, b) {
  const dirOf = f => {
    const p = f.relative_path || '';
    const i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(0, i) : '';
  };
  const rankOf = f => {
    const name = f.file_name || '';
    if (/3d\.pdf$/i.test(name)) return 2;
    return FILE_LIST_EXT_RANK[name.split('.').pop().toLowerCase()] ?? 3;
  };
  return dirOf(a).localeCompare(dirOf(b))
    || rankOf(a) - rankOf(b)
    || (a.file_name || '').localeCompare(b.file_name || '');
}

function renderFileSection(area, files, opts = {}) {
  const {
    canDelete = false, showAdminBtns = false, showModelerBtns = false,
    selectable = false, emptyMsg = 'ファイルがありません', canUploadToFolder = false,
    saveProgressId = 'modelFolderSaveProgress', folderNotes: showFolderNotes = false,
  } = opts;

  if (!files.length) {
    area.innerHTML = `<p style="color:var(--muted);padding:12px 0;font-size:13px;">${emptyMsg}</p>`;
    return;
  }

  // トップレベルフォルダ単位でまとめる。フォルダに属さない単発アップロードはそのまま並べる
  const rootFiles = [];
  const folderGroups = new Map(); // topDir -> files[]
  files.forEach(f => {
    const top = fileTopDirOf(f);
    if (!top) { rootFiles.push(f); return; }
    if (!folderGroups.has(top)) folderGroups.set(top, []);
    folderGroups.get(top).push(f);
  });
  rootFiles.sort(compareFilesForList);
  folderGroups.forEach(list => list.sort(compareFilesForList));
  const folderEntries = [...folderGroups.entries()];

  function renderFileItem(f, indentPx) {
    const ext = f.file_name.split('.').pop().toLowerCase();
    const canPreview = ['pdf', 'dxf', 'dwg', 'stl', 'stp', 'step', ...OFFICE_PREVIEW_EXTS].includes(ext);
    const name  = escapeHtml(f.file_name);
    const isSel = selectedFileIds.has(f.id);
    // アップロード日時（APIは Y-m-d H:i 形式の文字列で返す）
    const uploadedAt = f.created_at ? ` · ${escapeHtml(f.created_at)}` : '';

    // 検査依頼前（pending）バッジは3Dモデルエリア（検査対象）でのみ表示
    const badge = (f.review_status === 'pending' || !f.review_status)
      ? ((showAdminBtns || showModelerBtns) ? reviewBadge('pending') : '')
      : reviewBadge(f.review_status);

    // バッジ横の検査者・依頼者表示（誰がいつ操作したか）
    const reviewMetaText = f.review_status === 'submitted'
      ? (f.review_requested_by_name ? `依頼: ${escapeHtml(f.review_requested_by_name)} ${f.review_requested_at || ''}` : '')
      : (['ok', 'revision', 'delivered'].includes(f.review_status) && f.reviewed_by_name
          ? `検査: ${escapeHtml(f.reviewed_by_name)} ${f.reviewed_at || ''}` : '');
    const reviewMeta = reviewMetaText
      ? `<div style="font-size:11px;color:var(--muted);margin-top:2px;">${reviewMetaText}</div>`
      : '';

    // 検査アクションは「⋯」メニューに集約する（行に3ボタン並べると
    // フォルダ行と重複して押し分けが分からなくなるため）。
    // 実行できない項目も消さず、その場に理由を出す
    const menuItems = fileReviewActions(f, { showAdminBtns, showModelerBtns }).map(a => `
      <button type="button" class="row-menu-item file-action-item"
              data-file-id="${f.id}" data-action="${a.key}" ${a.enabled ? '' : 'disabled'}>
        <i class="fa-solid ${a.icon}"></i>
        <span>${a.label}${a.enabled ? '' : `<span class="row-menu-item-reason">${a.reason}</span>`}</span>
      </button>`).join('');
    const deleteItem = canDelete ? `
      ${menuItems ? '<div class="row-menu-sep"></div>' : ''}
      <button type="button" class="row-menu-item is-danger file-delete-btn"
              data-file-id="${f.id}" data-file-name="${name}">
        <i class="fa-solid fa-trash"></i><span>このファイルを削除</span>
      </button>` : '';
    const rowMenu = (menuItems || deleteItem) ? `
      <div class="row-menu-wrap">
        <button type="button" class="row-menu-btn" title="その他の操作" aria-label="その他の操作">
          <i class="fa-solid fa-ellipsis"></i>
        </button>
        <div class="row-menu">${menuItems}${deleteItem}</div>
      </div>` : '';

    return `
    <div class="upload-file-item${isSel ? ' is-selected' : ''}" data-file-id="${f.id}" style="margin-left:${indentPx}px;">
      ${selectable ? `<input type="checkbox" class="file-select-cb" data-file-id="${f.id}"
              ${isSel ? 'checked' : ''} aria-label="このファイルを選択">` : ''}
      <div class="file-item-main">
        ${window.FileThumbs ? FileThumbs.slot(f, getFileIcon(f.file_name)) : getFileIcon(f.file_name)}
        <div class="file-item-info">
          <div class="file-item-name">${name}</div>
          <div style="font-size:12px;color:var(--muted);">
            ${TYPE_LABEL[f.file_type]||f.file_type||'ファイル'} · ${formatBytes(f.file_size)} · ${escapeHtml(f.uploaded_by_name||f.uploaded_by||'')}${uploadedAt}
          </div>
          ${reviewMeta}
        </div>
      </div>
      <div class="file-item-actions">
        ${badge}
        ${typeof wnSendRowBtn === 'function' ? wnSendRowBtn(f) : ''}
        ${canPreview ? `<button class="file-preview-btn" data-file-id="${f.id}" title="プレビュー">
          <i class="fa-solid fa-eye"></i>
        </button>` : ''}
        <button class="btn btn-ghost btn-sm file-download-btn" data-file-id="${f.id}"
                data-file-name="${name}" title="ダウンロード">
          <i class="fa-solid fa-download"></i>
        </button>
        ${rowMenu}
      </div>
    </div>`;
  }

  /* フォルダ内は、トップフォルダより下のサブパスごとに見出し（非開閉）を挟んで表示 */
  function renderFolderBody(topDir, groupFiles) {
    let prevSub = null;
    return groupFiles.map(f => {
      const fullDir = fileDirOf(f);
      const subDir = fullDir.length > topDir.length ? fullDir.slice(topDir.length + 1) : '';
      const depth = subDir ? subDir.split('/').length : 0;
      let subHeader = '';
      if (subDir !== prevSub) {
        prevSub = subDir;
        if (subDir) {
          subHeader = `<div class="file-tree-subdir" style="padding-left:${depth * 18}px;">
            <i class="fa-solid fa-folder"></i>${escapeHtml(subDir)}
          </div>`;
        }
      }
      return subHeader + renderFileItem(f, (depth + 1) * 18);
    }).join('');
  }

  let html = rootFiles.map(f => renderFileItem(f, 0)).join('');

  html += folderEntries.map(([topDir, groupFiles], idx) => {
    const isOpen = expandedFolderKeys.has(`${area.id}::${topDir}`);
    const totalSize = groupFiles.reduce((s, f) => s + (f.file_size || 0), 0);

    // フォルダ内の検査状況をまとめたバッジ（状態ごとに件数を表示）
    const statusCounts = {};
    groupFiles.forEach(f => {
      const s = f.review_status || 'pending';
      statusCounts[s] = (statusCounts[s] || 0) + 1;
    });
    // 折りたたんだままでも「自分が対応すべき件数」が読めるようにする。
    // 要対応チップに含めた状態はバッジ側から外し、同じ件数を二重に出さない
    const attentionStatuses = showAdminBtns   ? ['submitted']
                            : showModelerBtns ? ['pending', 'revision']
                            : [];
    const attentionCount = attentionStatuses.reduce((n, s) => n + (statusCounts[s] || 0), 0);
    const attention = attentionCount
      ? `<span class="folder-attention"><i class="fa-solid fa-circle-exclamation"></i>要対応 ${attentionCount}件</span>`
      : '';

    const folderBadges = (showAdminBtns || showModelerBtns)
      ? ['submitted', 'revision', 'ok', 'delivered', 'pending']
          .filter(s => statusCounts[s] && !(attentionCount && attentionStatuses.includes(s)))
          .map(s => reviewBadge(s, statusCounts[s])).join('')
      : '';

    const ids = groupFiles.map(f => f.id);
    const selectedCount = ids.filter(id => selectedFileIds.has(id)).length;

    return `
    <div class="file-tree-group">
      <div class="file-tree-folder-row${selectedCount ? ' is-selected' : ''}" data-folder-idx="${idx}">
        ${selectable ? `<input type="checkbox" class="file-select-cb folder-select-cb"
                data-folder-idx="${idx}" data-file-ids="${ids.join(',')}"
                ${selectedCount === ids.length ? 'checked' : ''} aria-label="このフォルダのファイルをすべて選択">` : ''}
        <i class="fa-solid ${isOpen ? 'fa-chevron-down' : 'fa-chevron-right'} folder-toggle-icon"></i>
        <i class="fa-solid fa-folder" style="color:var(--accent);"></i>
        <div class="file-tree-folder-name">${escapeHtml(topDir)}</div>
        ${attention}
        ${folderBadges}
        <span class="file-tree-folder-meta">${groupFiles.length}件 · ${formatBytes(totalSize)}</span>
        <button class="btn btn-ghost btn-sm folder-save-btn tooltip-hint" data-folder-idx="${idx}"
                data-tooltip="クリック後に表示されるフォルダ選択画面で、デスクトップ・ドキュメント・ダウンロード自体は選択できません。その中のサブフォルダ（または新規作成したフォルダ）を選んでください。"
                style="${'showDirectoryPicker' in window ? '' : 'display:none;'}">
          <i class="fa-solid fa-folder-tree"></i>
        </button>
        <button class="btn btn-ghost btn-sm folder-zip-btn" data-folder-idx="${idx}"
                title="このフォルダをzipダウンロード">
          <i class="fa-solid fa-file-zipper"></i>
        </button>
        ${typeof wnSendFolderBtn === 'function' ? wnSendFolderBtn(ids) : ''}
        ${canUploadToFolder ? `
        <button class="btn btn-ghost btn-sm folder-add-btn" data-folder-idx="${idx}"
                title="このフォルダにファイルを追加">
          <i class="fa-solid fa-plus"></i>
        </button>` : ''}
        ${showFolderNotes ? renderFolderNoteCell(topDir) : ''}
      </div>
      <div class="file-tree-group-body" style="display:${isOpen ? '' : 'none'};">
        ${renderFolderBody(topDir, groupFiles)}
      </div>
    </div>`;
  }).join('');

  area.innerHTML = html;
  syncFolderCheckboxes(area);
  // PDF / STL / STEP のサムネイル（まだ無いものは画面に入ったときに作る）
  if (window.FileThumbs) FileThumbs.fill(area, files);
  // サムネイルを押したらプレビューを開く（目のボタンと同じ）
  area.querySelectorAll('.file-thumb-slot').forEach(el => {
    el.addEventListener('click', () => el.closest('.upload-file-item')?.querySelector('.file-preview-btn')?.click());
  });
  if (showFolderNotes) layoutFolderNoteCells();

  // フォルダ行の開閉トグル（チェックボックス・ボタンのクリックは伝播させない）
  area.querySelectorAll('.file-tree-folder-row').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('button') || e.target.closest('input')
          || e.target.closest('.folder-note-cell')) return;
      const [topDir] = folderEntries[Number(row.dataset.folderIdx)];
      const key = `${area.id}::${topDir}`;
      const body = row.nextElementSibling;
      const icon = row.querySelector('.folder-toggle-icon');
      if (expandedFolderKeys.has(key)) {
        expandedFolderKeys.delete(key);
        body.style.display = 'none';
        icon.classList.replace('fa-chevron-down', 'fa-chevron-right');
      } else {
        expandedFolderKeys.add(key);
        body.style.display = '';
        icon.classList.replace('fa-chevron-right', 'fa-chevron-down');
      }
    });
  });

  // フォルダ単位の保存・zipダウンロード
  area.querySelectorAll('.folder-save-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const [, groupFiles] = folderEntries[Number(btn.dataset.folderIdx)];
      saveFilesToLocalFolder(groupFiles, saveProgressId);
    });
  });
  area.querySelectorAll('.folder-zip-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const [, groupFiles] = folderEntries[Number(btn.dataset.folderIdx)];
      downloadFilesAsZip(groupFiles);
    });
  });

  // フォルダへの追加アップロード（HaLSpace側が既存フォルダに補足データを足す用）。
  // 選択したファイルは topDir/ファイル名 の relative_path で登録し、既存ファイルと
  // 同じフォルダに属させる（review_statusはバックエンドがフォルダ内の既存ファイルに揃える）
  area.querySelectorAll('.folder-add-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const [topDir] = folderEntries[Number(btn.dataset.folderIdx)];
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.style.display = 'none';
      input.addEventListener('change', async () => {
        const items = Array.from(input.files).map(f => ({ file: f, relativePath: `${topDir}/${f.name}` }));
        input.remove();
        if (!items.length) return;
        await uploadModelItemsAndRefresh(items);
      });
      document.body.appendChild(input);
      input.click();
    });
  });

  // 選択チェックボックス（ファイル単位／フォルダ単位）
  area.querySelectorAll('.file-select-cb[data-file-id]').forEach(cb => {
    cb.addEventListener('change', () => {
      const id = Number(cb.dataset.fileId);
      if (cb.checked) selectedFileIds.add(id); else selectedFileIds.delete(id);
      refreshSelectionUI();
    });
  });
  area.querySelectorAll('.folder-select-cb').forEach(cb => {
    cb.addEventListener('change', () => {
      const ids = (cb.dataset.fileIds || '').split(',').filter(Boolean).map(Number);
      ids.forEach(id => cb.checked ? selectedFileIds.add(id) : selectedFileIds.delete(id));
      refreshSelectionUI();
    });
  });

  // 「⋯」メニューの開閉
  area.querySelectorAll('.row-menu-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const wrap = btn.closest('.row-menu-wrap');
      const willOpen = !wrap.classList.contains('open');
      closeAllRowMenus();
      if (!willOpen) return;
      wrap.classList.add('open');
      // 画面下部の行では上向きに開く
      const menu = wrap.querySelector('.row-menu');
      menu.classList.remove('drop-up');
      if (menu.getBoundingClientRect().bottom > window.innerHeight - 8) {
        menu.classList.add('drop-up');
      }
    });
  });

  // 「⋯」メニュー内の検査アクション
  area.querySelectorAll('.file-action-item:not([disabled])').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const fileId = Number(btn.dataset.fileId);
      const action = btn.dataset.action;
      closeAllRowMenus();
      const f = (project.files ?? []).find(x => x.id === fileId);
      if (f) runReviewAction(action, [f]);
    });
  });

  area.querySelectorAll('.file-preview-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const fid  = Number(btn.dataset.fileId);
      const file = files.find(x => x.id === fid);
      if (!file) return;
      const ext = file.file_name.split('.').pop().toLowerCase();
      if (ext === 'dxf') {
        // DXFはSheetEye（計測・寸法ツール付きビューア）で開く
        window.open(`sheeteye.html?file_id=${file.id}&name=${encodeURIComponent(file.file_name)}`, '_blank');
      } else {
        window.open(`viewer.html?file_id=${file.id}&file_name=${encodeURIComponent(file.file_name)}`, '_blank');
      }
    });
  });

  area.querySelectorAll('.file-delete-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const fid  = Number(btn.dataset.fileId);
      const file = (project.files ?? []).find(x => x.id === fid);
      const fileName = file?.file_name ?? '';
      closeAllRowMenus();
      const ok = await openConfirmModal({
        title: 'ファイルの削除', icon: 'fa-trash', danger: true,
        body: 'このファイルを削除します。',
        files: [fileName],
        warn: '削除したファイルは元に戻せません。',
        okLabel: '削除する',
      });
      if (!ok) return;
      try {
        await api.delete(`/files/${fid}`);
        project.files = project.files.filter(f => f.id !== fid);
        selectedFileIds.delete(fid);
        renderFiles();
        showToast(`${fileName} を削除しました`, 'success');
      } catch (err) {
        showToast('削除に失敗しました: ' + (err.message || ''), 'danger');
      }
    });
  });

  area.querySelectorAll('.file-download-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fid      = Number(btn.dataset.fileId);
      const fileName = btn.dataset.fileName;
      try {
        const token = sessionStorage.getItem('space_token');
        const res = await fetch(`${API_BASE}/files/${fid}/download`, {
          headers: token ? { 'Authorization': `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const contentType = res.headers.get('Content-Type') || '';
        if (contentType.includes('application/json')) {
          const data = await res.json();
          const a = document.createElement('a');
          a.href = data.url;
          a.download = fileName;
          a.target = '_blank';
          a.click();
        } else {
          const blob = await res.blob();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = fileName;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        }
      } catch (err) {
        showToast('ダウンロードに失敗しました: ' + err.message, 'danger');
      }
    });
  });
}

/* ══════════════════════════════════════════
   選択（チェックボックス）と一括アクションバー
   ══════════════════════════════════════════ */

function selectedFilesList() {
  return (project.files ?? []).filter(f => selectedFileIds.has(f.id));
}

function clearSelection() {
  selectedFileIds.clear();
  refreshSelectionUI();
}

/* フォルダ行のチェックボックスを 全選択／一部選択／未選択 の3状態に同期する */
function syncFolderCheckboxes(area) {
  area.querySelectorAll('.folder-select-cb').forEach(cb => {
    const ids = (cb.dataset.fileIds || '').split(',').filter(Boolean).map(Number);
    const n = ids.filter(id => selectedFileIds.has(id)).length;
    cb.checked = n > 0 && n === ids.length;
    cb.indeterminate = n > 0 && n < ids.length;
    cb.closest('.file-tree-folder-row')?.classList.toggle('is-selected', n > 0);
  });
}

/* チェック状態・行のハイライト・一括バーを、一覧を作り直さずにその場で同期する */
function refreshSelectionUI() {
  document.querySelectorAll('.upload-file-item[data-file-id]').forEach(row => {
    const sel = selectedFileIds.has(Number(row.dataset.fileId));
    row.classList.toggle('is-selected', sel);
    const cb = row.querySelector('.file-select-cb');
    if (cb) cb.checked = sel;
  });
  const modelArea = document.getElementById('modelFileArea');
  if (modelArea) syncFolderCheckboxes(modelArea);

  // サマリー行の「表示中を全選択」
  const all = document.getElementById('modelSelectAll');
  if (all) {
    const ids = (all.dataset.fileIds || '').split(',').filter(Boolean).map(Number);
    const n = ids.filter(id => selectedFileIds.has(id)).length;
    all.checked = n > 0 && n === ids.length;
    all.indeterminate = n > 0 && n < ids.length;
  }
  renderBulkBar();
}

/* 選択中のファイルに対する一括アクションバー。
   ボタンには実際に処理される件数を出し、0件のときは理由を帯の中に表示する */
function renderBulkBar() {
  const bar = document.getElementById('fileBulkBar');
  if (!bar) return;
  const files = selectedFilesList();
  if (!files.length) {
    bar.classList.add('hidden');
    document.body.classList.remove('has-bulk-bar');
    return;
  }
  bar.classList.remove('hidden');
  document.body.classList.add('has-bulk-bar');
  document.getElementById('fileBulkCount').textContent = `${files.length}件を選択中`;

  const opts = currentReviewOpts();
  const canDelete = isInternalAdmin(user) || isModeler(user);
  // モデラー管理者は admin と modeler の両方に当たるため、両方のボタンを出す。
  // 自分で検査依頼してから検査する流れなので、依頼系を先に並べる
  const keys = [
    ...(opts.showModelerBtns ? ['request', 'cancel'] : []),
    ...(opts.showAdminBtns   ? ['ok', 'revision', 'deliver', 'rework'] : []),
  ];
  const notes = [];

  let html = keys.map(key => {
    const def  = BULK_ACTIONS[key];
    const acts = files.map(f => fileReviewActions(f, opts).find(a => a.key === key)).filter(Boolean);
    const n    = acts.filter(a => a.enabled).length;
    if (!n) {
      // できない理由は title 頼みにせず帯の中に出す
      const reason = [...new Set(acts.map(a => a.reason).filter(Boolean))][0];
      notes.push(`${def.label}: ${reason || '対象のファイルがありません'}`);
    } else if (n < files.length) {
      notes.push(`${def.label}にできるのは選択中${files.length}件のうち${n}件です`);
    }
    return `<button type="button" class="btn btn-sm ${n ? def.cls : 'btn-outline'} bulk-action-btn"
              data-action="${key}" ${n && !bulkBusy ? '' : 'disabled'}>
              <i class="fa-solid ${def.icon}"></i> ${def.label}${n ? ` ${n}件` : ''}
            </button>`;
  }).join('');

  // 選択したファイルのダウンロードは全ロール共通。検査アクションがある場合は
  // その後ろに並べる（検査ボタンを押し間違えないよう順番は変えない）
  html += `
    ${'showDirectoryPicker' in window ? `
    <button type="button" class="btn btn-sm btn-outline bulk-save-btn">
      <i class="fa-solid fa-folder-tree"></i> フォルダに保存
    </button>` : ''}
    <button type="button" class="btn btn-sm ${keys.length ? 'btn-outline' : 'btn-primary'} bulk-zip-btn">
      <i class="fa-solid fa-file-zipper"></i> zipでダウンロード
    </button>
    ${typeof wnSendBulkBtnHtml === 'function' ? wnSendBulkBtnHtml(files.length) : ''}
    ${typeof wnClearBulkBtnHtml === 'function' ? wnClearBulkBtnHtml(files) : ''}`;

  // 削除は取り消せない操作のため、他の一括操作とは離して右端に置く
  if (canDelete) {
    html += `
    <button type="button" class="btn btn-sm btn-danger bulk-delete-btn" ${bulkBusy ? 'disabled' : ''}>
      <i class="fa-solid fa-trash"></i> 削除
    </button>`;
  }

  const actionsEl = document.getElementById('fileBulkActions');
  actionsEl.innerHTML = html || `<span style="font-size:13px;opacity:.75;">この状態では一括操作できません</span>`;

  const noteEl = document.getElementById('fileBulkNote');
  noteEl.style.display = notes.length ? '' : 'none';
  noteEl.textContent = notes.join(' ／ ');

  actionsEl.querySelectorAll('.bulk-action-btn:not([disabled])').forEach(btn => {
    btn.addEventListener('click', () => runReviewAction(btn.dataset.action, selectedFilesList()));
  });
  actionsEl.querySelector('.bulk-save-btn')?.addEventListener('click', () =>
    saveFilesToLocalFolder(selectedFilesList()));
  actionsEl.querySelector('.bulk-zip-btn')?.addEventListener('click', () =>
    downloadFilesAsZip(selectedFilesList()));
  actionsEl.querySelector('.bulk-delete-btn')?.addEventListener('click', () =>
    bulkDeleteFiles(selectedFilesList()));
}

document.getElementById('fileBulkClear')?.addEventListener('click', () => clearSelection());

/* 一括処理の進捗表示（逐次PATCHのため件数で出す） */
function setBulkProgress(done, total) {
  const wrap = document.getElementById('fileBulkProgress');
  if (!wrap) return;
  if (done >= total) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = '';
  document.getElementById('fileBulkProgressLabel').textContent = `${done} / ${total}件を処理中…`;
  document.getElementById('fileBulkProgressFill').style.width = `${Math.round(done / total * 100)}%`;
}

/* ══════════════════════════════════════════
   検査アクションの実行（行の⋯メニューと一括バーで共通）
   ══════════════════════════════════════════ */

async function runReviewAction(key, files) {
  if (bulkBusy) return;
  const opts = currentReviewOpts();
  // 実行できるファイルだけに絞る（選択の中に対象外が混ざっていても止めない）
  const targets = files.filter(f =>
    fileReviewActions(f, opts).some(a => a.key === key && a.enabled));
  if (!targets.length) return;

  const label = targets.length === 1 ? `「${targets[0].file_name}」` : `${targets.length}件`;

  // 納品はサーバー側で以後変更できない＝元に戻せないため、必ず確認する
  if (key === 'deliver') {
    const ok = await openConfirmModal({
      title: '発注者へ納品', icon: 'fa-truck',
      body: `検査OKの ${targets.length}件を発注者へ納品します。納品すると発注者がこれらのファイルを閲覧・ダウンロードできるようになります。`,
      files: targets.map(f => f.file_name),
      warn: '納品したファイルは元に戻せません。',
      okLabel: `${targets.length}件を納品する`,
    });
    if (!ok) return;
  }

  // 手直しは発注者への公開を取り下げる操作のため、納品と同様に確認する
  if (key === 'rework') {
    const ok = await openConfirmModal({
      title: 'ファイルを手直し対象にする', icon: 'fa-wrench',
      body: `選択した${targets.length}件を手直し対象にします。発注者には表示されなくなり、モデラーが修正データを再アップロード・検査を依頼できるようになります。`,
      files: targets.map(f => f.file_name),
      warn: project.status === 'rework' ? '' : '案件のステータスも「手直し中」に切り替わります。',
      okLabel: `${targets.length}件を手直しにする`,
    });
    if (!ok) return;
  }

  // 「元に戻す」用に実行前の状態を控える
  const prev = targets.map(f => ({ id: f.id, status: f.review_status || 'pending' }));

  bulkBusy = true;
  renderBulkBar();
  const failed = await setFilesReviewStatus(
    targets.map(f => f.id), ACTION_TARGET_STATUS[key],
    targets.length > 1 ? setBulkProgress : null);
  bulkBusy = false;
  setBulkProgress(1, 1);

  if (failed) {
    showToast(`${failed}件の更新に失敗しました`, 'danger');
    refreshSelectionUI();
    return;
  }

  // 処理し終えた分は選択から外す（同じ操作の二度押しを防ぐ）
  prev.forEach(p => selectedFileIds.delete(p.id));
  refreshSelectionUI();

  const { type, msg } = ACTION_TOAST[key];
  // 納品は取り消せない。権限的に戻せない状態が混ざる場合もUndoは出さない
  const undoable = key !== 'deliver' && prev.every(p => canSetStatus(p.status, opts));
  if (undoable) showUndoToast(msg(label), () => undoReviewStatuses(prev), type);
  else showToast(msg(label), type);
}

/* 「元に戻す」: 実行前の状態ごとにまとめて戻す */
async function undoReviewStatuses(prev) {
  const byStatus = new Map();
  prev.forEach(p => {
    if (!byStatus.has(p.status)) byStatus.set(p.status, []);
    byStatus.get(p.status).push(p.id);
  });
  let failed = 0;
  for (const [status, ids] of byStatus) {
    failed += await setFilesReviewStatus(ids, status);
  }
  if (failed) showToast(`${failed}件を元に戻せませんでした`, 'danger');
  else        showToast('元に戻しました', 'success');
}

/* 選択ファイルの一括削除。行の「⋯」メニューの単体削除と同じAPIを逐次呼ぶ。
   元に戻せない操作なので必ず確認モーダルを挟む */
async function bulkDeleteFiles(files) {
  if (bulkBusy || !files.length) return;
  const ok = await openConfirmModal({
    title: 'ファイルの削除', icon: 'fa-trash', danger: true,
    body: `選択中の${files.length}件を削除します。`,
    files: files.map(f => f.file_name),
    warn: '削除したファイルは元に戻せません。',
    okLabel: `${files.length}件を削除する`,
  });
  if (!ok) return;

  bulkBusy = true;
  renderBulkBar();
  let failed = 0;
  let done = 0;
  for (const f of files) {
    setBulkProgress(done, files.length);
    try {
      await api.delete(`/files/${f.id}`);
      project.files = project.files.filter(x => x.id !== f.id);
      selectedFileIds.delete(f.id);
    } catch (err) {
      failed++;
    }
    done++;
  }
  setBulkProgress(done, files.length);
  bulkBusy = false;

  renderFiles();

  if (failed) showToast(`${failed}件の削除に失敗しました`, 'danger');
  else        showToast(`${files.length}件を削除しました`, 'success');
}

/* ══════════════════════════════════════════
   フォルダごとの備考（HaLSpace 社内専用）
   ══════════════════════════════════════════
   3Dモデル・制作データのフォルダ行の右端に1行で出し、クリックで吹き出しの編集欄を開く。
   見られるのは HaLSpace 所属者だけ（API の SolidFolderNoteController も会社で判定している）。
   発注者・モデラー・他社の super_admin には列ごと出さない */
const canUseFolderNotes = isOperator(user);
const folderNotes = new Map();      // folder -> { note, updated_by_name, updated_at }
let folderNoteEdit = null;          // 編集中 { folder, draft, saving }
let folderNotesLoadFailed = false;

async function loadFolderNotes() {
  if (!canUseFolderNotes) return;
  try {
    const data = await api.get(`/projects/${projId}/folder-notes`);
    folderNotes.clear();
    (data?.notes ?? []).forEach(n => folderNotes.set(n.folder, n));
    folderNotesLoadFailed = false;
  } catch {
    // 前回取得分を残す（空にすると備考が消えたように見える）
    if (!folderNotesLoadFailed) showToast('フォルダの備考を読み込めませんでした', 'warning');
    folderNotesLoadFailed = true;
  }
}

function renderFolderNoteCell(folder) {
  const n = folderNotes.get(folder);
  const editing = folderNoteEdit?.folder === folder;
  const text = n?.note ?? '';
  const meta = n ? `${escapeHtml(n.updated_by_name ?? '')}${n.updated_at ? ` · ${escapeHtml(n.updated_at)}` : ''}` : '';
  const pop = editing ? `
    <div class="folder-note-pop" role="dialog" aria-label="${escapeHtml(folder)} の備考">
      <div class="folder-note-pop-title">
        <i class="fa-regular fa-note-sticky"></i><span>${escapeHtml(folder)} の備考</span>
        <span class="folder-note-scope"><i class="fa-solid fa-lock"></i>HaLSpaceのみ表示</span>
      </div>
      <textarea class="folder-note-input" maxlength="2000" rows="3"
                placeholder="このフォルダの備考（例: M10の下穴径はお客様回答待ち）">${escapeHtml(folderNoteEdit.draft)}</textarea>
      <div class="folder-note-foot">
        <span class="folder-note-meta">${meta}</span>
        <button type="button" class="btn btn-ghost btn-sm folder-note-cancel">キャンセル</button>
        <button type="button" class="btn btn-primary btn-sm folder-note-save" ${folderNoteEdit.saving ? 'disabled' : ''}>
          <i class="fa-solid fa-check"></i> 保存
        </button>
      </div>
    </div>` : '';
  return `
    <div class="folder-note-cell${text ? ' has-note' : ''}${editing ? ' is-editing' : ''}"
         data-folder="${escapeHtml(folder)}" role="button" tabindex="0"
         title="${text ? escapeHtml(text) : '備考を入力'}">
      <i class="fa-regular fa-note-sticky folder-note-icon"></i>
      ${text ? `<span class="folder-note-text">${escapeHtml(text)}</span>`
             : '<span class="folder-note-ph">備考を入力…</span>'}
      ${pop}
    </div>`;
}

/* 編集の開閉はセルだけ差し替える（ファイル一覧全体を作り直すと開閉状態や選択が揺れる） */
function refreshFolderNoteCells() {
  document.querySelectorAll('.folder-note-cell').forEach(cell => {
    cell.outerHTML = renderFolderNoteCell(cell.dataset.folder);
  });
  layoutFolderNoteCells();
  const pop = document.querySelector('.folder-note-pop');
  if (!pop) return;
  const ta = pop.querySelector('.folder-note-input');
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

/* 備考セルが行の右端に収まらず折り返したかを実測し、折り返した行だけ下段表示（.note-stacked）にする。
   画面幅のブレークポイントでは、サイドバーやコメント欄・バッジの数で収まり方が変わるので判定しきれない */
function layoutFolderNoteCells() {
  const rows = [...document.querySelectorAll('.file-tree-folder-row')]
    .filter(row => row.querySelector(':scope > .folder-note-cell'));
  rows.forEach(row => row.classList.remove('note-stacked'));
  const stacked = rows.filter(row => {
    const cell = row.querySelector(':scope > .folder-note-cell').getBoundingClientRect();
    const name = row.querySelector('.file-tree-folder-name')?.getBoundingClientRect();
    return name && cell.top >= name.bottom - 2;
  });
  stacked.forEach(row => row.classList.add('note-stacked'));

  // 編集中の吹き出しが行の左端からはみ出すなら、その行も行内に開く形にする（切れて見えなくなるのを防ぐ）
  const pop = document.querySelector('.folder-note-pop');
  const popRow = pop?.closest('.file-tree-folder-row');
  if (popRow && !popRow.classList.contains('note-stacked')) {
    pop.classList.remove('drop-up');
    if (pop.getBoundingClientRect().left < popRow.getBoundingClientRect().left) {
      popRow.classList.add('note-stacked');
    } else if (pop.getBoundingClientRect().bottom > window.innerHeight - 8) {
      pop.classList.add('drop-up');   // 画面下部の行では上向きに開く
    }
  }
}
if (canUseFolderNotes && 'ResizeObserver' in window) {
  // 幅が変わったときだけ測り直す（備考の開閉による高さの変化では呼ばない）
  let rafId = 0, lastWidth = -1;
  const ro = new ResizeObserver(entries => {
    const w = Math.round(entries[0].contentRect.width);
    if (w === lastWidth) return;
    lastWidth = w;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(layoutFolderNoteCells);
  });
  const watch = () => { const a = document.getElementById('modelFileArea'); if (a) ro.observe(a); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
}

function openFolderNote(folder) {
  if (folderNoteEdit?.saving) return;
  folderNoteEdit = { folder, draft: folderNotes.get(folder)?.note ?? '', saving: false };
  refreshFolderNoteCells();
}

function closeFolderNote() {
  if (!folderNoteEdit || folderNoteEdit.saving) return;
  folderNoteEdit = null;
  refreshFolderNoteCells();
  // 編集中に保留した自動更新の再描画をここで流す
  if (pendingFileRerender && !document.querySelector('.row-menu-wrap.open')) {
    pendingFileRerender = false;
    renderFiles();
  }
}

async function saveFolderNote() {
  if (!folderNoteEdit || folderNoteEdit.saving) return;
  const { folder, draft } = folderNoteEdit;
  folderNoteEdit.saving = true;
  document.querySelector('.folder-note-save')?.setAttribute('disabled', '');
  try {
    const data = await api.put(`/projects/${projId}/folder-notes`, { folder, note: draft });
    if (data?.note) folderNotes.set(folder, data.note);
    else folderNotes.delete(folder);
    folderNoteEdit.saving = false;
    closeFolderNote();
    showToast(data?.note ? '備考を保存しました' : '備考を削除しました', 'success');
  } catch (err) {
    folderNoteEdit.saving = false;
    document.querySelector('.folder-note-save')?.removeAttribute('disabled');
    showToast(`備考を保存できませんでした: ${err.message}`, 'danger');
  }
}

if (canUseFolderNotes) {
  document.addEventListener('click', e => {
    const cell = e.target.closest('.folder-note-cell');
    if (!folderNoteEdit) {
      if (cell) openFolderNote(cell.dataset.folder);
      return;
    }
    if (e.target.closest('.folder-note-save')) { saveFolderNote(); return; }
    if (e.target.closest('.folder-note-cancel')) { closeFolderNote(); return; }
    if (e.target.closest('.folder-note-pop')) return;
    // 他のセルを押したら切り替え、外を押したら閉じる（書きかけがあるときは閉じない）
    const changed = folderNoteEdit.draft.trim() !== (folderNotes.get(folderNoteEdit.folder)?.note ?? '');
    if (changed) return;
    if (cell && cell.dataset.folder !== folderNoteEdit.folder) openFolderNote(cell.dataset.folder);
    else closeFolderNote();
  });
  document.addEventListener('input', e => {
    if (folderNoteEdit && e.target.classList?.contains('folder-note-input')) folderNoteEdit.draft = e.target.value;
  });
  document.addEventListener('keydown', e => {
    if (!folderNoteEdit) {
      const cell = e.target.closest?.('.folder-note-cell');
      if (cell && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openFolderNote(cell.dataset.folder); }
      return;
    }
    if (!e.target.classList?.contains('folder-note-input')) return;
    if (e.key === 'Escape') { e.preventDefault(); closeFolderNote(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveFolderNote(); }
  });
}

/* ══════════════════════════════════════════
   「⋯」メニュー・Undoトースト・確認モーダル
   ══════════════════════════════════════════ */

/* ⋯メニューをすべて閉じる。開いている間に保留した再描画があればここで流す */
function closeAllRowMenus() {
  document.querySelectorAll('.row-menu-wrap.open').forEach(w => w.classList.remove('open'));
  if (pendingFileRerender) {
    pendingFileRerender = false;
    renderFiles();
  }
}
document.addEventListener('click', () => closeAllRowMenus());
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAllRowMenus(); });

/* 「元に戻す」ボタン付きトースト。undoFn 実行後はトーストを閉じる */
function showUndoToast(msg, undoFn, type = 'success', seconds = 8) {
  const c = document.getElementById('toastContainer');
  if (!c) { return; }
  const t = document.createElement('div');
  t.className = `toast ${type ? 'toast-' + type : ''}`;
  t.innerHTML = `
    <i class="fa-solid ${type === 'danger' ? 'fa-circle-xmark' : 'fa-check-circle'}"></i>
    <span style="flex:1;">${escapeHtml(msg)}</span>
    <button type="button" class="toast-undo-btn">
      <i class="fa-solid fa-rotate-left"></i> 元に戻す <span class="toast-undo-sec">${seconds}</span>
    </button>
    <button type="button" class="toast-close-btn" aria-label="閉じる"><i class="fa-solid fa-xmark"></i></button>`;
  c.appendChild(t);

  let left = seconds;
  const secEl = t.querySelector('.toast-undo-sec');
  const timer = setInterval(() => {
    left--;
    if (secEl) secEl.textContent = left;
    if (left <= 0) { clearInterval(timer); t.remove(); }
  }, 1000);
  const close = () => { clearInterval(timer); t.remove(); };

  t.querySelector('.toast-close-btn').addEventListener('click', close);
  t.querySelector('.toast-undo-btn').addEventListener('click', async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    clearInterval(timer);
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 戻しています';
    try { await undoFn(); } finally { close(); }
  });
}

/* 取り消せない操作の確認モーダル。OK なら true を返す */
/* cancelLabel / cancelValue はキャンセルボタンを「第2の選択肢」にするためのもの。
   渡さなければ従来どおり「キャンセル」＝false なので、既存の呼び出しは影響を受けない。
   ×・Esc・オーバーレイクリックは cancelValue を渡しても常に false（＝何もしない）。 */
function openConfirmModal({ title, icon = 'fa-circle-question', body = '', files = [],
                           warn = '', okLabel = '実行する', danger = false,
                           cancelLabel = 'キャンセル', cancelValue = false }) {
  return new Promise(resolve => {
    const overlay = document.getElementById('confirmActionModal');
    if (!overlay) { resolve(false); return; }

    overlay.querySelector('#confirmActionTitle').innerHTML =
      `<i class="fa-solid ${icon}" style="margin-right:6px;${danger ? 'color:#e74c3c;' : ''}"></i>${escapeHtml(title)}`;
    overlay.querySelector('#confirmActionBody').textContent = body;

    const listEl = overlay.querySelector('#confirmActionFiles');
    listEl.style.display = files.length ? '' : 'none';
    listEl.innerHTML = files
      .map(n => `<li><i class="fa-solid fa-file"></i>${escapeHtml(n)}</li>`).join('');

    const warnEl = overlay.querySelector('#confirmActionWarn');
    warnEl.style.display = warn ? '' : 'none';
    overlay.querySelector('#confirmActionWarnText').textContent = warn;

    const okBtn = overlay.querySelector('#confirmActionOk');
    okBtn.textContent = okLabel;
    okBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;

    const cancelBtn = overlay.querySelector('#confirmActionCancel');
    cancelBtn.textContent = cancelLabel;

    overlay.classList.remove('hidden');

    const done = (result) => {
      overlay.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.querySelector('#confirmActionClose').removeEventListener('click', onDismiss);
      overlay.removeEventListener('click', onOverlay);
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk      = () => done(true);
    const onCancel  = () => done(cancelValue);
    const onDismiss = () => done(false);
    const onOverlay = e => { if (e.target === overlay) done(false); };
    const onKey     = e => { if (e.key === 'Escape') done(false); };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    overlay.querySelector('#confirmActionClose').addEventListener('click', onDismiss);
    overlay.addEventListener('click', onOverlay);
    document.addEventListener('keydown', onKey);
  });
}

/* ══════════════════════════════════════════
   3Dモデルエリアのサマリー行・ガイド行
   ══════════════════════════════════════════ */

/* 状態別の件数バッジ（クリックで絞り込み）＋「表示中を全選択」 */
function renderModelSummary(visible, shown, selectable) {
  const el = document.getElementById('modelFileSummary');
  if (!el) return;
  if (!visible.length) { el.style.display = 'none'; return; }
  el.style.display = '';

  const counts = {};
  visible.forEach(f => { const s = f.review_status || 'pending'; counts[s] = (counts[s] || 0) + 1; });

  const chips = ['submitted', 'revision', 'ok', 'delivered', 'pending']
    .filter(s => counts[s])
    .map(s => {
      const m = REVIEW_STATUS_META[s];
      const active = modelStatusFilter === s;
      return `<button type="button" class="badge ${m.cls} status-filter-chip${active ? ' is-active' : ''}"
                data-status="${s}"
                title="${active ? 'クリックで絞り込みを解除' : `${m.label}のファイルだけ表示`}">
                ${m.label} ${counts[s]}
              </button>`;
    }).join('');

  const ids = shown.map(f => f.id);
  const selectAll = selectable && ids.length ? `
    <label class="file-select-all-label">
      <input type="checkbox" class="file-select-cb" id="modelSelectAll" data-file-ids="${ids.join(',')}">
      表示中の${ids.length}件を選択
    </label>` : '';

  el.innerHTML = `
    ${selectAll}
    <span class="file-status-summary-total">全${countTopLevelFolders(visible)}件</span>
    <span class="file-status-summary-spacer"></span>
    ${chips}
    ${modelStatusFilter ? `
      <button type="button" class="btn btn-ghost btn-sm" id="modelFilterClear" style="font-size:12px;">
        <i class="fa-solid fa-xmark"></i> 絞り込み解除
      </button>` : ''}`;

  el.querySelectorAll('.status-filter-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      modelStatusFilter = modelStatusFilter === chip.dataset.status ? null : chip.dataset.status;
      renderFiles();
    });
  });
  el.querySelector('#modelFilterClear')?.addEventListener('click', () => {
    modelStatusFilter = null;
    renderFiles();
  });
  el.querySelector('#modelSelectAll')?.addEventListener('change', e => {
    ids.forEach(id => e.target.checked ? selectedFileIds.add(id) : selectedFileIds.delete(id));
    refreshSelectionUI();
  });
}

/* 「次に何をすべきか」を1行だけ案内する。
   allModelFilesは社内管理者向けの「モデラーが作業中です」判定専用
   （visibleからはpendingを除外済みのため、非表示ぶんの件数をここで見る）。 */
function renderModelGuide(visible, opts, allModelFiles) {
  const el = document.getElementById('modelFileGuide');
  if (!el) return;
  const c = {};
  visible.forEach(f => { const s = f.review_status || 'pending'; c[s] = (c[s] || 0) + 1; });
  const modelerWorking = opts.showAdminBtns
    && (allModelFiles ?? []).some(f => (f.review_status || 'pending') === 'pending');

  let text = '', cls = '';
  if (opts.showAdminBtns) {
    if (c.submitted)      { text = `検査依頼中のファイルが${c.submitted}件あります。ファイルを選んで「検査OK」または「修正依頼」を実行してください。`; cls = 'guide-action'; }
    // 件数はファイル数ではなくフォルダ数（サマリー行の「全N件」と同じ数え方。単発ファイルは1件）
    else if (c.ok)        { text = `検査OKのフォルダが${countTopLevelFolders(visible.filter(f => (f.review_status || 'pending') === 'ok'))}件あります。「納品」すると発注者に公開されます。`; cls = 'guide-action'; }
    else if (c.revision)  { text = `修正依頼中が${c.revision}件あります。モデラーの再提出をお待ちください。`; cls = 'guide-wait'; }
    else if (modelerWorking) { text = 'モデラーが作業中です。検査依頼が届くとここに表示されます。'; cls = 'guide-wait'; }
    else if (project.status === 'rework') { text = '手直し中です。モデラーの修正データの検査依頼が届くとここに表示されます。'; cls = 'guide-wait'; }
    else if (c.delivered) { text = 'すべて納品済みです。'; }
  } else if (opts.showModelerBtns) {
    if (c.revision)       { text = `修正依頼が${c.revision}件あります。修正データをアップロードし、あらためて検査を依頼してください。`; cls = 'guide-action'; }
    else if (c.pending)   { text = `未提出のファイルが${c.pending}件あります。ファイルを選んで「検査依頼」してください。`; cls = 'guide-action'; }
    else if (c.submitted) { text = `${c.submitted}件を検査依頼中です。管理者の検査をお待ちください。`; cls = 'guide-wait'; }
    else if (c.ok)        { text = '検査が完了しています。'; }
    // 納品完了後もこの行が出るようになったので、手直し時の入口をここで案内する
    else if (project.status === 'rework') { text = '手直し中です。修正データを「アップロード」から追加し、検査を依頼してください。'; cls = 'guide-action'; }
    else if (c.delivered) { text = 'すべて納品済みです。手直しが発生した場合は「手直しを開始する」を押してから、修正データをアップロードして検査を依頼してください。'; }
  } else if (isClient(user) && visible.length) {
    text = '納品されたデータです。個別またはまとめてダウンロードできます。';
  }

  el.style.display = text ? '' : 'none';
  el.className = `file-guide-row ${cls}`;
  el.innerHTML = text
    ? `<i class="fa-solid ${cls === 'guide-action' ? 'fa-circle-exclamation' : 'fa-circle-info'}"></i><span>${text}</span>`
    : '';
}

/* ══════════════════════════════════════════
   チャットルーム
   ══════════════════════════════════════════ */

/* 「制作チーム」は社内側（HaLSpace運営会社＋モデラー専属会社）のやり取り用なので
   発注者には見せない。発注者会社の管理者(role=admin)も外部なので同じ扱いにする
   （hasAdminLevelAccess で判定しないのはこのため）。
   モデラーは発注者⇄管理者間の「お客様連絡」には入らない。
   バックエンドの User::accessibleCommentChannels() と揃えること。 */
function canAccessChannel(ch) {
  if (isInternalAdmin(user)) return true;
  if (ch === 'client')  return !isModeler(user);
  if (ch === 'modeler') return isModeler(user);
  return false;
}

/* チャット画面から来たときは、そこで見ていたチャンネル（ch）を開く */
let currentChannel = ['client', 'modeler'].includes(params.get('ch')) && canAccessChannel(params.get('ch'))
  ? params.get('ch')
  : (isModeler(user) ? 'modeler' : 'client');
let pendingImages  = [];

function initChatTabs() {
  const tabs = document.getElementById('chatTabs');

  tabs.querySelectorAll('.chat-tab').forEach(btn => {
    // 閲覧権限のないチャンネルのタブは出さない
    //（発注者に「制作チーム」、モデラーに「お客様連絡」は見せない）
    btn.style.display = canAccessChannel(btn.dataset.ch) ? '' : 'none';
    btn.classList.toggle('active', btn.dataset.ch === currentChannel);

    btn.addEventListener('click', () => {
      if (!canAccessChannel(btn.dataset.ch)) return;
      currentChannel = btn.dataset.ch;
      clearReply();
      tabs.querySelectorAll('.chat-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderChat();
      updateChatBadges();
      markChannelRead(currentChannel);
    });
  });

  // 表示中のタブは常に既読扱いにする（未読バッジは「今見ていないタブに新着がある」ことだけを示す）
  updateChatBadges();
  markChannelRead(currentChannel);
}

/* タブの未読バッジ（project.unread_client / unread_modeler）を反映する。
   今表示中のチャンネルは既読マーク済みなので出さない。 */
function updateChatBadges() {
  const tabs = document.getElementById('chatTabs');
  if (!tabs) return;
  ['client', 'modeler'].forEach(ch => {
    const badge = tabs.querySelector(`[data-badge="${ch}"]`);
    if (!badge) return;
    const n = ch === 'client' ? (project.unread_client ?? 0) : (project.unread_modeler ?? 0);
    if (n > 0 && ch !== currentChannel) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.style.display = '';
    } else {
      badge.style.display = 'none';
    }
  });
}

/* 案件一覧のバッジ用に project.comments 読了時刻をサーバーへ記録する */
async function markChannelRead(channel) {
  try {
    await api.post(`/projects/${projId}/comments/read`, { channel });
  } catch {
    return;
  }
  if (channel === 'client')  project.unread_client  = 0;
  if (channel === 'modeler') project.unread_modeler = 0;
  updateChatBadges();
}

/* チャットカードの高さを実際のビューポート残り分に合わせる
   （sticky固定前はカードの上端が画面上部より下にあるため、
   固定のcalc(100vh - 100px)だけでは入力欄が画面外にはみ出すことがある） */
function adjustChatCardHeight() {
  const card = document.querySelector('.chat-card');
  if (!card) return;
  if (window.innerWidth <= 1024) {
    card.style.height = '';
    return;
  }
  const top = card.getBoundingClientRect().top;
  const available = window.innerHeight - top - 20;
  card.style.height = Math.max(300, available) + 'px';
}
window.addEventListener('resize', adjustChatCardHeight);
window.addEventListener('scroll', adjustChatCardHeight, { passive: true });

/* ── スマホ用: セクションの折りたたみ ──
   スマホでは各カードが縦に積まれて画面がとても長くなるため、data-collapse を付けたカードは
   見出し（タイトルか右端の ⌄）のタップで開閉する。閉じていても件数・未読が見出しに出る。
   開閉の見た目は CSS の @media (max-width: 768px) だけで効かせるので、PC では常に開いた表示。
   初期状態は中身で決める（保存はしない。「ファイルが消えた」と見間違えないよう、
   作業が要るカードは開いておく）。 */
function isMobileLayout() {
  return window.matchMedia('(max-width: 768px)').matches;
}

function unreadCommentCount() {
  return (project.unread_client ?? 0) + (project.unread_modeler ?? 0);
}

function initCollapsibles() {
  const visibleModels = visibleModelFilesForBulk().length;
  const defaults = {
    drawing:  false,
    // モデラーがアップロードする場所なので、上げられる間かファイルがあるときは開いておく
    model:    !(visibleModels > 0 || canUploadModelNow()),
    revision: false,
    // コメントは一番下にあるので、未読があるときだけ開いておく
    chat:     unreadCommentCount() === 0,
  };
  document.querySelectorAll('.card[data-collapse]').forEach(card => {
    const key    = card.dataset.collapse;
    const header = card.querySelector(':scope > .card-header');
    const title  = header?.querySelector('.card-title');
    if (!title || header.querySelector('.sec-toggle')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sec-toggle';
    btn.innerHTML = '<span class="sec-meta"></span><i class="fa-solid fa-chevron-down"></i>';
    title.after(btn);

    const setCollapsed = collapsed => {
      card.classList.toggle('is-collapsed', collapsed);
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.title = collapsed ? '開く' : '閉じる';
    };
    setCollapsed(defaults[key] ?? false);

    const toggle = () => {
      if (!isMobileLayout()) return;
      const collapsed = !card.classList.contains('is-collapsed');
      setCollapsed(collapsed);
      // 閉じている間は高さ0なので、開いたときに最新のコメントまで送る
      if (!collapsed && key === 'chat') {
        const box = document.getElementById('chatMessages');
        if (box) box.scrollTop = box.scrollHeight;
        // 表示中のチャンネルは読み込み時に既読にしてあるので、開いて見たら見出しの未読から外す
        project[`unread_${currentChannel}`] = 0;
        updateSectionMeta();
      }
    };
    title.addEventListener('click', toggle);
    btn.addEventListener('click', toggle);
  });
  updateSectionMeta();
}

/* 折りたたみ見出しの件数・未読（ファイルやコメントが更新されるたびに呼ばれる） */
function updateSectionMeta() {
  const set = (key, html) => {
    const el = document.querySelector(`.card[data-collapse="${key}"] .sec-meta`);
    if (el) el.innerHTML = html;
  };
  const files = project?.files ?? [];
  set('drawing',  `${files.filter(f => DRAWING_TYPES.includes(f.file_type)).length}件`);
  set('model',    `${visibleModelFilesForBulk().length}件`);
  set('revision', `${files.filter(f => REVISION_TYPES.includes(f.file_type)
                     || (MODEL_TYPES.includes(f.file_type) && f.review_status === 'revision')).length}件`);
  const unread = unreadCommentCount();
  set('chat', unread > 0
    ? `<span class="sec-unread">未読 ${unread > 99 ? '99+' : unread}</span>`
    : `${comments.length}件`);
}

function avatarCls(role, solidType) {
  if (role === 'admin')          return 'chat-avatar-admin';
  if (solidType === 'id_modeler') return 'chat-avatar-modeler';
  return '';
}

/* 既読（制作チームだけ）。チャット画面と同じく自分の発言にだけ出し、まだ誰も読んでいなければ出さない。
   read_by は API が制作チームの自分の発言にだけ付ける（お客様連絡は null） */
function readHtml(c) {
  const by = c.read_by;
  if (!Array.isArray(by) || !by.length) return '';
  return `<button type="button" class="cr-read" data-read="${c.id}" title="読んだ人を見る">既読 ${by.length}</button>`;
}

function closeReadPops() {
  document.querySelectorAll('#chatMessages .cr-read-pop').forEach(p => p.remove());
}

function toggleReadPop(btn) {
  const already = btn.parentElement.querySelector('.cr-read-pop');
  closeReadPops();
  if (already) return;
  const c = comments.find(x => String(x.id) === btn.dataset.read);
  if (!c?.read_by?.length) return;
  const rows = c.read_by.map(r => `<div class="row">
      <div class="cr-av rd" style="background:var(--blue)">${escapeHtml(String(r.name ?? '?').charAt(0))}</div>
      <span>${escapeHtml(r.name ?? '')}</span></div>`).join('');
  const pop = document.createElement('div');
  pop.className = 'cr-read-pop';
  pop.innerHTML = `<div class="hd">既読 ${c.read_by.length}人</div>${rows}`;
  btn.insertAdjacentElement('afterend', pop);
}

/* 自動更新で既読だけが変わったとき、スクロール位置や編集中の入力を動かさずに既読表示だけ差し替える */
function refreshReads(fresh) {
  const box = document.getElementById('chatMessages');
  const byId = new Map((fresh ?? []).map(c => [String(c.id), c]));
  comments.forEach(c => {
    const f = byId.get(String(c.id));
    if (!f || JSON.stringify(f.read_by ?? null) === JSON.stringify(c.read_by ?? null)) return;
    c.read_by = f.read_by;
    const slot = box.querySelector(`[data-id="${c.id}"] .cr-read-slot`);
    if (slot) slot.innerHTML = readHtml(c);
  });
}

/* 既読の数を押すと読んだ人を出す。外を押したら閉じる */
document.addEventListener('click', e => {
  const btn = e.target.closest('#chatMessages .cr-read');
  if (btn) { e.stopPropagation(); toggleReadPop(btn); return; }
  if (!e.target.closest('.cr-read-pop')) closeReadPops();
});

function renderChat() {
  const box  = document.getElementById('chatMessages');
  // 最下部付近にいるときだけ自動スクロール（過去ログを読んでいる最中は位置を保持）
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const prevScrollTop = box.scrollTop;
  const list = comments.filter(c => c.channel === currentChannel);
  updateSectionMeta();

  // 編集中のコメントが表示対象から外れたとき（チャンネル切替・他端末での削除）は編集状態を落とす
  if (editingCommentId && !list.some(c => Number(c.id) === Number(editingCommentId))) {
    editingCommentId = null;
    editingDraft = '';
  }

  if (!list.length) {
    box.innerHTML = '<div style="text-align:center;color:var(--muted);font-size:13px;padding:32px 0;">まだメッセージがありません</div>';
    return;
  }

  let lastDate = '';
  box.innerHTML = list.map(c => {
    const userName = c.user_name ?? c.user ?? '?';
    const isMine   = Number(c.user_id) === Number(user.id) || userName === user.name;
    const msgDate  = (c.created_at||'').split(' ')[0];
    let divider = '';
    if (msgDate !== lastDate) {
      lastDate = msgDate;
      divider = `<div class="chat-date-divider">${msgDate}</div>`;
    }

    // 複数画像対応（旧データは image_path 1枚のみ）。Blob URL があればそのまま表示、なければ認証付き遅延ロード
    const imgUrls = c.images ?? (c.image_path ? [c.image_path] : (c.image ? [c.image] : []));
    const blobUrls = c._blobUrls ?? (c._blobUrl ? [c._blobUrl] : []);
    const imgTag = (url, blobUrl, grid) => {
      const style = grid
        ? 'width:110px;height:110px;object-fit:cover;border-radius:8px;cursor:pointer;'
        : 'max-width:200px;border-radius:8px;cursor:pointer;';
      return blobUrl
        ? `<img src="${blobUrl}" alt="添付画像" data-lightbox style="${style}">`
        : `<img data-auth-img="${url}" alt="添付画像" style="${style}opacity:0.4;">`;
    };
    const imgHtml = imgUrls.length <= 1
      ? (imgUrls[0] ? imgTag(imgUrls[0], blobUrls[0]) : '')
      : `<div class="chat-img-grid">${imgUrls.map((u, i) => imgTag(u, blobUrls[i], true)).join('')}</div>`;
    const textHtml = c.body ? `<div>${escapeHtml(c.body)}</div>` : '';
    // 画像以外の添付（PDF・TIF など）。タップで開く・保存する（chat-reply.js）
    const filesHtml = chatFilesHtml(c.files);
    // 引用返信の引用元。タップで元のコメントまでスクロールする（chat-reply.js）
    const quoteHtml = c.quote
      ? `<div class="chat-quote" data-quote="${c.quote.id ?? ''}" role="button" title="元のメッセージへ移動">
          ${c.quote.image
            ? `<img class="chat-quote-img" data-auth-img="${c.quote.image}" alt="">`
            : '<i class="fa-solid fa-reply"></i>'}
          <div class="chat-quote-t"><b>${escapeHtml(c.quote.user_name ?? '')}</b><span>${escapeHtml(c.quote.body ?? '')}</span></div>
        </div>`
      : '';
    const role = c.user_role ?? c.role ?? '';
    const solidType = c.user_solid_type ?? c.solid_type ?? '';
    const canDel = Number(c.user_id) === Number(user.id) || isInternalAdmin(user);
    const delBtn = canDel
      ? `<button class="chat-del-btn" data-comment-id="${c.id}" title="削除"><i class="fa-solid fa-trash-can"></i></button>`
      : '';
    // 編集は本人のみ（管理者でも他人の発言は書き換えない = APIの権限と揃える）
    const isEditing = Number(c.id) === Number(editingCommentId);
    const editBtn = Number(c.user_id) === Number(user.id) && !isEditing
      ? `<button class="chat-edit-btn" data-edit-id="${c.id}" title="編集"><i class="fa-solid fa-pen"></i></button>`
      : '';
    const editedMark = c.edited_at ? '<span class="chat-edited">編集済み</span>' : '';
    const replyBtn = !isEditing
      ? `<button class="chat-reply-btn" data-reply-id="${c.id}" title="返信"><i class="fa-solid fa-reply"></i></button>`
      : '';
    const reactBtn = !isEditing
      ? `<button class="chat-react-btn" data-react-open title="リアクション"><i class="fa-regular fa-face-smile"></i></button>`
      : '';

    const bubbleHtml = isEditing
      ? `<div class="chat-bubble chat-bubble-editing">
          <textarea class="chat-edit-textarea" data-edit-input rows="2">${escapeTextValue(editingDraft)}</textarea>
          ${imgHtml}
          ${filesHtml}
          <div class="chat-edit-actions">
            <button class="chat-edit-cancel" data-edit-cancel>キャンセル</button>
            <button class="chat-edit-save" data-edit-save>保存</button>
          </div>
         </div>`
      : `<div class="chat-bubble">${quoteHtml}${textHtml}${imgHtml}${filesHtml}</div>`;

    return `${divider}
    <div class="chat-msg${isMine?' mine':''}" data-id="${c.id}">
      ${!isMine ? `<div class="chat-avatar ${avatarCls(role, solidType)}">${userName.charAt(0)}</div>` : ''}
      <div class="chat-bubble-wrap">
        <div class="chat-meta">
          <span class="chat-meta-name">${isMine ? 'あなた' : userName}</span>
          <span>${roleLabel(role, solidType)}</span>
          <span>${(c.created_at||'').split(' ')[1] || c.created_at || ''}</span>
          ${isMine ? `<span class="cr-read-slot">${readHtml(c)}</span>` : ''}
          ${editedMark}
          ${replyBtn}
          ${reactBtn}
          ${editBtn}
          ${delBtn}
        </div>
        ${!isEditing ? reactionPickerHtml() : ''}
        ${bubbleHtml}
        ${!isEditing ? reactionsHtml(c.reactions) : ''}
      </div>
      ${isMine ? `<div class="chat-avatar ${avatarCls(role, solidType)}">${userName.charAt(0)}</div>` : ''}
    </div>`;
  }).join('');

  box.scrollTop = nearBottom ? box.scrollHeight : prevScrollTop;

  box.querySelectorAll('[data-lightbox]').forEach(img => {
    img.addEventListener('click', () => openLightbox(img.src));
  });

  box.querySelectorAll('.chat-del-btn').forEach(btn => {
    btn.addEventListener('click', () => deleteComment(Number(btn.dataset.commentId)));
  });

  box.querySelectorAll('.chat-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => startEditComment(Number(btn.dataset.editId)));
  });

  box.querySelectorAll('.chat-reply-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      btn.closest('.chat-msg')?.classList.remove('acts-open');
      startReply(Number(btn.dataset.replyId));
    });
  });

  box.querySelectorAll('[data-quote]').forEach(q => {
    q.addEventListener('click', () => {
      if (!jumpToChatMessage(box, q.dataset.quote)) {
        showToast('元のメッセージが見つかりません（削除された可能性があります）', 'danger');
      }
    });
  });

  const editor = box.querySelector('[data-edit-input]');
  if (editor) {
    autoGrowEditor(editor);
    editor.addEventListener('input', () => {
      editingDraft = editor.value;
      autoGrowEditor(editor);
    });
    editor.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); cancelEditComment(); return; }
      // 入力欄と同じ操作感（Enterで改行 / Ctrl+Enterで確定）
      if (isChatSendKey(e)) { e.preventDefault(); saveEditComment(); }
    });
    box.querySelector('[data-edit-save]')?.addEventListener('click', saveEditComment);
    box.querySelector('[data-edit-cancel]')?.addEventListener('click', cancelEditComment);
    // フォーカスは編集開始時だけ。ポーリング再描画のたびに奪うとカーソルが飛ぶ
    if (focusEditor) {
      focusEditor = false;
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
    }
  }

  // 認証付きで画像を非同期ロード
  loadAuthImages(box);
}

/* 認証付き画像のblob URLキャッシュ（再描画ごとの再フェッチ・ちらつき防止） */
const authImgCache = new Map();

function loadAuthImages(container) {
  container.querySelectorAll('[data-auth-img]').forEach(async img => {
    let url = img.dataset.authImg;
    if (!url) return;
    // APIが http:// のURLを返してもMixed Contentでブロックされないよう https に昇格
    if (location.protocol === 'https:' && url.startsWith('http://')) {
      url = 'https://' + url.slice('http://'.length);
    }
    const isQuote = img.classList.contains('chat-quote-img');
    const cached = authImgCache.get(url);
    if (cached) {
      img.src = cached;
      img.style.opacity = '1';
      if (isQuote) return;
      img.dataset.lightbox = '';
      img.addEventListener('click', () => openLightbox(cached));
      return;
    }
    try {
      const token = sessionStorage.getItem('space_token');
      const res = await fetch(url, {
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      authImgCache.set(url, blobUrl);
      img.src = blobUrl;
      img.style.opacity = '1';
      if (isQuote) return;
      img.dataset.lightbox = '';
      img.addEventListener('click', () => openLightbox(blobUrl));
    } catch {
      img.style.display = 'none';
    }
  });
}

function autoGrowEditor(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 200) + 'px';
}

/* ===== 引用返信（LINEのリプライ） ===== */

function startReply(commentId) {
  const target = comments.find(c => Number(c.id) === Number(commentId));
  if (!target) return;
  replyTo = target;
  const name = Number(target.user_id) === Number(user.id) ? 'あなた' : (target.user_name ?? target.user ?? '');
  document.getElementById('chatReplyName').textContent = `${name} に返信`;
  const hasImg = !!(target.images?.length || target.image_path || target.image);
  const label = target.body || (target.files?.length && !hasImg ? `［ファイル］${target.files[0].name}` : '［画像］');
  document.getElementById('chatReplyBody').textContent = label.replace(/\n/g, ' ').slice(0, 60);

  /* サムネは一覧で読み込み済みの画像をそのまま使う（未ロードなら出さない） */
  const loaded = document.querySelector(`#chatMessages [data-id="${commentId}"] .chat-bubble img[src]:not(.chat-quote-img)`);
  const img = document.getElementById('chatReplyImg');
  if (loaded) img.src = loaded.src; else img.removeAttribute('src');
  img.style.display = loaded ? '' : 'none';

  document.getElementById('chatReplyBar').style.display = 'flex';
  document.getElementById('commentInput').focus();
}

function clearReply() {
  replyTo = null;
  const bar = document.getElementById('chatReplyBar');
  if (bar) bar.style.display = 'none';
  document.getElementById('chatReplyImg')?.removeAttribute('src');
}

document.getElementById('chatReplyCancel').addEventListener('click', clearReply);

function startEditComment(commentId) {
  const target = comments.find(c => Number(c.id) === Number(commentId));
  if (!target) return;
  editingCommentId = Number(commentId);
  editingDraft = target.body ?? '';
  focusEditor = true;
  renderChat();
}

function cancelEditComment() {
  editingCommentId = null;
  editingDraft = '';
  renderChat();
}

async function saveEditComment() {
  const commentId = editingCommentId;
  if (!commentId) return;
  const target = comments.find(c => Number(c.id) === Number(commentId));
  if (!target) { cancelEditComment(); return; }

  const body = (editingDraft ?? '').trim();
  const hasImage = !!(target.image_path || target.image || target._blobUrl
    || target.images?.length || target._blobUrls?.length || target.files?.length);
  if (!body && !hasImage) { showToast('本文を入力してください', 'error'); return; }
  if (body === (target.body ?? '')) { cancelEditComment(); return; }

  try {
    const data = await api.patch(`/comments/${commentId}`, { body });
    // 添付画像のBlob URLはローカルにしかないので引き継ぐ
    const blobUrl = target._blobUrl;
    const blobUrls = target._blobUrls;
    Object.assign(target, data?.comment ?? { body, edited_at: '' });
    if (blobUrl) target._blobUrl = blobUrl;
    if (blobUrls) target._blobUrls = blobUrls;
    editingCommentId = null;
    editingDraft = '';
    renderChat();
    showToast('メッセージを編集しました', 'success');
  } catch (e) {
    showToast(e.message || '編集に失敗しました', 'error');
  }
}

/* リアクション絵文字（LINE風）。同じ絵文字を選び直すと解除、別の絵文字なら差し替え */
async function toggleReaction(commentId, emoji) {
  const target = comments.find(c => Number(c.id) === Number(commentId));
  if (!target) return;
  try {
    const data = await api.post(`/comments/${commentId}/reactions`, { emoji });
    target.reactions = data?.reactions ?? [];
    renderChat();
  } catch (e) {
    showToast(e.message || 'リアクションの送信に失敗しました', 'error');
  }
}

async function deleteComment(commentId) {
  if (!confirm('このメッセージを削除しますか？')) return;
  try {
    await apiFetch(`/comments/${commentId}`, { method: 'DELETE' });
    comments = comments.filter(c => c.id !== commentId);
    renderChat();
    showToast('メッセージを削除しました', 'success');
  } catch {
    showToast('削除に失敗しました', 'error');
  }
}

/* textarea の初期値用。escapeHtml と違い改行を <br> に変換しない */
function escapeTextValue(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/\n/g,'<br>');
}

function renderImagePreview() {
  const area = document.getElementById('imagePreviewArea');
  if (!pendingImages.length) { area.style.display = 'none'; area.innerHTML = ''; return; }
  area.style.display = '';
  area.innerHTML = pendingImages.map((img, i) => img.dataUrl === null ? chatPendingFileHtml(img.file, i) : `
    <span class="img-preview-chip">
      <img src="${img.dataUrl}" alt="">
      <span style="max-width:80px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${chatEsc(img.name)}</span>
      <button data-rm="${i}" title="削除"><i class="fa-solid fa-xmark"></i></button>
    </span>`).join('');
  area.querySelectorAll('[data-rm]').forEach(btn => {
    btn.addEventListener('click', () => {
      pendingImages.splice(Number(btn.dataset.rm), 1);
      renderImagePreview();
    });
  });
}

/* 画像ボタン・クリップボタンのどちらから選んでも同じ添付予定に入る（PDF・TIF なども可）。
   画像はサムネを出し、それ以外（dataUrl なし）はファイル名のチップで出す */
function addChatAttachments(files) {
  for (const f of files) {
    const err = chatAttachError(f, pendingImages.map(p => p.file));
    if (err) { showToast(err, 'danger'); continue; }
    if (!isChatInlineImage(f)) {
      pendingImages.push({ dataUrl: null, name: f.name, file: f });
      continue;
    }
    const entry = { dataUrl: '', name: f.name, file: f };
    pendingImages.push(entry);   // 並び順と上限の数え方を選んだ順に揃えるため先に入れる
    const reader = new FileReader();
    reader.onload = ev => { entry.dataUrl = ev.target.result; renderImagePreview(); };
    reader.readAsDataURL(f);
  }
  renderImagePreview();
}
['chatImageInput', 'chatFileInput'].forEach(id => document.getElementById(id).addEventListener('change', e => {
  addChatAttachments(Array.from(e.target.files ?? []));
  e.target.value = '';
}));

/* PC: 入力欄へのドラッグ＆ドロップでも添付できる */
{
  const row = document.querySelector('.chat-input-row');
  row.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  row.addEventListener('drop', e => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addChatAttachments(Array.from(e.dataTransfer.files));
  });
}

/* 添付ファイル（PDF など）のタップで開く・保存する（chat-reply.js） */
initChatFiles(document.getElementById('chatMessages'), msg => showToast(msg, 'danger'));

async function submitComment(body, imageFiles, channel) {
  const ch = channel || currentChannel;
  const files = imageFiles ?? [];
  const fd = new FormData();
  fd.append('body', body);
  fd.append('channel', ch);
  files.forEach(f => fd.append('images[]', f));
  if (replyTo && replyTo.channel === ch) fd.append('parent_id', replyTo.id);

  try {
    const data = await apiFetchForm(`/projects/${projId}/comments`, fd);
    // 投稿直後は Blob URL を使って即表示（再描画後も認証エンドポイントに差し替え）
    // 画像以外の添付は images に入らないので、画像だけで並びを合わせる
    const imgFiles = files.filter(isChatInlineImage);
    if (imgFiles.length && data.comment.images?.length === imgFiles.length) {
      data.comment._blobUrls = imgFiles.map(f => URL.createObjectURL(f));
    }
    comments.push(data.comment);
    clearReply();
    renderChat();
  } catch (err) {
    // サーバーに保存されていないのにローカル表示すると「送れたように見えるのに相手に届かない」
    // 状態になるため、フォールバック表示はせず失敗を明示する
    showToast(`メッセージを送信できませんでした: ${err.message || 'サーバーエラー'}`, 'danger');
    throw err;
  }
}

document.getElementById('commentSubmit').addEventListener('click', async () => {
  const input = document.getElementById('commentInput');
  const body  = input.value.trim();
  if (!body && !pendingImages.length) return;

  try {
    // 画像は何枚あっても1回の送信で1メッセージにまとめる
    await submitComment(body, pendingImages.map(img => img.file));
    pendingImages = [];
    renderImagePreview();
    // 成功時のみクリア（失敗時は入力を残してそのまま再送できるように）
    input.value = '';
  } catch {}
});

document.getElementById('commentInput').addEventListener('keydown', e => {
  if (isChatSendKey(e)) {
    e.preventDefault();
    document.getElementById('commentSubmit').click();
  }
  if (e.key === 'Escape' && replyTo) clearReply();
});

/* スマホ: 右スワイプで返信、長押しで操作ボタン（chat-reply.js） */
initChatGestures(document.getElementById('chatMessages'), {
  item: '.chat-msg',
  onReply: el => startReply(Number(el.dataset.id)),
  onLongPress: el => el.classList.toggle('acts-open'),
});
/* リアクション絵文字（chat-reply.js） */
initChatReactions(document.getElementById('chatMessages'), toggleReaction);

function openLightbox(src) {
  document.getElementById('imgLightboxImg').src = src;
  document.getElementById('imgLightbox').classList.remove('hidden');
}
document.getElementById('imgLightbox').addEventListener('click', () => {
  document.getElementById('imgLightbox').classList.add('hidden');
});

/* ── ステータス更新 共通 ── */
async function updateStatus(status, note) {
  try {
    const data = await api.patch(`/projects/${projId}/status`, { status, note });
    project  = data.project;
    comments = project.comments ?? [];
    renderAll();
  } catch {
    project.status = status;
    renderAll();
  }
}

/* ── review_status 一括更新（同時リクエストを避けるため逐次実行し、描画は最後に1回）。
      1件のときも同じ経路を通す ── */
async function setFilesReviewStatus(fileIds, status, onProgress = null) {
  let failed = 0;
  let projectStatus = null;
  let done = 0;
  for (const fileId of fileIds) {
    onProgress?.(done, fileIds.length);
    try {
      const data = await api.patch(`/files/${fileId}/review-status`, { review_status: status });
      const f = project.files.find(x => x.id === fileId);
      if (f) Object.assign(f, data?.file ?? { review_status: status });
      if (data?.project_status) projectStatus = data.project_status;
      if (data?.project_delivered_at) project.delivered_at = data.project_delivered_at;
    } catch (err) {
      failed++;
    }
    done++;
  }
  onProgress?.(done, fileIds.length);
  if (projectStatus && projectStatus !== project.status) {
    project.status = projectStatus;
    renderInfo();
  }
  renderFiles();
  renderTimeline();
  return failed;
}

/* 管理者検査バーのボタンは状況で役割が変わるため、ラベル・色・活性をここで決める。
   修正依頼が1件でもあれば差し戻し、なければ納品完了の確定 */
function updateAdminReviewBarState() {
  const btn = document.getElementById('adminPublishBtn');
  if (!btn) return;
  const modelFiles  = (project.files ?? []).filter(f => MODEL_TYPES.includes(f.file_type));
  const hasRevision = modelFiles.some(f => f.review_status === 'revision');
  const hasOk       = modelFiles.some(f => ['ok', 'delivered'].includes(f.review_status));
  const isRework    = project.status === 'rework';

  // 手直し中は修正依頼があっても「修正依頼中」へは戻さない（案件は手直し中のまま、
  // ファイル単位の修正依頼で回す）。ボタンは納品完了へ戻す用途だけにする
  const mode = hasRevision && !isRework ? 'revision' : 'deliver';
  btn.dataset.mode = mode;
  btn.innerHTML = mode === 'revision'
    ? '<i class="fa-solid fa-rotate-left"></i> 修正依頼をモデラーへ差し戻す'
    : isRework
      ? '<i class="fa-solid fa-flag-checkered"></i> 手直しを終えて納品完了に戻す'
      : '<i class="fa-solid fa-flag-checkered"></i> 納品完了にする';
  btn.className = `btn btn-sm ${mode === 'revision' ? 'btn-outline' : 'btn-success'}`;

  const enabled = mode === 'revision' || hasOk || isRework;
  btn.disabled = !enabled;
  btn.style.opacity = enabled ? '1' : '0.5';

  // 全件納品済みなのにここが表示されている＝自動完了の発火機会を逃した状態
  // （旧フローで「納品待ち(approved)」に入った既存案件など）。
  // 「自動で完了します」と案内すると待ち続けてしまうため、ボタン操作を促す
  const allDelivered = modelFiles.length > 0
    && modelFiles.every(f => f.review_status === 'delivered');

  const note = document.getElementById('adminReviewBarNote');
  if (note) {
    note.textContent = isRework
      ? (hasRevision
          ? '修正依頼中のファイルがあります。モデラーの再提出を待ってから納品してください。'
          : '修正データを検査・納品してください。手直しデータを全件納品すると自動で納品完了に戻ります。')
      : mode === 'revision'
      ? '修正依頼のファイルがあります。差し戻すとモデラーの作業に戻ります。'
      : allDelivered
        ? '3Dデータはすべて納品済みです。「納品完了にする」を押すと案件が完了します。'
        : '各ファイルを検査・納品したうえで、案件を納品完了にしてください。3Dデータを全件納品すると自動で完了します。';
  }
}

/* ── 管理者: 納品完了の確定／修正依頼の差し戻し ── */
document.getElementById('adminPublishBtn')?.addEventListener('click', async () => {
  const modelFiles = (project.files ?? []).filter(f => MODEL_TYPES.includes(f.file_type));

  if (document.getElementById('adminPublishBtn').dataset.mode === 'revision') {
    // 修正依頼発生時にバックエンドが自動でrevision_requestedへ進めるため、
    // 通常ここに来た時点で遷移済み。念のため未遷移なら明示的に更新する
    if (project.status !== 'revision_requested') {
      await updateStatus('revision_requested');
    }
    showToast('修正依頼のファイルをモデラーへ差し戻しました', 'warning');
    return;
  }

  // 未納品のまま完了にすると発注者に届かないファイルが残るため、件数を出して確認する
  const isRework = project.status === 'rework';
  const undelivered = modelFiles.filter(f => f.review_status !== 'delivered');
  const ok = await openConfirmModal({
    title: isRework ? '手直しを終えて納品完了に戻す' : '案件を納品完了にする',
    icon: 'fa-flag-checkered',
    body: isRework
      ? 'この案件の手直しを終了し、納品完了に戻します。'
      : 'この案件を納品完了にします。納品後に手直しが発生した場合は「手直しを開始する」で再開できます。',
    files: undelivered.map(f => f.file_name),
    warn: undelivered.length
      ? `未納品のファイルが${undelivered.length}件あります。納品しないと発注者には表示されません。`
      : '',
    okLabel: isRework ? '納品完了に戻す' : '納品完了にする',
  });
  if (!ok) return;

  await updateStatus('delivered');
  showToast(isRework ? '手直しを終え、案件を納品完了に戻しました' : '案件を納品完了にしました', 'success');
});

/* ── 手直し開始モーダル（納品完了 × 制作側） ── */
const reworkModal = document.getElementById('reworkModal');
document.getElementById('reworkBtn')?.addEventListener('click', () => reworkModal.classList.remove('hidden'));
['reworkModalClose', 'reworkModalClose2'].forEach(id =>
  document.getElementById(id)?.addEventListener('click', () => reworkModal.classList.add('hidden')));
document.getElementById('reworkSubmit')?.addEventListener('click', async () => {
  const note = document.getElementById('reworkNote').value.trim();
  reworkModal.classList.add('hidden');
  // 理由は制作チーム（社内・モデラー）のチャンネルに残す。発注者には見せない
  if (note) {
    try { await submitComment(`【手直し】${note}`, null, 'modeler'); } catch { return; }
  }
  await updateStatus('rework', note || '手直し開始');
  document.getElementById('reworkNote').value = '';
  showToast('手直しを開始しました。修正データをアップロードし、検査を依頼してください', 'warning');
});

/* ── モデラーアクション ── */
document.getElementById('startModelingBtn')?.addEventListener('click', async () => {
  /* 納期回答を送らないまま着手すると、日程が動いたときに手戻りになる。
     ただし開始自体は止めない——モデラー自身がまだ送っていないとき（自分ですぐ
     解消できるとき）だけ、一度気づかせる。 */
  if (modelerDeadlineState() === 'not_replied') {
    const answer = await openConfirmModal({
      title: '納期回答がまだ送られていません',
      icon:  'fa-triangle-exclamation',
      body:  '管理者への納期回答を送らないままモデリングを開始しようとしています。',
      okLabel:     'このまま開始する',
      cancelLabel: '先に納期を回答する',
      cancelValue: 'reply',
    });
    if (answer === 'reply') { focusDeadlineReply(); return; }
    if (!answer) return;
  }

  await updateStatus('in_progress');
  showToast('モデリングを開始しました', 'success');
});
document.getElementById('resumeModelingBtn')?.addEventListener('click', async () => {
  await updateStatus('in_progress');
  showToast('モデリングを再開しました', 'success');
});

/* ── キャンセルモーダル ── */
const cancelModal = document.getElementById('cancelModal');
document.getElementById('cancelBtn')?.addEventListener('click', () => cancelModal.classList.remove('hidden'));
['cancelModalClose', 'cancelModalClose2'].forEach(id =>
  document.getElementById(id)?.addEventListener('click', () => cancelModal.classList.add('hidden')));
document.getElementById('cancelSubmit')?.addEventListener('click', async () => {
  const note = document.getElementById('cancelNote').value.trim();
  cancelModal.classList.add('hidden');
  if (note) {
    try { await submitComment(`【キャンセル】${note}`, null); } catch { return; }
  }
  await updateStatus('cancelled', note || 'キャンセル');
  showToast('発注をキャンセルしました', 'warning');
});

/* ── 修正依頼モーダル ── */
let revisionPendingFiles = [];

const modal = document.getElementById('revisionModal');

function openRevisionModal() {
  revisionPendingFiles = [];
  document.getElementById('revisionNote').value = '';
  renderRevisionFilePreview();
  modal.classList.remove('hidden');
}

function renderRevisionFilePreview() {
  const area = document.getElementById('revisionFilePreview');
  if (!revisionPendingFiles.length) { area.innerHTML = ''; return; }
  area.innerHTML = revisionPendingFiles.map((f, i) => `
    <span style="display:inline-flex;align-items:center;gap:4px;background:var(--surface);
                 border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:12px;">
      <i class="fa-solid fa-file" style="color:var(--muted);font-size:10px;"></i>
      ${f.name}
      <button data-rm="${i}" style="background:none;border:none;cursor:pointer;color:var(--muted);padding:0 2px;">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </span>`).join('');
  area.querySelectorAll('[data-rm]').forEach(btn => {
    btn.addEventListener('click', () => {
      revisionPendingFiles.splice(Number(btn.dataset.rm), 1);
      renderRevisionFilePreview();
    });
  });
}

document.getElementById('revisionFileInput')?.addEventListener('change', e => {
  revisionPendingFiles = [...revisionPendingFiles, ...Array.from(e.target.files)];
  renderRevisionFilePreview();
  e.target.value = '';
});

document.getElementById('revisionBtn')?.addEventListener('click', openRevisionModal);
['revisionModalClose', 'revisionModalClose2'].forEach(id =>
  document.getElementById(id)?.addEventListener('click', () => modal.classList.add('hidden')));

document.getElementById('revisionSubmit')?.addEventListener('click', async () => {
  const note = document.getElementById('revisionNote').value.trim();
  if (!note) { showToast('修正内容を入力してください', 'danger'); return; }

  // 添付ファイルを revision タイプでアップロード
  for (const file of revisionPendingFiles) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('file_type', 'revision');
    try {
      const data = await apiFetchForm(`/projects/${projId}/files`, fd);
      project.files = [...(project.files ?? []), data.file];
    } catch {
      showToast(`${file.name} のアップロードに失敗しました`, 'danger');
    }
  }

  try { await submitComment(`【修正依頼】${note}`, null); } catch { return; }
  await updateStatus('revision_requested', note);
  modal.classList.add('hidden');
  revisionPendingFiles = [];
  showToast('修正依頼を送りました', 'warning');
});

/* ── 希望納期・納期回答パネル ──
   カードヘッダーの右に納期サマリーを1行で出し、入力フォームは折りたためるようにする。
   閉じていればカードが1行に収まり、下のステータス・3Dモデルが最初の画面に入る。
   未回答のときは開いた状態で描くので、回答前に見落とすことはない。 */
let deadlineFormOpen = null;   // null=未回答なら開く / true・false はユーザーの操作を優先

function renderDeadlinePanel() {
  const head  = document.getElementById('deadlineHead');
  const acts  = document.getElementById('deadlineActions');
  const panel = document.getElementById('deadlinePanel');
  if (!head || !acts || !panel) return;

  /* 管理者→発注者への回答（全員が参照する公式回答） */
  const replyStatus = project.deadline_reply_status ?? project.deadline_reply?.status;
  const replyDate   = project.deadline_replied      ?? project.deadline_reply?.date;
  const replyNote   = project.deadline_reply_note   ?? project.deadline_reply?.note;
  const repliedBy   = project.deadline_replied_by_name ?? project.deadline_reply?.replied_by;
  const repliedAt   = project.deadline_replied_at   ?? project.deadline_reply?.replied_at;

  const statusMap = {
    ok:          { label:'対応可能', cls:'badge-approved',            icon:'fa-circle-check' },
    negotiating: { label:'要調整',   cls:'badge-revision_requested', icon:'fa-arrows-rotate' },
  };
  const rs = statusMap[replyStatus] ?? { label:'未回答', cls:'badge-submitted', icon:'fa-clock' };

  const deadlineVal = project.deadline_requested || project.deadline_at || '—';
  const replyColor  = replyStatus === 'ok'          ? 'var(--accent)'
                    : replyStatus === 'negotiating' ? 'var(--danger)'
                    : 'var(--muted)';
  const editable = !['delivered','cancelled','rework'].includes(project.status);

  /* ヘッダー1行を組み立てる部品 */
  const chip = (label, value, color) =>
    `<span class="deadline-chip"><em>${label}</em><b${color ? ` style="color:${color};"` : ''}>${value}</b></span>`;
  /* 希望納期チップ。発注時の入力ミスに後から気づいても直せるよう、クリックすると
     ネイティブの日付ピッカー（ミニカレンダー）が開いて即保存できるようにする。
     透明なdate inputをチップ全面に重ね、クリック領域＝入力欄そのものにする方式 */
  const editableDeadlineChip = (label, value) => editable ? `
    <span class="deadline-chip deadline-chip-editable" title="クリックして希望納期を変更">
      <em>${label}</em><b>${value}</b>
      <i class="fa-solid fa-pen deadline-chip-edit-icon"></i>
      <input type="date" id="deadlineRequestedInput" class="deadline-chip-date-input"
             value="${project.deadline_requested || project.deadline_at || ''}">
    </span>` : chip(label, value);
  const arrow  = '<i class="fa-solid fa-arrow-right-long deadline-arrow"></i>';
  /* チップ類は1つの塊にまとめ、開閉ボタンはその外に置く。幅が足りないときは
     チップ側だけが折り返し、ボタンは行の右端に残る。ボタンだけが次の行へ落ちると
     タイトルの右が大きく空いて崩れて見えるため */
  const chips  = html => `<div class="deadline-chips">${html}</div>`;
  const badge  = b => `<span class="badge ${b.cls}"><i class="fa-solid ${b.icon}"></i>${b.label}</span>`;
  const toggle = (label, open) => `
    <button type="button" class="deadline-toggle" id="deadlineToggleBtn" aria-expanded="${open}">
      <i class="fa-solid ${open ? 'fa-chevron-up' : 'fa-pen'}"></i>${open ? '閉じる' : label}
    </button>`;
  const bindToggle = open => {
    document.getElementById('deadlineToggleBtn')?.addEventListener('click', () => {
      deadlineFormOpen = !open;
      renderDeadlinePanel();
      if (!open) setTimeout(() => document.getElementById('replyDateInput')?.focus({ preventScroll:true }), 0);
    });
  };
  /* 希望納期チップ（editableDeadlineChip）のdate inputにイベントを結ぶ。
     クリック＝showPicker()でミニカレンダーを開き、選んだ瞬間に保存する
     （変更ボタンを別途用意すると「変更した気になって押し忘れる」事故が起きるため）。 */
  const bindDeadlineRequestedEdit = () => {
    const input = document.getElementById('deadlineRequestedInput');
    if (!input) return;
    input.addEventListener('click', () => {
      if (typeof input.showPicker === 'function') {
        try { input.showPicker(); } catch {}
      }
    });
    input.addEventListener('change', async () => {
      const newDate = input.value;
      const current = project.deadline_requested || project.deadline_at || '';
      if (!newDate || newDate === current) return;
      try {
        const data = await api.patch(`/projects/${projId}/deadline-requested`, { deadline_requested: newDate });
        project = data.project; comments = project.comments ?? [];
      } catch {
        showToast('希望納期の変更に失敗しました', 'danger');
        input.value = current;
        return;
      }
      renderDeadlinePanel(); renderInfo();
      showToast('希望納期を変更しました', 'success');
    });
  };

  /* ── 発注者ビュー ── */
  /* 発注者への回答納期を出すのは社内側（HaLSpace運営会社・スーパー管理者）だけ。
     発注者会社の管理者(role=admin)は回答を受け取る側なので発注者ビューを見せる
     （チャンネル判定と同じ理由で hasAdminLevelAccess では判定しない）。 */
  if (!isModeler(user) && !isInternalAdmin(user)) {
    head.innerHTML = chips(editableDeadlineChip('希望納期', deadlineVal)
      + arrow
      + chip('回答納期', replyDate || '—', replyColor)
      + badge(rs));
    acts.innerHTML = '';   // 発注者は開閉ボタンを持たない
    bindDeadlineRequestedEdit();

    let html = '';
    if (replyDate && replyNote) {
      html += `<div class="deadline-body deadline-note">${escapeHtml(replyNote)}</div>`;
    }
    if (replyStatus === 'negotiating') {
      html += `
        <div class="deadline-body" style="display:flex;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-success btn-sm" id="deadlineAcceptBtn">
            <i class="fa-solid fa-check"></i> この日程で了承する
          </button>
          <button class="btn btn-outline btn-sm" id="deadlineCounterBtn">
            <i class="fa-solid fa-rotate-left"></i> 別の日程を提案する
          </button>
        </div>`;
    }

    panel.innerHTML = html;

    document.getElementById('deadlineAcceptBtn')?.addEventListener('click', async () => {
      /* 了承は必ずサーバーに保存する。失敗を握り潰すと画面上だけ了承済みになり、
         リロードで元に戻ってしまうため、エラーはそのまま知らせる。 */
      try {
        const data = await api.post(`/projects/${projId}/deadline-reply`, { date: replyDate, status: 'ok', note: replyNote || '' });
        project = data.project; comments = project.comments ?? [];
      } catch {
        showToast('了承の送信に失敗しました', 'danger');
        return;
      }
      renderDeadlinePanel(); renderInfo();
      showToast('日程を了承しました', 'success');
    });

    document.getElementById('deadlineCounterBtn')?.addEventListener('click', async () => {
      const newDate = prompt('新しい希望納期を入力してください（YYYY-MM-DD）:', project.deadline_requested || '');
      if (!newDate) return;
      try { await submitComment(`【納期再調整依頼】新しい希望納期: ${newDate}`, null); } catch { return; }
      project.deadline_requested = newDate;
      renderDeadlinePanel(); renderInfo(); renderChat();
      showToast('新しい希望納期を送りました', 'warning');
    });
    return;
  }

  /* ── モデラービュー ── */
  if (isModeler(user)) {
    const replied = !!project.modeler_deadline_replied_at;
    const open    = editable && (deadlineFormOpen ?? !replied);
    const selfBadge = replied
      ? { label:'回答済み', cls:'badge-approved',  icon:'fa-circle-check' }
      : { label:'未回答',   cls:'badge-submitted', icon:'fa-clock' };

    head.innerHTML = chips(chip('発注者の希望納期', deadlineVal)
      + (replyDate ? arrow + chip('確定回答', replyDate, replyColor) : '')
      + badge(selfBadge));
    acts.innerHTML = editable ? toggle(replied ? '回答を修正' : '納期を回答', open) : '';

    panel.innerHTML = open ? `
      <div class="deadline-body">
        <div class="deadline-hint deadline-hint-blue">
          <i class="fa-solid fa-lock"></i>この回答は管理者にのみ通知されます。発注者には直接表示されません。
        </div>
        <div class="deadline-form-row">
          <div class="deadline-field" style="flex:0 0 150px;">
            <label for="replyDateInput">回答納期</label>
            <input type="date" id="replyDateInput" class="form-input"
                   value="${project.deadline_requested || project.deadline_at || ''}">
          </div>
          <div class="deadline-field" style="flex:0 0 120px;">
            <label for="replyStatusSelect">ステータス</label>
            <select id="replyStatusSelect" class="form-select">
              <option value="ok">対応可能</option>
              <option value="negotiating">要調整</option>
            </select>
          </div>
          <div class="deadline-field" style="flex:0 0 150px;">
            <label for="replyModelerSelect">担当モデラー</label>
            <select id="replyModelerSelect" class="form-select">
              <option value="">— 未割当 —</option>
              ${allModelers.map(m => `<option value="${m.id}" ${project.modeler_id == m.id ? 'selected' : ''}>${m.name}</option>`).join('')}
            </select>
          </div>
          <div class="deadline-field" style="flex:1 1 200px;">
            <label for="replyNoteInput">管理者へのコメント（任意）</label>
            <textarea id="replyNoteInput" class="form-textarea" rows="1" placeholder="任意"></textarea>
          </div>
          <button class="btn btn-primary btn-sm" id="deadlineReplySubmit">
            <i class="fa-solid fa-paper-plane"></i> 送信
          </button>
        </div>
      </div>` : '';

    bindToggle(open);

    document.getElementById('deadlineReplySubmit')?.addEventListener('click', async () => {
      const date     = document.getElementById('replyDateInput').value;
      const status   = document.getElementById('replyStatusSelect').value;
      const note     = document.getElementById('replyNoteInput').value.trim();
      const modelerId = document.getElementById('replyModelerSelect')?.value;
      if (!date) { showToast('回答納期を選択してください', 'danger'); return; }

      // モデラー担当を更新
      if (modelerId !== undefined) {
        const upd = await api.patch(`/projects/${projId}/modeler`, {
          modeler_id: modelerId ? Number(modelerId) : null,
        });
        if (upd?.project) {
          project = upd.project;
          renderInfo();
        }
      }

      const msg = `【納期回答】${date}（${status === 'ok' ? '対応可能' : '要調整'}）${note ? '\n' + note : ''}`;
      try { await submitComment(msg, null, 'modeler'); } catch { return; }

      /* 回答した事実だけをサーバーに残す（内容はコメントが正）。これがないと
         モデリング開始のたびに「まだ回答していません」と聞かれてしまう。
         コメントは既に届いているので、ここが失敗しても回答自体は成立させる。 */
      try {
        const data = await api.post(`/projects/${projId}/modeler-deadline-reply`, {});
        if (data?.project) { project = data.project; comments = project.comments ?? []; }
      } catch {}
      deadlineFormOpen = false;   // 送信後は畳んで下の作業エリアを広く見せる
      renderDeadlinePanel();
      updateModelerDeadlineHint();
      showToast('管理者へ回答を送りました', 'success');
    });
    return;
  }

  /* ── 社内管理者ビュー ── */
  const open = editable && (deadlineFormOpen ?? !replyDate);

  head.innerHTML = chips(chip('発注者の希望納期', deadlineVal)
    + arrow
    + chip('回答納期', replyDate || '未回答', replyColor)
    + badge(rs));
  acts.innerHTML = editable ? toggle(replyDate ? '回答を修正' : '回答を入力', open) : '';

  /* 回答済みの署名行。編集フォームでは回答納期・ステータスがヘッダーに、コメントが入力欄に
     入っていて重複するので出さない。編集できない納品済み・キャンセルのときだけ、
     回答内容を確認できる唯一の場所として残す。 */
  const replyMeta = replyDate ? `
        <div class="deadline-note" style="margin-bottom:8px;">
          <i class="fa-solid fa-user" style="margin-right:4px;"></i>${repliedBy || '管理者'} &nbsp;·&nbsp; ${repliedAt || ''}
          ${replyNote ? `<span style="margin-left:8px;color:var(--dark);">${escapeHtml(replyNote)}</span>` : ''}
        </div>` : '';

  let html = '';
  if (!editable && replyDate) {
    html += `<div class="deadline-body">${replyMeta}</div>`;
  }

  if (open) {
    html += `
      <div class="deadline-body">
        <div class="deadline-hint deadline-hint-orange">
          <i class="fa-solid fa-bullhorn"></i>ここで入力した回答は発注者に表示されます。制作チームとの確認後に入力してください。
        </div>
        <div class="deadline-form-row">
          <div class="deadline-field" style="flex:0 0 150px;">
            <label for="replyDateInput">回答納期</label>
            <input type="date" id="replyDateInput" class="form-input"
                   value="${replyDate || project.deadline_requested || project.deadline_at || ''}">
          </div>
          <div class="deadline-field" style="flex:0 0 120px;">
            <label for="replyStatusSelect">ステータス</label>
            <select id="replyStatusSelect" class="form-select">
              <option value="ok"          ${replyStatus==='ok'?'selected':''}>対応可能</option>
              <option value="negotiating" ${replyStatus==='negotiating'?'selected':''}>要調整</option>
            </select>
          </div>
          <div class="deadline-field" style="flex:1 1 200px;">
            <label for="replyNoteInput">発注者へのコメント（任意）</label>
            <textarea id="replyNoteInput" class="form-textarea" rows="1" placeholder="任意">${replyNote || ''}</textarea>
          </div>
          <button class="btn btn-primary btn-sm" id="deadlineReplySubmit">
            <i class="fa-solid fa-paper-plane"></i> 発注者へ送信
          </button>
        </div>
      </div>`;
  }

  panel.innerHTML = html;

  bindToggle(open);

  document.getElementById('deadlineReplySubmit')?.addEventListener('click', async () => {
    const date   = document.getElementById('replyDateInput').value;
    const status = document.getElementById('replyStatusSelect').value;
    const note   = document.getElementById('replyNoteInput').value.trim();
    if (!date) { showToast('回答納期を選択してください', 'danger'); return; }
    try {
      const data = await api.post(`/projects/${projId}/deadline-reply`, { date, status, note });
      project = data.project; comments = project.comments ?? [];
    } catch {
      showToast('回答の送信に失敗しました', 'danger');
      return;
    }
    deadlineFormOpen = false;   // 送信後は畳んで下の作業エリアを広く見せる
    renderDeadlinePanel(); renderInfo();
    showToast('発注者へ回答を送信しました', 'success');
  });
}

/* ── 初期化 ── */
async function init() {
  if (isInternalAdmin(user) || isModeler(user)) {
    try {
      const data = await api.get('/projects/modelers');
      allModelers = data.modelers || [];
    } catch {}
  }
  if (!await loadProject()) return;   // 読み込めない間は自動更新も始めない
  adjustChatCardHeight();
  initCollapsibles();

  // ほぼリアルタイム更新: 3秒ごとに軽量version APIをポーリングし、
  // 変化があったときだけ詳細を再取得して差分単位で再描画する
  const reviewSig   = fs => (fs ?? []).map(f => `${f.id}:${f.review_status}`).join(',');
  const commentsSig = cs => (cs ?? []).map(c => `${c.id}:${c.edited_at ?? ''}`).join(',');
  const deadlineSig = p  => [p.deadline_requested, p.deadline_replied, p.deadline_reply_status,
                             p.deadline_reply_note, p.deadline_at,
                             p.modeler_deadline_replied_at].join('|');

  startAutoRefresh(async () => {
    const v = await api.get(`/projects/${projId}/version`);
    if (!v?.version || v.version === project.version) return;

    const data = await api.get(`/projects/${projId}`);
    if (!data?.project) return;
    const updated = data.project;

    const statusChanged   = updated.status !== project.status
                         || updated.modeler_id !== project.modeler_id;
    const filesChanged    = reviewSig(updated.files) !== reviewSig(project.files);
    const commentsChanged = commentsSig(updated.comments) !== commentsSig(comments);
    /* 他の人の新着コメントで通知音。社内側・モデラーの「見ていないタブ」の分は
       notify-sound.jsの未読確認が鳴らすので、ここでは表示中のチャンネルだけ */
    if (commentsChanged && typeof SolidSound !== 'undefined') {
      const known = new Set(comments.map(c => c.id));
      if ((updated.comments ?? []).some(c => !known.has(c.id)
            && Number(c.user_id) !== Number(user.id)
            && (c.channel === currentChannel || !canUseChat(user)))) {
        SolidSound.play();
      }
    }
    const deadlineChanged = deadlineSig(updated) !== deadlineSig(project);
    // 既読だけが変わったとき（相手が制作チームを読んだ）は既読表示だけ差し替える
    if (!commentsChanged) refreshReads(updated.comments);

    project  = updated;
    comments = project.comments ?? [];

    if (statusChanged) { renderInfo(); renderTimeline(); }
    if (filesChanged)  { renderFiles(); renderTimeline(); }
    if (commentsChanged) {
      renderChat();
      updateChatBadges();
      // 表示中のチャンネルに新着が来ても、開いたまま見ているので既読のまま維持する
      markChannelRead(currentChannel);
    }
    // 納期回答フォームに入力中は再描画しない（入力内容が消えるのを防ぐ）
    if ((statusChanged || deadlineChanged)
        && !document.getElementById('deadlinePanel')?.contains(document.activeElement)) {
      renderDeadlinePanel();
    }
    // 注意文はフォームの外なので、入力中でも最新の納期状況に追従させる
    if (deadlineChanged) updateModelerDeadlineHint();
  }, 3000);
}
init();
