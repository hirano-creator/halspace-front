'use strict';
/* チャット画面
   物件チャット（既存コメント）／会社スペース／グループ／ダイレクトメッセージを1画面に並べる。
   発注者には出さない画面。ナビの出し分けは auth.js の applyChatNav() と
   バックエンドの SolidChatController::canUseChat() の両方で担保している。 */

const user = requireSpaceAuth();
renderSidebarUser(user);
initMobileMenu();

/* 発注者がURL直打ちで来た場合はダッシュボードへ戻す */
if (!canUseChat(user)) {
  location.replace('dashboard.html');
}

document.getElementById('companyLabel').textContent = user.company_name ?? user.company ?? '';

/* 管理リンクは管理者のみ（他ページと同じ扱い） */
if (isAdmin(user)) {
  document.getElementById('adminLink').style.display = '';
  const adminNav = document.getElementById('adminNav');
  if (adminNav) adminNav.style.display = '';
}

/* ===== 状態 ===== */
let rooms = [];             // 一覧（着信順）
let activeKey = null;       // 開いているルーム
let activeRoom = null;      // 開いているルームの詳細
let activeChannel = null;   // 物件チャットのチャンネル
let channelUnread = {};     // 物件チャットのチャンネルごとの未読数（切替タブの数字）
let messages = [];
let replyTo = null;         // 引用返信の対象
let pendingImages = [];     // 添付予定の画像・ファイル（PDF・TIF など、複数可）
let searchWord = '';
let listWidth = Number(localStorage.getItem('solid_chat_list_w')) || 388;

const LIST_MIN = 250, LIST_MAX = 660, LIST_DEFAULT = 388;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ===== 案件詳細との行き来 =====
   案件詳細へ移るときに、開いていたチャット・チャンネル・書きかけの文を控えておき、
   次にこのタブでチャット画面を開いたときに一度だけ元に戻す。 */
const RETURN_KEY = 'solid_chat_return';

function takeReturnState() {
  try {
    const s = JSON.parse(sessionStorage.getItem(RETURN_KEY) || 'null');
    /* 同じタブで別の人がログインし直した場合は使わない */
    return s && Number(s.uid) === Number(user.id) ? s : null;
  } catch { return null; }
}
function clearReturnState() {
  try { sessionStorage.removeItem(RETURN_KEY); } catch { /* 控えが残るだけ */ }
}

function openProject(key) {
  /* 添付予定のファイルは控えておけないので、消える前に確認する */
  if (pendingImages.length
      && !confirm('添付したファイルはまだ送信されていません。プロジェクトを開くと添付は外れます。よろしいですか？')) return;
  try {
    sessionStorage.setItem(RETURN_KEY, JSON.stringify({
      uid: user.id,
      key: activeKey,
      channel: activeRoom?.kind === 'project' ? activeChannel : null,
      conv: $('chatShell').classList.contains('show-conv'),
      draft: $('msgInput').value,
      reply: replyTo?.id ?? null,
    }));
  } catch { /* 控えられなくても移動はできる */ }

  const q = new URLSearchParams({ id: String(key).replace(/^p/, ''), from: 'chat' });
  if (key === activeKey && activeChannel) q.set('ch', activeChannel);
  location.href = `project-detail.html?${q}`;
}

/* ===== 表示ヘルパー ===== */

const STATUS_LABEL = {
  draft: '下書き', submitted: '提出済み', in_progress: 'モデリング中', review_pending: '検査待ち',
  revision_requested: '修正依頼中', approved: '納品待ち', delivered: '納品完了', cancelled: 'キャンセル',
  rework: '手直し中',
};
const STATUS_CLASS = {
  submitted: 'code', in_progress: 'code', review_pending: 'code', revision_requested: 'code',
  approved: 'code', rework: 'code', delivered: 'lock', cancelled: 'lock', draft: 'lock',
};

/* 名前から色を決める（同じ人はいつも同じ色になる） */
const AV_COLORS = ['#0984E3', '#00B894', '#6C5CE7', '#e17055', '#00857a', '#c0392b', '#7b8794', '#FF6B35'];
function avColor(seed) {
  const s = String(seed ?? '');
  let n = 0;
  for (let i = 0; i < s.length; i++) n = (n + s.charCodeAt(i)) % AV_COLORS.length;
  return AV_COLORS[n];
}
function initials(name) {
  const s = String(name ?? '').trim();
  if (!s) return '?';
  /* 英字名はイニシャル2文字、日本語は先頭1文字 */
  if (/^[\x20-\x7E]+$/.test(s)) {
    return s.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  }
  return s.slice(0, 1);
}
function avatar(name, cls = '') {
  return `<div class="cr-av rd ${cls}" style="background:${avColor(name)}">${esc(initials(name))}</div>`;
}
function roomAvatar(room) {
  const name = room.name ?? '';
  const round = room.kind === 'dm' ? 'rd' : '';
  return `<div class="cr-av ${round}" style="background:${avColor(room.key || name)}">${esc(initials(name))}</div>`;
}

/* 役割ラベル（コメントの吹き出しに出す） */
function roleTag(m) {
  if (m.user_solid_type === 'id_modeler') return '<span class="cr-tag mod">モデラー</span>';
  if (m.user_solid_type === 'jp_client') return '<span class="cr-tag cli">発注者</span>';
  return '<span class="cr-tag adm">HaLSpace</span>';
}

/* 「10:42」「昨日」「8/27」 */
function shortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso.replace(/-/g, '/'));
  if (isNaN(d)) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const yst = new Date(now); yst.setDate(now.getDate() - 1);
  if (d.toDateString() === yst.toDateString()) return '昨日';
  return (d.getMonth() + 1) + '/' + d.getDate();
}
function dayLabel(iso) {
  const d = new Date(String(iso).replace(/-/g, '/'));
  if (isNaN(d)) return '';
  const w = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${w}）`;
}
const timeOnly = iso => (iso ? String(iso).slice(11, 16) : '');
const dateOnly = iso => (iso ? String(iso).slice(0, 10) : '');

/* ===== ルーム一覧 ===== */

async function loadRooms(autoOpenFirst = false) {
  try {
    const data = await api.get('/chat/rooms');
    if (!data) return;
    rooms = (data.rooms ?? []).sort((a, b) => String(b.sort_at ?? '').localeCompare(String(a.sort_at ?? '')));
    renderRooms();
    updateNavBadge();
    /* 起動直後だけ、先頭のルームを開いておく（狭い画面では一覧のまま） */
    if (autoOpenFirst && !activeKey) {
      const back = takeReturnState();
      clearReturnState();
      if (back) {
        $('msgInput').value = back.draft ?? '';
        fitInput();
        /* スマホで一覧から移った場合は、会話を開かず一覧に戻す */
        if ((back.conv || window.innerWidth > 900) && rooms.some(r => r.key === back.key)) {
          await openRoom(back.key, back.channel);
          if (back.reply) startReply(Number(back.reply));
          return;
        }
      }
      const first = rooms.find(r => !r.archived);
      if (first && window.innerWidth > 900) await openRoom(first.key);
    }
  } catch (e) {
    solidToast(e.message || 'チャットの読み込みに失敗しました', false);
  }
}

function matchSearch(r) {
  if (!searchWord) return true;
  const w = searchWord.toLowerCase();
  return [r.name, r.code, r.company, r.last_body].some(v => String(v ?? '').toLowerCase().includes(w));
}

function roomRow(r) {
  const unread = r.unread > 0;
  const mini = [];
  if (r.kind === 'project' && r.status) {
    mini.push(`<span class="cr-mini ${STATUS_CLASS[r.status] ?? 'code'}">${STATUS_LABEL[r.status] ?? r.status}</span>`);
  }
  if (r.kind === 'group') mini.push('<span class="cr-mini group">グループ</span>');
  if (r.kind === 'space') mini.push('<span class="cr-mini lock">社内</span>');

  const sub = r.kind === 'project' && r.company ? `${esc(r.company)} · ` : '';

  return `<div class="cr-room ${unread ? 'unread' : ''} ${r.key === activeKey ? 'on' : ''}" data-key="${r.key}">
    ${roomAvatar(r)}
    <div class="cr-room-b">
      <div class="cr-room-t">
        <span class="cr-room-name">${esc(r.name)}</span>
        ${mini.join('')}
        <span class="cr-room-time">${shortTime(r.last_at)}</span>
      </div>
      <div class="cr-room-t">
        <span class="cr-room-last">${sub}${esc(r.last_body)}</span>
        ${unread ? `<span class="cr-badge">${r.unread}</span>` : ''}
      </div>
    </div>
    ${r.kind === 'project' ? `<button type="button" class="cr-room-open" data-open="${r.key}" title="プロジェクト詳細を開く" aria-label="プロジェクト詳細を開く"><span>プロジェクト</span><i class="fa-solid fa-arrow-right"></i></button>` : ''}
  </div>`;
}

function renderRooms() {
  const box = $('roomList');
  const shown = rooms.filter(matchSearch);
  const sec = (label, icon, list) => list.length
    ? `<div class="cr-sec"><i class="fa-solid ${icon}"></i>${label}<span class="n">${list.length}</span></div>${list.map(roomRow).join('')}`
    : '';

  const projects = shown.filter(r => r.kind === 'project' && !r.archived);
  const spaces = shown.filter(r => r.kind === 'space' || r.kind === 'group');
  const dms = shown.filter(r => r.kind === 'dm');
  const archived = shown.filter(r => r.archived);

  const html = sec('スペース・グループ', 'fa-users', spaces)
    + sec('物件チャット（着信順）', 'fa-cube', projects)
    + sec('ダイレクトメッセージ', 'fa-user', dms)
    + sec('アーカイブ', 'fa-box-archive', archived);

  box.innerHTML = html || '<div class="cr-empty-list">チャットがありません</div>';
  box.querySelectorAll('[data-key]').forEach(el =>
    el.addEventListener('click', () => openRoom(el.dataset.key)));
  /* 行の「プロジェクト」ボタンはチャットを開かずに案件詳細へ移る */
  box.querySelectorAll('[data-open]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    openProject(btn.dataset.open);
  }));
}

/* ===== 会話 ===== */

async function openRoom(key, channel = null) {
  activeKey = key;
  $('convEmpty').style.display = 'none';
  $('convBody').style.display = 'flex';
  $('chatShell').classList.add('show-conv');
  clearReply();
  clearImage();

  try {
    const q = channel ? `?channel=${encodeURIComponent(channel)}` : '';
    const data = await api.get(`/chat/rooms/${encodeURIComponent(key)}/messages${q}`);
    if (!data) return;
    activeRoom = data.room;
    activeChannel = data.channel;
    channelUnread = { ...(data.channel_unread ?? {}), [activeChannel]: 0 };
    messages = data.messages ?? [];
    renderConv(data.channels ?? []);
    renderMessages();
    await markRead(key);
  } catch (e) {
    solidToast(e.message || 'メッセージの読み込みに失敗しました', false);
  }
}

function renderConv(channels) {
  const r = activeRoom;
  $('convAvatar').innerHTML = roomAvatar({ key: activeKey, name: r.name, kind: r.kind });

  const badges = [];
  if (r.code) badges.push(`<span class="cr-mini code">${esc(r.code)}</span>`);
  if (r.kind === 'project' && r.status) {
    badges.push(`<span class="cr-mini ${STATUS_CLASS[r.status] ?? 'code'}">${STATUS_LABEL[r.status] ?? r.status}</span>`);
  }
  if (r.kind === 'space' || r.is_internal) badges.push('<span class="cr-mini lock"><i class="fa-solid fa-lock"></i> 社内</span>');

  $('convTitle').innerHTML = esc(r.name) + badges.join('');
  $('convSub').textContent = r.kind === 'project'
    ? (r.company ?? '')
    : (r.members ? `メンバー ${r.members.length}名` : '');

  /* 参加者の顔（ルームメッセージのみ。物件チャットは投稿者から拾う） */
  const faces = r.members?.length
    ? r.members.slice(0, 4).map(m => avatar(m.name))
    : [...new Set(messages.map(m => m.user_name))].slice(0, 4).map(n => avatar(n));
  $('convFaces').innerHTML = faces.join('');
  $('btnRoomEdit').style.display = r.kind === 'group' ? 'grid' : 'none';

  /* 物件チャットのチャンネル切替 */
  const tabs = $('convChannels');
  if (r.kind === 'project' && channels.length > 1) {
    const label = { client: 'お客様連絡', modeler: '制作チーム' };
    const icon = { client: 'fa-user', modeler: 'fa-drafting-compass' };
    tabs.innerHTML = channels.map(ch => {
      const n = ch === activeChannel ? 0 : (channelUnread[ch] || 0);
      return `<button class="cr-chtab ${ch === activeChannel ? 'on' : ''}" data-ch="${ch}">
        <i class="fa-solid ${icon[ch]}"></i> ${label[ch] ?? ch}${n ? `<span class="cr-badge">${n > 99 ? '99+' : n}</span>` : ''}</button>`;
    }).join('');
    tabs.style.display = 'flex';
    tabs.querySelectorAll('[data-ch]').forEach(b =>
      b.addEventListener('click', () => openRoom(activeKey, b.dataset.ch)));
  } else {
    tabs.style.display = 'none';
  }

  /* ピン留め */
  if (r.pin?.text) {
    $('pinLabel').textContent = r.pin.label ?? '';
    $('pinText').textContent = r.pin.text;
    $('convPin').style.display = 'flex';
  } else {
    $('convPin').style.display = 'none';
  }

  /* 案件詳細へ移るボタン。物件名の部分を押しても移れる（グループ・DMには案件がない） */
  const isProject = r.kind === 'project';
  $('btnOpenProject').style.display = isProject ? '' : 'none';
  $('btnOpenProject').dataset.key = activeKey;   // 別のチャットを読み込み中でも、見出しに出ている案件を開く
  $('convHeadBtn').disabled = !isProject;
  $('convHeadBtn').title = isProject ? 'プロジェクト詳細を開く' : '';

  $('msgInput').placeholder = `メッセージを入力… （${r.name}）`;
}

/* 複数画像対応（旧データは image_path 1枚のみ） */
function imagesHtml(m) {
  const urls = m.images ?? (m.image_path ? [m.image_path] : []);
  if (!urls.length) return '';
  if (urls.length === 1) return `<img class="cr-img" data-src="${urls[0]}" alt="添付画像">`;
  return `<div class="cr-img-grid">${urls.map(u =>
    `<img class="cr-img" data-src="${u}" alt="添付画像">`).join('')}</div>`;
}

/* 引用ブロック。タップで元のメッセージへ飛ぶ（LINEのリプライ表示と同じ） */
function quoteHtml(q) {
  return `<div class="cr-quote" data-quote="${q.id ?? ''}" role="button" title="元のメッセージへ移動">
    ${q.image ? `<img class="cr-quote-img" data-src="${q.image}" alt="">` : '<i class="fa-solid fa-reply"></i>'}
    <div class="cr-quote-t"><b>${esc(q.user_name)}</b><span>${esc(q.body)}</span></div>
  </div>`;
}

/* 既読。LINE と同じく自分の発言にだけ出し、まだ誰も読んでいなければ出さない。
   DM は相手が1人なので数を付けない。押すと読んだ人（グループは未読の人も）を出す */
function readHtml(m) {
  const by = m.read_by;
  if (!Array.isArray(by) || !by.length) return '';
  const label = activeRoom?.kind === 'dm' ? '既読' : `既読 ${by.length}`;
  return `<button type="button" class="cr-read" data-read="${m.id}" title="読んだ人を見る">${label}</button>`;
}

function closeReadPops() {
  document.querySelectorAll('.cr-read-pop').forEach(p => p.remove());
}

function toggleReadPop(btn) {
  const already = btn.parentElement.querySelector('.cr-read-pop');
  closeReadPops();
  if (already) return;
  const m = messages.find(x => String(x.id) === btn.dataset.read);
  if (!m?.read_by?.length) return;

  const readIds = new Set(m.read_by.map(r => Number(r.id)));
  /* 未読の人はメンバーが決まっているグループ/DM だけ（物件チャットは参加者の一覧がない） */
  const unread = (activeRoom?.members ?? [])
    .filter(x => Number(x.id) !== Number(m.user_id) && !readIds.has(Number(x.id)));
  const rows = list => list.map(r => `<div class="row">${avatar(r.name)}<span>${esc(r.name)}</span></div>`).join('');

  const pop = document.createElement('div');
  pop.className = 'cr-read-pop';
  pop.innerHTML = `<div class="hd">既読 ${m.read_by.length}人</div>${rows(m.read_by)}`
    + (unread.length ? `<div class="hd un">未読 ${unread.length}人</div>${rows(unread)}` : '');
  btn.insertAdjacentElement('afterend', pop);
}

/* 自動更新で既読だけが変わったとき、スクロール位置を動かさずに既読表示だけ差し替える */
function refreshReads(fresh) {
  const byId = new Map(fresh.map(m => [String(m.id), m]));
  const box = $('msgList');
  messages.forEach(m => {
    const f = byId.get(String(m.id));
    if (!f || JSON.stringify(f.read_by ?? null) === JSON.stringify(m.read_by ?? null)) return;
    m.read_by = f.read_by;
    const slot = box.querySelector(`[data-id="${m.id}"] .cr-read-slot`);
    if (slot) slot.innerHTML = readHtml(m);
  });
}

function messageHtml(m, prevDate) {
  const blocks = [];
  const date = dateOnly(m.created_at);
  if (date && date !== prevDate) blocks.push(`<div class="cr-day">${dayLabel(m.created_at)}</div>`);

  const mine = Number(m.user_id) === Number(user.id);
  const body = esc(m.body).replace(/@([^\s@]{1,20})/g, '<span class="mention">@$1</span>');

  /* 自分の投稿は LINE と同じく右寄せ・アイコンなし（.cr-msg.mine） */
  blocks.push(`<div class="cr-msg${mine ? ' mine' : ''}" data-id="${m.id}">
    ${mine ? '' : avatar(m.user_name)}
    <div class="cr-msg-b">
      <div class="cr-msg-acts">
        <button data-act="reply" title="返信"><i class="fa-solid fa-reply"></i></button>
        <button data-react-open title="リアクション"><i class="fa-regular fa-face-smile"></i></button>
        ${m.body ? `<button data-act="copy" title="本文をコピー"><i class="fa-regular fa-copy"></i></button>` : ''}
        ${mine ? `<button data-act="edit" title="編集"><i class="fa-solid fa-pen"></i></button>` : ''}
        ${mine || isInternalAdmin(user) ? `<button data-act="del" class="del" title="削除"><i class="fa-solid fa-trash-can"></i></button>` : ''}
      </div>
      ${reactionPickerHtml()}
      <div class="cr-msg-h">
        <span class="cr-name">${esc(m.user_name)}</span>
        ${roleTag(m)}
        ${mine ? `<span class="cr-read-slot">${readHtml(m)}</span>` : ''}
        <span class="cr-time">${timeOnly(m.created_at)}</span>
        ${m.edited_at ? '<span class="cr-edited">（編集済み）</span>' : ''}
      </div>
      ${m.quote ? quoteHtml(m.quote) : ''}
      ${m.body ? `<div class="cr-text">${body}</div>` : ''}
      ${imagesHtml(m)}
      ${chatFilesHtml(m.files)}
      ${reactionsHtml(m.reactions)}
    </div>
  </div>`);

  return { html: blocks.join(''), date };
}

function renderMessages() {
  const box = $('msgList');
  let prevDate = '';
  const parts = messages.map(m => {
    const r = messageHtml(m, prevDate);
    prevDate = r.date || prevDate;
    return r.html;
  });

  box.innerHTML = parts.join('') || `<div class="cr-empty" style="background:none;">
    <div class="big"><i class="fa-regular fa-comment"></i></div>
    <div>まだメッセージはありません</div></div>`;

  /* 画像はBearer認証が要るので fetch してから差し込む */
  box.querySelectorAll('img[data-src]').forEach(loadAuthImage);

  box.querySelectorAll('[data-act]').forEach(btn => btn.addEventListener('click', () => {
    const id = Number(btn.closest('[data-id]').dataset.id);
    btn.closest('.cr-msg')?.classList.remove('acts-open');
    if (btn.dataset.act === 'reply') startReply(id);
    if (btn.dataset.act === 'copy') copyMessage(id);
    if (btn.dataset.act === 'edit') startEdit(id);
    if (btn.dataset.act === 'del') removeMessage(id);
  }));

  box.querySelectorAll('[data-quote]').forEach(q => q.addEventListener('click', () => {
    if (!jumpToChatMessage(box, q.dataset.quote)) {
      solidToast('元のメッセージが見つかりません（削除された可能性があります）', false);
    }
  }));

  box.scrollTop = box.scrollHeight;
}

async function loadAuthImage(img) {
  try {
    const token = sessionStorage.getItem('space_token');
    const res = await fetch(img.dataset.src, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    img.src = URL.createObjectURL(await res.blob());
    if (img.classList.contains('cr-quote-img')) return;
    img.addEventListener('click', () => window.open(img.src, '_blank'));
  } catch { /* 画像が出ないだけなので黙って諦める */ }
}

/* ===== 送信・編集・削除 ===== */

function startReply(id) {
  const m = messages.find(x => Number(x.id) === id);
  if (!m) return;
  replyTo = m;
  $('replyName').textContent = `${m.user_name} に返信`;
  const label = m.body || (m.files?.length && !(m.images?.length || m.image_path) ? `［ファイル］${m.files[0].name}` : '［画像］');
  $('replyBody').textContent = label.replace(/\n/g, ' ').slice(0, 60);

  /* サムネは一覧で読み込み済みのblobを使い回す（未ロードなら出さない） */
  const loaded = $('msgList').querySelector(`[data-id="${id}"] img.cr-img[src]`);
  const img = $('replyImg');
  if (loaded) img.src = loaded.src; else img.removeAttribute('src');
  img.style.display = loaded ? '' : 'none';

  $('replyBar').style.display = 'flex';
  $('msgInput').focus();
}
function clearReply() {
  replyTo = null;
  $('replyBar').style.display = 'none';
  $('replyImg').removeAttribute('src');
}
$('replyCancel').addEventListener('click', clearReply);

/* リアクションの切り替え。物件チャット（comments）とスペース/グループ/DM（chat messages）で
   エンドポイントが分かれるのは編集・削除と同じ（activeRoom.kind で分岐） */
async function toggleReaction(id, emoji) {
  const path = activeRoom.kind === 'project' ? `/comments/${id}/reactions` : `/chat/messages/${id}/reactions`;
  try {
    const data = await api.post(path, { emoji });
    const m = messages.find(x => Number(x.id) === Number(id));
    if (m) { m.reactions = data?.reactions ?? []; renderMessages(); }
  } catch (e) {
    solidToast(e.message || 'リアクションの送信に失敗しました', false);
  }
}

async function copyMessage(id) {
  const m = messages.find(x => Number(x.id) === id);
  if (!m?.body) return;
  try {
    await navigator.clipboard.writeText(m.body);
    solidToast('コピーしました');
  } catch {
    solidToast('コピーできませんでした', false);
  }
}

function clearImage() {
  pendingImages = [];
  $('imgPreview').style.display = 'none';
  $('imgPreview').innerHTML = '';
  $('imgInput').value = '';
  $('fileInput').value = '';
}

function renderImagePreview() {
  const area = $('imgPreview');
  if (!pendingImages.length) { area.style.display = 'none'; area.innerHTML = ''; return; }
  area.style.display = 'flex';
  area.innerHTML = pendingImages.map((file, i) => isChatInlineImage(file)
    ? `<div><img src="${URL.createObjectURL(file)}" alt="添付予定"><button data-rm="${i}"><i class="fa-solid fa-xmark"></i></button></div>`
    : chatPendingFileHtml(file, i)
  ).join('');
  area.querySelectorAll('[data-rm]').forEach(btn => {
    btn.addEventListener('click', () => {
      pendingImages.splice(Number(btn.dataset.rm), 1);
      renderImagePreview();
    });
  });
}

async function send() {
  const input = $('msgInput');
  const body = input.value.trim();
  if (!body && !pendingImages.length) return;

  const fd = new FormData();
  if (body) fd.append('body', body);
  pendingImages.forEach(f => fd.append('images[]', f));
  if (replyTo) fd.append('parent_id', replyTo.id);
  if (activeChannel) fd.append('channel', activeChannel);

  $('btnSend').disabled = true;
  try {
    const data = await apiFetchForm(`/chat/rooms/${encodeURIComponent(activeKey)}/messages`, fd);
    if (data?.message) {
      messages.push(data.message);
      renderMessages();
    }
    input.value = '';
    input.style.height = 'auto';
    clearReply();
    clearImage();
    loadRooms();          // 一覧の並びと最終メッセージを更新
  } catch (e) {
    solidToast(e.message || '送信に失敗しました', false);
  } finally {
    $('btnSend').disabled = false;
  }
}

async function startEdit(id) {
  const m = messages.find(x => Number(x.id) === id);
  if (!m) return;
  const body = prompt('メッセージを編集', m.body);
  if (body === null || body.trim() === '' || body === m.body) return;

  try {
    const path = activeRoom.kind === 'project' ? `/comments/${id}` : `/chat/messages/${id}`;
    await api.patch(path, { body: body.trim() });
    m.body = body.trim();
    m.edited_at = 'edited';
    renderMessages();
  } catch (e) {
    solidToast(e.message || '編集に失敗しました', false);
  }
}

async function removeMessage(id) {
  if (!confirm('このメッセージを削除しますか？')) return;
  try {
    const path = activeRoom.kind === 'project' ? `/comments/${id}` : `/chat/messages/${id}`;
    await api.delete(path);
    messages = messages.filter(x => Number(x.id) !== id);
    renderMessages();
    loadRooms();
  } catch (e) {
    solidToast(e.message || '削除に失敗しました', false);
  }
}

async function markRead(key) {
  try {
    /* 物件チャットは見ているチャンネルだけ既読にする（見ていない方まで「既読」にしない） */
    const isProject = activeRoom?.kind === 'project' && key === activeKey && activeChannel;
    await api.post(`/chat/rooms/${encodeURIComponent(key)}/read`, isProject ? { channel: activeChannel } : {});
    const r = rooms.find(x => x.key === key);
    if (r) {
      r.unread = isProject
        ? Object.entries(channelUnread).reduce((n, [ch, c]) => (ch === activeChannel ? n : n + (c || 0)), 0)
        : 0;
      renderRooms();
      updateNavBadge();
    }
  } catch { /* 既読は失敗しても致命的ではない */ }
}

function updateNavBadge() {
  const total = rooms.reduce((n, r) => n + (r.unread || 0), 0);
  const badge = $('navChatBadge');
  if (!badge) return;
  badge.textContent = total > 99 ? '99+' : total;
  badge.style.display = total > 0 ? 'grid' : 'none';
}

/* ===== ピン留め ===== */

$('btnPin').addEventListener('click', openPinModal);
$('pinEdit').addEventListener('click', openPinModal);

function openPinModal() {
  if (!activeRoom) return;
  $('pinLabelInput').value = activeRoom.pin?.label ?? '確定仕様';
  $('pinTextInput').value = activeRoom.pin?.text ?? '';
  $('pinModal').classList.remove('hidden');
}
const closePin = () => $('pinModal').classList.add('hidden');
$('pinClose').addEventListener('click', closePin);
$('pinCancel').addEventListener('click', closePin);

$('pinSave').addEventListener('click', async () => {
  try {
    const data = await api.patch(`/chat/rooms/${encodeURIComponent(activeKey)}/pin`, {
      label: $('pinLabelInput').value.trim(),
      text: $('pinTextInput').value.trim(),
    });
    activeRoom.pin = data?.pin ?? null;
    if (activeRoom.pin?.text) {
      $('pinLabel').textContent = activeRoom.pin.label;
      $('pinText').textContent = activeRoom.pin.text;
      $('convPin').style.display = 'flex';
    } else {
      $('convPin').style.display = 'none';
    }
    closePin();
    solidToast('ピン留めを更新しました');
  } catch (e) {
    solidToast(e.message || 'ピン留めの更新に失敗しました', false);
  }
});

/* ===== 新しいチャット ===== */

let newRoomKind = 'group';
let candidates = [];
let selected = new Set();

$('btnNewRoom').addEventListener('click', async () => {
  selected.clear();
  $('newRoomName').value = '';
  $('newRoomModal').classList.remove('hidden');
  try {
    const data = await api.get('/chat/candidates');
    candidates = data?.users ?? [];
    renderCandidates();
  } catch (e) {
    solidToast(e.message || 'ユーザー一覧の取得に失敗しました', false);
  }
});

function renderCandidates() {
  $('userList').innerHTML = candidates.map(u => `
    <div class="cr-userrow ${selected.has(u.id) ? 'on' : ''}" data-uid="${u.id}">
      ${avatar(u.name, 'sm')}
      <div>
        <div class="nm">${esc(u.name)}</div>
        <div class="co">${esc(u.company ?? '')}</div>
      </div>
      <input type="checkbox" ${selected.has(u.id) ? 'checked' : ''}>
    </div>`).join('') || '<div class="cr-empty-list">対象のユーザーがいません</div>';

  $('userList').querySelectorAll('[data-uid]').forEach(row =>
    row.addEventListener('click', () => {
      const id = Number(row.dataset.uid);
      if (newRoomKind === 'dm') {
        selected.clear();
        selected.add(id);
      } else {
        selected.has(id) ? selected.delete(id) : selected.add(id);
      }
      renderCandidates();
    }));

  $('memberCount').textContent = selected.size ? `（${selected.size}名選択中）` : '';
}

$('newRoomKind').querySelectorAll('[data-kind]').forEach(b => b.addEventListener('click', () => {
  newRoomKind = b.dataset.kind;
  $('newRoomKind').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  $('groupNameField').style.display = newRoomKind === 'group' ? '' : 'none';
  if (newRoomKind === 'dm' && selected.size > 1) selected = new Set([[...selected][0]]);
  renderCandidates();
}));

const closeNewRoom = () => $('newRoomModal').classList.add('hidden');
$('newRoomClose').addEventListener('click', closeNewRoom);
$('newRoomCancel').addEventListener('click', closeNewRoom);

$('newRoomCreate').addEventListener('click', async () => {
  if (!selected.size) { solidToast('メンバーを選んでください', false); return; }
  if (newRoomKind === 'group' && !$('newRoomName').value.trim()) {
    solidToast('グループ名を入力してください', false); return;
  }
  try {
    const data = await api.post('/chat/rooms', {
      kind: newRoomKind,
      name: $('newRoomName').value.trim(),
      member_ids: [...selected],
    });
    closeNewRoom();
    if (data?.room?.key) await openRoom(data.room.key);
    await loadRooms();
    solidToast(data?.existing ? '既存のチャットを開きました' : 'チャットを作成しました');
  } catch (e) {
    solidToast(e.message || '作成に失敗しました', false);
  }
});

/* ===== グループの設定（名前・メンバーの追加/削除） ===== */

let editUsers = [];
let editSelected = new Set();

$('btnRoomEdit').addEventListener('click', async () => {
  if (activeRoom?.kind !== 'group') return;
  const members = activeRoom.members ?? [];
  editSelected = new Set(members.map(m => m.id));
  $('roomEditName').value = activeRoom.name ?? '';
  $('roomEditModal').classList.remove('hidden');
  try {
    const data = await api.get('/chat/candidates');
    const list = data?.users ?? [];
    // 自分を先頭に、候補に出ない既存メンバーも外せるよう一覧に残す
    const known = new Set(list.map(u => u.id));
    editUsers = [
      { id: user.id, name: user.name, company: '（自分）' },
      ...members.filter(m => m.id !== user.id && !known.has(m.id)).map(m => ({ id: m.id, name: m.name, company: '' })),
      ...list,
    ];
    renderEditUsers();
  } catch (e) {
    solidToast(e.message || 'ユーザー一覧の取得に失敗しました', false);
  }
});

function renderEditUsers() {
  // 参加中のメンバーを上にまとめる
  const sorted = [...editUsers].sort((a, b) =>
    (a.id === user.id ? -1 : b.id === user.id ? 1 : 0)
    || (editSelected.has(b.id) - editSelected.has(a.id)));
  $('roomEditUsers').innerHTML = sorted.map(u => `
    <div class="cr-userrow ${editSelected.has(u.id) ? 'on' : ''}" data-uid="${u.id}">
      ${avatar(u.name, 'sm')}
      <div>
        <div class="nm">${esc(u.name)}</div>
        <div class="co">${esc(u.company ?? '')}</div>
      </div>
      <input type="checkbox" ${editSelected.has(u.id) ? 'checked' : ''}>
    </div>`).join('');

  $('roomEditUsers').querySelectorAll('[data-uid]').forEach(row =>
    row.addEventListener('click', () => {
      const id = Number(row.dataset.uid);
      editSelected.has(id) ? editSelected.delete(id) : editSelected.add(id);
      renderEditUsers();
    }));

  $('roomEditCount').textContent = `（${editSelected.size}名）`;
}

const closeRoomEdit = () => $('roomEditModal').classList.add('hidden');
$('roomEditClose').addEventListener('click', closeRoomEdit);
$('roomEditCancel').addEventListener('click', closeRoomEdit);

$('roomEditSave').addEventListener('click', async () => {
  const name = $('roomEditName').value.trim();
  if (!name) { solidToast('グループ名を入力してください', false); return; }
  if (editSelected.size < 2) { solidToast('グループには2名以上のメンバーが必要です', false); return; }
  const leaving = !editSelected.has(user.id);
  if (leaving && !confirm('自分がメンバーから外れるため、このグループから退出します。よろしいですか？')) return;

  try {
    await api.patch(`/chat/rooms/${encodeURIComponent(activeKey)}`, { name, member_ids: [...editSelected] });
    closeRoomEdit();
    if (leaving) {
      activeKey = null;
      activeRoom = null;
      $('convBody').style.display = 'none';
      $('convEmpty').style.display = '';
      $('chatShell').classList.remove('show-conv');
      solidToast('グループから退出しました');
    } else {
      await openRoom(activeKey);
      solidToast('グループの設定を保存しました');
    }
    await loadRooms();
  } catch (e) {
    solidToast(e.message || '保存に失敗しました', false);
  }
});

/* ===== 一覧幅のドラッグ ===== */

function applyListWidth() {
  $('crList').style.width = listWidth + 'px';
}
applyListWidth();

$('crSplit').addEventListener('mousedown', e => {
  e.preventDefault();
  const x0 = e.clientX, w0 = $('crList').getBoundingClientRect().width;
  $('crSplit').classList.add('on');
  document.body.classList.add('cr-resizing');

  const move = ev => {
    listWidth = Math.round(Math.max(LIST_MIN, Math.min(LIST_MAX, w0 + ev.clientX - x0)));
    applyListWidth();
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    $('crSplit').classList.remove('on');
    document.body.classList.remove('cr-resizing');
    localStorage.setItem('solid_chat_list_w', listWidth);
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});

$('crSplit').addEventListener('dblclick', () => {
  listWidth = LIST_DEFAULT;
  applyListWidth();
  localStorage.setItem('solid_chat_list_w', listWidth);
});

/* ===== 入力まわり ===== */

const input = $('msgInput');
function fitInput() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 140) + 'px';
}
input.addEventListener('input', fitInput);
input.addEventListener('keydown', e => {
  if (isChatSendKey(e)) {
    e.preventDefault();
    send();
  }
  if (e.key === 'Escape' && replyTo) clearReply();
});

/* スマホ: 右スワイプで返信、長押しで操作ボタン（chat-reply.js） */
initChatGestures($('msgList'), {
  item: '.cr-msg',
  onReply: el => startReply(Number(el.dataset.id)),
  onLongPress: el => el.classList.toggle('acts-open'),
});
/* リアクション絵文字（chat-reply.js） */
initChatReactions($('msgList'), toggleReaction);
$('btnSend').addEventListener('click', send);

/* 画像ボタン・クリップボタンのどちらから選んでも同じ添付予定に入る（PDF・TIF なども可） */
function addAttachments(files) {
  for (const f of files) {
    const err = chatAttachError(f, pendingImages);
    if (err) { solidToast(err, false); continue; }
    pendingImages.push(f);
  }
  renderImagePreview();
}
['imgInput', 'fileInput'].forEach(id => $(id).addEventListener('change', e => {
  addAttachments(Array.from(e.target.files ?? []));
  e.target.value = '';
}));

/* PC: 入力欄へのドラッグ＆ドロップでも添付できる */
const composer = $('msgInput').closest('.cr-input-box');
composer.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
composer.addEventListener('drop', e => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  if (!activeKey) return;
  addAttachments(Array.from(e.dataTransfer.files));
});

/* 既読の数を押すと読んだ人を出す。外を押したら閉じる */
document.addEventListener('click', e => {
  const btn = e.target.closest('.cr-read');
  if (btn && $('msgList').contains(btn)) { e.stopPropagation(); toggleReadPop(btn); return; }
  if (!e.target.closest('.cr-read-pop')) closeReadPops();
});

/* 添付ファイル（PDF など）のタップで開く・保存する（chat-reply.js） */
initChatFiles($('msgList'), msg => solidToast(msg, false));

$('roomSearch').addEventListener('input', e => {
  searchWord = e.target.value.trim();
  renderRooms();
});

['btnOpenProject', 'convHeadBtn'].forEach(id =>
  $(id).addEventListener('click', () => { if (activeRoom?.kind === 'project') openProject($('btnOpenProject').dataset.key); }));

/* ブラウザの「戻る」で画面がそのまま復元されたときは、控えを使わないので捨てる */
window.addEventListener('pageshow', e => { if (e.persisted) clearReturnState(); });

$('btnBack').addEventListener('click', () => {
  $('chatShell').classList.remove('show-conv');
});

$('btnReload').addEventListener('click', () => {
  loadRooms();
  if (activeKey) openRoom(activeKey, activeChannel);
});

/* ===== 起動と自動更新 ===== */

loadRooms(true);

/* タブを見ている間だけ30秒ごとに更新する（api.jsのヘルパー） */
if (typeof startAutoRefresh === 'function') {
  startAutoRefresh(async () => {
    await loadRooms();
    if (activeKey) {
      const data = await api.get(`/chat/rooms/${encodeURIComponent(activeKey)}/messages`
        + (activeChannel ? `?channel=${encodeURIComponent(activeChannel)}` : ''));
      if (data && data.messages.length !== messages.length) {
        /* 開いているルームは既読になるので未読数が増えない。他の人の新着はここで鳴らす */
        const known = new Set(messages.map(m => m.id));
        if (typeof SolidSound !== 'undefined'
            && data.messages.some(m => !known.has(m.id) && Number(m.user_id) !== Number(user.id))) {
          SolidSound.play();
        }
        messages = data.messages;
        renderMessages();
        markRead(activeKey);
      } else if (data) {
        refreshReads(data.messages ?? []);
      }
      /* 見ていない方のチャンネルに届いた分をタブの数字に出す */
      if (data?.channel_unread && activeRoom?.kind === 'project') {
        channelUnread = { ...data.channel_unread, [activeChannel]: 0 };
        renderConv(data.channels ?? []);
      }
    }
  }, 30000);
}
