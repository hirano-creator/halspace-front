'use strict';
/* What'sNo ダッシュボード */

let currentUser  = null;
let allFiles     = [];      // 現在読み込み済みのページ分のみ（全件ではない）
let allTags      = [];
const WN_PAGE_SIZE  = 60;
let wnPage          = 1;
let wnHasMore       = true;
let wnTotalCount    = 0;
let wnLoadingMore    = false;
let wnLoadMoreObserver = null;
let selectedTags = [];
/* 'mine' | 'company' | 'recent' | 'liked' | 'all'
   'all'（見られるもの全部）はサイドバーには出さない内部状態。
   検索中とタグ共有リンクで開いたときだけこの状態になる。 */
let navView      = 'mine';
const LAYOUT_VIEW_STORAGE_KEY = 'wn_layout_view';
let layoutView   = (() => {
  const saved = localStorage.getItem(LAYOUT_VIEW_STORAGE_KEY);
  return saved === 'list' ? 'list' : 'grid';   // 'grid' | 'list'
})();
let uploadQueue  = [];
let semanticMode = false;   // AI自然言語検索モード中かどうか
let selectMode   = false;   // PDF結合の選択モード中かどうか
let selectedIds  = [];      // 選択中ファイルID（選択順を保持）
let lastSelectedIndex = null; // Shift範囲選択の起点（allFiles内インデックス）
let mergeOrder   = [];      // 結合モーダル内の並び順

/* ────────────────────────────────
   初期化
   ──────────────────────────────── */
document.addEventListener('DOMContentLoaded', async () => {
  /* モバイルでカードを全幅に強制（CSS/SWキャッシュ回避） */
  applyMobileLayout();
  window.addEventListener('resize', applyMobileLayout);

  currentUser = requireSpaceAuth();
  if (!currentUser) return;

  syncDesktopToken();
  renderSidebarUser(currentUser);
  if (isAdmin(currentUser)) document.getElementById('adminLink').style.display = '';
  wnApplyExtendedOptionsUi();

  /* タグ共有リンク（?tags=1,2）で開いたときは、自分のファイルに絞らず
     見られるもの全体から該当タグを出す。絞ると共有された意味が消える。 */
  const _tagsParam = new URLSearchParams(location.search).get('tags');
  if (_tagsParam) {
    /* タグのクリック側（toggleTag）は文字列で持つので揃える。数値のままだと選択表示が付かない */
    selectedTags = _tagsParam.split(',').map(s => s.trim()).filter(s => /^\d+$/.test(s));
    if (selectedTags.length) navView = 'all';
  }

  /* ?folder= で開いたときは、一覧を取る前にフォルダー状態を復元する */
  wnFoldersInitState();

  /* ファイル詳細から戻ってきたときは、離れる前の絞り込み・検索・フォルダーに戻す */
  const returnState = wnTakeReturnState();
  if (returnState) wnApplyReturnState(returnState);
  window.addEventListener('pagehide', wnSaveReturnState);

  await loadTags();
  await loadFiles();
  loadSidebarStorage();
  initNav();
  initFolders();
  applyStorageModeUi();
  initDragDrop();
  initPasteUpload();
  initUploadModal();
  initFilters();
  initViewToggle();
  initSearch();
  initVoiceSearch();
  initNotifications();
  initEmailModal();
  initSkillBar();
  initContactMailModal();
  initContactsModal();
  initMergeSelect();
  initThumbnailBust();
  initDesktopIntegrationModal();
  initTagManagePanel();
  initBulkTag();
  initTagShare();
  initScrollTopButton();
  initHandoffNav();
  if (returnState) await wnRestoreReturnScroll(returnState);

  /* 初期化完了の目印。E2Eが「まだリスナーが付いていない状態」で操作して
     falseネガティブを出すのを防ぐ（初期化は一覧の取得待ちで数秒かかる） */
  window.__wnDashboardReady = true;
});

/* ────────────────────────────────
   ファイル詳細から戻ったときの状態の復元
   ファイル詳細の「一覧」は dashboard.html へ移り直すので、何もしないと
   タグ・検索・フォルダーがすべて外れた最初の画面に戻ってしまう。
   一覧を離れるときに状態を sessionStorage（タブごと）へ控え、
   「一覧」（?back=1）かブラウザの戻るで来たときだけ元に戻す。
   ──────────────────────────────── */
const WN_RETURN_KEY = 'wn_dash_return';
const WN_RETURN_TTL = 12 * 60 * 60 * 1000;
let wnLastOpenedFileId = null;

function wnScrollPos() {
  const area = document.getElementById(layoutView === 'list' ? 'listArea' : 'gridArea');
  return Math.max(window.scrollY, area?.scrollTop || 0);
}

function wnSaveReturnState() {
  try {
    sessionStorage.setItem(WN_RETURN_KEY, JSON.stringify({
      tags:   selectedTags.map(String),
      search: document.getElementById('searchInput')?.value || '',
      view:   navView,
      kind:   wnKind,
      sort:   document.getElementById('sortFilter')?.value || '',
      folder: wnCurrentFolder ? { id: wnCurrentFolder.id, name: wnCurrentFolder.name || '' } : null,
      page:   wnPage,
      fileId: wnLastOpenedFileId,
      scroll: wnScrollPos(),
      at:     Date.now(),
    }));
  } catch (_) { /* 容量超過などで控えられなくても一覧の動作には影響させない */ }
}

function wnTakeReturnState() {
  const q = new URLSearchParams(location.search);
  const fromLink = q.has('back');
  if (fromLink) {
    q.delete('back');
    const qs = q.toString();
    history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }
  const navType = performance.getEntriesByType?.('navigation')?.[0]?.type;
  if (!fromLink && navType !== 'back_forward') return null;
  try {
    const s = JSON.parse(sessionStorage.getItem(WN_RETURN_KEY) || 'null');
    if (!s || !(Date.now() - s.at < WN_RETURN_TTL)) return null;
    return s;
  } catch (_) { return null; }
}

function wnApplyReturnState(s) {
  const views = ['mine', 'company', 'recent', 'liked', 'all'];
  if (views.includes(s.view)) navView = s.view;
  selectedTags = Array.isArray(s.tags) ? s.tags.map(String) : [];
  const kind = String(s.kind || 'all');
  wnKind = /^[a-z0-9_-]+$/i.test(kind) ? kind : 'all';
  const si = document.getElementById('searchInput');
  if (si) si.value = s.search || '';
  const sort = document.getElementById('sortFilter');
  if (sort && s.sort && [...sort.options].some(o => o.value === s.sort)) sort.value = s.sort;
  const fid = parseInt(s.folder?.id, 10);
  wnCurrentFolder = fid > 0 && (navView === 'mine' || navView === 'company')
    ? { id: fid, name: s.folder.name || '' } : null;
}

/* 開いていたカードの位置まで（足りなければ続きのページも読んで）戻す */
async function wnRestoreReturnScroll(s) {
  /* サイドバーの選択表示を戻したビューに合わせる（HTML既定はマイファイル） */
  if (navView === 'all') {
    ['navMine', 'navCompany', 'navRecent', 'navLiked'].forEach(id => document.getElementById(id)?.classList.remove('active'));
  } else if (typeof wnSetNavActive === 'function') {
    wnSetNavActive(navView);
  }

  const findCard = () => s.fileId
    ? document.querySelector(`#${layoutView === 'list' ? 'fileListRows' : 'fileGrid'} [data-file-id="${CSS.escape(String(s.fileId))}"]`)
    : null;
  const maxPage = Math.min(parseInt(s.page, 10) || 1, 20);
  while (s.fileId && !findCard() && wnHasMore && wnPage < maxPage) {
    const before = wnPage;
    await loadMoreFiles();
    if (wnPage === before) break;
  }
  await new Promise(r => requestAnimationFrame(r));
  const card = findCard();
  if (card) {
    card.scrollIntoView({ block: 'center' });
  } else if (s.scroll > 0) {
    const area = document.getElementById(layoutView === 'list' ? 'listArea' : 'gridArea');
    if (area && area.scrollHeight > area.clientHeight) area.scrollTop = s.scroll;
    else window.scrollTo(0, s.scroll);
  }
}

/* ページトップへ戻るボタン（無限スクロールで一覧が長くなるため）
   PC幅(768px以上)ではページ全体ではなく #gridArea / #listArea 側が内部スクロールするため、
   window だけでなくそれらのスクロールも監視・対象にする */
function wnScrollTopScrollables() {
  const gridArea = document.getElementById('gridArea');
  const listArea = document.getElementById('listArea');
  return [window, gridArea, listArea].filter(Boolean);
}

function wnIsAnyScrolledPast(threshold) {
  const scrollTopOf = (el) => el === window ? window.scrollY : el.scrollTop;
  return wnScrollTopScrollables().some(el => scrollTopOf(el) > threshold);
}

function updateScrollTopButtonVisibility() {
  document.getElementById('scrollTopBtn')?.classList.toggle('show', !selectMode && wnIsAnyScrolledPast(400));
}

function initScrollTopButton() {
  const btn = document.getElementById('scrollTopBtn');
  if (!btn) return;
  btn.classList.remove('hidden');

  let ticking = false;
  const update = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      updateScrollTopButtonVisibility();
      ticking = false;
    });
  };
  wnScrollTopScrollables().forEach(el => el.addEventListener('scroll', update, { passive: true }));

  btn.addEventListener('click', () => {
    wnScrollTopScrollables().forEach(el => el.scrollTo({ top: 0, behavior: 'smooth' }));
  });
}

/* 注釈編集後の新サムネイル取得用：ダッシュボード表示時にメモリキャッシュをリセット
   → IndexedDB の新しいキャッシュが確実に読まれるようにする */
function initThumbnailBust() {
  const bustFileId = localStorage.getItem('wn_thumb_bust');
  if (bustFileId) {
    const prefix = `thumb_${bustFileId}_`;
    let count = 0;
    Object.keys(thumbMemCache).forEach(k => {
      if (k.startsWith(prefix)) {
        URL.revokeObjectURL(thumbMemCache[k]);
        delete thumbMemCache[k];
        count++;
      }
    });
    if (count > 0) {
      console.log(`[Dashboard] Cleared ${count} memory cache entries for file ${bustFileId}`);
    }
    localStorage.removeItem('wn_thumb_bust');
  }
}

let _lastIsMobile = null;
function applyMobileLayout() {
  const isMobile = window.innerWidth <= 767;

  /* page-body の左右padding をゼロに */
  const pageBody = document.querySelector('.page-body');
  if (pageBody) {
    pageBody.style.paddingLeft  = isMobile ? '0' : '';
    pageBody.style.paddingRight = isMobile ? '0' : '';
    if (isMobile) pageBody.style.paddingBottom = '72px';
  }

  /* fileListCard を全幅に（角丸・左右ボーダー・マージン除去） */
  const fileListCard = document.getElementById('fileListCard');
  if (fileListCard) {
    fileListCard.style.borderRadius = isMobile ? '0' : '';
    fileListCard.style.borderLeft   = isMobile ? 'none' : '';
    fileListCard.style.borderRight  = isMobile ? 'none' : '';
    fileListCard.style.marginLeft   = isMobile ? '0' : '';
    fileListCard.style.marginRight  = isMobile ? '0' : '';
    fileListCard.style.width        = isMobile ? '100%' : '';
    fileListCard.style.boxSizing    = isMobile ? 'border-box' : '';
  }

  /* gridArea の左右padding を縮小（本当の原因） */
  const gridArea = document.getElementById('gridArea');
  if (gridArea) {
    gridArea.style.paddingLeft  = isMobile ? '6px' : '';
    gridArea.style.paddingRight = isMobile ? '6px' : '';
  }

  /* listArea の Instagram風フィードクラス（モバイル時のみ） */
  const listArea = document.getElementById('listArea');
  if (listArea) listArea.classList.toggle('ig-feed', isMobile);

  /* breakpoint を跨いだら、リスト表示を再レンダリング（モバイル⇔PC で markup が違うため） */
  if (_lastIsMobile !== null && _lastIsMobile !== isMobile && allFiles.length > 0) {
    renderFiles();
  }
  _lastIsMobile = isMobile;
}

/* ────────────────────────────────
   スキルバー（自然言語 → アクション・PoC: メール見積依頼）
   ──────────────────────────────── */
// 連絡先は wn-api.js の wnGetContacts/wnSaveContact 等（バックエンドDB）を使用。
let skillBusy        = false;
let skillPendingName = '';   // 宛先未解決時に保持する人物名（送信時に連絡先へ保存）

// スキルで使う送信手段の記憶（1回目に選んだら2回目以降は自動でそのアプリを起動）
const WN_MAILER_PREF_KEY   = 'wn_mailer_pref';   // 'gmail' | 'mailto' | 'line'
const WN_MAILER_PREF_VALUES = ['gmail', 'mailto', 'line'];
function wnGetMailerPref() {
  const v = localStorage.getItem(WN_MAILER_PREF_KEY);
  return WN_MAILER_PREF_VALUES.includes(v) ? v : null;
}
function wnSetMailerPref(v) {
  if (WN_MAILER_PREF_VALUES.includes(v)) localStorage.setItem(WN_MAILER_PREF_KEY, v);
}

function initSkillBar() {
  const input = document.getElementById('searchInput');
  const send  = document.getElementById('skillSendBtn');
  if (!input || !send) return;

  const syncSend = () => {
    const hasText = input.value.trim() !== '';
    send.disabled  = !hasText || skillBusy;
    send.style.opacity = (hasText && !skillBusy) ? '1' : '.4';
  };

  // searchInput の input イベントはすでに initSearch() が管理しているため、
  // ここでは送信ボタンの状態だけ同期する専用リスナーを追加する
  input.addEventListener('input', syncSend);

  /* 打っている間に共有リンクを用意しておく（Enterの時点では発行済みにする）。
     選択が無いときは検索目的の入力なので何もしない。 */
  input.addEventListener('input', () => {
    if (input.value.trim() === '') return;
    scheduleSharePrefetch();
  });

  /* 入力を始める段階で連絡先を読んでおく。
     宛先の解決に使うので、実行時に必ず1往復ぶん待たされていた（打っている間に済ませる） */
  input.addEventListener('focus', () => {
    scheduleSharePrefetch();   // すでに選択済みなら共有リンクもここで用意しておく
    if (allContactsLoaded) return;
    wnGetContacts().then(list => { allContactsCache = list; allContactsLoaded = true; }).catch(() => {});
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !send.disabled) { e.preventDefault(); runSkill(input.value.trim()); }
  });
  send.addEventListener('click', () => { if (!send.disabled) runSkill(input.value.trim()); });

  /* 検索欄のLINEボタン。選択中のファイルをそのままLINEの送信画面へ渡す。
     選択が要ることは押すまで分からないので、未選択なら選択モードに入れて促す。 */
  document.getElementById('lineSendBtn')?.addEventListener('click', () => {
    const files = wnSelectedFilesForShare();
    if (files.length === 0) {
      if (!selectMode) toggleSelectMode();
      wnShowToast('LINEで送るファイルを選択してください', 'info');
      return;
    }
    openLineModal(files);
  });
}

/* ────────────────────────────────
   連絡先メール（emailModalに委譲）
   ──────────────────────────────── */
const WN_MAIL_SIG_KEY = 'wn_mail_signature';

function openContactMail(email) {
  closeContactsModal();
  openEmailModal([], email);
}

function initContactMailModal() { /* 廃止 — initEmailModalに統合済み */ }

/* ────────────────────────────────
   連絡先管理モーダル（一覧・追加・編集・削除）
   ──────────────────────────────── */
let contactsBusy      = false;
let contactEditingId  = null;
let allContactsCache  = [];
let allContactsLoaded = false;   // 未取得のまま「未登録です」と誤報告しないためのフラグ

function wnEscapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, m => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]
  ));
}

/* ── タグの状態（グループ＋タグ。既定のタグは持たず、管理者が作る） ── */
let ctGroups   = [];          // [{id, name, sort_order}]
let ctTags     = [];          // [{id, group_id, name, kana, count}]
let ctCanEdit  = false;       // タグの作成・改名・削除ができるか（管理者のみ）
let ctSel      = new Set();   // フォームで選択中のタグID
let ctFlt      = new Set();   // 絞り込み中のタグID（'none' = タグなし）
/* タグを選ぶパネルの状態 */
let ctPop      = { open: false, q: '', manage: false, editTag: null, editGroup: null, newTag: false, newGroup: false };

const CT_PALETTE = ['#1E88E5', '#2E9E6B', '#E8873B', '#8E63C8', '#D2546A', '#0FA3A3', '#6B7A8D'];
const ctJa       = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'ja');
/* 漢字は localeCompare では読み順にならない（機械加工 < 曲げ加工 < 製缶…）ので、
   「よみ」が入っていればそれを優先する。空なら表記そのままで並べる */
const ctSortKey  = t => t.kana || t.name;
const ctByKana   = (a, b) => ctJa(ctSortKey(a), ctSortKey(b));
const ctTag      = id => ctTags.find(t => t.id === Number(id));
const ctColor    = groupId => {
  const i = ctGroups.findIndex(g => g.id === groupId);
  return i < 0 ? '#9AA7B4' : CT_PALETTE[i % CT_PALETTE.length];
};
const ctTagsOf   = groupId => ctTags.filter(t => t.group_id === groupId).sort(ctByKana);
const ctUngrouped = () => ctTags.filter(t => !t.group_id).sort(ctByKana);
const ctFmtDate  = s => {
  if (!s) return '';
  const d = new Date(s);
  return isNaN(d) ? '' : `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
};

function initContactsModal() {
  const openBtn         = document.getElementById('contactsOpenBtn');
  const closeBtn        = document.getElementById('contactsModalClose');
  const cancelBtn       = document.getElementById('contactsCloseBtn');
  const addBtn          = document.getElementById('contactAddBtn');
  const cancelEditBtn   = document.getElementById('contactCancelEditBtn');
  const nameEl          = document.getElementById('contactNameInput');
  const kanaEl          = document.getElementById('contactKanaInput');
  const companyEl       = document.getElementById('contactCompanyInput');
  const emailEl         = document.getElementById('contactEmailInput');
  if (!openBtn) return;

  openBtn.addEventListener('click', openContactsModal);
  closeBtn?.addEventListener('click', closeContactsModal);
  cancelBtn?.addEventListener('click', closeContactsModal);
  addBtn?.addEventListener('click', addContactFromForm);
  cancelEditBtn?.addEventListener('click', _contactCancelEdit);
  document.getElementById('ctFormToggle')?.addEventListener('click', () => {
    const body = document.querySelector('#contactsModal .ct-body');
    _ctSetFormOpen(!!body?.classList.contains('ct-form-closed'));
  });
  nameEl?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); kanaEl?.focus(); } });
  kanaEl?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); companyEl?.focus(); } });
  companyEl?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); emailEl?.focus(); } });
  emailEl?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addContactFromForm(); } });

  document.getElementById('contactSearchInput')?.addEventListener('input', () => _renderFilteredContacts());
  document.getElementById('contactTagPickBtn')?.addEventListener('click', () => {
    ctPop.open ? _ctClosePanel() : (ctPop.open = true, _ctRenderPanel('contactTagPanelSearch'));
  });
  document.getElementById('contactFilterClear')?.addEventListener('click', () => {
    ctFlt.clear(); _ctRenderNav(); _renderFilteredContacts();
  });

  /* 名刺プレビューをクリックで拡大表示、回転ボタンで90度回転（スキャン直後・編集時どちらの控えも対象） */
  document.getElementById('contactCardPreview')?.addEventListener('click', e => {
    if (e.target.closest('.ct-rotate-btn')) { _ctRotateCardPreview(); return; }
    if (e.target.tagName === 'IMG') _ctOpenCardLightbox(e.target.src, e.target.alt);
  });
  document.getElementById('ctCardLightboxClose')?.addEventListener('click', _ctCloseCardLightbox);
  document.getElementById('ctCardLightbox')?.addEventListener('click', e => {
    if (e.target.id === 'ctCardLightbox') _ctCloseCardLightbox();
  });

  _ctInitKanaAutoFill(nameEl, kanaEl);

  /* 名刺スキャン。スマホはカメラ、PCはファイル選択が開く */
  const scanBtn   = document.getElementById('contactScanBtn');
  const cardInput = document.getElementById('contactCardInput');
  scanBtn?.addEventListener('click', () => cardInput?.click());
  cardInput?.addEventListener('change', () => {
    const f = cardInput.files?.[0];
    cardInput.value = '';               // 同じ画像をもう一度選べるようにする
    if (f) scanBusinessCard(f);
  });

  /* 溜まった名刺をまとめて読み取る */
  const bulkBtn   = document.getElementById('contactBulkScanBtn');
  const bulkInput = document.getElementById('contactBulkInput');
  bulkBtn?.addEventListener('click', () => bulkInput?.click());
  bulkInput?.addEventListener('change', () => {
    const files = [...(bulkInput.files ?? [])];
    bulkInput.value = '';
    if (files.length) scanCardsBulk(files);
  });
  document.getElementById('cardBulkClose')?.addEventListener('click', closeCardBulkModal);
  document.getElementById('cardBulkCancelBtn')?.addEventListener('click', closeCardBulkModal);
  document.getElementById('cardBulkSaveBtn')?.addEventListener('click', saveCardBulk);

  /* ファイル詳細から「連絡先に登録」で来たとき（?scan_file=123） */
  const scanFileId = new URLSearchParams(location.search).get('scan_file');
  if (scanFileId) {
    // 再読み込みで二度読み取らないようURLから外す
    history.replaceState(null, '', location.pathname + location.hash);
    _ctScanFromFile(scanFileId);
  }

  /* パネルの外側クリックで閉じる。再描画するとクリック対象が消えて
     後続の click が届かなくなるため、DOMから外すだけにする */
  document.addEventListener('mousedown', e => {
    if (ctPop.open && !e.target.closest('.ct-pop-wrap')) {
      document.querySelectorAll('.ct-pop-panel').forEach(el => el.remove());
      _ctResetPanelState();
    }
  });
  /* パネルは position:fixed でボタンの位置を都度計算しているだけなので、
     モーダル自体をスクロールされるとボタンとズレる。ズレるくらいなら閉じる */
  document.querySelector('.ct-modal')?.addEventListener('scroll', () => {
    if (ctPop.open) {
      document.querySelectorAll('.ct-pop-panel').forEach(el => el.remove());
      _ctResetPanelState();
    }
  });
  window.addEventListener('resize', () => {
    if (ctPop.open) {
      document.querySelectorAll('.ct-pop-panel').forEach(el => el.remove());
      _ctResetPanelState();
    }
  });
}

/* 名前をキーボードで打ったとき、変換前のひらがなを拾ってカナ欄に入れる。
   iOS Safari や一部Androidは変換前文字列が取れないため、取れなければ何もしない */
function _ctInitKanaAutoFill(nameEl, kanaEl) {
  if (!nameEl || !kanaEl) return;
  let reading = '';
  nameEl.addEventListener('compositionstart', () => { reading = ''; });
  nameEl.addEventListener('compositionupdate', e => { reading += e.data || ''; });
  nameEl.addEventListener('compositionend', () => {
    const kana = _ctToKatakana(reading);
    reading = '';
    if (!kana) return;
    // 手で入れたカナは上書きしない。空のときだけ補う
    kanaEl.value = kanaEl.value ? `${kanaEl.value} ${kana}`.trim() : kana;
  });
}
/* ひらがな → カタカナ（カタカナ・長音はそのまま。それ以外の文字は捨てる） */
function _ctToKatakana(s) {
  const out = String(s ?? '')
    .replace(/[ぁ-ゖ]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .replace(/[^ァ-ヶー\s　]/g, '')
    .trim();
  return out;
}

/* モーダル表示中の背景スクロールロック（iOSでタッチが背景ページに抜けて
   一緒にスクロールしてしまう対策）。名刺一括読取など、モーダルの上に
   別のモーダルを重ねるケースがあるため参照カウントで多重open/closeに対応する */
let _wnBodyScrollLockCount = 0;
let _wnBodyScrollY = 0;
function wnLockBodyScroll() {
  if (_wnBodyScrollLockCount === 0) {
    _wnBodyScrollY = window.scrollY;
    document.body.style.position = 'fixed';
    document.body.style.top = `-${_wnBodyScrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
  }
  _wnBodyScrollLockCount++;
}
function wnUnlockBodyScroll() {
  _wnBodyScrollLockCount = Math.max(0, _wnBodyScrollLockCount - 1);
  if (_wnBodyScrollLockCount === 0) {
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    window.scrollTo(0, _wnBodyScrollY);
  }
}

function openContactsModal() {
  const el = document.getElementById('contactsModal');
  if (el.classList.contains('hidden')) wnLockBodyScroll();
  el.classList.remove('hidden');
  _contactCancelEdit();
  const searchEl = document.getElementById('contactSearchInput');
  if (searchEl) searchEl.value = '';
  ctFlt.clear();
  _ctResetPanelState();
  renderContactsList();
  loadContactTags();
}
function closeContactsModal() {
  const el = document.getElementById('contactsModal');
  if (!el.classList.contains('hidden')) wnUnlockBodyScroll();
  el.classList.add('hidden');
  _ctClosePanel();
}

/* ── 登録フォームの開閉（スマホ用） ──
   狭い画面ではフォームを畳んで「登録済みの連絡先」を先に見せる。
   クラスは常に付け外しするが、効くのは880px以下のCSSだけなのでPCの2カラムは影響を受けない。 */
function _ctIsNarrow() { return window.matchMedia('(max-width: 880px)').matches; }

function _ctSetFormOpen(open) {
  const body = document.querySelector('#contactsModal .ct-body');
  if (!body) return;
  body.classList.toggle('ct-form-closed', !open);
  const label = document.getElementById('ctFormToggleLabel');
  const chev  = document.getElementById('ctFormToggleChevron');
  if (label) label.textContent = open ? '閉じる' : '新しく登録する';
  /* インラインstyle（margin-left:auto等）は残したいのでclassNameだけ差し替える */
  if (chev) chev.className = `fa-solid fa-chevron-${open ? 'up' : 'down'}`;
}

/* 編集や名刺読み取りでフォームに値を入れるときは、畳んだままだと何も起きていないように見える */
function _ctOpenForm(scroll = false) {
  _ctSetFormOpen(true);
  if (scroll && _ctIsNarrow()) {
    document.getElementById('ctFormToggle')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function _ctResetPanelState() {
  ctPop = { open: false, q: '', manage: false, editTag: null, editGroup: null, newTag: false, newGroup: false };
}
function _ctClosePanel() {
  _ctResetPanelState();
  _ctRenderPanel();
}

function _contactCancelEdit() {
  contactEditingId = null;
  ['contactNameInput', 'contactKanaInput', 'contactCompanyInput', 'contactEmailInput', 'contactPhoneInput', 'contactFaxInput']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  ctSel.clear();
  _ctClearScan();
  document.getElementById('contactFormTitle').textContent    = '新しく登録する';
  document.getElementById('contactAddBtnIcon').className     = 'fa-solid fa-plus';
  document.getElementById('contactAddBtnLabel').textContent  = '登録する';
  document.getElementById('contactCancelEditBtn')?.classList.add('hidden');
  document.getElementById('contactMeta')?.classList.add('hidden');
  _contactShowError('');
  _ctRenderPicked();
  /* 登録・更新の完了時、「やめる」、モーダルを開いた直後はここを通る。
     スマホでは畳んだ状態に戻して一覧を前に出す */
  _ctSetFormOpen(false);
}

function _contactShowError(msg) {
  const box = document.getElementById('contactInputError');
  const txt = document.getElementById('contactInputErrorText');
  if (!box) return;
  if (msg) { txt.textContent = msg; box.style.display = 'block'; }
  else     { box.style.display = 'none'; }
}

/* ────────────────────────────────
   名刺スキャン（撮影 → 読み取り → フォームに自動入力）
   読み取った時点では登録しない。内容を確認してから「登録する」で保存する。
   ──────────────────────────────── */
let ctScanBusy  = false;
let ctCardPath  = null;   // scan-card が返した名刺画像のパス。保存時に一緒に送る
let ctScanPreviewBlob = null;  // 直前にスキャンした名刺のBlob（回転時にサーバーへ再送する元データ）

const CT_SCAN_FIELDS = {
  contactNameInput:    'name',
  contactKanaInput:    'name_kana',
  contactCompanyInput: 'company',
  contactEmailInput:   'email',
  contactPhoneInput:   'phone',
  contactFaxInput:     'fax',
};

function _ctOpenCardLightbox(src, alt) {
  const box = document.getElementById('ctCardLightbox');
  const img = document.getElementById('ctCardLightboxImg');
  if (!box || !img) return;
  img.src = src;
  img.alt = alt || '';
  box.classList.remove('hidden');
}
function _ctCloseCardLightbox() {
  const box = document.getElementById('ctCardLightbox');
  const img = document.getElementById('ctCardLightboxImg');
  box?.classList.add('hidden');
  if (img) img.src = '';
}

/* 名刺プレビューを90度回転する。
   横向きに写った写真をその場で直したいという要望への対応。
   ctScanPreviewBlob があればそれを使い（スキャン直後）、無ければ表示中のURL
   （編集時の保存済み名刺）を取得して回転する。保存は card-image（読み取りなし）へ。
   以前は scan-card に送り直していたが、OCRが失敗すると 422 で画像も残らず、
   回転が保存されなかった。 */
let ctRotateBusy = false;
async function _ctRotateCardPreview() {
  if (ctRotateBusy) return;
  const img = document.querySelector('#contactCardPreview img');
  const btn = document.querySelector('#contactCardPreview .ct-rotate-btn');
  if (!img) return;
  ctRotateBusy = true;
  if (btn) btn.disabled = true;
  try {
    const srcBlob = ctScanPreviewBlob || await (await fetch(img.src)).blob();
    const bmp = await createImageBitmap(srcBlob, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    canvas.width  = bmp.height;
    canvas.height = bmp.width;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    bmp.close?.();
    const rotatedBlob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.85));
    if (!rotatedBlob) throw new Error('画像を回転できませんでした');

    const data = await wnSaveContactCardImage(rotatedBlob);
    ctCardPath = data.card_image_path || ctCardPath;
    ctScanPreviewBlob = rotatedBlob;

    img.src = URL.createObjectURL(rotatedBlob);
    _ctScanStatus('<i class="fa-solid fa-arrow-rotate-right"></i> 画像を回転しました。「登録する」／「更新する」を押すと保存されます。', 'info');
  } catch (err) {
    _ctScanStatus(`<i class="fa-solid fa-triangle-exclamation"></i> ${wnEscapeHtml(err?.message || '画像の回転に失敗しました')}`, 'warn');
  } finally {
    ctRotateBusy = false;
    if (btn) btn.disabled = false;
  }
}

function _ctScanStatus(msg, kind = 'info') {
  const el = document.getElementById('contactScanStatus');
  if (!el) return;
  if (!msg) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.className = `ct-scan-status ${kind}`;
  el.innerHTML = msg;
}

/* 自動入力の目印と名刺の控えを消す */
function _ctClearScan() {
  ctCardPath = null;
  ctScanPreviewBlob = null;
  Object.keys(CT_SCAN_FIELDS).forEach(id => document.getElementById(id)?.classList.remove('ct-ai'));
  _ctScanStatus('');
  const prev = document.getElementById('contactCardPreview');
  if (prev) { prev.classList.add('hidden'); prev.innerHTML = ''; }
}

/* 送信前に端末側で縮小する。
   本番APIは単一ワーカーなので数MBの画像をそのまま送ると他の操作まで詰まる。
   小さすぎるとローマ字を読み違えるため（1075pxでは HORIUCHI→HORIUCI になった）長辺1600pxにする。 */
async function _ctShrinkImage(file, long = 1600, quality = 0.8) {
  try {
    if (typeof createImageBitmap !== 'function') return file;
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, long / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
    return blob || file;
  } catch {
    return file;   // 縮小できない端末はそのまま送る
  }
}

async function scanBusinessCard(file) {
  if (ctScanBusy) return;
  /* ファイル詳細から scan_file で来た場合はフォームが畳まれたままなので、
     読み取り状況と結果が見えるように開いておく */
  _ctOpenForm(true);
  ctScanBusy = true;
  const btn = document.getElementById('contactScanBtn');
  if (btn) btn.disabled = true;
  _ctScanStatus('<i class="fa-solid fa-spinner fa-spin"></i> 名刺を読み取っています…（5秒ほど）');

  try {
    const blob = await _ctShrinkImage(file);
    const data = await wnScanBusinessCard(blob);
    ctCardPath = data.card_image_path || null;

    // 名刺に印字されたローマ字だけをカナに変換する（AIに読みは作らせない）
    const kana = wnRomajiNameToKana(data.name_roman || '');
    const values = {
      contactNameInput:    data.name    || '',
      contactKanaInput:    kana,
      contactCompanyInput: data.company || '',
      contactEmailInput:   data.email   || '',
      contactPhoneInput:   data.phone   || data.mobile || '',
      contactFaxInput:     data.fax     || '',
    };

    const filled = [];
    Object.entries(values).forEach(([id, v]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle('ct-ai', !!v);
      if (v) { el.value = v; filled.push(id); }
    });

    // 同じメールアドレスの連絡先があれば、新規ではなく更新に切り替える
    const dup = data.email
      ? allContactsCache.find(c => (c.email || '').toLowerCase() === data.email.toLowerCase())
      : null;
    if (dup) {
      contactEditingId = dup.id;
      ctSel = new Set(dup.tag_ids ?? []);
      document.getElementById('contactFormTitle').textContent   = '連絡先を編集する';
      document.getElementById('contactAddBtnIcon').className    = 'fa-solid fa-check';
      document.getElementById('contactAddBtnLabel').textContent = '更新する';
      document.getElementById('contactCancelEditBtn')?.classList.remove('hidden');
    } else if (data.company) {
      // 同じ会社の人が既にいれば、その人のタグを初期選択にする（付け忘れ防止）
      const sameCompany = allContactsCache.filter(c => c.company_name && c.company_name === data.company);
      const suggested = new Set(sameCompany.flatMap(c => c.tag_ids ?? []));
      if (suggested.size) ctSel = suggested;
    }
    _ctRenderPicked();

    const missing = Object.entries(values).filter(([, v]) => !v).length;
    const notes = [];
    if (dup) notes.push('<b>同じメールアドレスの連絡先があります。</b>内容を確認して「更新する」を押してください。');
    if (!kana && data.name) notes.push('名刺にローマ字が無いためカナは空です。');
    if (kana) notes.push('カナは名刺のローマ字から機械的に変換しています（長音や「ん」の区切りはご確認ください）。');
    if (missing) notes.push(`読み取れなかった欄は空のままです（${missing}件）。`);
    _ctScanStatus(
      `<i class="fa-solid fa-wand-magic-sparkles"></i> 読み取りました。<b>色の付いた欄</b>を確認してください。`
      + (notes.length ? '<br>' + notes.join('<br>') : ''),
      dup ? 'warn' : 'info');

    // 撮った名刺を確認できるように控えを出す
    const prev = document.getElementById('contactCardPreview');
    if (prev) {
      const url = URL.createObjectURL(blob);
      ctScanPreviewBlob = blob;
      prev.innerHTML = `<div class="ct-card-preview-frame">
          <img src="${url}" alt="読み取った名刺">
          <button type="button" class="ct-rotate-btn" title="90度回転"><i class="fa-solid fa-arrow-rotate-right"></i></button>
        </div>
        <div class="cap">この名刺は連絡先に添付されます。横向きに写っていたら回転ボタンで直せます</div>`;
      prev.classList.remove('hidden');
    }
    document.getElementById('contactNameInput')?.focus();
  } catch (err) {
    _ctScanStatus(`<i class="fa-solid fa-triangle-exclamation"></i> ${wnEscapeHtml(err?.message || '名刺を読み取れませんでした')}。手で入力してください。`, 'warn');
  } finally {
    ctScanBusy = false;
    if (btn) btn.disabled = false;
  }
}

/* ────────────────────────────────
   登録済みファイルから読み取る（ファイル詳細の「連絡先に登録」）
   ファイル詳細から dashboard.html?scan_file=123 で来る。
   読み取りと連絡先フォームはこちらに一式あるので、画面を二重に持たない。
   ──────────────────────────────── */
async function _ctScanFromFile(fileId) {
  openContactsModal();
  _ctScanStatus('<i class="fa-solid fa-spinner fa-spin"></i> ファイルを読み込んでいます…');
  try {
    const blob = await _ctFileToCardBlob(fileId);
    if (!blob) throw new Error('このファイルは名刺として読み取れません');
    await scanBusinessCard(blob);
  } catch (err) {
    _ctScanStatus(`<i class="fa-solid fa-triangle-exclamation"></i> ${wnEscapeHtml(err?.message || 'ファイルを読み取れませんでした')}`, 'warn');
  }
}

/* What'sNo上のファイルを名刺画像（JPEG）にする。PDFは1ページ目を描画する */
async function _ctFileToCardBlob(fileId) {
  const f = allFiles.find(x => String(x.id) === String(fileId));
  const name = f?.file_name ?? '';
  const ext  = name.split('.').pop().toLowerCase();
  const mime = f?.mime_type ?? '';

  const buffer = await wnFetchFileBuffer(fileId);
  if (!buffer) throw new Error('ファイルを取得できませんでした');

  if (mime === 'application/pdf' || ext === 'pdf') {
    if (typeof pdfjsLib === 'undefined') throw new Error('PDFを読み取れません');
    const pdf  = await pdfjsLib.getDocument({ data: buffer }).promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // 文字がつぶれると誤読するので、名刺スキャンと同じ長辺1600pxで描画する
    const scale    = Math.max(1, 1600 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas   = document.createElement('canvas');
    canvas.width   = Math.round(viewport.width);
    canvas.height  = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';                 // 透過PDFをJPEGにすると黒くつぶれる
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    pdf.destroy?.();
    return await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
  }

  return new Blob([buffer], { type: mime || 'image/jpeg' });
}

/* ────────────────────────────────
   名刺のまとめ読み取り（溜まった名刺を一度に処理する）
   本番APIは単一ワーカーなので並列にせず1枚ずつ処理し、進捗を出す。
   ──────────────────────────────── */
let ctBulkRows = [];      // [{name, company, email, kana, phone, fax, cardPath, tagIds, dupId, error}]
let ctBulkBusy = false;

function openCardBulkModal() {
  const el = document.getElementById('cardBulkModal');
  if (el.classList.contains('hidden')) wnLockBodyScroll();
  el.classList.remove('hidden');
}
function closeCardBulkModal() {
  if (ctBulkBusy) return;
  const el = document.getElementById('cardBulkModal');
  if (!el.classList.contains('hidden')) wnUnlockBodyScroll();
  el.classList.add('hidden');
  ctBulkRows = [];
}

function _ctBulkProgress(done, total, label) {
  const txt = document.getElementById('cardBulkProgressText');
  const bar = document.getElementById('cardBulkProgressBar');
  const box = document.getElementById('cardBulkProgress');
  if (box) box.style.display = total ? 'block' : 'none';
  if (txt) txt.textContent = label ?? `${done} / ${total} 枚を読み取りました`;
  if (bar) bar.style.width = total ? `${Math.round(done / total * 100)}%` : '0';
}

async function scanCardsBulk(files) {
  if (ctBulkBusy) return;
  ctBulkBusy = true;
  ctBulkRows = [];
  openCardBulkModal();
  document.getElementById('cardBulkList').innerHTML = '';
  document.getElementById('cardBulkNote').textContent = '';
  document.getElementById('cardBulkSaveBtn').disabled = true;
  _ctBulkProgress(0, files.length, `0 / ${files.length} 枚を読み取っています…`);

  for (let i = 0; i < files.length; i++) {
    _ctBulkProgress(i, files.length, `${i + 1}枚目を読み取っています…（全${files.length}枚）`);
    try {
      const blob = await _ctShrinkImage(files[i]);
      const d    = await wnScanBusinessCard(blob);
      const email = (d.email || '').trim();
      const dup   = email ? allContactsCache.find(c => (c.email || '').toLowerCase() === email.toLowerCase()) : null;
      // 同じ会社の人が既にいればタグを引き継ぐ（個別登録と同じ扱い）
      const sameCompany = d.company ? allContactsCache.filter(c => c.company_name === d.company) : [];
      ctBulkRows.push({
        fileName: files[i].name,
        name:     d.name || '',
        kana:     wnRomajiNameToKana(d.name_roman || ''),
        company:  d.company || '',
        email,
        phone:    d.phone || d.mobile || '',
        fax:      d.fax || '',
        cardPath: d.card_image_path || null,
        tagIds:   dup ? (dup.tag_ids ?? []) : [...new Set(sameCompany.flatMap(c => c.tag_ids ?? []))],
        dupId:    dup?.id ?? null,
        error:    null,
        checked:  !!email,
      });
    } catch (err) {
      ctBulkRows.push({ fileName: files[i].name, error: err?.message || '読み取れませんでした', checked: false });
    }
    _ctBulkProgress(i + 1, files.length);
    _ctRenderBulkList();
  }

  ctBulkBusy = false;
  _ctBulkProgress(files.length, files.length, `${files.length}枚の読み取りが終わりました`);
  _ctRenderBulkList();
}

function _ctRenderBulkList() {
  const box = document.getElementById('cardBulkList');
  if (!box) return;

  box.innerHTML = ctBulkRows.map((r, i) => {
    if (r.error) {
      return `<div class="ct-r" style="align-items:center;">
        <div style="flex:1;min-width:0;">
          <div class="nm" style="color:#C0562F;">読み取れませんでした</div>
          <div class="sub">${wnEscapeHtml(r.fileName)} — ${wnEscapeHtml(r.error)}</div>
        </div></div>`;
    }
    const badge = r.dupId
      ? '<span style="font-size:10px;font-weight:700;color:#C0562F;background:rgba(225,112,85,.12);padding:2px 6px;border-radius:4px;">更新</span>'
      : '<span style="font-size:10px;font-weight:700;color:#1565C0;background:rgba(33,150,243,.12);padding:2px 6px;border-radius:4px;">新規</span>';
    const noMail = !r.email;
    return `<div class="ct-r" style="align-items:center;${noMail ? 'opacity:.65;' : ''}">
      <input type="checkbox" data-bulk="${i}" ${r.checked ? 'checked' : ''} ${noMail ? 'disabled' : ''}
        style="width:16px;height:16px;flex-shrink:0;margin-top:2px;">
      <div style="flex:1;min-width:0;">
        <div class="nm">${wnEscapeHtml(r.name || '（名前が読み取れません）')}
          ${r.kana ? `<span class="kn">${wnEscapeHtml(r.kana)}</span>` : ''} ${badge}</div>
        <div class="sub">${r.company ? wnEscapeHtml(r.company) + ' · ' : ''}${
          noMail ? '<span style="color:#C0562F;">メールが読み取れないため登録できません（個別に登録してください）</span>' : wnEscapeHtml(r.email)}</div>
        ${r.phone || r.fax ? `<div class="sub">${r.phone ? 'TEL ' + wnEscapeHtml(r.phone) : ''}${r.phone && r.fax ? '　' : ''}${r.fax ? 'FAX ' + wnEscapeHtml(r.fax) : ''}</div>` : ''}
        ${r.tagIds?.length ? `<div style="margin-top:3px;">${r.tagIds.map(id => ctTag(id)).filter(Boolean)
            .map(t => `<span class="ct-mini"><span class="ct-dot" style="--c:${ctColor(t.group_id)}"></span>${wnEscapeHtml(t.name)}</span>`).join('')}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  box.querySelectorAll('[data-bulk]').forEach(cb => cb.addEventListener('change', () => {
    ctBulkRows[Number(cb.dataset.bulk)].checked = cb.checked;
    _ctUpdateBulkFooter();
  }));
  _ctUpdateBulkFooter();
}

function _ctUpdateBulkFooter() {
  const ready = ctBulkRows.filter(r => r.checked && !r.error && r.email);
  const noMail = ctBulkRows.filter(r => !r.error && !r.email).length;
  const failed = ctBulkRows.filter(r => r.error).length;
  const btn = document.getElementById('cardBulkSaveBtn');
  const lbl = document.getElementById('cardBulkSaveLabel');
  if (btn) btn.disabled = ctBulkBusy || ready.length === 0;
  if (lbl) lbl.textContent = ready.length ? `${ready.length}件をまとめて登録` : 'まとめて登録';

  const notes = [];
  if (ctBulkRows.some(r => r.kana)) notes.push('カナは名刺のローマ字から機械変換しています。登録後に一覧から直せます。');
  if (noMail) notes.push(`メールが読み取れなかった名刺が${noMail}枚あります（チェックできません）。`);
  if (failed) notes.push(`読み取りに失敗した名刺が${failed}枚あります。`);
  const note = document.getElementById('cardBulkNote');
  if (note) note.textContent = notes.join(' ');
}

async function saveCardBulk() {
  if (ctBulkBusy) return;
  const targets = ctBulkRows.filter(r => r.checked && !r.error && r.email);
  if (!targets.length) return;

  ctBulkBusy = true;
  document.getElementById('cardBulkSaveBtn').disabled = true;
  let done = 0, failed = 0;

  for (const r of targets) {
    _ctBulkProgress(done, targets.length, `${done + 1}件目を登録しています…（全${targets.length}件）`);
    try {
      // 同じメールがあればサーバー側(updateOrCreate)が更新に倒すので、新規・更新どちらも store でよい
      await wnSaveContact({
        name: r.name || r.company || '（名称未設定）',
        email: r.email,
        name_kana: r.kana,
        company_name: r.company,
        phone: r.phone,
        fax: r.fax,
        tag_ids: r.tagIds ?? [],
        card_image_path: r.cardPath,
      });
    } catch { failed++; }
    done++;
    _ctBulkProgress(done, targets.length);
  }

  ctBulkBusy = false;
  closeCardBulkModal();
  await renderContactsList();
  await loadContactTags();
  wnShowToast(failed ? `${done - failed}件を登録しました（${failed}件は失敗）` : `${done}件を登録しました`,
              failed ? 'warning' : 'success');
}

async function loadContactTags() {
  try {
    const data = await wnGetContactTags();
    ctGroups  = data.groups   ?? [];
    ctTags    = data.tags     ?? [];
    ctCanEdit = !!data.can_edit;
  } catch {
    ctGroups = []; ctTags = []; ctCanEdit = false;
  }
  _ctRenderNav();
  _ctRenderPicked();
  _ctRenderPanel();
  // 連絡先一覧の方が先に描画されているとタグ名を引けず、行にタグが出ないままになる
  _renderFilteredContacts();
}

async function renderContactsList() {
  const list = document.getElementById('contactsList');
  if (!list) return;
  list.innerHTML = '<div class="ct-empty"><i class="fa-solid fa-spinner fa-spin"></i> 読み込み中…</div>';

  try { allContactsCache = await wnGetContacts(); allContactsLoaded = true; }
  catch { list.innerHTML = '<div class="ct-empty" style="color:#E17055;">連絡先の取得に失敗しました</div>'; return; }

  _renderFilteredContacts();
  _ctRenderNav();      // 「すべて」「タグなし」の件数は連絡先が揃ってから確定する
}

/* 表示対象の連絡先（検索 → タグ絞り込み → あいうえお順） */
function _ctVisibleContacts() {
  const q = (document.getElementById('contactSearchInput')?.value ?? '').trim().toLowerCase();
  let list = allContactsCache.slice().sort((a, b) => ctJa(a.name_kana || a.name, b.name_kana || b.name));
  if (q) {
    list = list.filter(c => [c.name, c.name_kana, c.company_name, c.email, c.phone, c.fax]
      .some(v => v && String(v).toLowerCase().includes(q)));
  }
  if (ctFlt.size) {
    list = list.filter(c => {
      const ids = c.tag_ids ?? [];
      if (ctFlt.has('none') && ids.length === 0) return true;
      return ids.some(id => ctFlt.has(id));      // いずれかを含む（OR）
    });
  }
  return list;
}

function _renderFilteredContacts() {
  const list = document.getElementById('contactsList');
  if (!list) return;

  const contacts = _ctVisibleContacts();
  const cntEl = document.getElementById('contactsCount');
  if (cntEl) {
    const filtered = ctFlt.size || (document.getElementById('contactSearchInput')?.value ?? '').trim();
    cntEl.textContent = filtered ? `${contacts.length} / ${allContactsCache.length}件` : `${allContactsCache.length}件`;
  }
  document.getElementById('contactFilterBar')?.classList.toggle('hidden', ctFlt.size === 0);

  if (!allContactsCache.length) {
    list.innerHTML = '<div class="ct-empty">まだ連絡先がありません。<br>左のフォームから登録してください。</div>';
    return;
  }
  if (!contacts.length) {
    list.innerHTML = '<div class="ct-empty">条件に合う連絡先がありません。</div>';
    return;
  }

  list.innerHTML = contacts.map(c => {
    const tags = (c.tag_ids ?? []).map(ctTag).filter(Boolean).sort(ctByKana);
    const updated = c.updated_at && c.created_at && ctFmtDate(c.updated_at) !== ctFmtDate(c.created_at);
    return `
    <div class="ct-r" data-id="${c.id}">
      <div style="flex:1;min-width:0;">
        <div class="nm" title="クリックして編集">${wnEscapeHtml(c.name)}${c.name_kana ? `<span class="kn">${wnEscapeHtml(c.name_kana)}</span>` : ''}${
          c.has_card ? '<i class="fa-solid fa-id-card" title="名刺あり" style="margin-left:6px;font-size:10px;color:#B6BFC9;"></i>' : ''}</div>
        <div class="sub">${c.company_name ? `${wnEscapeHtml(c.company_name)} · ` : ''}${wnEscapeHtml(c.email)}</div>
        ${c.phone || c.fax ? `<div class="sub">${c.phone ? 'TEL ' + wnEscapeHtml(c.phone) : ''}${c.phone && c.fax ? '　' : ''}${c.fax ? 'FAX ' + wnEscapeHtml(c.fax) : ''}</div>` : ''}
        ${tags.length ? `<div style="margin-top:4px;">${tags.map(t =>
            `<span class="ct-mini"><span class="ct-dot" style="--c:${ctColor(t.group_id)}"></span>${wnEscapeHtml(t.name)}</span>`).join('')}</div>` : ''}
        <div class="meta">登録 ${ctFmtDate(c.created_at)}${c.created_by_name ? '　' + wnEscapeHtml(c.created_by_name) : ''}${
          updated ? `　／　更新 ${ctFmtDate(c.updated_at)}${c.updated_by_name ? '　' + wnEscapeHtml(c.updated_by_name) : ''}` : ''}</div>
      </div>
      <button class="ct-ib contact-mail-btn" data-email="${wnEscapeHtml(c.email)}" title="メールを送る"><i class="fa-solid fa-envelope"></i></button>
      <button class="ct-ib contact-edit-btn" title="編集"><i class="fa-solid fa-pen"></i></button>
      <button class="ct-ib del contact-del-btn" title="削除"><i class="fa-solid fa-trash"></i></button>
    </div>`;
  }).join('');

  list.querySelectorAll('.contact-mail-btn').forEach(btn => {
    btn.addEventListener('click', () => openContactMail(btn.dataset.email));
  });
  list.querySelectorAll('.contact-del-btn').forEach(btn => {
    btn.addEventListener('click', () => deleteContactById(btn.closest('[data-id]').dataset.id));
  });
  list.querySelectorAll('.contact-edit-btn').forEach(btn => {
    const c = contacts.find(x => String(x.id) === String(btn.closest('[data-id]').dataset.id));
    btn.addEventListener('click', () => { if (c) editContact(c); });
  });
  list.querySelectorAll('.ct-r .nm').forEach(nm => {
    const c = contacts.find(x => String(x.id) === String(nm.closest('[data-id]').dataset.id));
    nm.addEventListener('click', () => { if (c) editContact(c); });
  });
}

/* ── 右側のタグ一覧（絞り込み） ── */
function _ctRenderNav() {
  const nav = document.getElementById('contactTagNav');
  if (!nav) return;

  const noTag = allContactsCache.filter(c => !(c.tag_ids ?? []).length).length;
  const item  = t => `
    <div class="ct-nav-item ${ctFlt.has(t.id) ? 'on' : ''}" data-nav="${t.id}">
      <span class="ct-dot" style="--c:${ctColor(t.group_id)}"></span>
      <span class="nm">${wnEscapeHtml(t.name)}</span><span class="cnt">${t.count ?? 0}</span>
    </div>`;

  nav.innerHTML = `
    <div class="ct-nav-item ${ctFlt.size ? '' : 'on'}" data-nav="all"><span class="nm">すべて</span><span class="cnt">${allContactsCache.length}</span></div>
    ${ctGroups.map(g => {
      const list = ctTagsOf(g.id);
      if (!list.length) return '';
      return `<div class="ct-nav-head"><span class="ct-dot" style="--c:${ctColor(g.id)}"></span>${wnEscapeHtml(g.name)}</div>` + list.map(item).join('');
    }).join('')}
    ${ctUngrouped().length ? `<div class="ct-nav-head"><span class="ct-dot"></span>未分類</div>` + ctUngrouped().map(item).join('') : ''}
    ${!ctTags.length ? `<div style="font-size:11px;color:#B6BFC9;padding:10px 7px;line-height:1.7;">${
        ctCanEdit ? 'タグは左の<br>「タグを作る」から' : 'タグはまだありません'}</div>` : ''}
    ${noTag ? `<div class="ct-nav-head">その他</div>
      <div class="ct-nav-item ${ctFlt.has('none') ? 'on' : ''}" data-nav="none"><span class="nm">タグなし</span><span class="cnt">${noTag}</span></div>` : ''}`;

  nav.querySelectorAll('[data-nav]').forEach(el => el.addEventListener('click', () => {
    const v = el.dataset.nav;
    if (v === 'all') ctFlt.clear();
    else {
      const key = v === 'none' ? 'none' : Number(v);
      ctFlt.has(key) ? ctFlt.delete(key) : ctFlt.add(key);
    }
    _ctRenderNav();
    _renderFilteredContacts();
  }));
}

/* ── フォームの選択中タグ ── */
function _ctRenderPicked() {
  const box = document.getElementById('contactPickedTags');
  const btn = document.getElementById('contactTagPickLabel');
  if (btn) {
    btn.textContent = ctSel.size ? `${ctSel.size}件のタグを選択中`
                                 : (ctTags.length ? 'タグを選ぶ' : (ctCanEdit ? 'タグを作る' : 'タグはまだありません'));
    btn.style.color      = ctSel.size ? 'var(--primary)' : '';
    btn.style.fontWeight = ctSel.size ? '700' : '';
  }
  if (!box) return;

  const picked = [...ctSel].map(ctTag).filter(Boolean).sort(ctByKana);
  box.innerHTML = picked.length
    ? picked.map(t => `<span class="ct-tag"><span class="ct-dot" style="--c:${ctColor(t.group_id)}"></span>${wnEscapeHtml(t.name)}<i class="fa-solid fa-xmark" data-off="${t.id}"></i></span>`).join('')
    : '<span class="none">タグ未選択</span>';

  box.querySelectorAll('[data-off]').forEach(i => i.addEventListener('click', () => {
    ctSel.delete(Number(i.dataset.off));
    _ctRenderPicked(); _ctRenderPanel();
  }));
}

/* タグパネルをボタンの直下に固定配置する。.ct-left が内側スクロールになったため、
   絶対配置のままだとスクロール位置でボタンとパネルがずれる・切れるので position:fixed にして
   毎回ビューポート基準で計算し直す。画面下に収まらなければボタンの上に開く。 */
function _ctPositionPanel(wrap) {
  const panel = wrap.querySelector('.ct-pop-panel');
  const anchor = wrap.parentElement;   // .ct-pop-wrap
  if (!panel || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  panel.style.left  = `${rect.left}px`;
  panel.style.width = `${rect.width}px`;
  panel.style.top   = `${rect.bottom + 4}px`;
  requestAnimationFrame(() => {
    if (panel.getBoundingClientRect().bottom > window.innerHeight - 8) {
      panel.style.top = `${Math.max(8, rect.top - panel.offsetHeight - 4)}px`;
    }
  });
}

/* ── タグを選ぶ／作る／編集するパネル ── */
function _ctRenderPanel(focusId) {
  const wrap = document.getElementById('contactTagPanel');
  if (!wrap) return;
  if (!ctPop.open) { wrap.innerHTML = ''; return; }

  const hit = t => !ctPop.q || t.name.includes(ctPop.q) || (t.kana || '').includes(ctPop.q);

  const tagRow = t => ctPop.editTag === t.id ? `
    <div class="ct-opt" style="gap:5px;flex-wrap:wrap;">
      <input class="ct-in sm" id="ctTagName" value="${wnEscapeHtml(t.name)}" style="flex:1;min-width:80px;">
      <input class="ct-in sm" id="ctTagKana" value="${wnEscapeHtml(t.kana || '')}" placeholder="よみ（任意）" style="width:96px;">
      <select class="ct-in sm" id="ctTagGroup" style="width:110px;">
        ${ctGroups.map(g => `<option value="${g.id}" ${g.id === t.group_id ? 'selected' : ''}>${wnEscapeHtml(g.name)}</option>`).join('')}
        <option value="" ${t.group_id ? '' : 'selected'}>未分類</option>
      </select>
      <button type="button" class="ct-link" data-tsave="${t.id}">保存</button>
      <button type="button" class="ct-link mut" data-tcancel="1">やめる</button>
    </div>` : `
    <div class="ct-opt ${ctSel.has(t.id) ? 'on' : ''}" ${ctPop.manage ? '' : `data-pick="${t.id}"`}>
      ${ctPop.manage ? `<span class="ct-dot" style="--c:${ctColor(t.group_id)}"></span>` : '<span class="chk"><i class="fa-solid fa-check"></i></span>'}
      ${wnEscapeHtml(t.name)}
      ${ctPop.manage ? `<span class="tools">
          <button type="button" class="ct-mini-ib" data-tedit="${t.id}" title="名前・グループを変える"><i class="fa-solid fa-pen"></i></button>
          <button type="button" class="ct-mini-ib del" data-tdel="${t.id}" title="タグを削除"><i class="fa-solid fa-trash"></i></button>
        </span>` : `<span class="cnt">${t.count ?? 0}</span>`}
    </div>`;

  const groupBlock = g => {
    const list = ctTagsOf(g.id).filter(hit);
    if (ctPop.q && !list.length) return '';
    return `
      <div class="ct-ghead">
        <span class="ct-dot" style="--c:${ctColor(g.id)}"></span>
        ${ctPop.editGroup === g.id
          ? `<input class="ct-in sm" id="ctGroupName" value="${wnEscapeHtml(g.name)}" style="width:150px;">
             <button type="button" class="ct-link" data-gsave="${g.id}">保存</button>
             <button type="button" class="ct-link mut" data-gcancel="1">やめる</button>`
          : `${wnEscapeHtml(g.name)}
             ${ctPop.manage ? `<span class="tools">
                 <button type="button" class="ct-mini-ib" data-gedit="${g.id}" title="グループ名を変える"><i class="fa-solid fa-pen"></i></button>
                 <button type="button" class="ct-mini-ib del" data-gdel="${g.id}" title="グループを削除"><i class="fa-solid fa-trash"></i></button>
               </span>` : ''}`}
      </div>
      ${list.map(tagRow).join('') || '<div style="font-size:11px;color:#B6BFC9;padding:3px 7px 6px 24px;">タグがありません</div>'}`;
  };

  const ungrouped = ctUngrouped().filter(hit);

  wrap.innerHTML = `<div class="ct-pop-panel">
    <div style="display:flex;gap:6px;align-items:center;">
      <input class="ct-in sm" id="contactTagPanelSearch" placeholder="タグを検索" value="${wnEscapeHtml(ctPop.q)}" style="flex:1;">
      ${ctCanEdit ? `<button type="button" class="ct-link ${ctPop.manage ? '' : 'mut'}" id="ctManageBtn">
          <i class="fa-solid fa-${ctPop.manage ? 'check' : 'gear'}"></i> ${ctPop.manage ? '編集を終える' : 'タグを編集'}
        </button>` : ''}
    </div>

    <div class="ct-pop-list">
      ${!ctTags.length && !ctGroups.length ? `<div class="ct-empty" style="padding:12px 7px;">
          まだタグがありません。${ctCanEdit ? '<br>まず <b>グループ</b>（例：仕入・加工先）を作り、その中にタグを追加してください。'
                                            : '<br>タグの作成は管理者のみ行えます。'}
        </div>` : ''}
      ${ctGroups.map(groupBlock).join('')}
      ${ungrouped.length ? `<div class="ct-ghead"><span class="ct-dot"></span>未分類</div>${ungrouped.map(tagRow).join('')}` : ''}
    </div>

    ${ctPop.newGroup ? `
      <div class="ct-row" style="margin-top:7px;">
        <input class="ct-in sm" id="ctNewGroupName" placeholder="グループ名（例: 仕入・加工先）" style="flex:1;">
        <button type="button" class="btn btn-accent btn-sm" id="ctNewGroupOk" style="font-size:11px;">作成</button>
        <button type="button" class="btn btn-ghost btn-sm" id="ctNewGroupCancel" style="font-size:11px;">やめる</button>
      </div>` : ''}
    ${ctPop.newTag ? `
      <div class="ct-row" style="margin-top:7px;flex-wrap:wrap;">
        <input class="ct-in sm" id="ctNewTagName" placeholder="タグ名（例: 曲げ加工）" style="flex:1;min-width:100px;">
        <input class="ct-in sm" id="ctNewTagKana" placeholder="よみ（任意）" style="width:100px;">
        <select class="ct-in sm" id="ctNewTagGroup" style="width:120px;">
          ${ctGroups.map(g => `<option value="${g.id}">${wnEscapeHtml(g.name)}</option>`).join('')}
          <option value="">未分類</option>
        </select>
        <button type="button" class="btn btn-accent btn-sm" id="ctNewTagOk" style="font-size:11px;">追加</button>
        <button type="button" class="btn btn-ghost btn-sm" id="ctNewTagCancel" style="font-size:11px;">やめる</button>
      </div>` : ''}

    ${ctCanEdit ? `<div class="ct-pop-foot">
      <button type="button" class="ct-link" id="ctOpenNewTag"><i class="fa-solid fa-plus"></i> 新しいタグ</button>
      <button type="button" class="ct-link" id="ctOpenNewGroup"><i class="fa-solid fa-folder-plus"></i> グループを追加</button>
      <span class="note">あいうえお順に並びます（漢字のタグは「よみ」を入れると正確に並びます）</span>
    </div>` : ''}

    <div class="ct-pop-done">
      <button type="button" class="btn btn-accent btn-sm" id="ctDoneBtn">
        <i class="fa-solid fa-check"></i> ${contactEditingId ? '更新する' : '選択を終える'}
      </button>
    </div>
  </div>`;

  _ctPositionPanel(wrap);
  _ctBindPanel(wrap);
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) { el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); }
  }
}

function _ctBindPanel(wrap) {
  const q = document.getElementById('contactTagPanelSearch');
  /* 開いている間は focus で再描画しない（focus → 再描画 → focus の無限ループになる） */
  q?.addEventListener('input', e => { ctPop.q = e.target.value.trim(); _ctRenderPanel('contactTagPanelSearch'); });

  document.getElementById('ctManageBtn')?.addEventListener('click', () => {
    ctPop.manage = !ctPop.manage; ctPop.editTag = ctPop.editGroup = null; _ctRenderPanel();
  });

  /* パネルが絶対配置でフォームの保存ボタンを覆うため、ここから確定できるようにする。
     既存の連絡先を編集中ならそのまま更新まで済ませる（タグだけ変えたい場合が大半のため）。 */
  document.getElementById('ctDoneBtn')?.addEventListener('click', () => {
    const editing = contactEditingId;
    _ctClosePanel();
    if (editing) addContactFromForm();
  });

  wrap.querySelectorAll('[data-pick]').forEach(el => el.addEventListener('click', () => {
    const id = Number(el.dataset.pick);
    ctSel.has(id) ? ctSel.delete(id) : ctSel.add(id);
    _ctRenderPicked(); _ctRenderPanel();
  }));

  /* タグ：作成・改名・削除 */
  document.getElementById('ctOpenNewTag')?.addEventListener('click', () => {
    ctPop.newTag = true; ctPop.newGroup = false; _ctRenderPanel('ctNewTagName');
  });
  document.getElementById('ctNewTagCancel')?.addEventListener('click', () => { ctPop.newTag = false; _ctRenderPanel(); });
  document.getElementById('ctNewTagOk')?.addEventListener('click', _ctCreateTag);
  document.getElementById('ctNewTagName')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); _ctCreateTag(); }
  });
  wrap.querySelectorAll('[data-tedit]').forEach(b => b.addEventListener('click', () => {
    ctPop.editTag = Number(b.dataset.tedit); _ctRenderPanel('ctTagName');
  }));
  wrap.querySelectorAll('[data-tcancel]').forEach(b => b.addEventListener('click', () => { ctPop.editTag = null; _ctRenderPanel(); }));
  wrap.querySelectorAll('[data-tsave]').forEach(b => b.addEventListener('click', async () => {
    const id   = Number(b.dataset.tsave);
    const name = document.getElementById('ctTagName').value.trim();
    if (!name) return;
    await _ctRun(() => wnUpdateContactTag(id, {
      name,
      kana:    document.getElementById('ctTagKana').value.trim(),
      groupId: document.getElementById('ctTagGroup').value || null,
    }), 'タグを更新しました');
    ctPop.editTag = null;
  }));
  wrap.querySelectorAll('[data-tdel]').forEach(b => b.addEventListener('click', async () => {
    const t = ctTag(b.dataset.tdel);
    if (!t) return;
    const used = t.count ?? 0;
    const msg = used
      ? `「${t.name}」を削除します。\nこのタグが付いた連絡先 ${used}件 からも外れます。よろしいですか？`
      : `「${t.name}」を削除しますか？`;
    if (!window.confirm(msg)) return;
    ctSel.delete(t.id); ctFlt.delete(t.id);
    await _ctRun(() => wnDeleteContactTag(t.id), 'タグを削除しました');
  }));

  /* グループ：作成・改名・削除 */
  document.getElementById('ctOpenNewGroup')?.addEventListener('click', () => {
    ctPop.newGroup = true; ctPop.newTag = false; _ctRenderPanel('ctNewGroupName');
  });
  document.getElementById('ctNewGroupCancel')?.addEventListener('click', () => { ctPop.newGroup = false; _ctRenderPanel(); });
  document.getElementById('ctNewGroupOk')?.addEventListener('click', _ctCreateGroup);
  document.getElementById('ctNewGroupName')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); _ctCreateGroup(); }
  });
  wrap.querySelectorAll('[data-gedit]').forEach(b => b.addEventListener('click', () => {
    ctPop.editGroup = Number(b.dataset.gedit); _ctRenderPanel('ctGroupName');
  }));
  wrap.querySelectorAll('[data-gcancel]').forEach(b => b.addEventListener('click', () => { ctPop.editGroup = null; _ctRenderPanel(); }));
  wrap.querySelectorAll('[data-gsave]').forEach(b => b.addEventListener('click', async () => {
    const name = document.getElementById('ctGroupName').value.trim();
    if (!name) return;
    await _ctRun(() => wnUpdateContactTagGroup(Number(b.dataset.gsave), name), 'グループ名を変更しました');
    ctPop.editGroup = null;
  }));
  wrap.querySelectorAll('[data-gdel]').forEach(b => b.addEventListener('click', async () => {
    const g = ctGroups.find(x => x.id === Number(b.dataset.gdel));
    if (!g) return;
    const inside = ctTagsOf(g.id);
    let deleteTags = false;
    if (inside.length) {
      deleteTags = window.confirm(
        `「${g.name}」には ${inside.length}件のタグがあります。\n\n` +
        `［OK］タグごと削除する（連絡先からも外れます）\n［キャンセル］タグは「未分類」に残す`);
    } else if (!window.confirm(`「${g.name}」を削除しますか？`)) {
      return;
    }
    await _ctRun(() => wnDeleteContactTagGroup(g.id, deleteTags), 'グループを削除しました');
  }));
}

async function _ctCreateTag() {
  const name = document.getElementById('ctNewTagName').value.trim();
  if (!name) return;
  const kana    = document.getElementById('ctNewTagKana').value.trim();
  const groupId = document.getElementById('ctNewTagGroup')?.value || null;
  const created = await _ctRun(() => wnCreateContactTag({ name, kana, groupId }), 'タグを追加しました');
  if (created?.id) ctSel.add(created.id);      // 作ったタグはそのまま選択状態に
  ctPop.newTag = false;
  _ctRenderPicked();
  _ctRenderPanel('contactTagPanelSearch');
}

async function _ctCreateGroup() {
  const name = document.getElementById('ctNewGroupName').value.trim();
  if (!name) return;
  await _ctRun(() => wnCreateContactTagGroup(name), 'グループを追加しました');
  ctPop.newGroup = false;
  ctPop.newTag   = true;                       // 続けてタグを足せるように
  _ctRenderPanel('ctNewTagName');
}

/* タグ系の書き込み → 一覧を取り直して再描画。失敗はトーストで知らせる */
async function _ctRun(fn, successMsg) {
  try {
    const result = await fn();
    const data = await wnGetContactTags();
    ctGroups  = data.groups   ?? [];
    ctTags    = data.tags     ?? [];
    ctCanEdit = !!data.can_edit;
    // 消えたタグが選択・絞り込みに残らないようにする
    const alive = new Set(ctTags.map(t => t.id));
    [...ctSel].forEach(id => { if (!alive.has(id)) ctSel.delete(id); });
    [...ctFlt].forEach(id => { if (id !== 'none' && !alive.has(id)) ctFlt.delete(id); });
    if (successMsg) wnShowToast(successMsg, 'success');
    _ctRenderPicked(); _ctRenderNav(); _ctRenderPanel(); _renderFilteredContacts();
    return result;
  } catch (err) {
    wnShowToast(err?.message || 'タグの保存に失敗しました', 'danger');
    return null;
  }
}

async function addContactFromForm() {
  if (contactsBusy) return;
  const nameEl    = document.getElementById('contactNameInput');
  const kanaEl    = document.getElementById('contactKanaInput');
  const companyEl = document.getElementById('contactCompanyInput');
  const emailEl   = document.getElementById('contactEmailInput');
  const phoneEl   = document.getElementById('contactPhoneInput');
  const faxEl     = document.getElementById('contactFaxInput');
  const name    = nameEl.value.trim();
  const kana    = kanaEl.value.trim();
  const company = companyEl.value.trim();
  const email   = emailEl.value.trim();

  if (!name)  { _contactShowError('名前を入力してください'); nameEl.focus(); return; }
  if (kana && !/^[ァ-ヶー\s　]+$/.test(kana)) { _contactShowError('カナは全角カタカナで入力してください'); kanaEl.focus(); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { _contactShowError('メールアドレスの形式が正しくありません'); emailEl.focus(); return; }
  _contactShowError('');

  const fields = {
    name, email,
    name_kana:    kana,
    company_name: company,
    phone:        phoneEl.value.trim(),
    fax:          faxEl.value.trim(),
    tag_ids:      [...ctSel],
  };
  // 名刺から読み取ったときだけ画像を紐づける（撮り直していなければ既存の名刺が残る）
  if (ctCardPath) fields.card_image_path = ctCardPath;

  contactsBusy = true;
  try {
    if (contactEditingId) {
      await wnUpdateContact(contactEditingId, fields);
      wnShowToast('連絡先を更新しました', 'success');
    } else {
      await wnSaveContact(fields);
      wnShowToast('連絡先を登録しました', 'success');
    }
    _contactCancelEdit();
    await renderContactsList();
    await loadContactTags();      // タグの使用件数を更新する
  } catch (err) {
    _contactShowError(err?.message || '連絡先の保存に失敗しました');
  } finally {
    contactsBusy = false;
  }
}

function editContact(c) {
  /* 値を入れる前に開く。畳んだまま focus() しても効かず、編集画面が出ないように見える */
  _ctOpenForm(true);
  contactEditingId = c.id;
  document.getElementById('contactNameInput').value    = c.name         ?? '';
  document.getElementById('contactKanaInput').value    = c.name_kana    ?? '';
  document.getElementById('contactCompanyInput').value = c.company_name ?? '';
  document.getElementById('contactEmailInput').value   = c.email        ?? '';
  document.getElementById('contactPhoneInput').value   = c.phone        ?? '';
  document.getElementById('contactFaxInput').value     = c.fax          ?? '';
  ctSel = new Set(c.tag_ids ?? []);

  document.getElementById('contactFormTitle').textContent   = '連絡先を編集する';
  document.getElementById('contactAddBtnIcon').className    = 'fa-solid fa-check';
  document.getElementById('contactAddBtnLabel').textContent = '更新する';
  document.getElementById('contactCancelEditBtn')?.classList.remove('hidden');

  // 名刺が添付されていれば控えを出す（読み取り違いをその場で見比べられる）
  ctScanPreviewBlob = null;   // 保存済みの名刺はローカルにBlobが無いので、回転時はURLから取得し直す
  ctCardPath = null;          // 直前に編集していた連絡先の名刺を持ち越さない
  const prev = document.getElementById('contactCardPreview');
  if (prev) {
    if (c.has_card) {
      prev.innerHTML = `<div class="ct-card-preview-frame">
          <img src="${wnContactCardUrl(c.id, c.card_ver)}" alt="${wnEscapeHtml(c.name)}の名刺" loading="lazy">
          <button type="button" class="ct-rotate-btn" title="90度回転"><i class="fa-solid fa-arrow-rotate-right"></i></button>
        </div>
        <div class="cap">登録時に読み取った名刺</div>`;
      prev.classList.remove('hidden');
    } else {
      prev.classList.add('hidden');
      prev.innerHTML = '';
    }
  }

  const meta = document.getElementById('contactMeta');
  if (meta) {
    meta.innerHTML = `
      <div><i class="fa-solid fa-clock-rotate-left" style="width:12px;"></i> 登録：${ctFmtDate(c.created_at)}　${wnEscapeHtml(c.created_by_name || '')}</div>
      <div><i class="fa-solid fa-pen" style="width:12px;"></i> 更新：${ctFmtDate(c.updated_at)}　${wnEscapeHtml(c.updated_by_name || '')}</div>`;
    meta.classList.remove('hidden');
  }

  _contactShowError('');
  _ctRenderPicked();
  _ctRenderPanel();
  document.getElementById('contactNameInput').focus();
  // スマホは一覧が下・フォームが上なので、編集開始時にフォームまで戻す
  if (wnIsMobileDevice()) document.querySelector('#contactsModal .ct-left')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function deleteContactById(id) {
  if (!window.confirm('この連絡先を削除しますか？')) return;
  wnDeleteContact(id)
    .then(ok => {
      if (ok) {
        if (String(contactEditingId) === String(id)) _contactCancelEdit();
        renderContactsList().then(() => { _ctRenderNav(); });
        loadContactTags();
        wnShowToast('連絡先を削除しました', 'success');
      } else {
        wnShowToast('削除に失敗しました', 'danger');
      }
    });
}

/* ────────────────────────────────
   ブラウザ内で完結するメール下書き（AIの往復を使わない経路）

   Geminiは1往復でも1.6秒前後かかる。宛先が連絡先で特定できて用件も定型なら、
   その1.6秒は「待つ意味のない待ち時間」なので、同じ判定をここでやって即メーラーを起動する。
   判定できないとき（宛先が不明・メール以外の指示）だけ従来どおりAIに任せる。
   ──────────────────────────────── */

// メール以外のスキルに振るべき指示。こちらはAIの判定に任せる
const WN_OTHER_SKILL_RE = /(共有リンク|リンクを|承認|決裁|申請|タグ)/;
// LINEで送る意図。LINEは宛先を持たないのでAIに宛先を解決させる必要がなく、
// ここで拾えたぶんは Gemini の往復（無料枠1日20回）を消費せずに済む
const WN_LINE_INTENT_RE = /(LINE|ライン)/i;

/* 用件ごとの本文。指示文に含まれる言葉で選ぶ（先に書いたものが優先） */
const WN_MAIL_BODY_TEMPLATES = [
  { re: /(見積|御見積|みつもり)/,
    body: 'お世話になっております。\n下記ファイルにつきまして、お見積もりをご依頼いたします。\nご確認のうえ、ご回答いただけますと幸いです。\nよろしくお願いいたします。' },
  { re: /(発注|注文)/,
    body: 'お世話になっております。\n下記ファイルの内容にて、発注させていただきます。\nご確認のほど、よろしくお願いいたします。' },
  { re: /(修正|変更|訂正)/,
    body: 'お世話になっております。\n修正した下記ファイルをお送りいたします。\nご確認のほど、よろしくお願いいたします。' },
  { re: /(納期|日程|スケジュール)/,
    body: 'お世話になっております。\n下記ファイルにつきまして、納期のご相談をさせていただきたくご連絡いたしました。\nご確認のほど、よろしくお願いいたします。' },
  { re: /(確認|チェック|査収)/,
    body: 'お世話になっております。\n下記ファイルをお送りいたします。\nご査収のうえ、ご確認いただけますでしょうか。\nよろしくお願いいたします。' },
];
const WN_MAIL_BODY_DEFAULT =
  'お世話になっております。\n下記ファイルを共有させていただきます。\nご確認のほど、よろしくお願いいたします。';

/* 指示文と連絡先を照合して宛先を1件特定する（サーバーの matchContactFromInstruction と同じ規則）。
   会社名・フルネーム・姓のいずれでも当たるよう、双方向の部分一致で見る。 */
function wnMatchContactLocal(instruction, contacts) {
  // 「○○さん / ○○様」等の宛名候補（敬称の直前2〜12文字）
  const cands = [];
  const re = /([\u3040-\u30FF\u4E00-\u9FFFA-Za-z]{2,12}?)(さん|様|氏|くん|ちゃん|殿)/g;
  let m;
  while ((m = re.exec(instruction)) !== null) {
    if (!cands.includes(m[1])) cands.push(m[1]);
  }

  for (const c of contacts) {
    const name    = (c.name         || '').trim();
    const company = (c.company_name || '').trim();
    if (!c.email) continue;
    // 1) 会社名が指示にそのまま含まれる
    if (company && instruction.includes(company)) return c;
    // 2) 連絡先名が指示にそのまま含まれる（姓のみ登録「松戸」← 指示「松戸さん」）
    if (name && instruction.includes(name)) return c;
    // 3) 宛名候補と連絡先名（フルネーム＋姓名分割）の双方向部分一致
    if (name && cands.length) {
      const parts = name.split(/[\s\u3000]+/).filter(Boolean);
      parts.push(name);
      for (const cand of cands) {
        for (const p of parts) {
          if (p.includes(cand) || cand.includes(p)) return c;
        }
      }
    }
  }
  return null;
}

/* 宛名ブロック（会社名＋氏名様）を付けた本文を組み立てる。
   サーバーの SendEmailSkill::draft と同じ形にして、AI経路と見た目を揃える。 */
function wnBuildLocalMailBody(instruction, contact = {}) {
  const hit  = WN_MAIL_BODY_TEMPLATES.find(t => t.re.test(instruction));
  const body = hit ? hit.body : WN_MAIL_BODY_DEFAULT;
  const company = (contact?.company_name || '').trim();
  const name    = (contact?.name         || '').trim();
  let prefix = '';
  if (company) prefix += company + '\n';
  if (name)    prefix += name + '様\n\n';
  return prefix + body;
}

/* AIを使わずに下書きを作れるなら作る。作れなければ null（＝AIに任せる） */
function wnLocalMailDraft(instruction, contacts) {
  if (!instruction) return null;
  if (WN_OTHER_SKILL_RE.test(instruction)) return null;   // 共有リンク・承認・タグはAIの判定に任せる

  const isLine = WN_LINE_INTENT_RE.test(instruction);
  const c = wnMatchContactLocal(instruction, contacts || []);
  /* メールは宛先が要るのでAIに任せる。LINEは送り先をアプリ側で選ぶため宛先なしでも下書きできる。
     宛先が連絡先で特定できたなら言い回しは問わない（"平野さんに" だけの指示まで
     AIに回すと、同じ結果を出すのに1.6秒よけいにかかる）。 */
  if (!isLine && (!c || !c.email)) return null;

  return {
    to_name:      (c?.name  || '').trim(),
    to_email:     c?.email  || '',
    body_message: wnBuildLocalMailBody(instruction, c),
    channel:      isLine ? 'line' : 'email',
    local:        true,
  };
}

/* 選択ファイルの共有リンクをまとめて発行し、キャッシュに載せる（発行済みは再利用）。
   キャッシュの中身は「共有オブジェクトに解決するPromise」で統一する（待つ側はこれをawaitする）。 */
function ensureShareLinks(files) {
  const missing = files.filter(f => !emailShareCache.has(f.id));
  if (missing.length === 0) return;
  const bulk = wnCreateSharesBulk(missing.map(f => f.id), { expiresDays: 30 });
  missing.forEach(f => emailShareCache.set(f.id, bulk.then(map => map?.[f.id] ?? null)));
}

/* 選択が落ち着いたところで共有リンクを先に発行しておく。
   メール送信の待ち時間はほぼこの発行（API 1往復）で、実行時に出すと
   そのまま待たされる。選んだ時点で済ませておけば押した瞬間に開ける。
   送らなかったぶんは未使用のまま30日で失効するので副作用はない。 */
let sharePrefetchTimer = null;
function scheduleSharePrefetch() {
  clearTimeout(sharePrefetchTimer);
  if (selectedIds.length === 0) return;
  // メール送信は拡張オプション。使わない会社では発行しない
  if (typeof wnHasExtendedOptions === 'function' && !wnHasExtendedOptions()) return;
  sharePrefetchTimer = setTimeout(() => {
    const files = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
    if (files.length) ensureShareLinks(files);
  }, 500);   // 範囲選択の連打や連続入力で毎回叩かないための間
}

async function runSkill(instruction) {
  if (skillBusy || !instruction) return;

  // 対象ファイル: 選択中の全ファイル。未選択なら促す。
  if (selectedIds.length === 0) { wnShowToast('対象のファイルを選択してください', 'info'); return; }
  const files = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  if (files.length === 0) { wnShowToast('選択ファイルが見つかりません', 'danger'); return; }
  const file = files[0]; // スキルAPI（宛先・下書き解決）には代表ファイルを渡す

  skillBusy = true;
  const input    = document.getElementById('searchInput');
  const send     = document.getElementById('skillSendBtn');
  const sendIcon = send.querySelector('i');
  const iconBase = sendIcon ? sendIcon.className : '';
  send.disabled = true;
  send.style.opacity = '.4';
  if (sendIcon) sendIcon.className = 'fa-solid fa-spinner fa-spin';   // 押した手応えをその場で返す

  const t0  = performance.now();
  const lap = {};
  try {
    /* 共有リンクの発行をAIの応答待ちより先に始める。
       以前は下書きが返ってきてから発行していたため、待ち時間が
       「AIの応答 ＋ リンク発行」の足し算になり、ファイルが多いほど遅かった。 */
    ensureShareLinks(files);

    // 連絡先は取得済みならキャッシュを使う（スキル実行のたびに1往復していた）
    if (!allContactsLoaded) {
      allContactsCache  = await wnGetContacts();
      allContactsLoaded = true;
    }
    lap.contacts = Math.round(performance.now() - t0);

    /* ① ブラウザ内で宛先と本文を組み立てられるならAIを呼ばない。
          Geminiは1往復でも1.6秒前後かかるが、連絡先で宛先が特定できる定型の指示なら
          同じ結果をここで即座に作れるので、その待ち時間には意味がない。 */
    let draft = wnLocalMailDraft(instruction, allContactsCache);

    if (!draft) {
      // ② 宛先が特定できない・メール以外の指示のときだけAIに任せる
      const res = await wnRunSkill(instruction, file.id, allContactsCache);
      lap.ai = Math.round(performance.now() - t0);

      // スキルが特定できなかった場合は入力を残してエラーを表示
      if (!res.action_type) {
        wnShowToast(res.message || '対応するスキルが見つかりませんでした', 'warning');
        skillBusy = false;
        if (sendIcon) sendIcon.className = iconBase;
        const hasText = input.value.trim() !== '';
        send.disabled = !hasText;
        send.style.opacity = hasText ? '1' : '.4';
        return;
      }

      // AIの無料枠切れ・障害でルールベース判定に落ちたことを黙って隠さない
      if (res.quota_exhausted) {
        wnShowToast('AIの利用上限に達したため、簡易的な下書きを作成しました', 'warning');
      }

      draft = res.draft || {};
    }

    // 共有モーダルを開く（共有リンクは上で発行済みのものを再利用する）
    const modalFiles = files.map(f => ({ id: f.id, name: f.file_name }));
    if (draft.channel === 'line') openLineModal(modalFiles);
    else                          openEmailModal(modalFiles);

    // LLMの下書きを流し込む（LINEは宛先欄が無いので本文だけ）
    if (draft.to_email && draft.channel !== 'line') {
      emailFieldChips.to = [{ email: draft.to_email }];
      renderEmailChips('to');
    }
    if (draft.body_message) {
      const msgEl = document.getElementById('emailMessage');
      const cnt   = document.getElementById('emailMsgCount');
      if (msgEl) msgEl.value = draft.body_message;
      if (cnt)   cnt.textContent = String(draft.body_message.length);
    }

    input.value = '';
    send.disabled = true;
    send.style.opacity = '.4';

    // LINEは送り先をアプリ側で選ぶ仕様なので、宛先が解決できていなくても送信まで進める
    const isLine = draft.channel === 'line';

    if (isLine || draft.to_email) {
      // 宛先が解決できた → 全ファイルの共有リンク発行完了を待つ（多くはAI待ちの間に完了済み）
      skillPendingName = '';
      const sharePromises = files.map(f => emailShareCache.get(f.id) ?? Promise.resolve(null));
      const rawShares = await Promise.all(sharePromises);
      const shareResults = files.map((f, i) => ({ id: f.id, name: f.file_name, url: rawShares[i]?.url ?? null }));
      lap.share = Math.round(performance.now() - t0);
      if (shareResults.some(s => !s.url)) {
        wnShowToast('共有リンクの生成を待っています。完了後に送信してください', 'info');
      } else {
        // _buildEmailContent() が参照する emailPregenShares を先に設定してからメーラーを起動する
        emailPregenShares = shareResults;
        const pref = wnGetMailerPref();
        // スマホはタップ直後でないと mailto / 新規タブがブロックされ「何も起きない」ため自動起動しない
        if (wnIsMobileDevice()) {
          wnShowToast(isLine
            ? '下の「LINEで送る」をタップしてください'
            : '下の「メールアプリ」または「Gmailで送る」をタップしてください', 'info');
        }
        // 指示がLINEなら記憶より指示を優先する（逆にメールの指示で記憶のLINEを開くと宛先が捨てられる）
        else if (isLine)            doSendEmailLine();
        else if (pref === 'gmail')  doSendEmailGmail();   // 2回目以降: 記憶したGmailを自動起動
        else if (pref === 'mailto') doSendEmailMailto();  // 2回目以降: 記憶した既定メールアプリを自動起動
        else wnShowToast('送信方法を選んでください（次回から自動で起動します）', 'info');  // 初回はモーダルで選択
      }
    } else {
      // 宛先が未解決 → 手入力を促し、入力されたら連絡先に保存する
      skillPendingName = draft.to_name || '';
      wnShowToast(`「${draft.to_name || '宛先'}」のメールアドレスを入力してください`, 'info');
    }
    // AIを使わなかった実行も履歴に残す（メーラー起動後に投げるので待ち時間には出ない）
    if (draft.local) wnLogSkillRun(instruction, file.id, draft);

    /* 遅いときにどこで待っているかを切り分けられるようにする（連絡先→AI→リンクの累積ms）。
       console.debug は DevTools の Verbose を開かないと見えず、報告してもらうのに不便だった */
    console.log('[skill] mode=%s contacts=%dms ai=%dms share=%dms total=%dms files=%d',
      draft.local ? 'local' : 'ai', lap.contacts ?? 0, lap.ai ?? 0, lap.share ?? lap.ai ?? 0,
      Math.round(performance.now() - t0), files.length);
  } catch (err) {
    wnShowToast(err?.message || 'スキルの実行に失敗しました', 'danger');
  } finally {
    skillBusy = false;
    if (sendIcon) sendIcon.className = iconBase;
    const hasText = input.value.trim() !== '';
    send.disabled = !hasText;
    send.style.opacity = hasText ? '1' : '.4';
  }
}

/* ────────────────────────────────
   データ取得
   ──────────────────────────────── */
function buildFileListParams() {
  const rawSearch = document.getElementById('searchInput').value.trim();
  const normalizedSearch = rawSearch ? normalizeVoiceQuery(rawSearch) : undefined;
  const params = {
    sort:           document.getElementById('sortFilter').value || 'newest',
    search:         normalizedSearch,
    search_reading: normalizedSearch ? toHiraganaQuery(normalizedSearch) : undefined,
  };
  if (selectedTags.length) params.tag = selectedTags.join(',');
  if (wnKind !== 'all') params.type = wnKind;

  /* 検索中はビューの絞り込みを外し、自分に見えるもの全体から探す。
     マイファイルと社内共有の2ビューしか無いので、ビュー内検索のままだと
     「自分のか共有か分からないファイル」を探すのに2回検索させることになる。 */
  if (normalizedSearch) return params;

  // 個人保管モードでは「マイファイル」を所有者基準にする（旧 mine=1 はアップロード者基準）
  if (navView === 'mine')    params.scope  = 'mine';
  if (navView === 'company') params.scope  = 'company';
  if (navView === 'recent')  params.recent = 1;
  if (navView === 'liked')   params.liked  = 1;
  /* フォルダー: マイファイル/社内共有のいちばん上では「どこにも入っていないもの」だけ、
     フォルダーの中ではそのフォルダーの中身だけ。タグで絞っているときはフォルダーを問わない */
  if (wnCurrentFolder) params.folder = wnCurrentFolder.id;
  else if (wnFolderViewActive()) params.folder = 'root';
  return params;
}

/* 1ページ目を取得（検索・タグ・並び替え等が変わった時の「やり直し」） */
async function loadFiles() {
  showLoading(true);
  wnPage    = 1;
  wnHasMore = true;

  const topZoneReady = wnLoadTopZone();
  const result = await wnGetFiles({ ...buildFileListParams(), page: 1, per_page: WN_PAGE_SIZE });
  await topZoneReady;
  showLoading(false);

  if (result.error) {
    /* 取得失敗時は既存リストを保持してエラートースト表示（誤った「空表示」を避ける） */
    if (typeof wnShowToast === 'function') {
      wnShowToast('ファイル一覧の取得に失敗しました。再読み込みしてください', 'danger');
    } else {
      console.warn('[loadFiles] error:', result.error);
    }
    return;
  }

  allFiles     = result.data;
  wnTotalCount = result.meta?.total ?? result.data.length;
  wnSetKindCounts(result.meta?.type_counts);
  wnHasMore    = result.meta ? result.meta.current_page < result.meta.last_page : false;
  renderFiles(true);
}

/* 続きのページを取得して末尾へ追加（無限スクロール） */
async function loadMoreFiles() {
  if (wnLoadingMore || !wnHasMore) return;
  wnLoadingMore = true;
  toggleLoadMoreSpinner(true);

  const nextPage = wnPage + 1;
  const result = await wnGetFiles({ ...buildFileListParams(), page: nextPage, per_page: WN_PAGE_SIZE });

  wnLoadingMore = false;
  toggleLoadMoreSpinner(false);

  if (result.error || !result.data || !result.data.length) {
    wnHasMore = false;   /* 失敗時は無限リトライを避け、次回の loadFiles() まで停止 */
    updateLoadMoreSentinel();
    return;
  }

  wnPage    = nextPage;
  wnHasMore = result.meta ? result.meta.current_page < result.meta.last_page : false;
  allFiles  = allFiles.concat(result.data);
  renderFiles(false, result.data);

  /* 追加後もまだ画面内に読み込み位置が残っていれば連鎖して次ページを読む
     （1ページ分がビューポートより短い画面で無限スクロールが止まらないように） */
  requestAnimationFrame(() => {
    const sentinel = document.getElementById('loadMoreSentinel');
    if (!sentinel || !wnHasMore || wnLoadingMore) return;
    const r = sentinel.getBoundingClientRect();
    if (r.top < window.innerHeight + 600) loadMoreFiles();
  });
}

function toggleLoadMoreSpinner(show) {
  const sentinel = document.getElementById('loadMoreSentinel');
  if (sentinel) sentinel.style.visibility = show ? 'visible' : 'hidden';
}

function ensureLoadMoreObserver() {
  if (wnLoadMoreObserver || typeof IntersectionObserver !== 'function') return;
  const sentinel = document.getElementById('loadMoreSentinel');
  if (!sentinel) return;
  wnLoadMoreObserver = new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting)) loadMoreFiles();
  }, { rootMargin: '600px 0px' });
  wnLoadMoreObserver.observe(sentinel);
}

function updateLoadMoreSentinel() {
  const sentinel = document.getElementById('loadMoreSentinel');
  if (!sentinel) return;
  sentinel.classList.toggle('hidden', !wnHasMore);
  if (wnHasMore) ensureLoadMoreObserver();
}

async function loadTags() {
  allTags = await wnGetTags();
  renderTagFilter();
}

/* ────────────────────────────────
   描画
   ──────────────────────────────── */
/* reset=true: フィルタ変更等でグリッドを丸ごと作り直す（allFiles全体を描画）
   reset=false: 無限スクロールでの追加読み込み。newItems だけをDOM末尾に追加する */
function renderFiles(reset = true, newItems = null) {
  const grid  = document.getElementById('fileGrid');
  const rows  = document.getElementById('fileListRows');
  const empty = document.getElementById('emptyMsg');
  const countLabel = document.getElementById('fileCountLabel');

  const viewLabels = { all: 'すべてのファイル', mine: 'マイファイル', company: '社内共有', recent: '最近のファイル', liked: 'いいね済み' };
  /* 検索中はビューの絞り込みが外れて全体を見ているので、見出しでそう伝える。
     「マイファイル」のまま他人のファイルが並ぶと、どこを見ているのか分からなくなる。 */
  const searchTerm = document.getElementById('searchInput')?.value.trim();
  document.getElementById('areaTitle').textContent = searchTerm
    ? `「${searchTerm}」の検索結果`
    : (viewLabels[navView] ?? 'すべてのファイル');
  countLabel.textContent = wnTotalCount ? `（${wnTotalCount}件）` : '';

  if (!allFiles.length) {
    grid.innerHTML = '';
    rows.innerHTML = '';
    /* フォルダーやピンがあるときは「ファイルがありません」の大きな表示は出さない */
    wnRenderEmpty(empty);
    wnAfterRender(true);
    updateLoadMoreSentinel();
    return;
  }
  empty.classList.add('hidden');

  const itemsToRender = reset ? allFiles : (newItems ?? []);
  if (reset) wnDateHeadReset();
  if (reset) {
    grid.innerHTML = wnWithDateHeads(allFiles, fileCardHtml, 'grid');
    rows.innerHTML = wnWithDateHeads(allFiles, fileRowHtml, 'list');
  } else if (itemsToRender.length) {
    grid.insertAdjacentHTML('beforeend', wnWithDateHeads(itemsToRender, fileCardHtml, 'grid'));
    rows.insertAdjacentHTML('beforeend', wnWithDateHeads(itemsToRender, fileRowHtml, 'list'));
  }

  // サムネイルを非同期で差し込む（画像・PDF・動画） / reset時は全件、追加時は新規分のみ
  loadFileThumbnails(itemsToRender, { reset });
  // PDFのページ数バッジを非同期で差し込む（複数ページのみ表示）
  loadFilePageCounts(itemsToRender, { reset });
  // リスト表示時のみコメントを非同期で差し込む
  if (layoutView === 'list') loadRowComments(itemsToRender);
  // リスト表示時のみ関連資料を差し込む（wn-list-related.js）
  if (layoutView === 'list') wnLoadRowRelated(itemsToRender, { reset });

  // クリック等のイベントは新規追加分（reset時は全件）だけに束ねる。
  // 既存要素に張り直すと同一要素へのリスナー重複を招くため。
  const scopeEls = reset
    ? Array.from(document.querySelectorAll('[data-file-id]'))
    : itemsToRender.flatMap(f => Array.from(document.querySelectorAll(`[data-file-id="${f.id}"]`)));

  scopeEls.forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('.like-btn') || e.target.closest('.file-action-btn')) return;
      if (selectMode) {
        if (e.shiftKey && lastSelectedIndex !== null) rangeSelect(el.dataset.fileId);
        else toggleMergeSelect(el.dataset.fileId);
        return;
      }
      wnLastOpenedFileId = el.dataset.fileId;
      location.href = `file-detail.html?id=${el.dataset.fileId}`;
    });
  });

  // 選択モード中の再描画（ソート・フィルタ変更等）でも選択状態を復元
  if (selectMode) selectedIds.forEach(id => applySelectedVisual(id, true));
  wnAfterRender(reset);

  const likeBtnScope = reset
    ? Array.from(document.querySelectorAll('.like-btn[data-id]'))
    : itemsToRender.flatMap(f => Array.from(document.querySelectorAll(`.like-btn[data-id="${f.id}"]`)));

  likeBtnScope.forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const res = await wnToggleLike(btn.dataset.id);
      if (res) {
        btn.classList.toggle('liked', res.liked);
        btn.querySelector('i').className = `fa-${res.liked ? 'solid' : 'regular'} fa-heart`;
        btn.querySelector('span').textContent = res.count;

        // IG-feed の場合、メタ行のいいね数も同期
        const post = btn.closest('[data-file-id]');
        const metaLike = post?.querySelector('.ig-post-meta .liked-count');
        if (metaLike) {
          metaLike.classList.toggle('is-liked', res.liked);
          metaLike.innerHTML = `<i class="fa-${res.liked ? 'solid' : 'regular'} fa-heart"></i>${res.count}`;
        }
      }
    });
  });

  updateLoadMoreSentinel();
}

/* ────────────────────────────────
   サムネイルキャッシュ（IndexedDB）
   キー: `thumb_{fileId}_{updated_at}`
   値:   Blob（JPEG）
   ──────────────────────────────── */
const ThumbCache = (() => {
  const DB_NAME    = 'wn-thumb-cache';
  const STORE_NAME = 'thumbs';
  const VERSION    = 1;
  let db = null;

  function open() {
    if (db) return Promise.resolve(db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = e => {
        e.target.result.createObjectStore(STORE_NAME);
      };
      req.onsuccess = e => { db = e.target.result; resolve(db); };
      req.onerror   = () => reject(req.error);
    });
  }

  async function get(key) {
    const d = await open();
    return new Promise((resolve, reject) => {
      const tx  = d.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror   = () => reject(req.error);
    });
  }

  async function set(key, blob) {
    const d = await open();
    return new Promise((resolve, reject) => {
      const tx  = d.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).put(blob, key);
      req.onsuccess = () => resolve();
      req.onerror   = () => reject(req.error);
    });
  }

  /* 古いキャッシュを削除（同じfileIdで別バージョンのキー） */
  async function evictOld(fileId) {
    const d = await open();
    return new Promise(resolve => {
      const tx    = d.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req   = store.openCursor();
      req.onsuccess = e => {
        const cursor = e.target.result;
        if (!cursor) { resolve(); return; }
        if (String(cursor.key).startsWith(`thumb_${fileId}_`)) cursor.delete();
        cursor.continue();
      };
      req.onerror = () => resolve();
    });
  }

  return { get, set, evictOld };
})();

/* ページ内メモリキャッシュ（ObjectURL、タブを閉じると消える） */
const thumbMemCache = {};

/* サムネイル生成バージョン（解像度等を変えたら上げてキャッシュを再生成させる） */
const THUMB_VER = 'v18'; // TIFF を UTIF.js で JPEG 化（旧版は原本TIFFをキャッシュしていた）
/* Excel/Word サムネイルの描画倍率（論理座標×この倍率で高解像度化） */
const THUMB_SS = 2;

/* iOS / モバイル判定。
   iOS Safari はタブ毎メモリ上限が厳しく、高解像度canvasのgetImageData/blur
   や動画デコードを並列実行すると数百MBに達してOOMでタブが落ちる
   （「問題が繰り返し起きました」）。モバイルでは並列数・描画解像度を絞り、
   動画は画像の後に1本ずつ処理してピークメモリを抑える。 */
const WN_IS_MOBILE = (() => {
  try {
    const ua = navigator.userAgent || '';
    const iOS = /iP(hone|ad|od)/.test(ua)
             || (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1); // iPadOS
    const android = /Android/.test(ua);
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return iOS || android || (coarse && (window.innerWidth || 0) < 1024);
  } catch { return false; }
})();

/* canvas のバッキングストアを即解放（Safari は参照を切っても backing store の
   解放が遅く、連続生成でメモリが積み上がるため明示的に 0×0 にする）。 */
function wnFreeCanvas() {
  for (const c of arguments) {
    try { if (c) { c.width = 0; c.height = 0; } } catch {}
  }
}

/* 保存するサムネイルの長辺ピクセル（表示サイズ×DPRに近づけるほど細線が濃く残る）。
   モバイルはメモリ優先で 720px 固定（カードは小さく表示されるため実害なし）。 */
function wnThumbTargetLong() {
  if (WN_IS_MOBILE) return 720;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return Math.round(Math.min(1440, Math.max(720, 720 * dpr)));
}

/* 高品質縮小: 1/2ずつ段階的に縮小して図面の細線がかすれるのを防ぐ
   （大きい画像をブラウザに一気に縮小させると細線が飛ぶため、
    Googleドライブのサムネイルと同様に縮小済み画像を保存する） */
function wnShrinkCanvas(src, targetLong) {
  let cur = src;
  while (Math.max(cur.width, cur.height) > targetLong * 2) {
    const next = document.createElement('canvas');
    next.width  = Math.max(1, Math.round(cur.width / 2));
    next.height = Math.max(1, Math.round(cur.height / 2));
    const ctx = next.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, next.width, next.height);
    cur = next;
  }
  if (Math.max(cur.width, cur.height) > targetLong) {
    const ratio = targetLong / Math.max(cur.width, cur.height);
    const next = document.createElement('canvas');
    next.width  = Math.max(1, Math.round(cur.width * ratio));
    next.height = Math.max(1, Math.round(cur.height * ratio));
    const ctx = next.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, next.width, next.height);
    cur = next;
  }
  return cur;
}

/* EXIF Orientation を画素に焼き込んで再エンコード。
   iOS Safari が object-fit:cover + aspect-ratio で EXIF 回転を無視する不具合対策。
   対象は EXIF を持つ JPEG/HEIC のみ。失敗時は元 blob をそのまま返す。 */
async function wnNormalizeImageBlob(blob) {
  try {
    if (typeof createImageBitmap !== 'function') return blob;
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    canvas.width  = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close?.();
    const out = wnShrinkCanvas(canvas, wnThumbTargetLong());  // 既存の高品質段階縮小を再利用
    const re  = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.9));
    wnFreeCanvas(canvas, out);   // フル解像度canvasを即解放（モバイルOOM対策）
    return re || blob;
  } catch {
    return blob;  // createImageBitmap 非対応や失敗時は元のまま
  }
}

/* 余白自動トリミング: 四隅の色を背景色とみなし、内容の外接矩形+少しの余白で切り出す。
   余白が大きい図面ほど内容が拡大されて見やすくなる。
   誤検出防止のため、極端なクロップやほぼ余白なしの場合は元のまま返す */
function wnTrimMargins(canvas, pad = 0.03) {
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

    /* 速度のため間引き走査（長辺600サンプル程度） */
    const stepX = Math.max(1, Math.floor(w / 600));
    const stepY = Math.max(1, Math.floor(h / 600));
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y += stepY) {
      for (let x = 0; x < w; x += stepX) {
        if (!isBg(idx(x, y))) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return canvas;  /* 全面背景 */

    minX = Math.max(0, minX - Math.round(w * pad));
    maxX = Math.min(w - 1, maxX + Math.round(w * pad));
    minY = Math.max(0, minY - Math.round(h * pad));
    maxY = Math.min(h - 1, maxY + Math.round(h * pad));
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    if (cw < w * 0.3 || ch < h * 0.3) return canvas;    /* 切りすぎ→誤検出の可能性 */
    if (cw > w * 0.95 && ch > h * 0.95) return canvas;  /* ほぼ余白なし */

    const out = document.createElement('canvas');
    out.width = cw; out.height = ch;
    out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
    return out;
  } catch { return canvas; }
}

/* 線画強調: アンシャープマスクで輪郭を立たせ、ガンマで薄くなった線を締める
   （縮小で淡いグレーになった図面の細線をGoogleドライブ風にくっきり見せる） */
function wnEnhanceLineArt(canvas, amount = 1.3, gamma = 1.55) {
  try {
    const w = canvas.width, h = canvas.height;
    const ctx  = canvas.getContext('2d');
    const blur = document.createElement('canvas');
    blur.width = w; blur.height = h;
    const bctx = blur.getContext('2d');
    bctx.filter = 'blur(1px)';  /* filter未対応ブラウザでは差分0となり実質ガンマのみ適用 */
    bctx.drawImage(canvas, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const bim = bctx.getImageData(0, 0, w, h);
    const s = img.data, b = bim.data;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, gamma));
    for (let i = 0; i < s.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        let v = s[i + c] + amount * (s[i + c] - b[i + c]);
        v = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
        s[i + c] = lut[v];
      }
    }
    ctx.putImageData(img, 0, 0);
  } catch { /* 失敗してもサムネイル自体は無加工で出す */ }
}

/* サムネ生成スキップ閾値（重すぎてモバイルで詰まる/落ちるもの） */
const OFFICE_MAX_BYTES = 2 * 1024 * 1024;     /* 2MB超のOffice（クライアント生成時のみ） */
const VIDEO_MAX_BYTES  = 200 * 1024 * 1024;   /* 200MB超の動画 */

/* ── 3Dモデル (STL / STEP) のサムネイル ──
   画面外の iframe に model3d.html（ファイル詳細と同じ3D表示）を開き、等角の画を撮る。
   - STEP の解析部品は約10MBあり解析も重いので、一覧で作るのは PC で 30MB 以下だけ・1件ずつ。
     それ以外はファイル詳細を開いたときに作られる（wn-file-detail.js）。サーバーに保存されれば全端末で出る
   - 1件ごとに iframe を作り直して捨てる（WebGL とメモリを確実に解放するため）
   - 作れなかったファイルは端末に覚えておき、一覧を開くたびに重いダウンロードを繰り返さない */
const WN_3D_EXTS = ['stl', 'stp', 'step'];
const MODEL3D_THUMB_MAX_BYTES = 30 * 1024 * 1024;
const WN_3D_FAIL_KEY = 'wn_3d_thumb_failed';
let wnModel3dChain = Promise.resolve();

function wnModel3dFailed(f) {
  try { return (JSON.parse(localStorage.getItem(WN_3D_FAIL_KEY) || '[]')).includes(`${f.id}_${f.updated_at ?? ''}`); }
  catch { return false; }
}
function wnModel3dMarkFailed(f) {
  try {
    const list = JSON.parse(localStorage.getItem(WN_3D_FAIL_KEY) || '[]');
    list.push(`${f.id}_${f.updated_at ?? ''}`);
    localStorage.setItem(WN_3D_FAIL_KEY, JSON.stringify(list.slice(-200)));
  } catch {}
}

function wnModel3dThumb(f, ext) {
  const run = wnModel3dChain.then(() => wnModel3dThumbRun(f, ext));
  wnModel3dChain = run.catch(() => {});
  return run;
}

async function wnModel3dThumbRun(f, ext) {
  const buffer = await wnFetchFileBuffer(f.id, { timeoutMs: 180000 });
  if (!buffer) return null;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;pointer-events:none;';
  const ready = new Promise(r => { frame.onload = r; });
  frame.src = 'model3d.html?v=20261112b';
  document.body.appendChild(frame);
  try {
    await ready;
    const ok = await frame.contentWindow.wnOpenModel(buffer, ext);
    const blob = ok ? await frame.contentWindow.wnModelThumb() : null;
    if (!blob) wnModel3dMarkFailed(f);
    return blob;
  } finally {
    frame.remove();
  }
}

function wnThumbEligible(f) {
  const ext  = (f.file_name || '').split('.').pop().toLowerCase();
  const mime = f.mime_type ?? '';
  const isOffice = ['xlsx','xls','xlsm','docx','docm'].includes(ext);
  const isVid    = mime.startsWith('video/') || ['mp4','mov','avi','webm'].includes(ext);
  if (isOffice && (f.file_size ?? 0) > OFFICE_MAX_BYTES) return false;
  if (isVid    && (f.file_size ?? 0) > VIDEO_MAX_BYTES)  return false;
  return mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','heic','heif','svg','tif','tiff'].includes(ext)
      || mime === 'application/pdf' || ext === 'pdf'
      || isVid
      || ext === 'dxf'
      || WN_3D_EXTS.includes(ext)
      || isOffice
      || ['pptx','ppt','pptm'].includes(ext)
      || (wnIsHtml(f.file_name, mime) && (f.file_size ?? 0) <= WN_HTML_THUMB_MAX_BYTES);
}

/* 取得キューの並列数。各タスクは主に軽い fetch/IDB 取得（サーバー保存済みサムネ or
   キャッシュヒット）なので広めに取り、グリッドを速く埋める。重いクライアント生成だけは
   別途 wnGenSem で厳しく絞る（モバイルOOM対策）。 */
const WN_THUMB_MAX = WN_IS_MOBILE ? 8 : 12;
let   wnThumbActive = 0;
const wnThumbQueue  = [];
let   wnThumbObserver = null;
let   wnPageCountObserver = null;
let   wnThumbById      = new Map();
let   wnThumbSeen       = new Set();
let   wnPageCountById   = new Map();
let   wnPageCountSeen   = new Set();

/* 重いクライアント生成（PDF/動画/HEIC等のcanvas処理）専用のセマフォ。
   取得が並列8でも、実際に生成まで進むタスクはモバイル1/PC3に制限してメモリ枯渇を防ぐ。 */
function wnMakeSemaphore(max) {
  let active = 0;
  const waiters = [];
  return {
    async acquire() {
      if (active < max) { active++; return; }
      await new Promise(r => waiters.push(r));
      active++;
    },
    release() {
      active--;
      const w = waiters.shift();
      if (w) w();
    },
  };
}
const wnGenSem = wnMakeSemaphore(WN_IS_MOBILE ? 1 : 3);

function wnPumpThumbs() {
  while (wnThumbActive < WN_THUMB_MAX && wnThumbQueue.length) {
    const f = wnThumbQueue.shift();
    wnThumbActive++;
    Promise.resolve(loadOneThumbnail(f)).finally(() => {
      wnThumbActive--;
      wnPumpThumbs();
    });
  }
}

/* ビューポート遅延ロード:
   画面に入った（手前400pxの先読み含む）カードのサムネイルだけ生成/取得する。
   全119件を一括処理していた旧方式では、動画/Officeがキュー後方に回り、
   モバイルでは表示まで時間がかかっていた。見ているカードを即処理する。 */
function wnThumbTrigger(el) {
  const m = (el.id || '').match(/^thumb-icon-(?:row-)?(.+)$/);
  if (!m) return;
  const id = m[1];
  if (wnThumbSeen.has(id)) return;
  const f = wnThumbById.get(id);
  if (!f || !wnThumbEligible(f)) return;
  wnThumbSeen.add(id);
  wnThumbQueue.push(f);
  wnPumpThumbs();
}

/* files: 今回対象にするファイル（無限スクロールでは新規追加分だけ渡す）
   reset: true ならobserverを作り直して1ページ目から観測しなおす（フィルタ変更等） */
function loadFileThumbnails(files = allFiles, { reset = true } = {}) {
  if (reset) {
    if (wnThumbObserver) { wnThumbObserver.disconnect(); wnThumbObserver = null; }
    wnThumbQueue.length = 0;
    wnThumbById = new Map();
    wnThumbSeen = new Set();
  }
  files.forEach(f => wnThumbById.set(String(f.id), f));

  const icons = [];
  files.forEach(f => {
    const c = document.getElementById(`thumb-icon-${f.id}`);
    const r = document.getElementById(`thumb-icon-row-${f.id}`);
    if (c) icons.push(c);
    if (r) icons.push(r);
  });

  if (typeof IntersectionObserver !== 'function') {
    icons.forEach(wnThumbTrigger);   // 非対応環境は全件（従来動作）
    return;
  }
  if (!wnThumbObserver) {
    wnThumbObserver = new IntersectionObserver((entries, obs) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        obs.unobserve(e.target);
        wnThumbTrigger(e.target);
      }
    }, { rootMargin: '400px 0px' });
  }
  icons.forEach(el => wnThumbObserver.observe(el));
}

/* ────────────────────────────────
   PDFページ数バッジ（複数ページある場合のみ表示）
   file-card / file-row / ig-post が画面内に入ったら pdf.js で
   ドキュメント構造だけ読み、numPages をキャッシュして反映する。
   ──────────────────────────────── */
function wnIsPdfFile(f) {
  const ext = (f.file_name || '').split('.').pop().toLowerCase();
  return f.mime_type === 'application/pdf' || ext === 'pdf';
}

function wnPageCountTrigger(el) {
  const id = el.dataset.fileId;
  if (!id || wnPageCountSeen.has(id)) return;
  const f = wnPageCountById.get(id);
  if (!f || !wnIsPdfFile(f)) return;
  wnPageCountSeen.add(id);
  loadOnePageCount(f);
}

function loadFilePageCounts(files = allFiles, { reset = true } = {}) {
  if (reset) {
    if (wnPageCountObserver) { wnPageCountObserver.disconnect(); wnPageCountObserver = null; }
    wnPageCountById = new Map();
    wnPageCountSeen = new Set();
  }
  files.forEach(f => wnPageCountById.set(String(f.id), f));

  const els = files.flatMap(f => Array.from(document.querySelectorAll(`[data-file-id="${f.id}"]`)));

  if (typeof IntersectionObserver !== 'function') {
    els.forEach(wnPageCountTrigger);
    return;
  }
  if (!wnPageCountObserver) {
    wnPageCountObserver = new IntersectionObserver((entries, obs) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        obs.unobserve(e.target);
        wnPageCountTrigger(e.target);
      }
    }, { rootMargin: '400px 0px' });
  }
  els.forEach(el => wnPageCountObserver.observe(el));
}

async function loadOnePageCount(f) {
  const cacheKey = `wn_pdf_pages_${f.id}_${f.updated_at ?? f.created_at ?? ''}`;
  let count = null;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) count = parseInt(cached, 10);
  } catch {}

  if (!count) {
    if (typeof pdfjsLib === 'undefined') return;
    await wnGenSem.acquire();
    try {
      const pdf = await pdfjsLib.getDocument({ url: wnPublicViewUrl(f.id) }).promise;
      count = pdf.numPages;
      pdf.destroy?.();
      try { localStorage.setItem(cacheKey, String(count)); } catch {}
    } catch { return; } finally {
      wnGenSem.release();
    }
  }

  if (!count || count <= 1) return;
  document.querySelectorAll(`[data-page-count-id="${f.id}"]`).forEach(el => {
    el.hidden = false;
    const cnt = el.querySelector('.cnt');
    if (cnt) cnt.textContent = count;
  });
}

function pageCountBadgeHtml(f, extraClass) {
  if (!wnIsPdfFile(f)) return '';
  return `<span class="wn-page-count-badge${extraClass ? ' ' + extraClass : ''}" data-page-count-id="${f.id}" hidden title="ページ数">
    <i class="fa-regular fa-copy"></i><span class="cnt"></span>
  </span>`;
}

async function loadOneThumbnail(f) {
  const iconId = `thumb-icon-${f.id}`;
  if (!document.getElementById(iconId) && !document.getElementById(`thumb-icon-row-${f.id}`)) return;

  const ext      = (f.file_name || '').split('.').pop().toLowerCase();
  const mime     = f.mime_type ?? '';
  /* 世代(WN_THUMB_GEN)も含める: サーバー世代を上げた時に古いIDBエントリも確実に無効化する */
  const gen      = (typeof WN_THUMB_GEN !== 'undefined') ? WN_THUMB_GEN : '';
  const cacheKey = `thumb_${f.id}_${f.updated_at ?? f.created_at ?? ''}_${THUMB_VER}_${gen}`;

  /* 文書系 (PDF/Excel/Word) は先頭(タイトル付近)を見せたいので object-position:top */
  const isDoc = (mime === 'application/pdf' || ext === 'pdf'
              || ['xlsx','xls','xlsm','docx','docm'].includes(ext)
              || wnIsHtml(f.file_name, mime));
  const appendOpts = isDoc ? { anchor: 'top' } : {};

  /* ── 画像ファイルのハイブリッド表示 ──
     PC: 原画像URLを直接表示（詳細画面と同じURL＝向き・内容が常に一致し確実）。
     モバイル: 下の統合フロー（IDB→サーバー400pxサムネ→クライアント生成）へ流し、
     フル解像度の原画像（数MB）ではなく極小サムネを使って帯域を大幅削減する。
     CSS(object-fit:cover)がトリミングを担う。遅延ロード済みなので画面外は取得しない。 */
  const isRawImage = mime.startsWith('image/')
    || ['png','jpg','jpeg','gif','webp','heic','heif','svg','tif','tiff'].includes(ext);
  const isSvg  = ext === 'svg' || mime === 'image/svg+xml';
  const isHeic = ['heic','heif'].includes(ext) || mime === 'image/heic' || mime === 'image/heif';
  /* TIFF も Safari 以外の <img> では表示できないので統合フロー（UTIF.js で JPEG 化）へ通す */
  const isTiff = wnIsTiff(f.file_name, mime);
  /* 原画像URLを直接表示する条件:
       PC: SVG/HEIC 以外の画像（JPEG/PNG等はブラウザが確実に表示できる）
       モバイル: SVG のみ（ベクター・極小でサーバーGD非対応）
     HEIC は Windows Chrome/Edge 等が <img> でデコードできずアイコン化するため、
     全環境で統合フロー（クライアント heic2any/ネイティブ生成→JPEG化）へ通す。 */
  if (isRawImage && !isHeic && !isTiff && (!WN_IS_MOBILE || isSvg)) {
    appendImg(iconId, wnPublicViewUrl(f.id));
    return;
  }

  try {
    /* ── メモリキャッシュ確認 ── */
    if (thumbMemCache[cacheKey]) {
      appendImg(iconId, thumbMemCache[cacheKey], appendOpts);
      return;
    }

    /* ── IndexedDBキャッシュ確認 ── */
    const cached = await ThumbCache.get(cacheKey).catch(() => null);
    if (cached) {
      const url = URL.createObjectURL(cached);
      thumbMemCache[cacheKey] = url;
      appendImg(iconId, url, appendOpts);
      return;
    }

    /* ── サーバー保存型サムネイル確認（画像/Office等）──
       保存済みなら極小JPEGを取得し、IndexedDB へも保存して再訪をゼロ通信化する。
       404（pdf/video/dxf/HEIC の未生成）なら下のクライアント生成へ進む。 */
    const serverBlob = await wnFetchServerThumb(f.id, f.updated_at ?? f.created_at);
    if (serverBlob) {
      await ThumbCache.evictOld(f.id).catch(() => {});
      await ThumbCache.set(cacheKey, serverBlob).catch(() => {});  // 永続化＝次回IDBヒット
      const url = URL.createObjectURL(serverBlob);
      thumbMemCache[cacheKey] = url;
      appendImg(iconId, url, appendOpts);
      return;
    }

    /* ── サーバーに無い → クライアント生成（生成後はサーバーへ保存して次回以降即配信） ──
       重いcanvas処理はモバイルでメモリを食うため wnGenSem で同時実行数を絞る。 */
    let blob = null;

    const directUrl = wnPublicViewUrl(f.id);

    await wnGenSem.acquire();
    try {
    if (isTiff) {
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const canvas = await wnTiffToCanvas(await res.arrayBuffer());
      const out = wnShrinkCanvas(canvas, wnThumbTargetLong());
      wnEnhanceLineArt(out);   /* スキャン図面が多いので PDF と同じく線画強調 */
      blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.90));
      wnFreeCanvas(canvas, out);

    } else if (wnIsHtml(f.file_name, mime)) {
      /* HTML: スクリプトを動かさず SVG(foreignObject) 経由で先頭画面を描く（wn-api.js） */
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const canvas = await wnHtmlToCanvas(await res.arrayBuffer());
      if (!canvas) return;
      const out = wnShrinkCanvas(canvas, wnThumbTargetLong());
      blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.90));
      wnFreeCanvas(canvas, out);

    } else if (['heic','heif'].includes(ext) || mime === 'image/heic' || mime === 'image/heif') {
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const srcBlob = await res.blob();

      /* iOS Safari は HEIC をネイティブデコードできる。重い heic2any(WASM,
         数十MB) を避けて createImageBitmap で直接縮小し、モバイルOOMを防ぐ。
         失敗時（Android 等ネイティブ非対応）は heic2any にフォールバック。 */
      if (typeof createImageBitmap === 'function') {
        try {
          const bmp = await createImageBitmap(srcBlob, { imageOrientation: 'from-image' });
          const c = document.createElement('canvas');
          c.width = bmp.width; c.height = bmp.height;
          c.getContext('2d').drawImage(bmp, 0, 0);
          bmp.close?.();
          const out = wnShrinkCanvas(c, wnThumbTargetLong());
          blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.85));
          wnFreeCanvas(c, out);
        } catch { blob = null; }
      }

      if (!blob) {
        if (typeof heic2any === 'undefined') return;
        const buffer = await srcBlob.arrayBuffer();
        let b = await heic2any({ blob: new Blob([buffer], { type: 'image/heic' }), toType: 'image/jpeg', quality: 0.70 });
        b = Array.isArray(b) ? b[0] : b;
        blob = await wnNormalizeImageBlob(b);   // EXIF 回転を焼き込み
      }

    } else if (mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','svg'].includes(ext)) {
      const res = await fetch(directUrl);
      if (!res.ok) return;
      blob = await res.blob();
      if (['jpg','jpeg'].includes(ext) || mime === 'image/jpeg') {
        blob = await wnNormalizeImageBlob(blob);  // EXIF 回転を焼き込み
      }

    } else if (mime === 'application/pdf' || ext === 'pdf') {
      if (typeof pdfjsLib === 'undefined') return;
      const pdf      = await pdfjsLib.getDocument({
        url: directUrl,
        cMapUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/standard_fonts/',
      }).promise;
      const page     = await pdf.getPage(1);
      /* 大きめに描画（スーパーサンプリング）してから高品質縮小で保存サイズへ落とす。
         モバイルは getImageData/blur のメモリが致命的なので長辺を絞る（1400px）。 */
      const ssLong = WN_IS_MOBILE ? 1400 : 2600;
      const base   = page.getViewport({ scale: 1 });
      const scale  = Math.min(WN_IS_MOBILE ? 2 : 4, Math.max(1.5, ssLong / Math.max(base.width, base.height)));
      const viewport = page.getViewport({ scale });
      const canvas   = document.createElement('canvas');
      canvas.width   = Math.round(viewport.width);
      canvas.height  = Math.round(viewport.height);
      const pdfCtx   = canvas.getContext('2d');
      pdfCtx.fillStyle = '#ffffff'; // 白背景を必ず塗る（透過PDFをJPEG化すると黒になるため）
      pdfCtx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: pdfCtx, viewport }).promise;
      /* 余白カット → 高品質縮小 → 線画強調 の順で内容を最大限大きく写す */
      const trimmed = wnTrimMargins(canvas);
      const out = wnShrinkCanvas(trimmed, wnThumbTargetLong());
      wnEnhanceLineArt(out);
      blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.90));
      wnFreeCanvas(canvas, trimmed, out);
      pdf.destroy?.();   // pdf.js のデコードバッファ・Workerメモリを解放

    } else if (mime.startsWith('video/') || ['mp4','mov','avi','webm'].includes(ext)) {
      blob = await new Promise(resolve => {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.muted = true; video.defaultMuted = true;
        video.playsInline = true; video.preload = 'auto';
        // iOS Safari は属性が無いとミュート自動再生を許可しないため属性も付与
        video.setAttribute('muted', '');
        video.setAttribute('playsinline', '');
        // display:none だと iOS Safari が動画データを読み込まないため画面外に配置する
        video.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:320px;height:180px;opacity:0.001;pointer-events:none;';
        document.body.appendChild(video);

        let captured = false;
        const finish = (b) => {
          if (captured) return;
          captured = true;
          clearTimeout(timer);
          try {
            // video.src を空にしてデコーダーバッファを即解放（iOS Safariのメモリ対策）
            try { video.pause(); } catch {}
            video.removeAttribute('src');
            video.src = '';
            video.load();
            document.body.removeChild(video);
          } catch {}
          resolve(b);
        };
        // 大容量動画のストリーミングを考慮し10秒でタイムアウト
        const timer = setTimeout(() => finish(null), 10000);

        const capture = () => {
          if (captured) return;
          try {
            const canvas = document.createElement('canvas');
            canvas.width  = video.videoWidth  || 320;
            canvas.height = video.videoHeight || 180;
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(b => { wnFreeCanvas(canvas); finish(b); }, 'image/jpeg', 0.80);
          } catch { finish(null); }
        };
        // rAF×2 でフレーム描画完了を待ってからキャプチャ（直後は黒になる端末がある）
        const captureSoon = () => requestAnimationFrame(() => requestAnimationFrame(capture));

        // iOS Safari は「再生」しないと canvas に黒しか描画されない。
        // ミュート自動再生で実フレームをデコードさせ、currentTime が進んだら
        // キャプチャして一時停止する。自動再生が拒否された場合は seek にフォールバック。
        video.addEventListener('loadedmetadata', () => {
          const seekTo = Math.min(0.5, (video.duration || 1) / 3);
          const p = video.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => { try { video.currentTime = seekTo; } catch {} });
          }
        });
        // 再生が 0.1 秒以上進んだ実フレームをキャプチャ（正常系・iOS含む）
        video.addEventListener('timeupdate', () => {
          if (!captured && video.currentTime >= 0.1) {
            try { video.pause(); } catch {}
            captureSoon();
          }
        });
        // seek 経路（自動再生フォールバック / 一部デスクトップ）
        video.addEventListener('seeked', captureSoon, { once: true });
        video.addEventListener('error', () => finish(null), { once: true });
        video.src = directUrl;
      });

    } else if (ext === 'dxf') {
      if (typeof wnDxfThumbnail !== 'function') return;
      const text = await wnFetchDxfText(f.id);
      if (!text) return;
      /* 大きめに描画してから高品質縮小（線を濃く残すスーパーサンプリング） */
      const canvas = document.createElement('canvas');
      canvas.width = 2048; canvas.height = 1024;
      if (!wnDxfThumbnail(canvas, text)) return;
      const out = wnShrinkCanvas(canvas, wnThumbTargetLong());
      wnEnhanceLineArt(out);
      blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.90));
      wnFreeCanvas(canvas, out);

    } else if (WN_3D_EXTS.includes(ext)) {
      if (WN_IS_MOBILE || (f.file_size ?? 0) > MODEL3D_THUMB_MAX_BYTES || wnModel3dFailed(f)) return;
      /* 3D は専用の順番待ち（1件ずつ）なので、待っている間は PDF 等の生成枠を空けておく */
      wnGenSem.release();
      try { blob = await wnModel3dThumb(f, ext); }
      finally { await wnGenSem.acquire(); }

    } else if (['xlsx','xls','xlsm'].includes(ext)) {
      if (typeof XLSX === 'undefined') return;
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const buffer = await res.arrayBuffer();
      const wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
      const canvas = document.createElement('canvas');
      canvas.width = 360 * THUMB_SS; canvas.height = 480 * THUMB_SS;
      if (!drawExcelThumbnail(canvas, wb)) return;
      blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));

    } else if (['docx','docm'].includes(ext)) {
      if (typeof mammoth === 'undefined') return;
      const res = await fetch(directUrl);
      if (!res.ok) return;
      const buffer = await res.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer: buffer });
      const canvas = document.createElement('canvas');
      canvas.width = 360 * THUMB_SS; canvas.height = 480 * THUMB_SS;
      if (!drawWordThumbnail(canvas, result.value || '')) return;
      blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));

    } else if (['pptx','ppt','pptm'].includes(ext)) {
      /* PowerPoint: サーバー変換済みPDF（preview-pdf）の1ページ目をサムネイル化。
         アップロード時にプリキャッシュ済みなので通常は即返る */
      if (typeof pdfjsLib === 'undefined') return;
      const res = await wnFetch(`/wn/files/${f.id}/preview-pdf`);
      if (!res || !res.ok) return;
      const buffer   = await res.arrayBuffer();
      const pdf      = await pdfjsLib.getDocument({ data: buffer }).promise;
      const page     = await pdf.getPage(1);
      const ssLong   = WN_IS_MOBILE ? 1400 : 2600;
      const base     = page.getViewport({ scale: 1 });
      const scale    = Math.min(WN_IS_MOBILE ? 2 : 4, Math.max(1.5, ssLong / Math.max(base.width, base.height)));
      const viewport = page.getViewport({ scale });
      const canvas   = document.createElement('canvas');
      canvas.width   = Math.round(viewport.width);
      canvas.height  = Math.round(viewport.height);
      const pptCtx   = canvas.getContext('2d');
      pptCtx.fillStyle = '#ffffff';
      pptCtx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: pptCtx, viewport }).promise;
      /* スライドは全面デザインが多いので余白カット・線画強調はかけない */
      const out = wnShrinkCanvas(canvas, wnThumbTargetLong());
      blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.90));
      wnFreeCanvas(canvas, out);
      pdf.destroy?.();
    }
    } finally {
      wnGenSem.release();   // 生成セマフォを必ず解放
    }

    if (!blob) return;

    /* ── IndexedDBに保存（同一端末の次回用） ── */
    await ThumbCache.evictOld(f.id).catch(() => {});
    await ThumbCache.set(cacheKey, blob).catch(() => {});

    /* ── サーバーへも保存（全端末・全ユーザーの次回を即配信化） ── */
    wnUploadThumb(f.id, blob);

    /* ── 表示 ── */
    const objUrl = URL.createObjectURL(blob);
    thumbMemCache[cacheKey] = objUrl;
    appendImg(iconId, objUrl, appendOpts);

  } catch(e) { console.warn('thumb error:', f.file_name, e); }
}

/* サーバー保存型サムネイルを fetch で取得して blob を返す（404・例外・タイムアウトは null）。
   blob を返すことで呼び出し側が IndexedDB へ永続化でき、再訪をゼロ通信化できる。
   URLは g(世代)+t(更新時刻) を含むのでHTTPキャッシュも効く。サーバーが画像/Officeを
   その場生成する場合に時間がかかることがあるため 8 秒で諦めてクライアント生成へ。 */
async function wnFetchServerThumb(fileId, updatedAt) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(wnThumbUrl(fileId, updatedAt), { signal: ctl.signal });
    if (!res.ok) return null;               // 404 → クライアント生成へ
    const blob = await res.blob();
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* Excelサムネイル: 最初のシートをミニ表として描画 */
function drawExcelThumbnail(canvas, workbook) {
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return false;
  const ws = workbook.Sheets[sheetName];
  if (!ws || !ws['!ref']) return false;

  const range = XLSX.utils.decode_range(ws['!ref']);
  const MAX_ROWS = 22;
  const MAX_COLS = 9;
  const rows = Math.min(range.e.r - range.s.r + 1, MAX_ROWS);
  const cols = Math.min(range.e.c - range.s.c + 1, MAX_COLS);
  if (rows <= 0 || cols <= 0) return false;

  /* 論理座標 (360x480) で描き、THUMB_SS 倍で高解像度ラスタライズ */
  const W = canvas.width / THUMB_SS;
  const H = canvas.height / THUMB_SS;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(THUMB_SS, 0, 0, THUMB_SS, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);

  /* 上部: Excelタイトルバー */
  const headerH = 22;
  ctx.fillStyle = '#107c41';
  ctx.fillRect(0, 0, W, headerH);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 12px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('Excel', 8, headerH / 2);

  /* 表領域 */
  const tableY = headerH;
  const tableH = H - tableY;
  const cellW = W / cols;
  const cellH = tableH / rows;

  ctx.font = '9px "Yu Gothic","Hiragino Sans","Meiryo",sans-serif';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 0.5;
  ctx.strokeStyle = '#d0d0d0';

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cellW;
      const y = tableY + r * cellH;

      /* ヘッダー行（1行目）: 薄青背景 */
      if (r === 0) {
        ctx.fillStyle = '#e3f2fd';
        ctx.fillRect(x, y, cellW, cellH);
      }

      ctx.strokeRect(x, y, cellW, cellH);

      const cellAddr = XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
      const cell = ws[cellAddr];
      if (cell && cell.v !== undefined && cell.v !== null && cell.v !== '') {
        const raw = String(cell.w ?? cell.v);
        const text = raw.length > 8 ? raw.slice(0, 7) + '…' : raw;
        ctx.fillStyle = r === 0 ? '#0d47a1' : '#222';
        ctx.fillText(text, x + 3, y + cellH / 2);
      }
    }
  }

  return true;
}

/* Wordサムネイル: テキスト先頭をページ風に描画 */
function drawWordThumbnail(canvas, text) {
  /* 論理座標 (360x480) で描き、THUMB_SS 倍で高解像度ラスタライズ */
  const W = canvas.width / THUMB_SS;
  const H = canvas.height / THUMB_SS;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(THUMB_SS, 0, 0, THUMB_SS, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);

  /* 上部: Wordタイトルバー */
  const headerH = 22;
  ctx.fillStyle = '#2b579a';
  ctx.fillRect(0, 0, W, headerH);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 12px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('Word', 8, headerH / 2);

  /* 本文を行に分割して描画 */
  const padding = 14;
  const startY = headerH + 16;
  const lineH = 12;
  const maxWidth = W - padding * 2;
  ctx.font = '10px "Yu Gothic","Hiragino Sans","Meiryo",sans-serif';
  ctx.fillStyle = '#222';
  ctx.textBaseline = 'top';

  const lines = (text || '').split(/\n+/).filter(l => l.trim()).slice(0, 40);
  let y = startY;
  for (const line of lines) {
    if (y + lineH > H - 4) break;
    /* 長すぎる行は折り返し */
    let remaining = line.trim();
    while (remaining && y + lineH <= H - 4) {
      let len = remaining.length;
      while (len > 0 && ctx.measureText(remaining.slice(0, len)).width > maxWidth) len--;
      if (len === 0) break;
      ctx.fillText(remaining.slice(0, len), padding, y);
      remaining = remaining.slice(len);
      y += lineH;
    }
  }

  return true;
}

function appendImg(iconId, url, opts = {}) {
  /* 文書系 (PDF/Excel/Word/DXF) は contain で全体を表示し白背景。
     画像/動画は中央クロップ (cover) のまま。 */
  const isDoc = opts.anchor === 'top';
  const objectFit      = isDoc ? 'contain' : 'cover';
  const objectPosition = isDoc ? 'top center' : 'center';

  /* カードビュー */
  const iconEl = document.getElementById(iconId);
  if (iconEl) {
    const thumb = iconEl.closest('.file-card-thumb');
    if (thumb) {
      if (isDoc) thumb.style.background = '#fff';
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';   // メインスレッドのデコード待ちを避ける
      img.style.cssText = `width:100%;height:100%;object-fit:${objectFit};object-position:${objectPosition};display:block;position:absolute;inset:0;border-radius:4px 4px 0 0;`;
      img.onload = () => { iconEl.style.display = 'none'; thumb.appendChild(img); };
      img.onerror = () => {};
      img.src = url;
    }
  }

  /* リストビュー（行サムネイル） */
  const fileId = iconId.replace('thumb-icon-', '');
  const rowIconEl = document.getElementById(`thumb-icon-row-${fileId}`);
  if (rowIconEl) {
    const rowThumb = rowIconEl.closest('.file-row-thumb');
    if (rowThumb) {
      if (isDoc) rowThumb.style.background = '#fff';
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.style.cssText = `width:100%;height:100%;object-fit:${objectFit};object-position:${objectPosition};display:block;border-radius:4px;`;
      img.onload = () => { rowIconEl.style.display = 'none'; rowThumb.appendChild(img); };
      img.onerror = () => {};
      img.src = url;
    }
  }
}

function fileCardHtml(f) {
  const { icon, cls } = wnFileIcon(f.file_name, f.mime_type);
  const ext  = (f.file_name || '').split('.').pop().toLowerCase();
  const mime = f.mime_type ?? '';
  const hasThumb = mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','heic','heif','svg','tif','tiff'].includes(ext)
                || mime === 'application/pdf' || ext === 'pdf'
                || mime.startsWith('video/') || ['mp4','mov','avi','webm'].includes(ext)
                || ext === 'dxf'
                || WN_3D_EXTS.includes(ext)
                || ['xlsx','xls','xlsm','docx','docm','pptx','ppt','pptm'].includes(ext)
                || wnIsHtml(f.file_name, mime);
  const thumbHtml = hasThumb
    ? `<i class="fa-solid ${icon} file-type-icon ${cls}" id="thumb-icon-${f.id}"></i>`
    : `<i class="fa-solid ${icon} file-type-icon ${cls}"></i>`;

  /* 社内共有を見ているときに「社内共有」バッジは情報にならないので、個人のものだけ示す */
  const visBadgeHtml = (navView === 'company' && (f.visibility ?? 'company') === 'company') ? '' : wnVisibilityBadgeHtml(f);

  const apStatus = f.approval_status ?? 'none';
  const apBadge  = wnApprovalBadge(apStatus);
  const apBadgeHtml = apStatus !== 'none'
    ? `<span class="wn-card-badge" style="color:${apBadge.color};background:${apBadge.bg};">${apBadge.label}</span>`
    : '';

  const isNew   = Date.now() - Date.parse(f.created_at) < 48 * 3600 * 1000;
  const canMail = typeof wnHasExtendedOptions !== 'function' || wnHasExtendedOptions();
  const pin     = wnPinOfFile(f.id);
  const uname   = f.uploader?.name || '';

  return `
  <div class="file-card wn-card" data-file-id="${f.id}" ${wnCanDragCards() ? 'draggable="true"' : ''}>
    <div class="file-card-thumb">
      <span class="wn-select-check" data-check-id="${f.id}"><i class="fa-regular fa-circle"></i></span>
      ${thumbHtml}
      ${(visBadgeHtml || apBadgeHtml) ? `<div class="wn-card-badges">${visBadgeHtml}${apBadgeHtml}</div>` : ''}
      <span class="wn-card-kind">
        ${ext ? `<span class="wn-card-ext" style="background:${wnKindColor(ext)}">${h(ext.toUpperCase())}</span>` : ''}
        ${pageCountBadgeHtml(f, 'wn-card-pages')}
      </span>
      ${f.version > 1 ? `<span class="wn-card-ver">v${f.version}</span>` : ''}
      <span class="wn-card-pin${pin ? (pin.scope === 'all' ? ' is-all' : ' is-me') : ''}" data-pin-mark="f:${f.id}" title="${pin ? (pin.scope === 'all' ? '全員にピン留め' : 'ピン留め中') : ''}"><i class="fa-solid ${pin?.scope === 'all' ? 'fa-bullhorn' : 'fa-thumbtack'}"></i></span>
      <span class="wn-card-who">
        ${isNew ? '<span class="wn-card-new">NEW</span>' : ''}
        <span class="wn-card-date" title="${h(uname ? uname + ' · ' : '')}${h(wnFormatDate(f.created_at))} · ${h(wnFormatSize(f.file_size))}">
          ${uname ? `<span class="wn-avatar" style="background:${wnAvatarColor(uname)}">${h(uname.slice(0, 1))}</span>` : ''}${h(wnRelativeDate(f.created_at))}
        </span>
      </span>
      <div class="wn-card-hover">
        <button class="file-action-btn" data-wn-act="pin" data-key="f:${f.id}" title="ピン留め"><i class="fa-solid fa-thumbtack"></i></button>
        <button class="file-action-btn" data-wn-act="download" data-id="${f.id}" title="ダウンロード"><i class="fa-solid fa-download"></i></button>
        ${canMail ? `<button class="file-action-btn" data-wn-act="email" data-id="${f.id}" title="メールで共有" onmouseenter="prefetchEmailShare(${f.id})"><i class="fa-solid fa-envelope"></i></button>` : ''}
        <button class="file-action-btn" data-wn-act="menu" data-key="f:${f.id}" title="その他"><i class="fa-solid fa-ellipsis"></i></button>
      </div>
    </div>
    <div class="file-card-body">
      <div class="file-card-name wn-clamp2" title="${h(f.file_name)}">${h(f.file_name)}</div>
      <div class="wn-card-meta">
        <span class="wn-card-stats">
          ${(f.comment_count ?? 0) > 0 ? `<span class="wn-stat-hot" title="コメント"><i class="fa-solid fa-comment"></i>${f.comment_count}</span>` : ''}
          <button class="file-action-btn like-btn${f.liked ? ' liked' : ''}" data-id="${f.id}" title="いいね">
            <i class="fa-${f.liked ? 'solid' : 'regular'} fa-heart"></i><span>${(f.like_count ?? 0) || ''}</span>
          </button>
        </span>
        <button class="file-action-btn wn-card-more" data-wn-act="menu" data-key="f:${f.id}" title="その他"><i class="fa-solid fa-ellipsis-vertical"></i></button>
      </div>
    </div>
  </div>`;
}

/* リスト行の描画: モバイルは Instagram 風（B案）、PC は従来のテーブル風 */
function fileRowHtml(f) {
  return isMobileViewport() ? fileRowHtmlIG(f) : fileRowHtmlClassic(f);
}

function isMobileViewport() {
  return window.innerWidth <= 767;
}

/* === 従来のテーブル風（PC専用） === */
function fileRowHtmlClassic(f) {
  const { icon, cls } = wnFileIcon(f.file_name, f.mime_type);
  const ext  = (f.file_name || '').split('.').pop().toLowerCase();
  const mime = f.mime_type ?? '';
  const hasThumb = mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','heic','heif','svg','tif','tiff'].includes(ext)
                || mime === 'application/pdf' || ext === 'pdf'
                || mime.startsWith('video/') || ['mp4','mov','avi','webm'].includes(ext)
                || ext === 'dxf'
                || WN_3D_EXTS.includes(ext)
                || ['xlsx','xls','xlsm','docx','docm','pptx','ppt','pptm'].includes(ext)
                || wnIsHtml(f.file_name, mime);
  const iconContent = hasThumb
    ? `<i class="fa-solid ${icon} ${cls}" id="thumb-icon-row-${f.id}"></i>`
    : `<i class="fa-solid ${icon} ${cls}"></i>`;
  const approvalBadge = (() => {
    const s = f.approval_status ?? 'none';
    if (s === 'none') return '';
    const b = wnApprovalBadge(s);
    return `<span style="font-size:10px;font-weight:700;padding:2px 7px;border-radius:20px;color:${b.color};background:${b.bg};">${b.label}</span>`;
  })();
  const fnameSafe = h(f.file_name);
  return `
  <div class="file-row" data-file-id="${f.id}">
    <div class="file-row-thumb"><span class="wn-select-check" data-check-id="${f.id}"><i class="fa-regular fa-circle"></i></span>${iconContent}</div>
    <div class="file-row-name">
      <div class="file-row-filename">${fnameSafe}</div>
      <div class="file-row-tags">${(f.tags || []).slice(0, 5).map(t =>
        `<span class="tag" style="font-size:10px;padding:2px 7px;line-height:1.4;">${h(t.name)}</span>`
      ).join('')}</div>
      <div class="file-row-meta">
        ${f.version > 1 ? `<span class="file-card-version">v${f.version}</span>` : ''}
        ${approvalBadge}
        <span class="file-row-size">${wnFormatSize(f.file_size)}</span>
        <span class="file-row-date">${wnFormatDate(f.created_at)}</span>
        ${f.uploader?.name ? `<span class="file-row-uploader"><i class="fa-regular fa-user"></i>${h(f.uploader.name)}</span>` : ''}
        <span class="file-row-stat" title="閲覧数">
          <i class="fa-regular fa-eye"></i>${f.view_count ?? 0}
        </span>
        <span class="file-row-stat" title="コメント数">
          <i class="fa-regular fa-comment"></i>${f.comment_count ?? 0}
        </span>
        <button class="like-btn${f.liked ? ' liked' : ''}" data-id="${f.id}" title="いいね">
          <i class="fa-${f.liked ? 'solid' : 'regular'} fa-heart"></i>
          <span>${f.like_count ?? 0}</span>
        </button>
        <button class="btn btn-ghost btn-sm" title="メールで共有"
                onmouseenter="prefetchEmailShare(${f.id})"
                onclick="event.stopPropagation();openEmailModal([{id:${f.id},name:'${jsq(f.file_name)}'}])">
          <i class="fa-solid fa-envelope"></i>
        </button>
        <button class="btn btn-ghost btn-sm" title="削除"
                onclick="event.stopPropagation();confirmDeleteFile(${f.id},'${jsq(f.file_name)}')">
          <i class="fa-solid fa-trash"></i>
        </button>
        <button class="btn btn-ghost btn-sm" title="ダウンロード"
                onclick="event.stopPropagation();wnDownload(${f.id})">
          <i class="fa-solid fa-download"></i>
        </button>
        ${pageCountBadgeHtml(f)}
      </div>
    </div>
    <div class="file-row-related" id="row-related-${f.id}"></div>
    <div class="file-row-comments" id="row-comments-${f.id}">
      <div class="file-row-comments-loading"><i class="fa-solid fa-spinner fa-spin" style="font-size:11px;"></i></div>
    </div>
  </div>`;
}

/* === Instagram 風フィード（モバイル専用） === */
function fileRowHtmlIG(f) {
  const { icon, cls } = wnFileIcon(f.file_name, f.mime_type);
  const ext  = (f.file_name || '').split('.').pop().toLowerCase();
  const mime = f.mime_type ?? '';
  const hasThumb = mime.startsWith('image/') || ['png','jpg','jpeg','gif','webp','heic','heif','svg','tif','tiff'].includes(ext)
                || mime === 'application/pdf' || ext === 'pdf'
                || mime.startsWith('video/') || ['mp4','mov','avi','webm'].includes(ext)
                || ext === 'dxf'
                || WN_3D_EXTS.includes(ext)
                || ['xlsx','xls','xlsm','docx','docm','pptx','ppt','pptm'].includes(ext)
                || wnIsHtml(f.file_name, mime);
  const placeholderIcon = hasThumb
    ? `<i class="fa-solid ${icon} ${cls}" id="thumb-icon-row-${f.id}"></i>`
    : `<i class="fa-solid ${icon} ${cls}"></i>`;

  const fnameSafe = h(f.file_name);

  const tagList = f.tags || [];
  const headTag = tagList[0];
  const headTagHtml = headTag
    ? `<span class="ig-post-tag${headTag.source === 'ai' ? ' ai' : ''}">
         <i class="fa-solid ${headTag.source === 'ai' ? 'fa-wand-magic-sparkles' : 'fa-tag'}"></i>${h(headTag.name)}
       </span>`
    : '';

  const apStatus = f.approval_status ?? 'none';
  const apBadgeHtml = (() => {
    if (apStatus === 'none') return '';
    const b = wnApprovalBadge(apStatus);
    return `<span class="ig-post-approval" style="color:${b.color};background:${b.bg};">${b.label}</span>`;
  })();

  const versionHtml = f.version > 1
    ? `<span class="ig-post-version">v${f.version}</span>`
    : '';

  const restTags = tagList.slice(1, 5);
  const chipsHtml = restTags.length
    ? `<div class="ig-post-chips">${restTags.map(t =>
        `<span class="tag${''}">${h(t.name)}</span>`
      ).join('')}</div>`
    : '';

  const likeCount = f.like_count ?? 0;
  const viewCount = f.view_count ?? 0;
  const cmtCount  = f.comment_count ?? 0;

  return `
  <article class="ig-post" data-file-id="${f.id}">
    <div class="file-row-thumb">
      <span class="wn-select-check" data-check-id="${f.id}"><i class="fa-regular fa-circle"></i></span>
      ${headTagHtml}
      ${apBadgeHtml}
      ${placeholderIcon}
      ${versionHtml}
      <span class="ig-post-size"><i class="fa-solid fa-file"></i>${wnFormatSize(f.file_size)}</span>
    </div>

    <div class="ig-post-actions">
      <div class="left">
        <span class="ig-view-count" title="閲覧数">
          <i class="fa-regular fa-eye"></i><span>${viewCount}</span>
        </span>
        <button class="like-btn${f.liked ? ' liked' : ''}" data-id="${f.id}" title="いいね">
          <i class="fa-${f.liked ? 'solid' : 'regular'} fa-heart"></i>
          <span>${likeCount}</span>
        </button>
        <button class="file-action-btn ig-cmt-btn" title="コメント"
                onclick="event.stopPropagation();wnScrollToComment('${f.id}');">
          <i class="fa-regular fa-comment"></i><span class="ig-cmt-cnt">${cmtCount}</span>
        </button>
        <button class="file-action-btn" title="メールで共有"
                onmouseenter="prefetchEmailShare(${f.id})"
                onclick="event.stopPropagation();openEmailModal([{id:${f.id},name:'${jsq(f.file_name)}'}])">
          <i class="fa-regular fa-envelope"></i>
        </button>
        <button class="file-action-btn" title="ダウンロード"
                onclick="event.stopPropagation();wnDownload(${f.id})">
          <i class="fa-solid fa-download"></i>
        </button>
        ${pageCountBadgeHtml(f, 'ig-page-count')}
      </div>
      <div class="right">
        <button class="file-action-btn file-action-delete" title="削除"
                onclick="event.stopPropagation();confirmDeleteFile(${f.id},'${jsq(f.file_name)}')">
          <i class="fa-solid fa-trash"></i>
        </button>
      </div>
    </div>

    <div class="ig-post-date">
      <i class="fa-regular fa-clock"></i>${wnFormatDate(f.created_at)}
      ${f.uploader?.name ? `<span class="ig-post-uploader"><i class="fa-regular fa-user"></i>${h(f.uploader.name)}</span>` : ''}
    </div>

    <div class="ig-post-caption">
      <span class="filename">${fnameSafe}</span>
    </div>

    ${chipsHtml}

    <div class="file-row-related" id="row-related-${f.id}"></div>

    <div class="file-row-comments" id="row-comments-${f.id}">
      <div class="file-row-comments-loading"><i class="fa-solid fa-spinner fa-spin" style="font-size:11px;"></i></div>
    </div>
  </article>`;
}

function renderTagFilter() {
  const list     = document.getElementById('tagFilterList');
  const clearBtn = document.getElementById('tagClearBtn');

  if (!allTags.length) {
    list.innerHTML = '<span style="font-size:12px;color:var(--muted);">タグなし</span>';
    if (clearBtn) clearBtn.style.display = 'none';
    return;
  }

  const visible = allTags.slice(0, TAG_BAR_MAX);
  const rest    = allTags.slice(TAG_BAR_MAX);

  const tagHtml = (t) =>
    `<span class="tag tag-draggable${selectedTags.includes(String(t.id)) ? ' active' : ''}"
           data-tag-id="${t.id}">${h(t.name)}${t.files_count ? `<span style="margin-left:4px;opacity:.6;font-size:10px;">${t.files_count}</span>` : ''}</span>`;

  let html = visible.map(tagHtml).join('');
  if (rest.length) {
    html += `<button class="btn btn-ghost btn-sm" id="tagMoreBtn" style="font-size:12px;padding:3px 8px;">
               その他 ${rest.length}個 <i class="fa-solid fa-chevron-down" style="font-size:10px;"></i>
             </button>`;
  }
  list.innerHTML = html;

  list.querySelectorAll('.tag[data-tag-id]').forEach(el => initTagDragSort(el));

  const moreBtn = document.getElementById('tagMoreBtn');
  if (moreBtn) {
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      showTagPopup(moreBtn, rest);
    });
  }

  // 全解除・ANDバッジの表示制御
  updateTagFilterControls();
}

function updateTagFilterControls() {
  const n        = selectedTags.length;
  const clearBtn = document.getElementById('tagClearBtn');
  const andBadge = document.getElementById('tagAndBadge');
  if (clearBtn) clearBtn.style.display = n ? '' : 'none';
  if (andBadge) andBadge.style.display = n >= 2 ? '' : 'none';
  if (typeof wnRenderKindBar === 'function') wnRenderKindBar();   // 「タグ ▾」の件数
}

/* ─── タグ グローバルドラッグ並び替え ─── */
// バーとポップアップをまたいだドラッグに対応。
// 「バー」= #tagFilterList、「ポップアップ」= #tagPopupList の両方を常に候補として探す。
const TAG_BAR_MAX = 10; // バーに表示する最大タグ数
let _tagDrag = null;

function initTagDragSort(el) {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    _tagDrag = { el, startX: e.clientX, startY: e.clientY, isDragging: false, ghost: null, marker: null };

    const onMouseMove = (me) => {
      if (!_tagDrag) return;
      const dx = me.clientX - _tagDrag.startX;
      const dy = me.clientY - _tagDrag.startY;

      if (!_tagDrag.isDragging && Math.sqrt(dx * dx + dy * dy) > 6) {
        _tagDrag.isDragging = true;
        el.classList.add('tag-dragging');

        const ghost = el.cloneNode(true);
        ghost.style.cssText = `
          position:fixed;z-index:99999;pointer-events:none;
          opacity:.85;transform:scale(1.05) rotate(-2deg);
          box-shadow:0 4px 16px rgba(0,0,0,.18);transition:none;
        `;
        document.body.appendChild(ghost);
        _tagDrag.ghost = ghost;

        const marker = document.createElement('span');
        marker.className = 'tag-insert-marker';
        document.body.appendChild(marker);
        _tagDrag.marker = marker;
      }

      if (_tagDrag.isDragging) {
        const r = el.getBoundingClientRect();
        _tagDrag.ghost.style.left = (me.clientX - r.width / 2) + 'px';
        _tagDrag.ghost.style.top  = (me.clientY - r.height / 2) + 'px';
        updateTagMarker(me.clientX, me.clientY);
      }
    };

    const onMouseUp = (ue) => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      if (!_tagDrag) return;

      if (_tagDrag.isDragging) {
        el.classList.remove('tag-dragging');
        _tagDrag.ghost?.remove();
        _tagDrag.marker?.remove();
        dropTag(ue.clientX, ue.clientY, el);
      } else {
        // クリック扱い
        toggleTag(el);
        // ポップアップ内タグのクリックはバーの選択状態も同期
        if (el.closest('#tagPopup')) renderTagFilter();
      }
      _tagDrag = null;
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    e.preventDefault();
  });
}

/** バー・ポップアップ全タグからカーソル最近傍を返す */
function findNearestTag(x, y) {
  const barTags  = [...(document.getElementById('tagFilterList')?.querySelectorAll('.tag[data-tag-id]') ?? [])];
  const popTags  = [...(document.getElementById('tagPopupList')?.querySelectorAll('.tag[data-tag-id]') ?? [])];
  const allEls   = [...barTags, ...popTags].filter(t => t !== _tagDrag?.el);

  let closest = null, minDist = Infinity;
  for (const t of allEls) {
    const r  = t.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    if (y >= r.top - 10 && y <= r.bottom + 10) {
      const dist = Math.abs(x - cx);
      if (dist < minDist) { minDist = dist; closest = t; }
    }
  }
  return closest;
}

function updateTagMarker(x, y) {
  const marker = _tagDrag?.marker;
  if (!marker) return;
  const target = findNearestTag(x, y);
  if (!target) { marker.style.display = 'none'; return; }
  const r = target.getBoundingClientRect();
  const before = x < r.left + r.width / 2;
  marker.style.cssText = `
    position:fixed;z-index:99998;pointer-events:none;display:block;
    width:3px;height:${r.height}px;background:var(--accent);border-radius:2px;
    top:${r.top}px;left:${(before ? r.left : r.right) - 1.5}px;
  `;
}

function dropTag(x, y, dragEl) {
  const target = findNearestTag(x, y);

  // ドラッグ元とドロップ先のコンテナを特定
  const barList = document.getElementById('tagFilterList');
  const popList = document.getElementById('tagPopupList');
  const srcInBar = barList?.contains(dragEl);
  const srcInPop = popList?.contains(dragEl);
  const dstInBar = target && barList?.contains(target);
  const dstInPop = target && popList?.contains(target);

  if (!target) return; // ドロップ先なし

  // allTags 上での移動先インデックスを計算
  const tagById    = id => allTags.find(t => String(t.id) === id);
  const dragTagObj = tagById(dragEl.dataset.tagId);
  const targTagObj = tagById(target.dataset.tagId);
  if (!dragTagObj || !targTagObj) return;

  const r       = target.getBoundingClientRect();
  const before  = x < r.left + r.width / 2;
  const fromIdx = allTags.indexOf(dragTagObj);
  let   toIdx   = allTags.indexOf(targTagObj);
  if (!before) toIdx++;
  if (toIdx > fromIdx) toIdx--; // 自分を抜いた後の位置補正

  // allTags を並び替え
  allTags.splice(fromIdx, 1);
  allTags.splice(toIdx, 0, dragTagObj);

  // バー・ポップアップを両方再描画
  renderTagFilter();
  rebuildPopupList();
  saveTagOrderFromFilter();
}

/** ポップアップが開いていれば中身だけ再描画する */
function rebuildPopupList() {
  const popList = document.getElementById('tagPopupList');
  if (!popList) return;
  const rest = allTags.slice(TAG_BAR_MAX);
  popList.innerHTML = rest.map(t =>
    `<span class="tag tag-draggable${selectedTags.includes(String(t.id)) ? ' active' : ''}"
           data-tag-id="${t.id}">
       ${h(t.name)}${t.files_count ? `<span style="margin-left:4px;opacity:.6;font-size:10px;">${t.files_count}</span>` : ''}
     </span>`
  ).join('');
  popList.querySelectorAll('.tag[data-tag-id]').forEach(el => initTagDragSort(el));
}

let _saveTagOrderTimer = null;
function saveTagOrderFromFilter() {
  clearTimeout(_saveTagOrderTimer);
  _saveTagOrderTimer = setTimeout(async () => {
    const orders = allTags.map((t, i) => ({ id: t.id, sort_order: i }));
    const ok = await wnReorderTags(orders);
    if (ok) wnShowToast('タグの並び順を保存しました', 'success');
    else wnShowToast('並び順の保存に失敗しました', 'danger');
  }, 400);
}

function toggleTag(el) {
  const id = String(el.dataset.tagId);
  if (selectedTags.includes(id)) {
    selectedTags = selectedTags.filter(x => x !== id);
    el.classList.remove('active');
  } else {
    selectedTags.push(id);
    el.classList.add('active');
  }
  updateTagFilterControls();
  loadFiles();
}

function clearAllTags() {
  selectedTags = [];
  renderTagFilter();
  // ポップアップ内のタグも更新
  document.querySelectorAll('#tagPopupList .tag[data-tag-id]').forEach(el => el.classList.remove('active'));
  loadFiles();
}

function showTagPopup(anchor, rest) {
  // 既存ポップアップを閉じる
  document.getElementById('tagPopup')?.remove();

  const popup = document.createElement('div');
  popup.id = 'tagPopup';
  popup.style.cssText = `
    position:fixed;z-index:9999;background:#ffffff;border:1px solid var(--border);
    border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);padding:14px 16px;
    max-width:340px;max-height:300px;overflow-y:auto;
  `;

  popup.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
      <span style="font-size:13px;font-weight:700;color:var(--primary);">その他のタグ</span>
      <button id="tagPopupClose" style="background:none;border:none;cursor:pointer;color:var(--muted);font-size:16px;">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>
    <p style="font-size:11px;color:var(--muted);margin:0 0 10px;">バーへドラッグで移動・クリックで絞り込み</p>
    <div class="tag-list" id="tagPopupList" style="gap:8px;">
      ${rest.map(t =>
        `<span class="tag tag-draggable${selectedTags.includes(String(t.id)) ? ' active' : ''}"
               data-tag-id="${t.id}">
           ${h(t.name)}${t.files_count ? `<span style="margin-left:4px;opacity:.6;font-size:10px;">${t.files_count}</span>` : ''}
         </span>`
      ).join('')}
    </div>
  `;

  document.body.appendChild(popup);

  // アンカー位置に配置
  const rect = anchor.getBoundingClientRect();
  const popW = 340;
  let left = rect.left;
  if (left + popW > window.innerWidth - 16) left = window.innerWidth - popW - 16;
  popup.style.top  = (rect.bottom + 8) + 'px';
  popup.style.left = Math.max(8, left) + 'px';

  popup.querySelectorAll('.tag[data-tag-id]').forEach(el => initTagDragSort(el));

  document.getElementById('tagPopupClose').addEventListener('click', () => popup.remove());

  // 外クリックで閉じる
  setTimeout(() => {
    document.addEventListener('click', function closePopup(e) {
      if (!popup.contains(e.target) && e.target !== anchor) {
        popup.remove();
        document.removeEventListener('click', closePopup);
      }
    });
  }, 0);
}

function showLoading(show) {
  document.getElementById('loadingArea').style.display = show ? 'block' : 'none';
  if (!show) {
    document.getElementById('gridArea').style.display = layoutView === 'grid' ? 'block' : 'none';
    document.getElementById('listArea').style.display = layoutView === 'list' ? 'block' : 'none';
  } else {
    document.getElementById('gridArea').style.display = 'none';
    document.getElementById('listArea').style.display = 'none';
  }
}

/* ────────────────────────────────
   サイドバーナビ（ビュー切替）
   ──────────────────────────────── */
function initNav() {
  const navMap = { navMine: 'mine', navCompany: 'company', navRecent: 'recent', navLiked: 'liked' };
  const navLabels = { navMine: 'マイファイル', navCompany: '社内共有', navRecent: '最近のファイル', navLiked: 'いいね済み' };
  const titleEl = document.getElementById('topBarTitle');
  Object.entries(navMap).forEach(([id, view]) => {
    document.getElementById(id)?.addEventListener('click', e => {
      e.preventDefault();
      wnHideHandoffView();
      navView = view;
      Object.keys(navMap).forEach(k => document.getElementById(k)?.classList.remove('active'));
      document.getElementById(id)?.classList.add('active');
      if (titleEl) titleEl.textContent = navLabels[id];
      /* 検索はビューをまたぐので、検索したまま切り替えても結果が変わらない。
         切り替え＝そのビューを見に行く操作なので、検索は必ず解除する。 */
      const searchInput = document.getElementById('searchInput');
      if (searchInput?.value) searchInput.value = '';
      wnOnNavChange();
      loadFiles();
    });
  });
  // 初期アクティブ状態を設定（タグ共有リンクで開いたときは全体表示なのでどれも選ばない）
  if (navView !== 'all') {
    const initialId = Object.keys(navMap).find(k => navMap[k] === navView);
    if (initialId) {
      document.getElementById(initialId)?.classList.add('active');
      if (titleEl) titleEl.textContent = navLabels[initialId];
    }
  } else if (titleEl) {
    titleEl.textContent = 'すべてのファイル';
  }
}

/* 手渡しの受け取り箱・渡したもの（中身は wn-handoff.js）。
   届いたことを知らせるメールのリンクは ?view=inbox で開く */
function initHandoffNav() {
  document.getElementById('navInbox')?.addEventListener('click', e => { e.preventDefault(); wnShowHandoffView('inbox'); });
  document.getElementById('navSent')?.addEventListener('click',  e => { e.preventDefault(); wnShowHandoffView('sent'); });

  // URL の view はフォルダーの初期化（wnFolderUrl）が先に書き換えるので、読み込み時点の控えを見る。
  // 書き換えで URL からは消えるため、再読み込みで受け取り箱に戻され続けることもない
  const v = WN_HO_START_VIEW;
  if (v === 'inbox' || v === 'sent') {
    wnShowHandoffView(v);
  } else {
    wnHandoffRefreshBadge();
  }
}

/* ────────────────────────────────
   グリッド / リスト切替 — 選択は localStorage に永続化
   ──────────────────────────────── */
function applyLayoutView(view, { loadComments = false } = {}) {
  layoutView = view === 'list' ? 'list' : 'grid';
  localStorage.setItem(LAYOUT_VIEW_STORAGE_KEY, layoutView);

  const isList = layoutView === 'list';
  document.getElementById('viewGrid')?.classList.toggle('active', !isList);
  document.getElementById('viewList')?.classList.toggle('active',  isList);
  const gridArea = document.getElementById('gridArea');
  const listArea = document.getElementById('listArea');
  if (gridArea) gridArea.style.display = isList ? 'none'  : 'block';
  if (listArea) listArea.style.display = isList ? 'block' : 'none';
  wnPlaceTopZone();

  if (isList && loadComments) { loadRowComments(); wnLoadRowRelated(allFiles, { reset: true }); }
}

function initViewToggle() {
  // 起動時に保存されたビューを適用（HTMLのデフォルトは grid なので、 list の時だけスワップ）
  applyLayoutView(layoutView);

  document.getElementById('viewGrid').addEventListener('click', () => applyLayoutView('grid'));
  document.getElementById('viewList').addEventListener('click', () => applyLayoutView('list', { loadComments: true }));
}

/* ────────────────────────────────
   フィルター・検索
   ──────────────────────────────── */
function initFilters() {
  document.getElementById('sortFilter').addEventListener('change', loadFiles);
  document.getElementById('tagClearBtn')?.addEventListener('click', clearAllTags);
}

function initSearch() {
  let timer;
  document.getElementById('searchInput').addEventListener('input', () => {
    if (selectedIds.length > 0) return; // ファイル選択中はスキル入力モード（検索しない）
    wnLeaveHandoffViewToFiles();
    clearTimeout(timer);
    timer = setTimeout(loadFiles, 400);
  });
}

/* ────────────────────────────────
   音声検索
   ──────────────────────────────── */
function initVoiceSearch() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  // トップバーボタン（小）
  const topBtn  = document.getElementById('voiceSearchBtn');
  const topIcon = document.getElementById('voiceSearchIcon');

  // サイドバーボタン（大）
  const sideBtn       = document.getElementById('sidebarVoiceBtn');
  const sideIconWrap  = document.getElementById('sidebarVoiceIconWrap');
  const sideIcon      = sideIconWrap?.querySelector('i');
  const sideLabel     = document.getElementById('sidebarVoiceLabel');

  const input = document.getElementById('searchInput');

  if (!SpeechRecognition) {
    // 非対応ブラウザ: サイドバーボタンを無効表示
    if (sideBtn) {
      sideBtn.style.opacity = '.4';
      sideBtn.style.cursor  = 'not-allowed';
      if (sideLabel) sideLabel.textContent = '非対応ブラウザ';
    }
    return;
  }

  // トップバーの小ボタンも表示
  if (topBtn) topBtn.style.display = '';

  const recog = new SpeechRecognition();
  recog.lang            = 'ja-JP';
  recog.interimResults  = true;
  recog.maxAlternatives = 1;

  let isListening = false;

  function startListening() {
    if (!isListening) recog.start();
  }
  function stopListening() {
    if (isListening) recog.stop();
  }
  function toggleListening() {
    isListening ? stopListening() : startListening();
  }

  if (topBtn)  topBtn.addEventListener('click',  toggleListening);
  if (sideBtn) sideBtn.addEventListener('click', toggleListening);

  recog.onstart = () => {
    isListening = true;
    // トップ
    if (topBtn)  topBtn.classList.add('listening');
    if (topIcon) topIcon.className = 'fa-solid fa-microphone-lines';
    // サイド
    if (sideBtn)   sideBtn.classList.add('listening');
    if (sideIcon)  sideIcon.className = 'fa-solid fa-microphone-lines';
    if (sideLabel) sideLabel.textContent = '聞いています…';
    // 検索バー
    input.placeholder = selectedIds.length > 0 ? 'やりたいことを話してください…' : '話してください…';
    input.value = '';
    // トップバーの検索バーにフォーカスを当てて入力中を明示
    document.getElementById('searchBar')?.classList.add('voice-active');
  };

  recog.onresult = (e) => {
    const transcript = Array.from(e.results).map(r => r[0].transcript).join('');
    input.value = transcript;
  };

  recog.onend = async () => {
    isListening = false;
    // トップ
    if (topBtn)  topBtn.classList.remove('listening');
    if (topIcon) topIcon.className = 'fa-solid fa-microphone';
    // サイド
    if (sideBtn)   sideBtn.classList.remove('listening');
    if (sideIcon)  sideIcon.className = 'fa-solid fa-microphone';
    if (sideLabel) sideLabel.textContent = '音声で検索';
    // 検索バー
    input.placeholder = 'ファイル名・タグで検索…';
    document.getElementById('searchBar')?.classList.remove('voice-active');

    const raw = input.value.trim();
    if (!raw) return;

    // ファイル選択中は音声入力をスキルとして実行
    if (selectedIds.length > 0) {
      runSkill(raw);
      return;
    }

    // 音声入力の正規化
    let q = normalizeVoiceQuery(raw);

    // ファジーマッチで実在ファイル名・タグ名に補正
    const corrected = fuzzyCorrectVoiceQuery(q);
    if (corrected && corrected !== q) {
      wnShowToast(`「${q}」→「${corrected}」に補正して検索します`, 'info');
      q = corrected;
    }
    if (q !== raw) input.value = q;

    if (!corrected) wnShowToast(`「${q}」で検索します`, 'success');
    loadFiles();
  };

  recog.onerror = (e) => {
    isListening = false;
    if (topBtn)  topBtn.classList.remove('listening');
    if (topIcon) topIcon.className = 'fa-solid fa-microphone';
    if (sideBtn)   sideBtn.classList.remove('listening');
    if (sideIcon)  sideIcon.className = 'fa-solid fa-microphone';
    if (sideLabel) sideLabel.textContent = '音声で検索';
    input.placeholder = 'ファイル名・タグで検索…';
    document.getElementById('searchBar')?.classList.remove('voice-active');
    if (e.error === 'not-allowed') {
      wnShowToast('マイクの使用が許可されていません。ブラウザの設定を確認してください。', 'danger');
    } else if (e.error !== 'no-speech') {
      wnShowToast('音声認識に失敗しました。もう一度お試しください。', 'warning');
    }
  };
}

/* ────────────────────────────────
   全画面ドラッグ&ドロップ
   ──────────────────────────────── */
function initDragDrop() {
  const overlay = document.getElementById('dropOverlay');
  let dragCount = 0;

  document.addEventListener('dragenter', e => {
    if (wnInternalDrag) return;   /* 一覧内のカードをフォルダーへ動かすドラッグは対象外 */
    if (!e.dataTransfer.types.includes('Files')) return;
    dragCount++;
    if (dragCount === 1) overlay.classList.add('active');
  });
  document.addEventListener('dragleave', () => {
    dragCount--;
    if (dragCount <= 0) { dragCount = 0; overlay.classList.remove('active'); }
  });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => {
    e.preventDefault();
    dragCount = 0;
    overlay.classList.remove('active');
    if (wnInternalDrag) return;
    /* フォルダーが含まれていれば中身を階層ごと読む（items は drop の中でしか触れない） */
    const entries = wnDropEntries(e.dataTransfer);
    if (entries.some(en => en.isDirectory)) {
      wnFilesFromEntries(entries).then(files => { if (files.length) openUploadModal(files); });
      return;
    }
    const files = Array.from(e.dataTransfer.files);
    if (files.length) openUploadModal(files);
  });
}

/* クリップボード貼り付けでアップロード
   PC: コピーした画像/ファイルやスクショ(Win+Shift+S)を、どの画面でも Ctrl+V で即取込。
   Webメールの添付画像をコピー→貼り付けで保存、といったダウンロード不要の最短導線。 */
function initPasteUpload() {
  document.addEventListener('paste', e => {
    const dt = e.clipboardData;
    if (!dt) return;

    let files = [];
    if (dt.files && dt.files.length) {
      files = Array.from(dt.files);
    } else if (dt.items && dt.items.length) {
      for (const it of dt.items) {
        if (it.kind === 'file') {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    /* ファイルが無ければ通常のテキスト貼り付け（検索欄・スキルバー等）を妨げない */
    if (!files.length) return;
    e.preventDefault();

    /* スクショ等は名前が無い/重複しがちなので分かりやすい名前を付与 */
    const ts = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    const stamped = files.map((f, idx) => {
      if (f.name && f.name !== 'image.png' && f.name !== 'blob') return f;
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const suffix = files.length > 1 ? `-${idx + 1}` : '';
      return new File([f], `pasted-${ts}${suffix}.${ext}`, { type: f.type });
    });

    openUploadModal(stamped);
    wnShowToast(`${stamped.length}件を貼り付けました。確認して保存してください`, 'success');
  });
}

/* ────────────────────────────────
   アップロードモーダル
   ──────────────────────────────── */
function initUploadModal() {
  document.getElementById('uploadBtn').addEventListener('click', () => openUploadModal());

  /* ソース選択ボタン */
  document.getElementById('pickFileBtn').addEventListener('click',  () => document.getElementById('inputFile').click());
  document.getElementById('takePhotoBtn').addEventListener('click', () => document.getElementById('inputPhoto').click());
  document.getElementById('takeVideoBtn').addEventListener('click', () => document.getElementById('inputVideo').click());

  ['inputFile','inputPhoto','inputVideo'].forEach(id => {
    document.getElementById(id).addEventListener('change', function() {
      addToQueue(Array.from(this.files));
      this.value = '';
    });
  });
  /* フォルダーを選ぶ（PCのみ。スマホのブラウザは非対応） */
  document.getElementById('pickFolderBtn')?.addEventListener('click', () => document.getElementById('inputFolder').click());
  document.getElementById('inputFolder')?.addEventListener('change', function() {
    addToQueue(wnFilesFromDirectoryInput(this.files));
    this.value = '';
  });

  /* モーダル内ドラッグ&ドロップゾーン */
  const zone = document.getElementById('uploadZone');
  zone.addEventListener('click', () => document.getElementById('inputFile').click());
  zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();   /* 画面全体のドロップ受けで二重にモーダルを開かない */
    zone.classList.remove('drag-over');
    const entries = wnDropEntries(e.dataTransfer);
    if (entries.some(en => en.isDirectory)) {
      wnFilesFromEntries(entries).then(addToQueue);
      return;
    }
    addToQueue(Array.from(e.dataTransfer.files));
  });

  document.getElementById('uploadCancelBtn').addEventListener('click', closeUploadModal);
  document.getElementById('uploadModalClose').addEventListener('click', closeUploadModal);
  document.getElementById('uploadSubmitBtn').addEventListener('click', doUpload);
}

function openUploadModal(files = []) {
  uploadQueue = [];
  renderUploadQueue();
  const upEl = document.getElementById('uploadModal');
  if (upEl.classList.contains('hidden')) wnLockBodyScroll();
  upEl.classList.remove('hidden');
  wnUpdateUploadDest();
  if (files.length) addToQueue(files);
}

function closeUploadModal() {
  const upEl = document.getElementById('uploadModal');
  if (!upEl.classList.contains('hidden')) wnUnlockBodyScroll();
  upEl.classList.add('hidden');
  uploadQueue = [];
  document.getElementById('uploadFileList').innerHTML = '';
  document.getElementById('uploadSubmitBtn').disabled = true;
}

function addToQueue(files) {
  files.forEach(f => {
    /* 上限は wn-api.js の WN_MAX_UPLOAD_BYTES（1GB）に合わせる。
       50MB超は自動でR2直送マルチパートに切り替わる */
    if (f.size > WN_MAX_UPLOAD_BYTES) {
      wnShowToast(`${f.name} は1GBを超えています`, 'danger');
      return;
    }
    uploadQueue.push(f);
  });
  renderUploadQueue();
  document.getElementById('uploadSubmitBtn').disabled = uploadQueue.length === 0;
}

function removeFromQueue(i) {
  uploadQueue.splice(i, 1);
  renderUploadQueue();
  document.getElementById('uploadSubmitBtn').disabled = uploadQueue.length === 0;
}

function renderUploadQueue() {
  const list = document.getElementById('uploadFileList');
  list.innerHTML = uploadQueue.map((f, i) => {
    const { icon, cls } = wnFileIcon(f.name, f.type);
    const isImg = f.type.startsWith('image/');
    const thumb = isImg
      ? `<img src="${URL.createObjectURL(f)}" style="width:32px;height:32px;object-fit:cover;border-radius:6px;flex-shrink:0;" alt="">`
      : `<i class="fa-solid ${icon} ${cls}"></i>`;
    return `
    <div class="upload-file-item" id="qitem-${i}">
      ${thumb}
      <span class="upload-file-name">${f._wnDir ? `<span class="wn-upload-dir"><i class="fa-solid fa-folder"></i>${h(f._wnDir)}/</span>` : ''}${h(f.name)}</span>
      <span class="upload-file-size">${wnFormatSize(f.size)}</span>
      <button class="upload-file-remove" onclick="removeFromQueue(${i})">
        <i class="fa-solid fa-xmark"></i>
      </button>
      <div class="progress-bar-bg" style="width:100%;margin-top:0;display:none;">
        <div class="progress-bar-fill" id="prog-${i}" style="width:0%"></div>
      </div>
      <div class="upload-status-text" id="stat-${i}"
           style="width:100%;font-size:11px;color:var(--muted);margin-top:4px;display:none;"></div>
    </div>`;
  }).join('');
}

async function doUpload() {
  if (!uploadQueue.length) return;
  const submitBtn = document.getElementById('uploadSubmitBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'アップロード中…';

  const uploadedFiles = [];
  let failCount = 0;

  /* フォルダーごとのアップロードなら、先に階層を作って { 相対パス: フォルダーID } を得る */
  let dirMap = {};
  const dirs = [...new Set(uploadQueue.map(f => f._wnDir).filter(Boolean))];
  if (dirs.length) {
    const r = await wnEnsureFolderPaths(dirs, { parentId: wnCurrentFolder?.id ?? null, share: wnShareForNewFolder() });
    if (r.error) {
      wnShowToast(r.error, 'danger');
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> アップロード';
      return;
    }
    dirMap = r.data || {};
  }

  /* 1件ずつだとフォルダー丸ごと（数十〜数百件）で待ちが長いので3並列で送る */
  let nextIndex = 0;
  const uploadOne = async (i) => {
    const file = uploadQueue[i];
    const prog = document.getElementById(`prog-${i}`);
    const bar  = prog?.parentElement;
    const stat = document.getElementById(`stat-${i}`);
    if (bar) bar.style.display = 'block';
    if (stat) { stat.style.display = 'block'; stat.textContent = 'アップロード中…'; }
    try {
      const shareToCompany = !!document.getElementById('uploadShareToCompany')?.checked;
      const folderId = file._wnDir ? (dirMap[file._wnDir] ?? null) : (wnCurrentFolder?.id ?? null);
      const send = () => wnUploadFile(file, {
        shareToCompany,
        folderId,
        onProgress: pct => {
          if (prog) prog.style.width = pct + '%';
          if (pct >= 100 && stat) {
            stat.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="color:var(--accent);"></i> 保存処理中…';
          }
        },
      });
      /* フォルダー丸ごと（数百件）だとAPIの回数制限（1分300回）に当たることがある。
         429 は待てば通るので、少し待って送り直す */
      let result;
      for (let attempt = 0; ; attempt++) {
        try { result = await send(); break; }
        catch (e) {
          if (attempt >= 3 || !/429|Too Many/i.test(e?.message || '')) throw e;
          if (stat) stat.textContent = '混み合っているため少し待っています…';
          await new Promise(r => setTimeout(r, 20000));
        }
      }
      document.getElementById(`qitem-${i}`)?.style.setProperty('background', 'rgba(0,184,148,.08)');
      if (stat) stat.innerHTML = '<i class="fa-solid fa-check" style="color:#2E7D32;"></i> 保存完了';
      if (result?.data?.id) uploadedFiles.push(result.data);
    } catch (err) {
      failCount++;
      document.getElementById(`qitem-${i}`)?.style.setProperty('background', 'rgba(231,76,60,.08)');
      if (stat) stat.innerHTML = '<i class="fa-solid fa-circle-exclamation" style="color:#C62828;"></i> 失敗';
      /* 数百件のうち多数が失敗したときにトーストで画面が埋まらないよう、最初の3件だけ出す */
      if (failCount <= 3) wnShowToast(`${file.name} のアップロードに失敗しました: ${err.message}`, 'danger');
    }
  };
  const worker = async () => { while (nextIndex < uploadQueue.length) await uploadOne(nextIndex++); };
  await Promise.all(Array.from({ length: Math.min(3, uploadQueue.length) }, worker));

  closeUploadModal();
  await loadFiles();
  loadSidebarStorage();

  if (failCount === 0) {
    wnShowToast('アップロードが完了しました', 'success');
  } else if (failCount > 3) {
    wnShowToast(`${failCount}件のアップロードに失敗しました`, 'danger');
  }
}

/* ── サイドバー：会社単位のデータ使用容量 ──
   管理者画面「容量」タブと同じ /wn/storage を使う。スーパー管理者には全社分が返るので自社分だけ拾う。
   上限（契約容量）はまだ無いので、量と種別ごとの内訳だけを出す */
const SIDEBAR_STORAGE_CATS = [
  { key: 'video', label: '動画', color: '#E53935' }, { key: 'pdf', label: 'PDF', color: '#1565C0' },
  { key: 'image', label: '画像', color: '#2E7D32' }, { key: 'cad', label: 'CAD/3D', color: '#F57F17' },
  { key: 'document', label: 'ドキュメント', color: '#6A1B9A' }, { key: 'other', label: 'その他', color: '#78909C' },
];
async function loadSidebarStorage() {
  const box = document.getElementById('sidebarStorage');
  if (!box) return;
  try {
    const res = await wnFetch('/wn/storage');
    if (!res || !res.ok) return;
    const list = (await res.json())?.data || [];
    const c = list.find(x => x.company_id === currentUser.company_id) || (list.length === 1 ? list[0] : null);
    if (!c) return;
    const total = c.total_size || 0;
    document.getElementById('sidebarStorageSize').textContent = wnFormatSize(total);
    document.getElementById('sidebarStorageBar').innerHTML = total ? SIDEBAR_STORAGE_CATS.map(cat => {
      const sz = c.by_category?.[cat.key] || 0;
      return sz ? `<span style="width:${(sz / total * 100).toFixed(1)}%;background:${cat.color};"></span>` : '';
    }).join('') : '';
    box.title = SIDEBAR_STORAGE_CATS
      .filter(cat => c.by_category?.[cat.key])
      .map(cat => `${cat.label}: ${wnFormatSize(c.by_category[cat.key])}`).join('\n');
    const sub = document.getElementById('sidebarStorageSub');
    sub.textContent = `${c.company_name || ''} · ${(c.total_count || 0).toLocaleString()}件`;
    box.style.display = '';
  } catch (e) { /* 容量が取れなくても一覧の操作には影響させない */ }
}

/* ────────────────────────────────
   タグ管理パネル（管理者専用）
   ──────────────────────────────── */
function initTagManagePanel() {
  const btn = document.getElementById('tagManageBtn');
  if (!btn) return;
  if (!isAdmin(currentUser)) { btn.style.display = 'none'; return; }

  btn.addEventListener('click', () => {
    const panel = document.getElementById('tagManagePanel');
    const isOpen = panel.style.display !== 'none' && panel.style.display !== '';
    panel.style.display = isOpen ? 'none' : 'block';
    if (!isOpen) renderTagManageList();
  });

  document.getElementById('tagManageCreateBtn').addEventListener('click', createTagFromPanel);
  document.getElementById('tagManageInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') createTagFromPanel();
  });

  document.addEventListener('click', e => {
    const panel = document.getElementById('tagManagePanel');
    if (!panel || !btn) return;
    if (!panel.contains(e.target) && !btn.contains(e.target)) {
      panel.style.display = 'none';
    }
  });
}

async function createTagFromPanel() {
  const input = document.getElementById('tagManageInput');
  const name = input.value.trim();
  if (!name) return;
  input.disabled = true;
  const tag = await wnCreateTag(name);
  input.disabled = false;
  if (!tag) { wnShowToast('タグの作成に失敗しました', 'danger'); return; }
  input.value = '';
  allTags = await wnGetTags();
  renderTagFilter();
  renderTagManageList();
  wnShowToast(`「${tag.name}」を作成しました`, 'success');
}

function renderTagManageList() {
  const list = document.getElementById('tagManageList');
  if (!allTags.length) {
    list.innerHTML = '<p style="font-size:12px;color:var(--muted);margin:0;">タグがありません</p>';
    return;
  }
  list.innerHTML = allTags.map(t => `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border);">
      <span style="font-size:13px;">${h(t.name)}</span>
      <span style="display:flex;align-items:center;gap:8px;">
        <span style="font-size:11px;color:var(--muted);">${t.files_count ?? 0}件</span>
        <button class="btn btn-ghost btn-sm tag-manage-delete" data-tag-id="${t.id}" data-tag-name="${h(t.name)}" data-files-count="${t.files_count ?? 0}"
                style="padding:2px 6px;font-size:11px;color:var(--danger,#e53e3e);">
          <i class="fa-solid fa-trash"></i>
        </button>
      </span>
    </div>
  `).join('');

  list.querySelectorAll('.tag-manage-delete').forEach(btn => {
    btn.addEventListener('click', async () => {
      const tagId     = Number(btn.dataset.tagId);
      const tagName   = btn.dataset.tagName;
      const filesCount = Number(btn.dataset.filesCount);
      const msg = filesCount > 0
        ? `「${tagName}」は${filesCount}件のファイルに使用中です。削除しますか？`
        : `「${tagName}」を削除しますか？`;
      if (!confirm(msg)) return;
      const ok = await wnDeleteTag(tagId);
      if (!ok) { wnShowToast('削除に失敗しました', 'danger'); return; }
      allTags = await wnGetTags();
      renderTagFilter();
      renderTagManageList();
      wnShowToast(`「${tagName}」を削除しました`, 'success');
    });
  });
}

/* ────────────────────────────────
   一括タグ付け
   ──────────────────────────────── */
function initBulkTag() {
  let bulkAllTags = [];

  document.getElementById('bulkTagBtn').addEventListener('click', async () => {
    const panel = document.getElementById('bulkTagPickerPanel');
    const isOpen = panel.style.display !== 'none';
    if (isOpen) { panel.style.display = 'none'; return; }
    if (!bulkAllTags.length) bulkAllTags = await wnGetTags();
    renderBulkTagList(bulkAllTags);
    document.getElementById('bulkTagSearch').value = '';
    panel.style.display = 'block';
    document.getElementById('bulkTagSearch').focus();
  });

  document.getElementById('bulkTagSearch').addEventListener('input', () => {
    const q = document.getElementById('bulkTagSearch').value.toLowerCase();
    renderBulkTagList(bulkAllTags.filter(t => t.name.toLowerCase().includes(q)));
  });

  document.addEventListener('click', e => {
    const panel = document.getElementById('bulkTagPickerPanel');
    const btn   = document.getElementById('bulkTagBtn');
    if (panel && !panel.contains(e.target) && btn && !btn.contains(e.target)) {
      panel.style.display = 'none';
    }
  });
}

function renderBulkTagList(tags) {
  const list = document.getElementById('bulkTagList');
  if (!tags.length) {
    list.innerHTML = '<span style="font-size:12px;color:var(--muted);">タグがありません</span>';
    return;
  }
  list.innerHTML = tags.map(t =>
    `<span class="tag tag-selectable" data-tag-id="${t.id}" style="cursor:pointer;margin:2px;">${h(t.name)}</span>`
  ).join('');
  list.querySelectorAll('.tag-selectable').forEach(el => {
    el.addEventListener('click', async () => {
      const tagId   = Number(el.dataset.tagId);
      const tagName = el.textContent.trim();
      document.getElementById('bulkTagPickerPanel').style.display = 'none';
      const targets = [...selectedIds];
      let ok = 0;
      await Promise.all(targets.map(async fid => {
        const res = await wnAddTag(fid, tagId);
        if (res) ok++;
      }));
      wnShowToast(`${ok}件のファイルに「${tagName}」を追加しました`, ok ? 'success' : 'danger');
      loadFiles();
    });
  });
}

/* ────────────────────────────────
   タグ付きURL共有
   ──────────────────────────────── */
function initTagShare() {
  document.getElementById('tagShareBtn')?.addEventListener('click', () => {
    if (!selectedTags.length) {
      wnShowToast('タグを選択してからコピーしてください', 'info');
      return;
    }
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('tags', selectedTags.join(','));
    navigator.clipboard.writeText(url.toString())
      .then(() => wnShowToast('リンクをコピーしました', 'success'))
      .catch(() => wnShowToast('コピーに失敗しました', 'danger'));
  });
}

/* ────────────────────────────────
   ファイル削除
   ──────────────────────────────── */
async function confirmDeleteFile(fileId, fileName) {
  if (!confirm(`「${fileName}」を削除しますか？\nこの操作は元に戻せません。`)) return;
  const ok = await wnDeleteFile(fileId);
  if (ok) {
    wnShowToast('ファイルを削除しました', 'success');
    allFiles = allFiles.filter(f => f.id !== fileId);
    if (wnTotalCount > 0) wnTotalCount--;
    renderFiles();
  } else {
    wnShowToast('削除に失敗しました', 'danger');
  }
}

/* ────────────────────────────────
   行内コメント表示
   ──────────────────────────────── */
const WN_ROW_COMMENTS_CONCURRENCY = 6; // 同一トークンでの同時リクエスト数を抑え、サーバー側の詰まりを防ぐ

async function loadRowComments(files = allFiles) {
  // コメント0件のファイルはAPIを叩かず空表示にする（一覧の comment_count を利用）。
  const targets = files.filter(f => {
    const el = document.getElementById(`row-comments-${f.id}`);
    if (!el) return false;
    if (!f.comment_count) { renderRowComments(el, f.id, []); return false; }
    return true;
  });

  // 同時実行数を絞りつつ順次処理（1画面数十件でも一斉リクエストにしない）
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const f = targets[cursor++];
      const el = document.getElementById(`row-comments-${f.id}`);
      if (!el) continue;
      const comments = await wnGetComments(f.id);
      renderRowComments(el, f.id, comments);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(WN_ROW_COMMENTS_CONCURRENCY, targets.length) }, worker)
  );
}

function wnScrollToComment(fileId) {
  const cmtEl = document.getElementById(`row-comments-${fileId}`);
  if (!cmtEl) return;
  cmtEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  setTimeout(() => document.getElementById(`rci-${fileId}`)?.focus(), 300);
}

function renderRowComments(el, fileId, comments) {
  const latestThree = comments.slice(-3); // 最新3件のみ表示
  const hasMore = comments.length > 3;

  const bubbles = latestThree.map(c => {
    const isMine = currentUser && c.user_id === currentUser.id;
    const initial = (c.user?.name ?? '?').charAt(0).toUpperCase();
    return `<div class="row-comment-item">
      <div class="row-comment-avatar" style="${isMine ? 'background:var(--accent);' : ''}">${initial}</div>
      <div class="row-comment-content">
        <span class="row-comment-name">${isMine ? 'あなた' : h(c.user?.name ?? '')}</span>
        <span class="row-comment-body">${h(c.body)}</span>
      </div>
    </div>`;
  }).join('');

  el.innerHTML = comments.length === 0
    ? `<div class="row-comment-empty"><i class="fa-regular fa-comment"></i> コメントなし</div>`
    : `${hasMore ? `<div class="row-comment-more">他 ${comments.length - 3} 件</div>` : ''}${bubbles}
       <div class="row-comment-input-wrap" onclick="event.stopPropagation();">
         <input class="row-comment-input" id="rci-${fileId}" placeholder="コメントを追加…" type="text">
         <button class="row-comment-send" onclick="sendRowComment(${fileId})">
           <i class="fa-solid fa-paper-plane"></i>
         </button>
       </div>`;

  if (comments.length === 0) {
    // コメントなしの場合も入力欄を表示
    el.innerHTML += `<div class="row-comment-input-wrap" onclick="event.stopPropagation();">
      <input class="row-comment-input" id="rci-${fileId}" placeholder="コメントを追加…" type="text">
      <button class="row-comment-send" onclick="sendRowComment(${fileId})">
        <i class="fa-solid fa-paper-plane"></i>
      </button>
    </div>`;
  }

  // Enterキーで送信
  const input = document.getElementById(`rci-${fileId}`);
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); sendRowComment(fileId); }
    });
  }
}

async function sendRowComment(fileId) {
  const input = document.getElementById(`rci-${fileId}`);
  if (!input) return;
  const body = input.value.trim();
  if (!body) return;
  input.value = '';
  input.disabled = true;
  const result = await wnPostComment(fileId, body);
  input.disabled = false;
  if (result) {
    const el = document.getElementById(`row-comments-${fileId}`);
    if (el) {
      const comments = await wnGetComments(fileId);
      renderRowComments(el, fileId, comments);
    }
  } else {
    wnShowToast('コメントの送信に失敗しました', 'danger');
  }
}

/* ────────────────────────────────
   通知
   ──────────────────────────────── */
let notifPollingTimer = null;

function initNotifications() {
  const btn      = document.getElementById('notifBtn');
  const dropdown = document.getElementById('notifDropdown');
  const readAll  = document.getElementById('notifReadAll');

  // ベルボタンでドロップダウン開閉
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    dropdown.classList.toggle('open');
  });

  // 外側クリックで閉じる
  document.addEventListener('click', (e) => {
    if (!document.getElementById('notifWrap').contains(e.target)) {
      dropdown.classList.remove('open');
    }
  });

  // 全件既読
  readAll.addEventListener('click', async () => {
    await wnReadAllNotifications();
    await refreshNotifications();
  });

  // 初回取得 + 30秒ポーリング
  refreshNotifications();
  notifPollingTimer = setInterval(refreshNotifications, 30000);
}

async function refreshNotifications() {
  const res = await wnGetNotifications();
  const badge = document.getElementById('notifBadge');
  const list  = document.getElementById('notifList');

  // バッジ
  if (res.unread > 0) {
    badge.textContent = res.unread > 99 ? '99+' : res.unread;
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }

  // 一覧
  if (!res.data || res.data.length === 0) {
    list.innerHTML = '<div class="notif-empty">通知はありません</div>';
    return;
  }

  list.innerHTML = res.data.map(n => notifItemHtml(n)).join('');

  // 手渡しが新しく届いていたら受け取り箱のバッジを更新する（毎回は問い合わせない）
  const newestHandoff = res.data.find(n => n.type === 'handoff')?.id ?? 0;
  if (newestHandoff > notifLastHandoffId) {
    if (notifLastHandoffId !== -1) wnHandoffRefreshBadge();
    notifLastHandoffId = newestHandoff;
  } else if (notifLastHandoffId === -1) {
    notifLastHandoffId = newestHandoff;
  }

  // クリックで既読にして該当画面へ。手渡しは受け取り箱へ（ファイルは送り主のものなので詳細画面は開かない）
  list.querySelectorAll('.notif-item').forEach(el => {
    el.addEventListener('click', async () => {
      const id = Number(el.dataset.id);
      if (el.classList.contains('unread')) {
        await wnReadNotification(id);
        el.classList.remove('unread');
      }
      if (el.dataset.type === 'handoff') {
        document.getElementById('notifDropdown')?.classList.remove('open');
        wnShowHandoffView('inbox');
        refreshNotifications();
        return;
      }
      if (el.dataset.notifFile) location.href = `file-detail.html?id=${encodeURIComponent(el.dataset.notifFile)}`;
    });
  });
}

/* 最後に見た手渡し通知の ID（-1 = まだ一度も取得していない） */
let notifLastHandoffId = -1;

function notifItemHtml(n) {
  const iconMap = {
    comment:  { cls: 'notif-icon-comment',  icon: 'fa-comment' },
    like:     { cls: 'notif-icon-like',     icon: 'fa-heart' },
    approved: { cls: 'notif-icon-approved', icon: 'fa-circle-check' },
    rejected: { cls: 'notif-icon-rejected', icon: 'fa-circle-xmark' },
    submit:   { cls: 'notif-icon-submit',   icon: 'fa-paper-plane' },
    handoff:  { cls: 'notif-icon-submit',   icon: 'fa-hand-holding' },
  };
  const { cls, icon } = iconMap[n.type] ?? { cls: 'notif-icon-comment', icon: 'fa-bell' };

  const textMap = {
    comment:  `<strong>${h(n.actor_name)}</strong> がコメントしました`,
    like:     `<strong>${h(n.actor_name)}</strong> がいいねしました`,
    approved: `<strong>${h(n.actor_name)}</strong> が承認しました`,
    rejected: `<strong>${h(n.actor_name)}</strong> が差し戻しました`,
    submit:   `<strong>${h(n.actor_name)}</strong> が承認を申請しました`,
    handoff:  `<strong>${h(n.actor_name)}</strong> さんからファイルが届きました`,
  };
  const text = textMap[n.type] ?? '通知があります';

  const timeAgo = notifTimeAgo(n.created_at);
  const unreadCls = n.read_at ? '' : ' unread';

  // data-file-id は使わない。一覧カード用のクリック処理が [data-file-id] を全部拾うため、
  // 通知まで「そのファイルの詳細へ」飛ばされてしまう（手渡しは他社のファイルなので開けない）
  return `<div class="notif-item${unreadCls}" data-id="${n.id}" data-notif-file="${n.file_id}" data-type="${h(n.type)}">
    <div class="notif-icon ${cls}"><i class="fa-solid ${icon}"></i></div>
    <div class="notif-body">
      <div class="notif-body-text">${text}</div>
      <div class="notif-body-sub">${h(n.file_name)}</div>
      ${n.body ? `<div class="notif-body-sub">${h(n.body)}</div>` : ''}
      <div class="notif-body-time">${timeAgo}</div>
    </div>
  </div>`;
}

function notifTimeAgo(isoString) {
  const diff = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
  if (diff < 60)   return 'たった今';
  if (diff < 3600) return `${Math.floor(diff / 60)}分前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}時間前`;
  return `${Math.floor(diff / 86400)}日前`;
}

/* ────────────────────────────────
   音声ファジーマッチ
   allFiles のファイル名・タグ名をひらがな化して照合し、
   最も近い実在ワードに補正する。
   ──────────────────────────────── */

/**
 * 文字列をひらがな読み候補に変換する（複数パターン生成）
 * カタカナ→ひらがな、英字→辞書変換、大文字→小文字
 */
function toReadingVariants(str) {
  const variants = new Set();
  const base = str.trim();
  variants.add(base.toLowerCase());

  // カタカナ → ひらがな
  const hira = katakanaToHiragana(base);
  variants.add(hira.toLowerCase());

  // 英語辞書変換 → ひらがな
  let mapped = base;
  for (const [re, kata] of EN_KANA_MAP) {
    mapped = mapped.replace(re, kata);
  }
  if (mapped !== base) {
    variants.add(katakanaToHiragana(mapped).toLowerCase());
  }

  // 英字だけなら読みも追加（ファイル名の拡張子なし部分）
  const noExt = base.replace(/\.[^.]+$/, '');
  if (noExt !== base) {
    variants.add(noExt.toLowerCase());
    variants.add(katakanaToHiragana(noExt).toLowerCase());
  }

  return [...variants].filter(v => v.length >= 2);
}

/**
 * 2文字列間の編集距離（Levenshtein）
 * 短い文字列同士のみ使用（コスト管理のため15文字以下）
 */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (a.length > 15 || b.length > 15) return 999;
  const dp = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0)
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i-1] === b[j-1]
        ? dp[i-1][j-1]
        : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
    }
  }
  return dp[a.length][b.length];
}

/**
 * 音声認識テキスト（ひらがな化済み）と候補ワードのスコアを計算。
 * 0〜100 で返す（高いほど類似）。
 */
function voiceSimilarityScore(query, candidate) {
  const q = katakanaToHiragana(query).toLowerCase();

  for (const v of toReadingVariants(candidate)) {
    // 完全一致
    if (q === v) return 100;
    // 部分一致（クエリがvに含まれる、またはvがクエリに含まれる）
    if (v.includes(q) || q.includes(v)) {
      const ratio = Math.min(q.length, v.length) / Math.max(q.length, v.length);
      if (ratio >= 0.6) return Math.round(80 * ratio);
    }
    // 編集距離
    const dist = levenshtein(q, v);
    const maxLen = Math.max(q.length, v.length);
    if (maxLen > 0) {
      const sim = 1 - dist / maxLen;
      if (sim >= 0.6) return Math.round(75 * sim);
    }
  }
  return 0;
}

/**
 * 音声入力クエリを allFiles のファイル名・タグ名と照合して補正する。
 * 最高スコア 60 以上かつ元クエリと異なる場合のみ補正テキストを返す。
 * 補正不要なら null を返す。
 */
function fuzzyCorrectVoiceQuery(raw) {
  if (!allFiles.length) return null;

  const normalized = normalizeVoiceQuery(raw);

  // 候補ワードを収集（ファイル名のワード分割 + タグ名）
  const candidates = new Map(); // originalText → display用
  for (const f of allFiles) {
    if (f.file_name) {
      const noExt = f.file_name.replace(/\.[^.]+$/, '');
      // スペース・アンダースコア・ハイフンで分割して個別ワードも候補に
      const words = noExt.split(/[\s_\-\.]+/).filter(w => w.length >= 2);
      candidates.set(noExt, noExt);
      for (const w of words) candidates.set(w, w);
    }
    for (const t of (f.tags || [])) {
      if (t.name && t.name.length >= 2) candidates.set(t.name, t.name);
    }
  }

  // 後処理辞書（音声認識の典型誤変換）を先に試す
  const corrected = VOICE_CORRECTION_DICT[katakanaToHiragana(normalized).toLowerCase()]
    ?? VOICE_CORRECTION_DICT[normalized.toLowerCase()];
  if (corrected) return corrected;

  // スコアリング
  let bestScore = 0;
  let bestCandidate = null;
  for (const [cand] of candidates) {
    const score = voiceSimilarityScore(normalized, cand);
    if (score > bestScore) {
      bestScore = score;
      bestCandidate = cand;
    }
  }

  // 60点以上 かつ 元クエリと異なる場合のみ補正
  if (bestScore >= 60 && bestCandidate && bestCandidate !== normalized) {
    return bestCandidate;
  }
  return null;
}

/* ────────────────────────────────
   音声入力の正規化
   ──────────────────────────────── */
function normalizeVoiceQuery(str) {
  return str
    // 読み上げ語を記号に変換
    .replace(/アンダーバー/g, '_')
    .replace(/アンダースコア/g, '_')
    .replace(/ハイフン/g,      '-')
    .replace(/マイナス/g,      '-')
    .replace(/スラッシュ/g,    '/')
    .replace(/ドット/g,        '.')
    .replace(/てん/g,          '.')
    .replace(/スペース/g,      ' ')
    // 全角英数字 → 半角
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    // 全角記号
    .replace(/＿/g, '_')
    .replace(/－/g, '-')
    // ファイル名検索用：記号をそのまま残しつつ余分な空白を除去
    .replace(/\s+/g, ' ')
    .trim();
}

/* ────────────────────────────────
   カタカナ→ひらがな変換（検索クエリ用）
   ──────────────────────────────── */
function katakanaToHiragana(str) {
  return str.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/* ────────────────────────────────
   英語カタカナ読み変換テーブル
   音声入力「アフェクト」→ファイル名「AFFECT」をヒットさせるために
   英単語→カタカナ読みを補完する。
   ──────────────────────────────── */
const EN_KANA_MAP = [
  // よく使われる英語→カタカナ読みの対応
  [/\baffect(s|ed|ing|ion)?\b/gi, 'アフェクト'],
  [/\banalysis\b/gi,   'アナリシス'],
  [/\bassembly\b/gi,   'アッセンブリ'],
  [/\bcheck(s|ed|ing)?\b/gi, 'チェック'],
  [/\bcontrol(s|led|ling)?\b/gi, 'コントロール'],
  [/\bdata\b/gi,       'データ'],
  [/\bdesign(s|ed|ing)?\b/gi, 'デザイン'],
  [/\bdrawing(s)?\b/gi, 'ドローイング'],
  [/\bfile(s)?\b/gi,   'ファイル'],
  [/\bfinal\b/gi,      'ファイナル'],
  [/\binspection\b/gi, 'インスペクション'],
  [/\bmanual(s)?\b/gi, 'マニュアル'],
  [/\bmodel(s|ed|ing)?\b/gi, 'モデル'],
  [/\bnew\b/gi,        'ニュー'],
  [/\bpart(s)?\b/gi,   'パーツ'],
  [/\bplan(s|ned|ning)?\b/gi, 'プラン'],
  [/\bprocess\b/gi,    'プロセス'],
  [/\bproduct(s|ion)?\b/gi, 'プロダクト'],
  [/\bproject(s)?\b/gi, 'プロジェクト'],
  [/\breport(s|ed|ing)?\b/gi, 'レポート'],
  [/\brev(ision)?\b/gi, 'リビジョン'],
  [/\breview(s|ed|ing)?\b/gi, 'レビュー'],
  [/\bsample(s)?\b/gi, 'サンプル'],
  [/\bsheet(s)?\b/gi,  'シート'],
  [/\bspec(s|ification)?\b/gi, 'スペック'],
  [/\bstandard(s)?\b/gi, 'スタンダード'],
  [/\btest(s|ed|ing)?\b/gi, 'テスト'],
  [/\btype(s)?\b/gi,   'タイプ'],
  [/\bversion\b/gi,    'バージョン'],
  // ブランド・サービス名
  [/\bhalspace\b/gi,   'ハルスペース'],
  [/\bsolid\b/gi,      'ソリッド'],
  [/\bmeetlog\b/gi,    'ミートログ'],
];

/* ────────────────────────────────
   後処理辞書（ひらがなキー → 正しいテキスト）
   音声認識の典型的な誤変換パターンを強制的に補正する。
   キーはひらがな小文字、値は表示・検索に使う正しい表記。
   ──────────────────────────────── */
const VOICE_CORRECTION_DICT = {
  // HaLSpace ブランド
  'はるすぺーす':       'HaLSpace',
  'はるすペース':       'HaLSpace',
  '春スペース':         'HaLSpace',
  '晴れスペース':       'HaLSpace',
  'ハルスペース':       'HaLSpace',
  // CADファイル形式
  'でぃーえっくすえふ': 'DXF',
  'でぃーえくすえふ':   'DXF',
  'えすてぃーえる':     'STL',
  'えすてぃーぴー':     'STP',
  'すてっぷ':           'STEP',
  'えすてっぷ':         'STEP',
  'おーびーじぇー':     'OBJ',
  'いーじぇす':         'IGES',
  'ぴーでぃーえふ':     'PDF',
  'えくせる':           'Excel',
  'えくすえる':         'Excel',
  'えくせるる':         'Excel',
  'かど':               'CAD',
  'きゃど':             'CAD',
  'びーおーえむ':       'BOM',
  // 製造業用語
  'ようせつ':           '溶接',
  'とそう':             '塗装',
  'くみたて':           '組立',
  'かこう':             '加工',
  'けんさ':             '検査',
  'しゅっか':           '出荷',
  'ぷろじぇくと':       'プロジェクト',
  'しようしょ':         '仕様書',
  'てじゅんしょ':       '手順書',
  'けんさひょう':       '検査表',
  'みつもり':           '見積',
  'ほうこくしょ':       '報告書',
  'ずめん':             '図面',
  // その他よくある誤変換
  'ばーじょん':         'バージョン',
  'りびじょん':         'リビジョン',
  'さいしんばん':       '最新版',
  'はいばん':           '廃版',
};

/**
 * 検索クエリを読みがなに変換する。
 * ・カタカナ → ひらがな（「ハルスペース」→「はるすぺーす」）
 * ・辞書登録済み英単語 → ひらがな（「AFFECT」→「あふぇくと」）
 * ・辞書にない英語はそのまま返す → バックエンドの file_name LIKE 検索でカバー
 */
function toHiraganaQuery(str) {
  // カタカナ → ひらがな
  const hira = katakanaToHiragana(str);
  if (hira !== str) return hira;

  if (/[A-Za-z]/.test(str)) {
    // 静的辞書で変換（製造業用語のみ）
    let mapped = str;
    for (const [re, kata] of EN_KANA_MAP) {
      mapped = mapped.replace(re, kata);
    }
    if (mapped !== str) {
      return katakanaToHiragana(mapped);
    }
    // 辞書にない英語: そのまま返して file_name の LIKE にヒットさせる
    return str.toLowerCase();
  }

  return null;
}

/* ────────────────────────────────
   HTML エスケープ
   ──────────────────────────────── */
function h(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/* インラインの onclick 内で、シングルクォートで囲うJS文字列リテラルとして安全に埋め込む。
   h() は " しかエスケープしないため ' でJS文字列を抜けられてしまう（XSS）。
   ここでは \ と ' をバックスラッシュ退避し、その後にHTML属性用のエスケープを施す。
   ※ インラインハンドラは「HTMLデコード → JS解釈」の順なので、' はHTMLエンティティ化ではなく
     バックスラッシュ退避でないと防げない点に注意。 */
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

/* ────────────────────────────────
   メール送信モーダル
   ──────────────────────────────── */
let emailModalFiles    = [];   // [{ id, name }]
let emailModalChannel  = 'email';   // 'email' | 'line'（モーダルの見た目と送信ボタンを決める）
let emailPregenShares  = null; // [{ id, name, url }] | null
const emailShareCache  = new Map(); // fileId → Promise<share>（hover先行発行キャッシュ）
let emailUnknownConfirmed = false;  // 未登録の宛先ポップアップで確認済み（モーダルを開くたびリセット）

// TO/CC/BCC 共通のチップ状態・要素ID定義
const emailFieldChips = { to: [], cc: [], bcc: [] }; // field → { email: string }[]
const EMAIL_FIELD_IDS = {
  to:  { input: 'emailInput',    addBtn: 'emailAddBtn',    chipList: 'emailChipList',    suggest: 'emailSuggestList',    err: 'emailInputError',    errText: 'emailInputErrorText',    label: '送信先' },
  cc:  { input: 'emailCcInput',  addBtn: 'emailCcAddBtn',  chipList: 'emailCcChipList',  suggest: 'emailCcSuggestList',  err: 'emailCcInputError',  errText: 'emailCcInputErrorText',  label: 'CC' },
  bcc: { input: 'emailBccInput', addBtn: 'emailBccAddBtn', chipList: 'emailBccChipList', suggest: 'emailBccSuggestList', err: 'emailBccInputError', errText: 'emailBccInputErrorText', label: 'BCC' },
};

function initEmailModal() {
  const overlay   = document.getElementById('emailModal');
  const closeBtn  = document.getElementById('emailModalClose');
  const cancelBtn = document.getElementById('emailCancelBtn');
  const msgArea   = document.getElementById('emailMessage');
  const msgCount  = document.getElementById('emailMsgCount');

  closeBtn.addEventListener('click',  closeEmailModal);
  cancelBtn.addEventListener('click', closeEmailModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeEmailModal();
  });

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

  msgArea.addEventListener('input', () => {
    msgCount.textContent = msgArea.value.length;
    if (msgArea.value.length > 500) {
      msgArea.value = msgArea.value.slice(0, 500);
      msgCount.textContent = 500;
    }
  });

  document.getElementById('emailCopyLinkBtn')?.addEventListener('click', () => {
    if (!emailPregenShares?.length) return;
    const text = emailPregenShares.length === 1
      ? emailPregenShares[0].url
      : emailPregenShares.map(s => `■ ${s.name}\n${s.url}`).join('\n\n');
    navigator.clipboard.writeText(text)
      .then(() => wnShowToast('リンクをコピーしました', 'success'))
      .catch(() => wnShowToast('コピーに失敗しました', 'danger'));
  });

  document.getElementById('emailLineBtn')?.addEventListener('click', doSendEmailLine);
  document.getElementById('emailMailtoBtn').addEventListener('click', doSendEmailMailto);
  document.getElementById('emailGmailBtn').addEventListener('click', doSendEmailGmail);
  _emailApplyMobileLayout();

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

/* スマホ向けの主従入れ替え。
   iOSはGmailアプリを直接起動する手段がなく、既定メールアプリを開く mailto の方が
   「お客様ごとに違うメーラー」に確実に届くため、そちらを主ボタンにする */
function _emailApplyMobileLayout() {
  if (!wnIsMobileDevice()) return;
  document.getElementById('emailMobileHint')?.classList.remove('hidden');
  document.getElementById('emailMailtoBtn')?.classList.replace('btn-outline', 'btn-accent');
  document.getElementById('emailGmailBtn')?.classList.replace('btn-accent', 'btn-outline');
}

function _emailRenderSigPreview() {
  const sig = localStorage.getItem(WN_MAIL_SIG_KEY) || '';
  const el  = document.getElementById('emailSigPreview');
  if (!el) return;
  el.textContent = sig || '（未設定）';
  el.style.color = sig ? 'var(--muted)' : '#bbb';
}

/* メールボタン hover 時に共有リンクを先行発行してキャッシュ */
function prefetchEmailShare(fileId) {
  if (emailShareCache.has(fileId)) return;
  emailShareCache.set(fileId, wnCreateShare(fileId, { expiresDays: 30 }));
}

/* 共有モーダルを「LINEで送る」モードで開く。
   中身（共有リンク・メッセージ・署名）はメールと共通で、宛先欄と送信ボタンだけ差し替える。 */
function openLineModal(files) {
  openEmailModal(files, null, { channel: 'line' });
}

/* 開いた直後に置くフォーカス。LINEは宛先欄が無いのでメッセージ欄に置く */
function _emailFocusFirstField() {
  const id = emailModalChannel === 'line' ? 'emailMessage' : 'emailInput';
  document.getElementById(id)?.focus();
}

/* モードに応じてモーダルの見た目と送信ボタンを切り替える */
function _emailApplyChannelUi() {
  const isLine = emailModalChannel === 'line';
  const set = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };

  const icon = document.getElementById('emailModalIcon');
  if (icon) {
    icon.className = isLine ? 'fa-brands fa-line' : 'fa-solid fa-envelope';
    icon.style.color = isLine ? '#06C755' : 'var(--accent)';
  }
  const title = document.getElementById('emailModalTitleText');
  if (title) title.textContent = isLine ? 'LINEで送る' : 'メールを送る';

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
  if (!isLine) _emailApplyMobileLayout();   // スマホ向けの主従入れ替えはメールのときだけ
}

function openEmailModal(files, prefillEmail = null, opts = {}) {
  if (document.getElementById('emailModal').classList.contains('hidden')) wnLockBodyScroll();
  emailModalChannel = opts.channel === 'line' ? 'line' : 'email';
  emailModalFiles   = Array.isArray(files) ? files : (files ? [files] : []);
  emailPregenShares = null;
  emailUnknownConfirmed = false;
  emailFieldChips.to  = prefillEmail ? [{ email: prefillEmail }] : [];
  emailFieldChips.cc  = [];
  emailFieldChips.bcc = [];

  const hasFiles = emailModalFiles.length > 0;
  document.getElementById('emailFileSection').style.display = hasFiles ? 'block' : 'none';

  document.getElementById('emailMessage').value  = '';
  document.getElementById('emailMsgCount').textContent = '0';
  document.getElementById('emailSigEditArea').style.display = 'none';
  document.getElementById('emailCcSection').classList.add('hidden');
  document.getElementById('emailBccSection').classList.add('hidden');
  document.getElementById('emailCcBccToggleBtn').classList.remove('hidden');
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
  // 連絡先は未取得のときだけ読む（モーダルを開くたびに1往復していた）
  if (!allContactsLoaded) {
    wnGetContacts().then(list => { allContactsCache = list; allContactsLoaded = true; }).catch(() => {});
  }

  if (!hasFiles) {
    emailPregenShares = [];
    setEmailBtnsLoading(false);
    document.getElementById('emailModal').classList.remove('hidden');
    setTimeout(() => _emailFocusFirstField(), 100);
    return;
  }

  // ファイルリスト表示
  const listEl = document.getElementById('emailModalFileList');
  if (listEl) {
    if (emailModalFiles.length === 1) {
      listEl.innerHTML = `<i class="fa-solid fa-file" style="margin-right:4px;"></i>${h(emailModalFiles[0].name)}`;
    } else {
      listEl.innerHTML = `<div style="margin-bottom:4px;"><i class="fa-solid fa-copy" style="margin-right:4px;"></i><strong>${emailModalFiles.length}件のファイル</strong></div>`
        + emailModalFiles.map(f => `<div style="padding-left:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${h(f.name)}</div>`).join('');
    }
  }

  // リンク生成中の表示
  _emailLinkShowLoading();
  setEmailBtnsLoading(true);

  /* 全ファイルの共有リンクを1リクエストでまとめて発行する（発行済み・先行発行中のものは再利用）。
     ファイル1件につき1リクエストだと、単一ワーカーのAPIで直列化して
     待ち時間がファイル数に比例していた */
  ensureShareLinks(emailModalFiles);
  const promises = emailModalFiles.map(f =>
    emailShareCache.get(f.id).then(share => ({ id: f.id, name: f.name, url: share?.url ?? null }))
  );

  Promise.all(promises).then(results => {
    const failed = results.filter(r => !r.url);
    if (failed.length > 0) {
      failed.forEach(r => emailShareCache.delete(r.id));
      setEmailBtnsLoading(false);
      _emailLinkShowError();
      wnShowToast('共有リンクの発行に失敗しました', 'danger');
      return;
    }
    emailPregenShares = results;
    setEmailBtnsLoading(false);
    if (emailPregenShares.length === 1) {
      _emailLinkShowReady(emailPregenShares[0].url);
    } else {
      _emailLinkShowReadyMulti(emailPregenShares.length);
    }
  }).catch(() => {
    emailModalFiles.forEach(f => emailShareCache.delete(f.id));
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
  if (el)  el.style.display  = 'none';
  if (rd)  rd.style.display  = 'flex';
  if (txt) txt.textContent   = url;
}
function _emailLinkShowError() {
  const el = document.getElementById('emailLinkLoading');
  if (el) { el.innerHTML = '<i class="fa-solid fa-triangle-exclamation" style="color:#E17055;"></i> リンクの生成に失敗しました'; }
}
function _emailLinkShowReadyMulti(count) {
  const el  = document.getElementById('emailLinkLoading');
  const rd  = document.getElementById('emailLinkReady');
  const txt = document.getElementById('emailLinkUrl');
  if (el)  el.style.display  = 'none';
  if (rd)  rd.style.display  = 'flex';
  if (txt) txt.textContent   = `${count}件の共有リンクを生成しました`;
}

function closeEmailModal() {
  if (!document.getElementById('emailModal').classList.contains('hidden')) wnUnlockBodyScroll();
  document.getElementById('emailModal').classList.add('hidden');
  emailModalChannel   = 'email';
  emailModalFiles     = [];
  emailPregenShares   = null;
  emailFieldChips.to  = [];
  emailFieldChips.cc  = [];
  emailFieldChips.bcc = [];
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
  // スキル経由で宛先(TO)を手入力した場合は、次回から自動解決できるよう連絡先に保存
  if (field === 'to' && skillPendingName) {
    const nm = skillPendingName;
    skillPendingName = '';
    allContactsCache.push({ name: nm, email: val });   // 送信時に「未登録です」と二重に聞かないため
    wnSaveContact({ name: nm, email: val }).catch(() => {
      allContactsCache = allContactsCache.filter(c => c.email !== val);
    });
  }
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
  const candidates = allContactsCache.filter(c => !addedEmails.has(c.email));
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
        style="background:none;border:none;cursor:pointer;color:#1565C0;font-size:12px;padding:0;line-height:1;display:flex;align-items:center;">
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

/* 宛先・件名・本文を同期で組み立てる */
function _buildEmailContent() {
  if (emailModalFiles.length > 0 && !emailPregenShares?.length) return null;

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

  const to      = emailFieldChips.to.map(c => c.email).join(',');
  const cc      = emailFieldChips.cc.map(c => c.email).join(',');
  const bcc     = emailFieldChips.bcc.map(c => c.email).join(',');
  const sig     = localStorage.getItem(WN_MAIL_SIG_KEY) || '';
  const sigText = sig ? `\r\n\r\n--\r\n${sig}` : '';
  const message = document.getElementById('emailMessage').value.trim();

  if (emailModalFiles.length === 0) {
    return { to, cc, bcc, subject: '', body: message + sigText, parts: { message, core: '', signature: sigText } };
  }

  const subject = emailModalFiles.length === 1
    ? `【What'sNo】${emailModalFiles[0].name} を共有します`
    : `【What'sNo】${emailModalFiles.length}件のファイルを共有します`;

  // core（共有リンク部）は mailto が長すぎる場合でも削らない部分
  const coreLines = ['▼ ファイルはこちらからご確認ください'];
  for (const s of emailPregenShares) {
    coreLines.push('');
    coreLines.push(`■ ${s.name}`);
    coreLines.push(s.url);
  }
  coreLines.push('');
  coreLines.push('※ リンクからダウンロードできます（有効期限：発行から30日）');
  const core = coreLines.join('\r\n');
  const body = (message ? `${message}\r\n\r\n` : '') + core + sigText;

  return { to, cc, bcc, subject, body, shareUrls: emailPregenShares.map(s => s.url),
           parts: { message, core, signature: sigText } };
}

/* 送信前チェック: TO/CC/BCC に連絡先へ未登録の宛先があればポップアップで報告する。
   ポップアップを出したときは true を返し、送信は確認後（send の再実行）に持ち越す。
   スマホは mailto / 新規タブがタップ直後でないとブロックされるため、
   ポップアップのボタンのクリックハンドラから同期で send() を呼ぶ */
function _emailInterceptUnknownContacts(send) {
  if (emailUnknownConfirmed || !allContactsLoaded || wnIsUnknownContactPopupOff()) return false;

  const all = [...emailFieldChips.to, ...emailFieldChips.cc, ...emailFieldChips.bcc].map(c => c.email);
  const unknown = wnFindUnknownEmails(all, allContactsCache);
  if (unknown.length === 0) return false;

  wnShowUnknownContactsPopup(unknown, (newContacts) => {
    wnSaveNewContactsInBackground(newContacts, () => {
      wnGetContacts().then(list => { allContactsCache = list; }).catch(() => {});
    });
    emailUnknownConfirmed = true;
    send();
  });
  return true;
}

/* Gmail の作成画面を開く */
function doSendEmailGmail() {
  if (_emailInterceptUnknownContacts(doSendEmailGmail)) return;
  const m = _buildEmailContent();
  if (!m) { wnShowToast('共有リンクを生成中です。少々お待ちください', 'info'); return; }
  wnSetMailerPref('gmail');   // 次回スキルから自動でGmailを起動
  wnOpenGmailCompose(m);      // スマホは同じタブ、PCは新規タブで開く（wn-api.js）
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
  wnSetMailerPref('mailto');   // 次回スキルから自動で既定メールアプリを起動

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
  wnSetMailerPref('line');   // 次回スキルから自動でLINEを起動

  const { url, trimmed } = wnBuildLineShareUrl(m);
  if (trimmed) wnShowToast('本文が長いため一部を省略しました（共有リンクは含まれています）', 'warning');

  wnOpenExternalUrl(url);   // standalone PWA でも開けるよう <a target="_blank"> 経由（wn-api.js）
  if (!wnIsMobileDevice()) wnShowToast('LINEの送信画面を開きました', 'success');
  closeEmailModal();
}

/* ────────────────────────────────
   PDF結合（選択モード＋結合モーダル）
   ──────────────────────────────── */
let mergeBusy = false;   // 結合処理の実行中フラグ（多重実行・途中閉じ防止）

function wnIsPdf(f) {
  const ext = (f.file_name || '').split('.').pop().toLowerCase();
  return ext === 'pdf' || f.mime_type === 'application/pdf';
}

const WN_COMPARE_IMG_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

// 比較可否: raster(PDF/画像)同士は混在OK、DXFはDXF同士のみ
function wnIsComparable(fA, fB) {
  const kind = f => {
    const ext = (f.file_name || '').split('.').pop().toLowerCase();
    if (ext === 'pdf' || WN_COMPARE_IMG_EXTS.includes(ext)) return 'raster';
    if (ext === 'dxf') return 'dxf';
    return null;
  };
  const kA = kind(fA), kB = kind(fB);
  return kA !== null && kA === kB;
}

/* 選択中のファイルを共有モーダルに渡す形（{ id, name }）で取り出す */
function wnSelectedFilesForShare() {
  return selectedIds
    .map(id => allFiles.find(f => String(f.id) === String(id)))
    .filter(Boolean)
    .map(f => ({ id: f.id, name: f.file_name }));
}

function initMergeSelect() {
  document.getElementById('selectModeBtn')?.addEventListener('click', toggleSelectMode);
  document.getElementById('mergeCancelBtn')?.addEventListener('click', () => { if (selectMode) toggleSelectMode(); });
  document.getElementById('mergeOpenBtn')?.addEventListener('click', openMergeModal);
  document.getElementById('mergeModalClose')?.addEventListener('click', closeMergeModal);
  document.getElementById('mergeModalCancelBtn')?.addEventListener('click', closeMergeModal);
  document.getElementById('mergeExecBtn')?.addEventListener('click', executeMerge);
  document.getElementById('handoffSelBtn')?.addEventListener('click', () => {
    const files = wnSelectedFilesForShare();
    if (files.length > 0) wnOpenHandoffModal(files, { onFallbackEmail: email => openEmailModal(files, email || null) });
  });
  document.getElementById('emailSelBtn')?.addEventListener('click', () => {
    const files = wnSelectedFilesForShare();
    if (files.length > 0) openEmailModal(files);
  });
  document.getElementById('lineSelBtn')?.addEventListener('click', () => {
    const files = wnSelectedFilesForShare();
    if (files.length > 0) openLineModal(files);
  });
  document.getElementById('aaPostSelBtn')?.addEventListener('click', () => {
    const files = wnSelectedFilesForShare();
    if (files.length > 0) openAaPostModal(files);
  });
  document.getElementById('aaPostModalClose')?.addEventListener('click', closeAaPostModal);
  document.getElementById('aaPostModalCancelBtn')?.addEventListener('click', closeAaPostModal);
  document.getElementById('aaPostExecBtn')?.addEventListener('click', () => {
    const btn = document.getElementById('aaPostExecBtn');
    if (btn.dataset.mode === 'done') closeAaPostModal();
    else executeAaPost();
  });
  document.getElementById('aaPostViewBtn')?.addEventListener('click', wnOpenAaInNewTab);
  document.getElementById('compareSelBtn')?.addEventListener('click', () => {
    if (selectedIds.length !== 2) return;
    const sel = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
    if (sel.length !== 2 || !wnIsComparable(sel[0], sel[1])) return;
    // 選択順を保持: 1番目=A、2番目=B
    location.href = `diff.html?a=${encodeURIComponent(selectedIds[0])}&b=${encodeURIComponent(selectedIds[1])}&type=files`;
  });
  document.getElementById('shareSelBtn')?.addEventListener('click',   () => bulkSetVisibility('company'));
  document.getElementById('unshareSelBtn')?.addEventListener('click', () => bulkSetVisibility('private'));

  document.getElementById('alignSelBtn')?.addEventListener('click', () => {
    if (selectedIds.length < 2) return;
    // 選択順を保持したままカンマ区切りで渡す（比較と違い種別混在・3件以上もOK）
    location.href = `align.html?ids=${selectedIds.map(encodeURIComponent).join(',')}`;
  });

  document.getElementById('printSelBtn')?.addEventListener('click', printSelectedFiles);
  document.getElementById('downloadSelBtn')?.addEventListener('click', downloadSelectedFiles);
  const saveDirBtn = document.getElementById('saveDirSelBtn');
  if (saveDirBtn && wnCanSaveToFolder()) {
    saveDirBtn.style.display = '';
    saveDirBtn.addEventListener('click', saveSelectedToFolder);
  }
  initBulkConvert();
  initBarGroups();
}

/* ── 下部バーの4つのまとめメニュー（整理・送る・見比べる・出力） ── */
function wnCloseBarMenus() {
  document.querySelectorAll('.mab-group.open').forEach(g => {
    g.classList.remove('open');
    g.querySelector('.mab-gbtn').setAttribute('aria-expanded', 'false');
  });
}

function initBarGroups() {
  document.querySelectorAll('.mab-group').forEach(g => {
    const btn = g.querySelector('.mab-gbtn');
    btn.addEventListener('click', () => {
      const open = !g.classList.contains('open');
      wnCloseBarMenus();
      g.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
    });
    /* 項目自体の処理（各ボタンの click）が終わってから閉じる。
       ピン留めの小窓は押したボタンの位置を基準に出るので、先に閉じると位置がずれる */
    g.querySelector('.mab-menu').addEventListener('click', e => {
      if (e.target.closest('.mab-mi')) wnCloseBarMenus();
    });
  });
  document.addEventListener('click', e => { if (!e.target.closest('.mab-group')) wnCloseBarMenus(); });
  document.addEventListener('keydown', e => {
    const g = e.key === 'Escape' && document.querySelector('.mab-group.open');
    if (!g) return;
    wnCloseBarMenus();
    g.querySelector('.mab-gbtn').focus();
  });
}

/* まとめボタンの有効・無効。契約や保存モードで中身が全部隠れているものはボタンごと出さない */
function wnUpdateBarGroups() {
  document.querySelectorAll('.mab-group').forEach(g => {
    const shown = [...g.querySelectorAll('.mab-mi')].some(b => b.style.display !== 'none');
    g.style.display = shown ? '' : 'none';
    g.querySelector('.mab-gbtn').disabled = selectedIds.length === 0;
  });
  if (!selectedIds.length) wnCloseBarMenus();
}

/* 印刷・ダウンロードの進み具合。メニューは閉じているので「出力」ボタンにも出す */
function wnSetOutLabel(lbl, text, done = false) {
  if (lbl) lbl.textContent = text;
  const out = document.getElementById('mabOutLabel');
  if (out) out.textContent = done ? '出力' : text;
}

/* ────────────────────────────────
   選択ファイルの一括印刷

   PDF・画像をブラウザ内（pdf-lib）で1つのPDFにまとめ、印刷ダイアログを1回だけ開く。
   サーバーには何も保存しない。Office・CAD・動画などは対象外として飛ばす。
   ──────────────────────────────── */
let printBusy = false;
let printFrame = null;   // 前回の印刷用 iframe（印刷中に消すと中断されるので次の印刷時に片付ける）

const WN_PRINT_IMG_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif', 'avif'];

function wnPrintKind(f) {
  if (wnIsPdf(f)) return 'pdf';
  const ext = (f.file_name || '').split('.').pop().toLowerCase();
  if (WN_PRINT_IMG_EXTS.includes(ext) || /^image\/(?!svg)/.test(f.mime_type || '')) return 'image';
  return null;
}

/* 画像を JPEG に描き直す。Canvas を通すと EXIF の向き（iPhone の縦写真）が反映され、
   巨大な写真も印刷に十分な大きさまで縮めてメモリを抑えられる */
async function wnPrintImageToJpeg(buf) {
  const blob = new Blob([buf]);
  const url  = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload  = () => resolve(im);
      im.onerror = () => reject(new Error('この形式の画像はブラウザで開けません'));
      im.src = url;
    });
    const MAX = 3000;
    const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';            // 透過PNGの背景を白に
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const jpg = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92));
    cv.width = cv.height = 0;
    if (!jpg) throw new Error('画像の変換に失敗しました');
    return { bytes: await jpg.arrayBuffer(), w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* PDF ならそのページを全部、画像なら A4 1ページ（横長は横向き・余白約10mm）を out に足す。
   印刷と結合で同じ仕上がりにするため共通にしている */
async function wnAppendToPdf(out, f, buf) {
  if (wnPrintKind(f) === 'pdf') {
    const src = await PDFLib.PDFDocument.load(buf, { ignoreEncryption: true });
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach(p => out.addPage(p));
    return;
  }
  const A4 = [595.28, 841.89];
  const MARGIN = 28;
  const { bytes, w, h } = await wnPrintImageToJpeg(buf);
  const img = await out.embedJpg(bytes);
  const [pw, ph] = w > h ? [A4[1], A4[0]] : A4;
  const page = out.addPage([pw, ph]);
  const s = Math.min((pw - MARGIN * 2) / w, (ph - MARGIN * 2) / h);
  const dw = w * s, dh = h * s;
  page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
}

async function printSelectedFiles() {
  if (printBusy) return;
  const sel = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  const targets = sel.filter(f => wnPrintKind(f));
  if (!targets.length) {
    wnShowToast('印刷できるのはPDFと画像です', 'info');
    return;
  }
  if (typeof PDFLib === 'undefined') {
    wnShowToast('印刷の部品を読み込めませんでした。再読み込みしてください', 'danger');
    return;
  }

  // スマホ・タブレットは見えない iframe からの印刷が効かない（iOS は1ページ目だけ等）ので、
  // まとめたPDFを別タブで開き、そこから印刷してもらう。ポップアップ扱いにならないよう、
  // タブはクリック直後（await の前）に開いておく。
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  const win = touch ? window.open('', '_blank') : null;
  if (win) win.document.write('<p style="font:16px sans-serif;padding:24px;">印刷の準備をしています…</p>');

  const btn = document.getElementById('printSelBtn');
  const lbl = document.getElementById('printSelLabel');
  printBusy = true;
  if (btn) btn.disabled = true;

  const skipped = [];
  try {
    const out = await PDFLib.PDFDocument.create();

    // 直列処理（メモリ消費とAPI保護のため並列にしない）
    for (let i = 0; i < targets.length; i++) {
      const f = targets[i];
      wnSetOutLabel(lbl, `準備中 ${i + 1}/${targets.length}`);
      const buf = await wnFetchFileBuffer(f.id);
      if (!buf) { skipped.push(f.file_name); continue; }
      try {
        await wnAppendToPdf(out, f, buf);
      } catch (e) {
        console.error('[printSelectedFiles]', f.file_name, e);
        skipped.push(f.file_name);
      }
    }

    if (out.getPageCount() === 0) throw new Error('印刷できるファイルを読み込めませんでした');
    const blob = new Blob([await out.save()], { type: 'application/pdf' });
    const url  = URL.createObjectURL(blob);

    if (win) {
      win.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
    } else {
      if (printFrame) { URL.revokeObjectURL(printFrame.dataset.url); printFrame.remove(); }
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
      iframe.dataset.url = url;
      iframe.src = url;
      document.body.appendChild(iframe);
      printFrame = iframe;
      await new Promise(r => { iframe.onload = r; });
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (e) {
        console.error('[printSelectedFiles] print', e);
        window.open(url, '_blank');   // 印刷ダイアログが開けない環境ではPDFを開いてそこから印刷
      }
    }

    const notPrintable = sel.length - targets.length;
    const notes = [];
    if (notPrintable) notes.push(`PDF・画像以外の${notPrintable}件は対象外`);
    if (skipped.length) notes.push(`${skipped.length}件は読み込めず除外（${skipped.slice(0, 3).join('、')}${skipped.length > 3 ? ' ほか' : ''}）`);
    if (notes.length) wnShowToast(notes.join('／'), 'warning');
  } catch (err) {
    console.error('[printSelectedFiles]', err);
    if (win) win.close();
    wnShowToast(err.message || '印刷の準備に失敗しました', 'danger');
  } finally {
    printBusy = false;
    wnSetOutLabel(lbl, '印刷', true);
    updateMergeActionBar();
  }
}

/* ────────────────────────────────
   選択ファイルの一括ダウンロード

   1件はそのまま、2件以上は ZIP 1つにまとめる（ブラウザの「複数ファイルのダウンロード」
   確認を出さないため）。ZIP はブラウザのメモリ上で作るので、合計が大きいときは
   1件ずつのダウンロードに切り替える。
   ──────────────────────────────── */
let downloadBusy = false;
const WN_ZIP_MAX_BYTES = 500 * 1024 * 1024;

function wnZipName() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `WhatsNo_${ymd}_${selectedIds.length}件.zip`;
}

/* ZIP 内で同じ名前が重ならないよう「名前 (2).拡張子」にする */
function wnUniqueZipEntry(name, used) {
  const safe = (name || 'file').replace(/[\/:*?"<>|]/g, '_');
  if (!used.has(safe)) { used.add(safe); return safe; }
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext  = dot > 0 ? safe.slice(dot) : '';
  for (let n = 2; ; n++) {
    const cand = `${base} (${n})${ext}`;
    if (!used.has(cand)) { used.add(cand); return cand; }
  }
}

function wnSaveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function downloadSelectedFiles() {
  if (downloadBusy) return;
  const sel = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  if (!sel.length) return;

  if (sel.length === 1) { wnDownload(sel[0].id); return; }

  const total = sel.reduce((s, f) => s + (Number(f.size) || 0), 0);
  if (total > WN_ZIP_MAX_BYTES || typeof JSZip === 'undefined') {
    // 大きすぎる（または ZIP の部品が無い）ときは1件ずつ。ブラウザが一度だけ許可を求めることがある
    wnShowToast(`${sel.length}件を1件ずつダウンロードします（合計が大きいためZIPにしません）。ブラウザに許可を求められたら「許可」を選んでください`, 'info');
    // 新しいタブで開く wnDownload は時間差だとポップアップとして止められるので、見えない iframe で落とす
    const token = sessionStorage.getItem('space_token');
    sel.forEach((f, i) => setTimeout(() => {
      const fr = document.createElement('iframe');
      fr.style.display = 'none';
      fr.src = WN_API_BASE + `/wn/files/${f.id}/download` + (token ? `?token=${encodeURIComponent(token)}` : '');
      document.body.appendChild(fr);
      setTimeout(() => fr.remove(), 5 * 60_000);
    }, i * 800));
    return;
  }

  const btn = document.getElementById('downloadSelBtn');
  const lbl = document.getElementById('downloadSelLabel');
  downloadBusy = true;
  if (btn) btn.disabled = true;
  const failed = [];
  try {
    const zip = new JSZip();
    const used = new Set();
    // 直列処理（メモリ消費とAPI保護のため並列にしない）
    for (let i = 0; i < sel.length; i++) {
      const f = sel[i];
      wnSetOutLabel(lbl, `準備中 ${i + 1}/${sel.length}`);
      const buf = await wnFetchFileBuffer(f.id);
      if (!buf) { failed.push(f.file_name); continue; }
      zip.file(wnUniqueZipEntry(f.file_name, used), buf, { binary: true });
    }
    if (failed.length === sel.length) throw new Error('ファイルを取得できませんでした。通信環境を確認して再試行してください');
    wnSetOutLabel(lbl, 'ZIP作成中');
    // 画像・PDF・CAD はほぼ縮まないので圧縮しない（速さ優先）
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    wnSaveBlob(blob, wnZipName());
    if (failed.length) {
      wnShowToast(`${failed.length}件は取得できずZIPに入っていません（${failed.slice(0, 3).join('、')}${failed.length > 3 ? ' ほか' : ''}）`, 'warning');
    } else {
      wnShowToast(`${sel.length}件をZIPでダウンロードしました`, 'success');
    }
  } catch (err) {
    console.error('[downloadSelectedFiles]', err);
    wnShowToast(err.message || 'ダウンロードに失敗しました', 'danger');
  } finally {
    downloadBusy = false;
    wnSetOutLabel(lbl, 'ダウンロード', true);
    updateMergeActionBar();
  }
}

/* ────────────────────────────────
   選択ファイルをパソコンの指定フォルダーへ保存（PC の Chrome / Edge のみ）

   ZIP にせずファイルのまま置く。中身は受信しながら書き込むので、大きいファイルでも
   メモリに溜めない。同じ名前があれば (2) を付け、既存のファイルは上書きしない。
   ──────────────────────────────── */
const WN_SAVE_STALL_MS = 60_000;   // この間データが届かなければ、そのファイルをあきらめる

function wnCanSaveToFolder() {
  return typeof window.showDirectoryPicker === 'function'
    && !window.matchMedia?.('(pointer: coarse)').matches;
}

/* Windows で使えない名前（記号・末尾の点や空白・CON などの予約名）を直す */
function wnLocalFileName(name) {
  const safe = (name || '').replace(/[\\\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'file';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? `_${safe}` : safe;
}

/* 1件を受信しながら書き込む。失敗したら、作りかけのファイルを残さず例外を投げる */
async function wnSaveFileToDir(dir, file, name) {
  const ctl = new AbortController();
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(new Error('通信が止まったため中断しました')), WN_SAVE_STALL_MS);
  };
  let created = false, writable = null;
  try {
    arm();
    const meta = await wnFetch(`/wn/files/${file.id}/view`, { signal: ctl.signal });
    if (!meta || !meta.ok) throw new Error('ファイルを取得できませんでした');
    const { url } = await meta.json();
    if (!url) throw new Error('ファイルを取得できませんでした');
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error('ファイルを取得できませんでした');
    clearTimeout(timer);

    const handle = await dir.getFileHandle(name, { create: true });
    created = true;
    writable = await handle.createWritable();
    const reader = res.body?.getReader();
    while (reader) {
      arm();
      const { done, value } = await reader.read();
      clearTimeout(timer);   // 書き込み待ち（遅い共有サーバーなど）は時間切れに数えない
      if (done) break;
      await writable.write(value);
    }
    await writable.close();
  } catch (e) {
    ctl.abort();
    if (writable) await writable.abort().catch(() => {});
    if (created) await dir.removeEntry(name).catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function saveSelectedToFolder() {
  if (downloadBusy) return;
  const sel = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  if (!sel.length) return;

  const btns = ['downloadSelBtn', 'saveDirSelBtn'].map(id => document.getElementById(id));
  downloadBusy = true;
  btns.forEach(b => { if (b) b.disabled = true; });
  const failed = [];
  try {
    // クリック直後でないと開けないので、ほかの await より前に呼ぶ
    const dir = await window.showDirectoryPicker({ id: 'whatsno-save', mode: 'readwrite' });
    wnSetOutLabel(null, '準備中');

    // Windows・Mac は大文字と小文字を区別しないので、揃えてから比べる
    const key   = n => n.normalize('NFC').toLowerCase();
    const names = new Set();
    for await (const n of dir.keys()) names.add(key(n));
    const used = { has: n => names.has(key(n)), add: n => names.add(key(n)) };

    // 直列処理（API保護のため並列にしない）
    for (let i = 0; i < sel.length; i++) {
      const f = sel[i];
      wnSetOutLabel(null, `保存中 ${i + 1}/${sel.length}`);
      try {
        await wnSaveFileToDir(dir, f, wnUniqueZipEntry(wnLocalFileName(f.file_name), used));
      } catch (e) {
        console.error('[saveSelectedToFolder]', f.file_name, e);
        failed.push(f.file_name);
      }
    }

    const ok = sel.length - failed.length;
    if (failed.length) {
      wnShowToast(`${ok ? `${ok}件を「${dir.name}」フォルダーに保存、` : ''}${failed.length}件は保存できませんでした（${failed.slice(0, 3).join('、')}${failed.length > 3 ? ' ほか' : ''}）`, ok ? 'warning' : 'danger');
    } else {
      wnShowToast(`${ok}件を「${dir.name}」フォルダーに保存しました`, 'success');
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {   // AbortError = フォルダー選択のキャンセル
      console.error('[saveSelectedToFolder]', err);
      wnShowToast('このフォルダーには保存できませんでした。別のフォルダーを選んでください', 'danger');
    }
  } finally {
    downloadBusy = false;
    wnSetOutLabel(null, '出力', true);
    updateMergeActionBar();
  }
}

/* ────────────────────────────────
   選択ファイルの形式（拡張子）の一括変換

   名前だけ変えると中身と合わず開けなくなるので、中身ごと変換する（wn-convert.js）。
   変換後は新しいファイルとして保存するかダウンロードする。元ファイルは既定で残し、
   「残さない」を選んだときだけ、変換後の保存がすべて成功したものを削除する。
   ──────────────────────────────── */
let bulkConvertBusy   = false;
let bulkConvertAbort  = false;
let bulkConvertTarget = 'jpg';
let bulkConvertFiles  = [];
const WN_CONVERT_MANY_PAGES = 20;   // 1ファイルがこれを超える枚数に分かれるときは保存前に確認する

function initBulkConvert() {
  const $ = id => document.getElementById(id);
  $('convertSelBtn')?.addEventListener('click', openBulkConvertModal);
  $('bulkConvertClose')?.addEventListener('click', closeBulkConvertModal);
  $('bulkConvertCancelBtn')?.addEventListener('click', () => {
    if (!bulkConvertBusy) { closeBulkConvertModal(); return; }
    bulkConvertAbort = true;
    $('bulkConvertCancelBtn').disabled = true;
  });
  $('bulkConvertExecBtn')?.addEventListener('click', executeBulkConvert);
  document.querySelectorAll('input[name="bulkConvertDest"]').forEach(r => r.addEventListener('change', renderBulkConvert));
  $('bulkConvertTargets')?.addEventListener('click', e => {
    const b = e.target.closest('button[data-target]');
    if (!b || bulkConvertBusy) return;
    bulkConvertTarget = b.dataset.target;
    renderBulkConvert();
  });
}

function openBulkConvertModal() {
  bulkConvertFiles = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  const usable = t => bulkConvertFiles.some(f => wnConvertState(f.file_name, t) === 'ok');
  if (!usable('')) { wnShowToast('変換できるのはPDFと画像です', 'info'); return; }
  if (!usable(bulkConvertTarget)) bulkConvertTarget = WN_CONVERT_TARGETS.find(t => usable(t.value)).value;
  document.getElementById('bulkConvertProgress').style.display = 'none';
  // 削除を伴う「残さない」が前回のまま残っていると事故になるので、開くたびに「残す」へ戻す
  if (bulkConvertDest() === 'replace') document.querySelector('input[name="bulkConvertDest"][value="save"]').checked = true;
  setBulkConvertBusy(false);
  const el = document.getElementById('bulkConvertModal');
  if (el.classList.contains('hidden')) wnLockBodyScroll();
  el.classList.remove('hidden');
}

/* 'save' = 保存して元も残す / 'replace' = 保存して元は残さない / 'download' */
function bulkConvertDest() {
  return document.querySelector('input[name="bulkConvertDest"]:checked')?.value ?? 'save';
}

function closeBulkConvertModal() {
  if (bulkConvertBusy) return;
  const el = document.getElementById('bulkConvertModal');
  if (!el.classList.contains('hidden')) wnUnlockBodyScroll();
  el.classList.add('hidden');
}

function setBulkConvertBusy(busy) {
  bulkConvertBusy = busy;
  bulkConvertAbort = false;
  const cancel = document.getElementById('bulkConvertCancelBtn');
  cancel.disabled = false;
  cancel.textContent = busy ? '中止' : 'キャンセル';
  document.getElementById('bulkConvertClose').disabled = busy;
  document.getElementById('bulkConvertQuality').disabled = busy;
  document.querySelectorAll('input[name="bulkConvertDest"]').forEach(r => r.disabled = busy);
  renderBulkConvert();
}

function renderBulkConvert() {
  const target = WN_CONVERT_TARGETS.find(t => t.value === bulkConvertTarget);
  const states = bulkConvertFiles.map(f => wnConvertState(f.file_name, target.value));
  const n = states.filter(s => s === 'ok').length;

  document.getElementById('bulkConvertTargets').innerHTML = WN_CONVERT_TARGETS.map(t => {
    const usable = bulkConvertFiles.some(f => wnConvertState(f.file_name, t.value) === 'ok');
    return `<button type="button" role="radio" data-target="${t.value}" aria-checked="${t === target}" ${bulkConvertBusy || !usable ? 'disabled' : ''}>${t.label}</button>`;
  }).join('');
  document.getElementById('bulkConvertQualityWrap').style.display = target.quality ? '' : 'none';
  document.getElementById('bulkConvertNote').textContent = ['tif', 'pdf'].includes(target.value)
    ? `複数ページのファイルも、1つの${target.label}にまとまります。`
    : `複数ページのPDF・TIFは、1ページごとに1つの${target.label}になります。`;
  document.getElementById('bulkConvertList').innerHTML = bulkConvertFiles.map((f, i) => {
    const right = states[i] === 'ok' ? `→ .${target.value}`
      : states[i] === 'same' ? `すでに${target.label}` : '変換できません';
    return `<div class="cv-row${states[i] === 'ok' ? '' : ' skip'}"><span title="${h(f.file_name)}">${h(f.file_name)}</span><span>${right}</span></div>`;
  }).join('');
  const rn = document.getElementById('bulkConvertReplaceNote');
  const keepN = bulkConvertFiles.filter((f, i) => states[i] === 'ok' && f.can_edit === false).length;
  rn.style.display = bulkConvertDest() === 'replace' ? '' : 'none';
  rn.textContent = '変換して保存できたものだけ、元の図面を削除します。過去のバージョン・タグ・コメントも消え、元に戻せません。'
    + (keepN ? `ほかの人のファイル${keepN}件は削除できないため残ります。` : '');
  const exec = document.getElementById('bulkConvertExecBtn');
  exec.disabled = bulkConvertBusy || n === 0;
  exec.innerHTML = bulkConvertBusy
    ? '<i class="fa-solid fa-spinner fa-spin"></i> 変換中…'
    : `<i class="fa-solid fa-rotate"></i> ${n}件を変換`;
}

/* 保存先に同じ名前があると、APIはそのファイルの新バージョンとして混ぜてしまう。
   別物なので「名前 (2).拡張子」にずらす */
async function wnFreeFileName(name, folderId) {
  const dot = name.lastIndexOf('.');
  for (let n = 1; n <= 50; n++) {
    const cand = n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
    const res = await wnGetFiles({ search: cand, folder: folderId || 'root', per_page: 120 });
    if (res.error) throw new Error('保存先の確認に失敗しました');
    if (!res.data.some(f => (f.file_name || '').toLowerCase() === cand.toLowerCase())) return cand;
  }
  throw new Error('同じ名前のファイルが多すぎます');
}

async function executeBulkConvert() {
  if (bulkConvertBusy) return;
  const target  = bulkConvertTarget;
  const quality = parseFloat(document.getElementById('bulkConvertQuality').value);
  const dest    = bulkConvertDest();
  const save    = dest !== 'download';
  const files   = bulkConvertFiles.filter(f => wnConvertState(f.file_name, target) === 'ok');
  if (!files.length) return;

  const canDelete = f => dest === 'replace' && f.can_edit !== false;
  const nDelete = files.filter(canDelete).length;
  if (nDelete) {
    const hasPdf = target !== 'pdf' && files.some(f => canDelete(f) && wnConvertExt(f.file_name) === 'pdf');
    if (!confirm(`変換後、元の図面${nDelete}件を削除します。過去のバージョン・タグ・コメントも消え、元に戻せません。\n`
      + (hasPdf ? 'PDFは画像に変わるため、文字の検索や、拡大してもぼやけない表示はできなくなります。\n' : '')
      + 'よろしいですか？')) return;
  }

  const ABORT = new Error('abort');
  const SKIP  = new Error('枚数が多いため取りやめました');
  const checkAbort = () => { if (bulkConvertAbort) throw ABORT; };
  const progress = (i, frac, text) => {
    document.getElementById('bulkConvertProgress').style.display = 'block';
    document.getElementById('bulkConvertProgressBar').style.width = `${Math.round((i + frac) / files.length * 100)}%`;
    document.getElementById('bulkConvertProgressText').textContent = `(${i + 1}/${files.length}) ${text}`;
  };

  setBulkConvertBusy(true);
  const outputs = [];          // ダウンロード用
  const failed  = [];
  const undeleted = [];        // 変換はできたが元を削除できなかったもの
  let done = 0, saved = 0, aborted = false;

  // 直列処理（メモリ消費とAPI保護のため並列にしない）
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      checkAbort();
      progress(i, 0, `「${f.file_name}」を取得中…`);
      const buf = await wnFetchFileBuffer(f.id);
      if (!buf) throw new Error('ファイルを取得できませんでした');
      const outs = await wnConvertFile(f.file_name, buf, target, {
        quality,
        onPage: (n, total) => {
          checkAbort();
          if (n === 1 && save && total > WN_CONVERT_MANY_PAGES && !['tif', 'pdf'].includes(target)
              && !confirm(`「${f.file_name}」は${total}ページあり、${total}個のファイルとして保存されます。よろしいですか？`)) throw SKIP;
          progress(i, 0.2 + 0.5 * n / total, `「${f.file_name}」を変換中…${total > 1 ? ` ${n}/${total}ページ` : ''}`);
        },
      });
      if (save) {
        for (let k = 0; k < outs.length; k++) {
          checkAbort();
          progress(i, 0.7 + 0.3 * k / outs.length, `「${outs[k].name}」を保存中…`);
          const name = await wnFreeFileName(outs[k].name, f.folder_id);
          const up = await wnUploadFile(new File([outs[k].blob], name, { type: outs[k].blob.type }), {
            folderId: f.folder_id || null,
            // 個人保管モードでも、社内共有のファイルから作ったものは同じ公開範囲にする
            shareToCompany: wnIsPersonalMode() && f.visibility === 'company',
          });
          // 保存できた証拠（新しいファイルのID）がなければ失敗扱いにし、元を消さない
          if (!up?.data?.id) throw new Error('保存を確認できませんでした');
          saved++;
        }
        if (canDelete(f)) {
          const ok = await wnDeleteFile(f.id).catch(() => false);
          if (!ok) undeleted.push(f.file_name);
        }
      } else {
        outputs.push(...outs);
      }
      done++;
    } catch (e) {
      if (e === ABORT) { aborted = true; break; }
      console.error('[executeBulkConvert]', f.file_name, e);
      failed.push(`${f.file_name}: ${e.message}`);
    }
  }

  try {
    if (!save && !aborted && outputs.length === 1) {
      wnSaveBlob(outputs[0].blob, outputs[0].name);
    } else if (!save && !aborted && outputs.length) {
      const zip = new JSZip();
      const used = new Set();
      outputs.forEach(o => zip.file(wnUniqueZipEntry(o.name, used), o.blob));
      wnSaveBlob(await zip.generateAsync({ type: 'blob', compression: 'STORE' }),
        wnZipName().replace(/_\d+件\.zip$/, `_${target}_${outputs.length}件.zip`));
    }
  } catch (e) {
    console.error('[executeBulkConvert] zip', e);
    failed.push('ZIPを作成できませんでした');
    done = 0;
  }

  setBulkConvertBusy(false);
  document.getElementById('bulkConvertProgress').style.display = 'none';
  const label = WN_CONVERT_TARGETS.find(t => t.value === target).label;
  if (aborted) {
    wnShowToast(saved ? `中止しました（${saved}個は保存済みです）` : '中止しました', 'info');
  } else if (failed.length) {
    wnShowToast(`${done ? `${done}件を${label}に変換、` : ''}${failed.length}件は失敗しました（${failed.slice(0, 2).join('／')}${failed.length > 2 ? ' ほか' : ''}）`, done ? 'warning' : 'danger');
  } else if (!undeleted.length) {
    wnShowToast(`${done}件を${label}に変換${save ? 'して保存' : ''}しました`
      + (nDelete ? `（元の図面${nDelete}件は削除しました）` : ''), 'success');
  }
  if (undeleted.length) {
    wnShowToast(`変換後のファイルは保存しましたが、元の図面${undeleted.length}件を削除できず残っています（${undeleted.slice(0, 3).join('、')}）`, 'warning');
  }
  if (done && !aborted) {
    closeBulkConvertModal();
    if (selectMode) toggleSelectMode();
  }
  if (saved) await loadFiles();
}

function toggleSelectMode() {
  selectMode = !selectMode;
  document.body.classList.toggle('select-mode', selectMode);
  const label = document.getElementById('selectModeBtnLabel');
  if (label) label.textContent = selectMode ? '選択解除' : '選択';
  document.getElementById('mergeActionBar')?.classList.toggle('hidden', !selectMode);
  // 選択モード中はmergeActionBarと位置が被るのでスクロールトップボタンを退避
  updateScrollTopButtonVisibility();
  if (!selectMode) {
    selectedIds.forEach(id => applySelectedVisual(id, false));
    selectedIds = [];
    lastSelectedIndex = null;
  }
  updateMergeActionBar();
}

function toggleMergeSelect(fileId) {
  // 「選択」はスキル対象・結合の共通選択。種別を問わず選べる（結合はPDFのみ有効化）。
  const id = String(fileId);
  const f  = allFiles.find(x => String(x.id) === id);
  if (!f) return;
  const idx = selectedIds.indexOf(id);
  if (idx >= 0) selectedIds.splice(idx, 1);
  else selectedIds.push(id);
  applySelectedVisual(id, idx < 0);
  lastSelectedIndex = allFiles.findIndex(x => String(x.id) === id);
  updateMergeActionBar();
}

// Shift+クリック用の範囲選択。lastSelectedIndex（起点）から今クリックした行までを一括で選択状態にする
function rangeSelect(fileId) {
  const id = String(fileId);
  const toIdx = allFiles.findIndex(x => String(x.id) === id);
  if (toIdx < 0) return;
  const [start, end] = lastSelectedIndex <= toIdx ? [lastSelectedIndex, toIdx] : [toIdx, lastSelectedIndex];
  for (let i = start; i <= end; i++) {
    const fid = String(allFiles[i].id);
    if (!selectedIds.includes(fid)) {
      selectedIds.push(fid);
      applySelectedVisual(fid, true);
    }
  }
  lastSelectedIndex = toIdx;
  updateMergeActionBar();
}

function applySelectedVisual(fileId, on) {
  // グリッドとリストの両方が同時にDOMに存在するため全要素に適用
  document.querySelectorAll(`[data-file-id="${fileId}"]`).forEach(el => {
    el.classList.toggle('wn-selected', on);
    const icon = el.querySelector('.wn-select-check i');
    if (icon) icon.className = on ? 'fa-solid fa-circle-check' : 'fa-regular fa-circle';
  });
}

function updateMergeActionBar() {
  const count    = document.getElementById('mergeSelCount');
  const btn      = document.getElementById('mergeOpenBtn');
  const lbl      = document.getElementById('mergeOpenLabel');
  const emailBtn = document.getElementById('emailSelBtn');
  // 結合は PDF・画像が2件以上あるときに有効（それ以外の種別は外して結合する）
  const sel    = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  const nMerge = sel.filter(f => wnPrintKind(f)).length;
  const canMerge = nMerge >= 2;
  if (count) count.textContent = `${selectedIds.length}件選択中`;
  if (btn) {
    btn.disabled = !canMerge;
    btn.title    = canMerge ? 'PDF・画像を1つのPDFにまとめます' : 'PDF・画像を2つ以上選択すると結合できます';
  }
  if (lbl)      lbl.textContent = canMerge ? `${nMerge}件を結合` : '結合';
  const dlBtn = document.getElementById('downloadSelBtn');
  if (dlBtn && !downloadBusy) dlBtn.disabled = sel.length === 0;
  const saveDirBtn = document.getElementById('saveDirSelBtn');
  if (saveDirBtn && !downloadBusy) saveDirBtn.disabled = sel.length === 0;
  if (emailBtn) emailBtn.disabled = selectedIds.length === 0;
  const lineBtn = document.getElementById('lineSelBtn');
  if (lineBtn) lineBtn.disabled = selectedIds.length === 0;
  const bulkTagBtn = document.getElementById('bulkTagBtn');
  if (bulkTagBtn) bulkTagBtn.disabled = selectedIds.length === 0;
  const aaBtn = document.getElementById('aaPostSelBtn');
  if (aaBtn) aaBtn.disabled = selectedIds.length === 0;
  // 比較は「ちょうど2件 かつ 比較可能な組み合わせ」のときだけ有効
  const cmpBtn = document.getElementById('compareSelBtn');
  if (cmpBtn) {
    const comparable = sel.length === 2 && selectedIds.length === 2 && wnIsComparable(sel[0], sel[1]);
    cmpBtn.disabled = !comparable;
    cmpBtn.title    = comparable ? '' : 'PDF/画像同士、またはDXF同士を2つ選択すると比較できます';
  }
  // 並べるは種別を問わず2件以上あれば有効
  const alignBtn = document.getElementById('alignSelBtn');
  if (alignBtn) alignBtn.disabled = selectedIds.length < 2;
  // 形式の変換はPDF・画像が1件でも含まれていれば有効（それ以外は飛ばす）
  const cvBtn = document.getElementById('convertSelBtn');
  if (cvBtn) {
    const n = sel.filter(f => wnConvertState(f.file_name, '') === 'ok').length;
    cvBtn.disabled = n === 0;
    cvBtn.title = n === 0 ? 'PDF・画像を選択すると変換できます' : `PDF・画像${n}件を別の形式（JPG・PNG・TIFなど）に変換します`;
  }
  // 印刷はPDF・画像が1件でも含まれていれば有効（それ以外は飛ばして印刷する）
  const printBtn = document.getElementById('printSelBtn');
  if (printBtn && !printBusy) {
    const n = sel.filter(f => wnPrintKind(f)).length;
    printBtn.disabled = n === 0;
    printBtn.title = n === 0 ? 'PDF・画像を選択すると印刷できます' : `PDF・画像${n}件をまとめて印刷します`;
  }

  // 可視範囲の一括切替。自分が変更できるファイルだけを対象にする
  // （can_edit はサーバーが返す表示用の判定。強制は必ずサーバー側で行う）
  const editable = sel.filter(f => f.can_edit !== false);
  // 人に渡せるのは自分が変更できるファイルだけ（共有リンクの発行と同じ条件）
  const handoffBtn = document.getElementById('handoffSelBtn');
  if (handoffBtn) {
    const ok = sel.length > 0 && editable.length === sel.length;
    handoffBtn.disabled = !ok;
    handoffBtn.title = ok ? `${sel.length}件を特定の人に渡します`
      : (sel.length ? '他の人のファイルは渡せません（持ち主に頼んでください）' : '選択中のファイルを特定の人に渡します');
  }
  const shareBtn   = document.getElementById('shareSelBtn');
  const unshareBtn = document.getElementById('unshareSelBtn');
  if (shareBtn) {
    const n = editable.filter(f => (f.visibility ?? 'company') !== 'company').length;
    shareBtn.disabled = n === 0;
    shareBtn.title = n === 0 ? '社内共有にできるファイルが選択されていません' : `${n}件を社内共有にします`;
  }
  if (unshareBtn) {
    const n = editable.filter(f => (f.visibility ?? 'company') === 'company').length;
    unshareBtn.disabled = n === 0;
    unshareBtn.title = n === 0 ? '個人に戻せるファイルが選択されていません' : `${n}件を自分だけが見られる状態に戻します`;
  }

  wnUpdateFolderSelButtons();
  wnUpdateBarGroups();

  // 選んだ時点で共有リンクを用意しておく（実行時の待ちを消す）
  scheduleSharePrefetch();

  // ファイル選択中はスキル入力モードとしてプレースホルダーを切り替え
  const si = document.getElementById('searchInput');
  if (si) {
    si.placeholder = selectedIds.length > 0
      ? 'メールの内容を簡素に書いて送信（例: ヒラノ 平野さん 見積依頼メールして）…'
      : '検索、選択してメールを送信する…';
  }
}

/* ────────────────────────────────
   保存モードによるUIの出し分け

   全社共有モードでは可視範囲という概念が画面に出てこない方がよい。
   全ファイルが同じ状態なので、バッジも共有ボタンも情報量がゼロで
   操作を迷わせるだけになる。
   ──────────────────────────────── */
function applyStorageModeUi() {
  const personal = wnIsPersonalMode();

  ['shareSelBtn', 'unshareSelBtn'].forEach(id => {
    document.getElementById(id)?.style.setProperty('display', personal ? '' : 'none');
  });

  // アップロード時の「社内共有する」チェックボックス
  const uploadShare = document.getElementById('uploadShareRow');
  if (uploadShare) uploadShare.style.display = personal ? '' : 'none';
}

/* 選択中ファイルの可視範囲をまとめて切り替える */
async function bulkSetVisibility(visibility) {
  const targets = selectedIds
    .map(id => allFiles.find(f => String(f.id) === String(id)))
    .filter(Boolean)
    .filter(f => f.can_edit !== false)
    .filter(f => (f.visibility ?? 'company') !== visibility);

  if (!targets.length) return;

  const toShared = visibility === 'company';
  if (!toShared) {
    // 共有をやめると発行済みの外部共有リンクも失効する。
    // 取り消せない副作用なので、件数を見せたうえで確認する。
    const ok = confirm(
      `${targets.length}件を自分だけが見られる状態に戻します。
` +
      `これらのファイルに発行済みの外部共有リンクは無効になります。よろしいですか？`
    );
    if (!ok) return;
  }

  let done = 0, failed = 0, revoked = 0;
  for (const f of targets) {
    const res = await wnSetFileVisibility(f.id, visibility);
    if (res) {
      done++;
      revoked += res.revoked_share_links ?? 0;
      f.visibility = visibility;   // 再取得せずに手元の状態も合わせる
    } else {
      failed++;
    }
  }

  let msg = toShared ? `${done}件を社内共有にしました` : `${done}件を個人に戻しました`;
  if (revoked) msg += `（共有リンク${revoked}件を失効）`;
  if (failed)  msg += ` / ${failed}件は失敗しました`;
  wnShowToast(msg, failed ? 'warning' : 'success');

  renderFiles(true);
  updateMergeActionBar();
}

/* ── 結合モーダル ── */

function mergeDefaultName() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `結合_${ymd}.pdf`;
}

function openMergeModal() {
  // PDF・画像だけを結合対象にする（Excel・CAD・動画などはPDFにできないので外す）
  const sel = selectedIds.map(id => allFiles.find(f => String(f.id) === String(id))).filter(Boolean);
  const mergeable = sel.filter(f => wnPrintKind(f));
  if (mergeable.length < 2) {
    wnShowToast('結合できるのはPDFと画像です。2つ以上選択してください', 'warning');
    return;
  }
  mergeOrder = mergeable.map(f => String(f.id));
  const left = sel.length - mergeable.length;
  const note = document.getElementById('mergeSkipNote');
  if (note) {
    note.textContent = left ? `PDF・画像以外の${left}件は結合できないため外しています。` : '';
    note.style.display = left ? '' : 'none';
  }
  document.getElementById('mergeFileName').value = mergeDefaultName();
  const prog = document.getElementById('mergeProgress');
  prog.style.display = 'none';
  document.getElementById('mergeProgressBar').style.width = '0%';
  document.getElementById('mergeProgressText').textContent = '';
  setMergeModalBusy(false);
  renderMergeList();
  const mgEl = document.getElementById('mergeModal');
  if (mgEl.classList.contains('hidden')) wnLockBodyScroll();
  mgEl.classList.remove('hidden');
}

function closeMergeModal() {
  if (mergeBusy) return;   // 結合中は閉じない
  const mgEl = document.getElementById('mergeModal');
  if (!mgEl.classList.contains('hidden')) wnUnlockBodyScroll();
  mgEl.classList.add('hidden');
}

function renderMergeList() {
  const list = document.getElementById('mergeFileList');
  list.innerHTML = mergeOrder.map((id, i) => {
    const f = allFiles.find(x => String(x.id) === id);
    if (!f) return '';
    const cacheKey = `thumb_${f.id}_${f.updated_at ?? f.created_at ?? ''}_${THUMB_VER}`;
    const { icon, cls } = wnFileIcon(f.file_name, f.mime_type);
    const thumb = thumbMemCache[cacheKey]
      ? `<img class="merge-item-thumb" src="${thumbMemCache[cacheKey]}" alt="">`
      : `<span class="merge-item-icon"><i class="fa-solid ${icon} ${cls}"></i></span>`;
    return `
    <div class="merge-item">
      <span class="merge-item-num">${i + 1}</span>
      ${thumb}
      <span class="merge-item-name" title="${h(f.file_name)}">${h(f.file_name)}</span>
      <span class="merge-item-btns">
        <button title="上へ" onclick="mergeMoveItem(${i},-1)" ${i === 0 ? 'disabled' : ''}><i class="fa-solid fa-chevron-up"></i></button>
        <button title="下へ" onclick="mergeMoveItem(${i},1)" ${i === mergeOrder.length - 1 ? 'disabled' : ''}><i class="fa-solid fa-chevron-down"></i></button>
        <button title="リストから外す" onclick="mergeRemoveItem(${i})"><i class="fa-solid fa-xmark"></i></button>
      </span>
    </div>`;
  }).join('');
  document.getElementById('mergeExecBtn').disabled = mergeBusy || mergeOrder.length < 2;
}

function mergeMoveItem(i, dir) {
  if (mergeBusy) return;
  const j = i + dir;
  if (j < 0 || j >= mergeOrder.length) return;
  [mergeOrder[i], mergeOrder[j]] = [mergeOrder[j], mergeOrder[i]];
  renderMergeList();
}

function mergeRemoveItem(i) {
  if (mergeBusy) return;
  mergeOrder.splice(i, 1);
  renderMergeList();
}

function setMergeModalBusy(busy) {
  mergeBusy = busy;
  const exec = document.getElementById('mergeExecBtn');
  exec.disabled = busy || mergeOrder.length < 2;
  exec.innerHTML = busy
    ? '<i class="fa-solid fa-spinner fa-spin"></i> 結合中…'
    : '<i class="fa-solid fa-object-group"></i> 結合する';
  document.getElementById('mergeModalClose').disabled     = busy;
  document.getElementById('mergeModalCancelBtn').disabled = busy;
  document.getElementById('mergeFileName').disabled       = busy;
  document.querySelectorAll('input[name="mergeSaveMode"]').forEach(r => r.disabled = busy);
}

function setMergeProgress(pct, text) {
  document.getElementById('mergeProgress').style.display = 'block';
  document.getElementById('mergeProgressBar').style.width = `${Math.min(100, Math.round(pct))}%`;
  document.getElementById('mergeProgressText').textContent = text;
}

/* ── 結合実行 ──
   進捗配分: ダウンロード 0〜70% / PDF生成 70〜80% / アップロード 80〜100%
   元ファイルの削除（replaceモード）はアップロード成功後にのみ行う */
async function executeMerge() {
  if (mergeBusy || mergeOrder.length < 2) return;

  const nameInput = document.getElementById('mergeFileName');
  let finalName = nameInput.value.trim() || mergeDefaultName();
  if (!/\.pdf$/i.test(finalName)) finalName += '.pdf';
  nameInput.value = finalName;

  const saveMode = document.querySelector('input[name="mergeSaveMode"]:checked')?.value ?? 'keep';
  const order = [...mergeOrder];
  const nameOf = id => allFiles.find(x => String(x.id) === id)?.file_name ?? `ID:${id}`;

  setMergeModalBusy(true);
  try {
    const merged = await PDFLib.PDFDocument.create();

    // 直列処理（メモリ消費と単一ワーカーAPIの保護のため並列にしない）
    for (let i = 0; i < order.length; i++) {
      const id   = order[i];
      const name = nameOf(id);
      const base = (i / order.length) * 70;
      const span = 70 / order.length;
      setMergeProgress(base, `(${i + 1}/${order.length}) 「${name}」を取得中…`);

      const buf = await wnFetchFileBuffer(id, {
        onProgress: pct => setMergeProgress(base + span * pct / 100, `(${i + 1}/${order.length}) 「${name}」を取得中… ${pct}%`),
      });
      if (!buf) throw new Error(`「${name}」の取得に失敗しました。通信環境を確認して再試行してください`);

      const f = allFiles.find(x => String(x.id) === id) ?? { file_name: name, mime_type: 'application/pdf' };
      try {
        await wnAppendToPdf(merged, f, buf);
      } catch (e) {
        console.error('[executeMerge] load failed', name, e);
        throw new Error(wnPrintKind(f) === 'image'
          ? `「${name}」を読み込めませんでした（この画像形式はブラウザで開けません）`
          : `「${name}」を読み込めませんでした（破損または対応外のPDF）`);
      }
    }

    setMergeProgress(72, '結合PDFを生成中…');
    const bytes = await merged.save();
    if (bytes.length > 100 * 1024 * 1024) {
      throw new Error('結合後のサイズが100MBを超えるため保存できません');
    }

    setMergeProgress(80, 'アップロード中…');
    const outFile = new File([bytes], finalName, { type: 'application/pdf' });
    const result  = await wnUploadFile(outFile, {
      onProgress: pct => setMergeProgress(80 + pct * 0.2, `アップロード中… ${pct}%`),
    });

    // ここまで来たら結合ファイルは保存済み。replaceモードのみ元ファイルを削除
    if (saveMode === 'replace') {
      setMergeProgress(100, '元ファイルを削除中…');
      const failNames = [];
      for (const id of order) {
        const ok = await wnDeleteFile(id);
        if (!ok) failNames.push(nameOf(id));
      }
      if (failNames.length) {
        wnShowToast(`結合は成功しましたが、${failNames.length}件の元ファイルを削除できませんでした`, 'warning');
      }
    }

    setMergeProgress(100, '完了');
    mergeBusy = false;
    closeMergeModal();
    if (selectMode) toggleSelectMode();
    wnShowToast(`${order.length}件を1つのPDFに結合しました`, 'success');

    await loadFiles();
  } catch (err) {
    console.error('[executeMerge]', err);
    wnShowToast(err.message || '結合に失敗しました', 'danger');
    setMergeModalBusy(false);   // モーダルは開いたまま＝設定を保持してリトライ可能
    document.getElementById('mergeProgressText').textContent = '';
  }
}

/* ────────────────────────────────
   a.aへ投稿（選択ファイルを1件=1投稿でa.aへ公開）
   ──────────────────────────────── */
let aaPostBusy = false;
let aaPostTargets = [];   // [{id, name}]

async function openAaPostModal(files) {
  if (!files || files.length === 0) return;

  // 事前会員チェック（フロント側のUX目的。バックエンドfromWnも同様のチェックで二重防御）
  const t = await wnGetAaTicket();
  if (!t || !t.is_member) {
    wnShowToast('この会社はまだa.aに参加していません', 'warning');
    return;
  }

  aaPostTargets = files;
  aaPostBusy = false;
  document.getElementById('aaPostFileList').innerHTML =
    files.map(f => `<div><i class="fa-solid fa-file"></i> ${h(f.name)}</div>`).join('')
    + (files.length > 1
      ? `<div style="margin-top:6px;color:var(--accent);"><i class="fa-solid fa-images"></i> この${files.length}件は1つの投稿にまとまり、スワイプで見られます</div>`
      : '');
  document.getElementById('aaPostCategory').value = '';
  document.getElementById('aaPostBody').value = '';
  document.getElementById('aaPostProgress').style.display = 'none';
  document.getElementById('aaPostProgressBar').style.width = '0%';
  document.getElementById('aaPostProgressText').textContent = '';
  document.getElementById('aaPostErrorList').style.display = 'none';
  document.getElementById('aaPostErrorList').innerHTML = '';
  document.getElementById('aaPostResultActions').style.display = 'none';
  document.getElementById('aaPostExecBtn').dataset.mode = 'post';
  setAaPostModalBusy(false);
  const aaEl = document.getElementById('aaPostModal');
  if (aaEl.classList.contains('hidden')) wnLockBodyScroll();
  aaEl.classList.remove('hidden');
}

function closeAaPostModal() {
  if (aaPostBusy) return;   // 投稿中は閉じない
  const aaEl = document.getElementById('aaPostModal');
  if (!aaEl.classList.contains('hidden')) wnUnlockBodyScroll();
  aaEl.classList.add('hidden');
}

function setAaPostModalBusy(busy) {
  aaPostBusy = busy;
  const exec = document.getElementById('aaPostExecBtn');
  exec.disabled = busy;
  exec.textContent = busy ? '投稿中…' : '投稿する';
  document.getElementById('aaPostModalClose').disabled = busy;
  document.getElementById('aaPostModalCancelBtn').disabled = busy;
  document.getElementById('aaPostCategory').disabled = busy;
  document.getElementById('aaPostBody').disabled = busy;
}

async function executeAaPost() {
  if (aaPostBusy) return;
  const category = document.getElementById('aaPostCategory').value;
  if (!category) {
    wnShowToast('カテゴリを選択してください', 'warning');
    return;
  }
  const body = document.getElementById('aaPostBody').value.trim();

  setAaPostModalBusy(true);
  const progress = document.getElementById('aaPostProgress');
  progress.style.display = 'block';
  const errList = document.getElementById('aaPostErrorList');
  errList.style.display = 'none';
  errList.innerHTML = '';

  // 選択した全ファイルを1リクエストで送り、a.a側では**1投稿**にまとまる
  // （複数枚はスワイプできるスライドとして表示される。以前は1ファイル=1投稿だった）
  const total = aaPostTargets.length;
  let okCount = 0;

  document.getElementById('aaPostProgressBar').style.width = '40%';
  document.getElementById('aaPostProgressText').textContent =
    total > 1 ? `${total}件を1つの投稿にまとめています…` : '投稿中…';

  try {
    await wnPostToAa(aaPostTargets.map(f => f.id), { category, body });
    okCount = total;
  } catch (e) {
    errList.style.display = 'block';
    errList.innerHTML = `<div>${h(e.message || '投稿に失敗しました')}</div>`;
  }

  document.getElementById('aaPostProgressBar').style.width = '100%';
  document.getElementById('aaPostProgressText').textContent = okCount
    ? (total > 1 ? `${total}件を1つの投稿にまとめました` : '投稿完了')
    : '投稿できませんでした';

  if (!okCount) {
    wnShowToast('a.aへの投稿に失敗しました', 'danger');
  } else {
    wnShowToast('a.aへの投稿が完了しました', 'success');
  }

  if (okCount > 0) {
    document.getElementById('aaPostResultActions').style.display = 'block';
  }

  setAaPostModalBusy(false);
  const exec = document.getElementById('aaPostExecBtn');
  exec.textContent = '閉じる';
  exec.dataset.mode = 'done';
}

/* ────────────────────────────────
   デスクトップ連携 トークン自動同期
   ダッシュボード読み込み時に whatsno:// プロトコル経由で
   config.json を最新トークンで更新する（アカウント切り替え対応）
   ──────────────────────────────── */
const WN_DESKTOP_SYNC_KEY = 'wn_desktop_synced_fp';

/* 同期済みかどうかの目印。トークン本体は localStorage に置かない
   （認証はタブ独立の sessionStorage という方針を崩さないため）。 */
async function wnTokenFingerprint(token) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function syncDesktopToken() {
  // デスクトップ連携はPC専用。モバイルでは whatsno:// プロトコルが未登録のため
  // 「ページを開けません。アドレスが無効です」警告が毎回出てしまう → 何もしない
  // （iPadOSはMacを名乗るため maxTouchPoints でも判定）
  const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isMobile) return;

  const token = sessionStorage.getItem('space_token');
  if (!token) return;

  // 同期が要るのはトークンが変わったときだけ。毎回走らせると、後段の
  // whatsno:// フォールバックが PowerShell を起動するため、ダッシュボードを
  // 開くたびにコンソールウィンドウが立ち上がってしまう。
  let fp = null;
  try {
    fp = await wnTokenFingerprint(token);
    if (localStorage.getItem(WN_DESKTOP_SYNC_KEY) === fp) return;
  } catch {}
  const rememberSynced = () => {
    try { if (fp) localStorage.setItem(WN_DESKTOP_SYNC_KEY, fp); } catch {}
  };

  // 主: ローカル同期サーバー経由（ログイン時に自動起動 / ユーザー操作不要）
  try {
    const res = await fetch('http://localhost:39876/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) { rememberSynced(); return; }
  } catch {}

  // 副: whatsno:// プロトコル（サーバー未起動時のフォールバック）
  // 成否は取れないので、起動を試みた時点で同期済みとして記録する。
  // ハンドラ未登録の環境でも繰り返し起動しないことを優先する。
  try {
    const a = document.createElement('a');
    a.href = `whatsno://sync?token=${encodeURIComponent(token)}`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    rememberSynced();
    setTimeout(() => { if (a.parentNode) a.parentNode.removeChild(a); }, 500);
  } catch {}
}

/* ────────────────────────────────
   デスクトップ連携モーダル
   ──────────────────────────────── */
function initDesktopIntegrationModal() {
  const modal        = document.getElementById('desktopModal');
  const navBtn       = document.getElementById('navDesktop');
  const closeX       = document.getElementById('desktopModalClose');
  const closeBtn     = document.getElementById('desktopCloseBtn');
  const cmdPreview   = document.getElementById('desktopCmdPreview');
  const copyBtn      = document.getElementById('desktopTokenCopy');
  const saveAllBtn   = document.getElementById('desktopSaveAllBtn');
  const saveAllStatus = document.getElementById('desktopSaveAllStatus');
  const DESKTOP_SCRIPT_FILES = ['wn-install.ps1', 'wn-upload.ps1', 'wn-token-handler.ps1', 'wn-sync-server.ps1', 'wn-fix-desktop-icons.ps1'];

  async function fetchScriptBlob(name) {
    const res = await fetch(`../tools/${name}`);
    if (!res.ok) throw new Error(`${name} の取得に失敗しました`);
    return res.blob();
  }

  /* Chrome/Edge: フォルダ選択→その場に4ファイルを自動保存 */
  async function saveAllViaFileSystemAccess() {
    const dirHandle = await window.showDirectoryPicker({ id: 'whatsno-desktop-setup', startIn: 'desktop' });
    const subHandle = await dirHandle.getDirectoryHandle('WhatsNo連携', { create: true });
    for (const name of DESKTOP_SCRIPT_FILES) {
      saveAllStatus.textContent = `${name} を保存中…`;
      const blob = await fetchScriptBlob(name);
      const fileHandle = await subHandle.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
    }
    saveAllStatus.textContent = '選んだフォルダ内の「WhatsNo連携」フォルダに保存しました。';
  }

  /* Firefox/Safariなど非対応ブラウザ: ZIPをまとめてダウンロード */
  async function saveAllViaZip() {
    if (typeof JSZip === 'undefined') throw new Error('ZIP機能の読み込みに失敗しました');
    const zip = new JSZip();
    for (const name of DESKTOP_SCRIPT_FILES) {
      saveAllStatus.textContent = `${name} を取得中…`;
      zip.file(name, await fetchScriptBlob(name));
    }
    saveAllStatus.textContent = 'ZIPを作成中…';
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(zipBlob);
    a.download = 'whatsno-desktop-setup.zip';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    saveAllStatus.textContent = 'ZIPをダウンロードしました。展開してデスクトップなどに置いてください。';
  }

  saveAllBtn?.addEventListener('click', async () => {
    saveAllBtn.disabled = true;
    saveAllStatus.style.color = 'var(--muted)';
    try {
      if (typeof window.showDirectoryPicker === 'function') {
        await saveAllViaFileSystemAccess();
      } else {
        await saveAllViaZip();
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        saveAllStatus.style.color = 'var(--muted)';
        saveAllStatus.textContent = 'キャンセルされました。「デスクトップ」フォルダ自体は選べないため、その中に新しいフォルダーを作成してから選んでください。';
      } else {
        saveAllStatus.style.color = '#E17055';
        saveAllStatus.textContent = `保存に失敗しました: ${err?.message || err}`;
      }
    } finally {
      saveAllBtn.disabled = false;
    }
  });

  function buildCommand() {
    const token = sessionStorage.getItem('space_token') || '';
    return `powershell -ExecutionPolicy Bypass -File ".\\wn-install.ps1" -Token "${token}"`;
  }

  function openModal() {
    cmdPreview.textContent = buildCommand();
    if (modal.classList.contains('hidden')) wnLockBodyScroll();
    modal.classList.remove('hidden');
  }
  function closeModal() {
    if (!modal.classList.contains('hidden')) wnUnlockBodyScroll();
    modal.classList.add('hidden');
  }

  navBtn?.addEventListener('click', openModal);
  closeX?.addEventListener('click', closeModal);
  closeBtn?.addEventListener('click', closeModal);
  modal?.addEventListener('click', e => { if (e.target === modal) closeModal(); });

  // かんたん手順（Win+R に貼るだけ）。wn-setup.ps1 がスクリプト一式を取ってきて
  // 推奨の答えで wn-install.ps1 を実行する。Win+R は 259 文字までなので短く保つこと。
  // 配布元はこのページと同じ場所（preview 環境なら preview のスクリプト）。
  function buildQuickCommand() {
    const token = (sessionStorage.getItem('space_token') || '').replace(/'/g, "''");
    const base  = new URL('../tools/', location.href).href;
    return `powershell -nop -ep bypass -c "$t='${token}';$u='${base}';irm($u+'wn-setup.ps1')|iex"`;
  }

  async function copyWithFeedback(btn, text, label) {
    try {
      await navigator.clipboard.writeText(text);
      btn.innerHTML = '<i class="fa-solid fa-check"></i> コピーしました';
    } catch {
      btn.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> コピーできませんでした';
    }
    setTimeout(() => { btn.innerHTML = label; }, 2500);
  }

  const manualCopyBtn = document.getElementById('desktopManualCopy');
  copyBtn?.addEventListener('click', () =>
    copyWithFeedback(copyBtn, buildQuickCommand(), '<i class="fa-solid fa-copy"></i> セットアップ用の文字をコピー'));
  manualCopyBtn?.addEventListener('click', () =>
    copyWithFeedback(manualCopyBtn, buildCommand(), '<i class="fa-solid fa-copy"></i> コピー'));
}
