'use strict';
/* チャットの返信・リアクションまわりで chat.html と project-detail.html が共用する小さなヘルパー。
   LINE と同じ操作感を狙っている:
     - スマホ: メッセージを右へスワイプすると返信、長押しで操作ボタンを出す
     - PC   : ホバーで出る操作ボタン（各ページのCSS側）
     - 引用ブロックをタップすると元のメッセージまでスクロールして光らせる
     - リアクションボタン(😊)で絵文字ピッカーを開閉、ピッカーの絵文字タップで自分の反応を
       追加・差し替え・解除する。チップ（絵文字＋人数）のタップは自分の反応の切り替えではなく、
       誰が反応したかの名前ポップオーバーを開閉する（各ページ側でAPIを叩くのはピッカー選択時のみ） */

/** リアクションで選べる絵文字。バックエンド（CommentController/SolidChatController の
 *  ALLOWED_REACTIONS）と同じ6種で揃えておくこと */
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/** 入力欄の keydown が「送信」にあたるか。Enter は PC・スマホとも改行で、送信は送信ボタン
 *  （Enter 送信だと書きかけで投稿されてしまうため）。PC だけ Ctrl/⌘+Enter でも送れる。
 *  IME の変換確定の Enter は送信しない */
function isChatSendKey(e) {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return false;
  return e.ctrlKey || e.metaKey;
}

/* chat.html は esc()、project-detail.html は escapeHtml() と名前が異なるため、
   このファイル単体で完結する専用のエスケープを持つ */
const escChatText = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 絵文字ごとに集計済みのリアクション一覧（{emoji,count,mine,users}[]）をチップ行のHTMLにする。
 *  チップをタップすると users（反応した人の名前）を吹き出しで表示する。自分の反応（mine）には
 *  その吹き出しの中に削除ボタンも出す。0件なら何も出さない */
function reactionsHtml(reactions) {
  if (!reactions || !reactions.length) return '';
  return `<div class="msg-reactions">${reactions.map(r => `
    <span class="msg-reaction-wrap">
      <button type="button" class="msg-reaction${r.mine ? ' mine' : ''}" data-react-emoji="${r.emoji}">${r.emoji}<span>${r.count}</span></button>
      <div class="msg-react-names hidden">
        <span class="names-text">${escChatText((r.users || []).join('、'))}</span>
        ${r.mine ? `<button type="button" class="msg-react-remove" data-remove-emoji="${r.emoji}">自分の反応を削除</button>` : ''}
      </div>
    </span>`
  ).join('')}</div>`;
}

/** 絵文字選択ポップオーバー（既定では非表示）。react ボタンの隣に置く想定 */
function reactionPickerHtml() {
  return `<div class="msg-react-picker hidden">${REACTION_EMOJIS.map(e =>
    `<button type="button" data-pick-emoji="${e}">${e}</button>`).join('')}</div>`;
}

/**
 * リアクションのクリックをコンテナに仕込む（イベント委譲。メッセージは再描画されるため1回だけ呼べばよい）。
 * @param {HTMLElement} container メッセージ一覧
 * @param {(id:string, emoji:string)=>void} onPick ピッカーで絵文字を選んだときの処理
 *   （id は closest('[data-id]') から拾う。呼び出し側でAPIを叩いてから再描画する）
 */
function initChatReactions(container, onPick) {
  container.addEventListener('click', e => {
    const pick = e.target.closest('[data-pick-emoji]');
    if (pick) {
      const id = pick.closest('[data-id]')?.dataset.id;
      pick.closest('.msg-react-picker')?.classList.add('hidden');
      if (id) onPick(id, pick.dataset.pickEmoji);
      return;
    }
    const remove = e.target.closest('[data-remove-emoji]');
    if (remove) {
      const id = remove.closest('[data-id]')?.dataset.id;
      remove.closest('.msg-react-names')?.classList.add('hidden');
      /* 既に自分が選んでいる絵文字を再送信すると解除になる（toggleReactionの仕様） */
      if (id) onPick(id, remove.dataset.removeEmoji);
      return;
    }
    const chip = e.target.closest('[data-react-emoji]');
    if (chip) {
      const names = chip.parentElement.querySelector('.msg-react-names');
      const wasHidden = names?.classList.contains('hidden');
      container.querySelectorAll('.msg-react-names').forEach(n => n.classList.add('hidden'));
      if (names && wasHidden) names.classList.remove('hidden');
      return;
    }
    const opener = e.target.closest('[data-react-open]');
    if (opener) {
      const picker = opener.closest('[data-id]')?.querySelector('.msg-react-picker');
      const wasHidden = picker?.classList.contains('hidden');
      container.querySelectorAll('.msg-react-picker').forEach(p => p.classList.add('hidden'));
      if (picker && wasHidden) picker.classList.remove('hidden');
      return;
    }
    /* ピッカー・名前ポップオーバーの外をクリックしたら閉じる */
    if (!e.target.closest('.msg-react-picker') && !e.target.closest('.msg-react-names')) {
      container.querySelectorAll('.msg-react-picker, .msg-react-names').forEach(p => p.classList.add('hidden'));
    }
  });
}

/**
 * スワイプ返信と長押しメニューをコンテナに仕込む（メッセージは再描画されるのでイベント委譲）。
 * @param {HTMLElement} container スクロールするメッセージ一覧
 * @param {{item:string, onReply:(el:HTMLElement)=>void, onLongPress?:(el:HTMLElement)=>void}} opts
 *   item は1メッセージのセレクタ。要素には data-id を付けておくこと
 */
function initChatGestures(container, opts) {
  const { item, onReply, onLongPress } = opts;
  const THRESHOLD = 56;   // ここまで引いたら返信確定
  const MAX = 80;         // これ以上は動かさない
  const LONG_PRESS = 500;

  let el = null, x0 = 0, y0 = 0, dx = 0;
  let horizontal = null;  // null=未判定 / true=横スワイプ / false=縦スクロール
  let timer = null;
  let readyVibrated = false;

  const reset = () => {
    clearTimeout(timer);
    if (el) {
      const t = el;
      t.style.transition = 'transform .18s ease';
      t.style.transform = '';
      t.classList.remove('swiping', 'swipe-ready');
      setTimeout(() => { t.style.transition = ''; }, 200);
    }
    el = null; horizontal = null; dx = 0; readyVibrated = false;
  };

  container.addEventListener('touchstart', e => {
    /* 長押しで開いた操作ボタンは、他の場所を触ったら閉じる */
    const open = container.querySelector('.acts-open');
    if (open && !open.contains(e.target)) open.classList.remove('acts-open');

    if (e.touches.length !== 1) return;
    const target = e.target.closest(item);
    if (!target || !container.contains(target)) return;
    /* ボタン・入力欄の上から始まった操作はそちらに任せる */
    if (e.target.closest('button, a, textarea, input, select')) return;

    el = target;
    x0 = e.touches[0].clientX;
    y0 = e.touches[0].clientY;
    dx = 0; horizontal = null; readyVibrated = false;

    if (onLongPress) {
      timer = setTimeout(() => {
        if (el && horizontal === null) {
          onLongPress(el);
          if (navigator.vibrate) navigator.vibrate(10);
          el = null;   // 長押し後の指の動きはスワイプ扱いにしない
        }
      }, LONG_PRESS);
    }
  }, { passive: true });

  container.addEventListener('touchmove', e => {
    if (!el) return;
    const x = e.touches[0].clientX - x0;
    const y = e.touches[0].clientY - y0;
    if (horizontal === null) {
      if (Math.abs(x) < 8 && Math.abs(y) < 8) return;
      horizontal = Math.abs(x) > Math.abs(y);
      clearTimeout(timer);
      if (!horizontal) return;           // 縦スクロール中はブラウザに任せる
      el.classList.add('swiping');
    }
    if (!horizontal) return;
    dx = Math.max(0, Math.min(MAX, x));
    el.style.transform = `translateX(${dx}px)`;
    const ready = dx >= THRESHOLD;
    el.classList.toggle('swipe-ready', ready);
    if (ready && !readyVibrated && navigator.vibrate) {
      navigator.vibrate(8);
      readyVibrated = true;
    }
  }, { passive: true });

  container.addEventListener('touchend', () => {
    if (!el) { clearTimeout(timer); return; }
    const target = el;
    const ok = horizontal === true && dx >= THRESHOLD;
    reset();
    if (ok) onReply(target);
  });
  container.addEventListener('touchcancel', reset);
}

/**
 * 引用元のメッセージまでスクロールして一瞬光らせる。
 * 見つからなければ false（削除済み・まだ読み込んでいない等）。
 */
function jumpToChatMessage(container, id) {
  const el = container.querySelector(`[data-id="${CSS.escape(String(id))}"]`);
  if (!el) return false;

  /* scrollIntoView だとページ全体まで動いてしまうので、一覧の中だけをスクロールする */
  const cRect = container.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  const top = container.scrollTop + (eRect.top - cRect.top) - (container.clientHeight - eRect.height) / 2;
  container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });

  el.classList.remove('flash');
  void el.offsetWidth;   // アニメーションを取り直す
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
  return true;
}

/* ===== 画像以外の添付（PDF・TIF・Excel など） =====
   API は画像を images[]（URL）、それ以外を files[]（{url,name,size,ext}）で返す。
   ファイルは Bearer 付きで取ってから、PDF は新しいタブで開き、それ以外は元の名前で保存する。
   PDF 以外をブラウザで開かないのは、HTML/SVG を同じオリジンの blob で開くとスクリプトが動くため */

/** 1ファイル・1通あたりの上限。バックエンド（ChatAttachmentStore::MAX_KB / post_max_size 100M）に合わせる */
const CHAT_FILE_MAX = 50 * 1024 * 1024;
const CHAT_TOTAL_MAX = 90 * 1024 * 1024;
const CHAT_BLOCKED_EXT = ['exe', 'com', 'bat', 'cmd', 'msi', 'msp', 'scr', 'pif', 'cpl', 'vbs', 'vbe', 'js', 'jse',
  'ws', 'wsf', 'wsh', 'ps1', 'psm1', 'hta', 'jar', 'lnk', 'reg', 'dll', 'sh', 'app', 'apk'];

/** 吹き出しに画像として出す形式（ChatAttachmentStore::INLINE_IMAGE_MIMES と同じ）。TIFF はファイル扱い */
function isChatInlineImage(file) {
  return ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'].includes(file.type);
}

/** 添付に足してよいかを確かめる。だめなら理由の文を返す（current は添付予定の File[]） */
function chatAttachError(file, current) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (CHAT_BLOCKED_EXT.includes(ext)) return `${file.name} は添付できない種類のファイルです`;
  if (file.size > CHAT_FILE_MAX) return `${file.name} は50MBを超えているため添付できません`;
  if (current.length >= 10) return '1回に添付できるのは10個までです';
  const total = current.reduce((s, f) => s + f.size, 0) + file.size;
  if (total > CHAT_TOTAL_MAX) return '1回に送れるのは合計90MBまでです。分けて送ってください';
  return null;
}

function chatFileSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function chatFileIcon(ext) {
  if (ext === 'pdf') return 'fa-file-pdf';
  if (['tif', 'tiff', 'heic', 'svg', 'psd', 'ai'].includes(ext)) return 'fa-file-image';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'fa-file-excel';
  if (['doc', 'docx'].includes(ext)) return 'fa-file-word';
  if (['ppt', 'pptx'].includes(ext)) return 'fa-file-powerpoint';
  if (['zip', '7z', 'rar', 'lzh'].includes(ext)) return 'fa-file-zipper';
  if (['mp4', 'mov', 'avi', 'webm'].includes(ext)) return 'fa-file-video';
  if (['txt', 'log'].includes(ext)) return 'fa-file-lines';
  return 'fa-file';
}

function chatEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 吹き出しの中に出すファイルの一覧。0件なら何も出さない */
function chatFilesHtml(files) {
  if (!files || !files.length) return '';
  return `<div class="msg-files">${files.map(f => `
    <button type="button" class="msg-file" data-file-url="${chatEsc(f.url)}" data-file-name="${chatEsc(f.name)}" data-file-ext="${chatEsc(f.ext)}"
            title="${f.ext === 'pdf' ? '開く' : '保存'}: ${chatEsc(f.name)}">
      <i class="fa-solid ${chatFileIcon(f.ext)}"></i>
      <span class="msg-file-t"><b>${chatEsc(f.name)}</b><small>${chatFileSize(f.size)}</small></span>
      <i class="fa-solid ${f.ext === 'pdf' ? 'fa-arrow-up-right-from-square' : 'fa-download'} msg-file-go"></i>
    </button>`).join('')}</div>`;
}

/** 添付予定の一覧に出すファイルのチップ（画像以外用） */
function chatPendingFileHtml(file, i) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return `<span class="msg-file pending">
    <i class="fa-solid ${chatFileIcon(ext)}"></i>
    <span class="msg-file-t"><b>${chatEsc(file.name)}</b><small>${chatFileSize(file.size)}</small></span>
    <button type="button" data-rm="${i}" title="添付をやめる"><i class="fa-solid fa-xmark"></i></button>
  </span>`;
}

/** ファイルのタップを受ける（再描画しても効くよう親に1回だけ付ける） */
function initChatFiles(container, onError) {
  container.addEventListener('click', async e => {
    const btn = e.target.closest('[data-file-url]');
    if (!btn || !container.contains(btn)) return;
    e.preventDefault();
    if (btn.classList.contains('loading')) return;

    let url = btn.dataset.fileUrl;
    // API が http:// の URL を返しても Mixed Content で止まらないよう https に上げる
    if (location.protocol === 'https:' && url.startsWith('http://')) url = 'https://' + url.slice(7);
    const isPdf = btn.dataset.fileExt === 'pdf';
    // ポップアップ扱いにならないよう、タブはタップの直後（await の前）に開いておく
    const win = isPdf ? window.open('', '_blank') : null;

    btn.classList.add('loading');
    try {
      const token = sessionStorage.getItem('space_token');
      const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(res.status === 403 ? '閲覧の権限がありません' : 'ファイルを取得できませんでした');
      const raw = await res.blob();
      const blob = isPdf ? new Blob([raw], { type: 'application/pdf' }) : raw;
      const blobUrl = URL.createObjectURL(blob);
      if (win) {
        win.location.href = blobUrl;
      } else {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = btn.dataset.fileName || 'file';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err) {
      if (win) win.close();
      onError?.(err.message || 'ファイルを開けませんでした');
    } finally {
      btn.classList.remove('loading');
    }
  });
}
