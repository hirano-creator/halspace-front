'use strict';
/* SOLID の案件ファイルを What'sNo へ送る（project-detail 専用）。
   - 行の雲ボタン: 押したらその場で保存（確認なし）。保存済みならもう一度押すと「開く／もう一度送る」
   - まとめて: チェックで選ぶ → 下の一括バーの「What'sNoへ送る」→ 確認して送る（5件ずつ・進み具合つき）
   - フォルダーは作らず、ファイルのまま入れる（既定はフォルダーに入れない。帯の「変更」で既存フォルダーも選べる）
   - 送ったファイルには API 側で「SOLID」タグが付く。別物件の同名ファイルとぶつかると名前に物件名が付く
   What'sNo を使えない人には何も出さない（判定は API。/solid/wn-send の available）。
   project-detail.js の project / projId / selectedFileIds / refreshSelectionUI / showToast / api を使う。 */

const WN_SEND_CHUNK = 5;
const WN_SEND_HANDOFF_EXTS = ['pdf', 'stl', 'step', 'stp'];
const WN_APP = '../../whatsno/app/';

/* 3D PDF（PRC/U3D）は What'sNo でも開けないので「PDF・STL・STEP だけ」では選ばない。
   サムネイル作成で 3D と分かったもの（thumb_url='none'。壊れた PDF も同じ印）と、
   まだサムネイルが無いときのために名前が「-3D.PDF」「_3D.pdf」などで終わるもの */
function wnIs3dPdf(f) {
  const name = String(f.file_name || '');
  if (!/\.pdf$/i.test(name)) return false;
  return f.thumb_url === 'none' || /[-_\s.]3D\.pdf$/i.test(name);
}

const wnSend = {
  ready: false,
  available: false,
  personal: false,
  dest: { folder_id: null, folder_path: [], folder_shared: false },
  tagId: null,
  folders: [],
  sent: new Set(),     // 送ったことのある SOLID ファイルID（自分の What'sNo に残っているもの）
  where: new Map(),    // SOLID ファイルID → What'sNo のファイルID（最後に送ったもの。「What'sNoで開く」用）
  sending: new Set(),
  busy: false,
};

function wnEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const wnFileUrl = id => `${WN_APP}file-detail.html?id=${encodeURIComponent(id)}`;
/* まとめて送ったあとは、送り先フォルダー（選んでいれば）か「SOLID」タグで絞った一覧を開く */
function wnListUrl(r) {
  if (r?.folder_id) {
    const view = wnSend.dest.folder_shared ? 'company' : 'mine';
    return `${WN_APP}dashboard.html?${new URLSearchParams({ view, folder: String(r.folder_id) })}`;
  }
  const tag = r?.tag_id || wnSend.tagId;
  return tag ? `${WN_APP}dashboard.html?tags=${tag}` : `${WN_APP}dashboard.html`;
}

/* ── 初期化（物件の初回読み込み後に1回） ── */
async function initWnSend() {
  try {
    const res = await api.get('/solid/wn-send');
    const d = res?.data;
    if (!d?.available) { wnSend.ready = true; return; }
    wnApplySettings(d);
    wnSend.available = true;
    const sent = await api.get(`/projects/${projId}/files/wn-sent`).catch(() => null);
    (sent?.data || []).forEach(r => wnMarkSent(r));
  } catch (e) {
    // 送れなくても SOLID の画面は止めない（ボタンを出さないだけ）
    wnSend.available = false;
  }
  wnSend.ready = true;
  wnInjectStyle();
  if (typeof renderFiles === 'function') renderFiles();
}

function wnApplySettings(d) {
  wnSend.personal = !!d.personal;
  wnSend.dest = {
    folder_id: d.folder_id ?? null,
    folder_path: d.folder_path || [],
    folder_shared: !!d.folder_shared,
  };
  if (d.tag_id) wnSend.tagId = d.tag_id;
  wnSend.folders = d.folders || [];
}

/* ── 一覧に差し込む HTML ── */
function wnSendRowBtn(f) {
  if (!wnSend.available) return '';
  const st = wnSend.sending.has(f.id) ? 'is-sending' : wnSend.sent.has(f.id) ? 'is-sent' : '';
  const icon = st === 'is-sending' ? 'fa-spinner fa-spin' : st === 'is-sent' ? 'fa-circle-check' : 'fa-cloud-arrow-up';
  const title = st === 'is-sent' ? "What'sNoに保存済み（押すと開く／もう一度送る）" : "What'sNoへ保存";
  return `<button type="button" class="wn-send-btn ${st}" data-file-id="${f.id}" title="${title}" aria-label="${title}">
    <i class="fa-solid ${icon}"></i></button>`;
}

function wnSendFolderBtn(ids) {
  if (!wnSend.available || !ids.length) return '';
  const all = ids.every(id => wnSend.sent.has(id));
  return `<button type="button" class="wn-send-btn wn-send-folder-btn ${all ? 'is-sent' : ''}" data-file-ids="${ids.join(',')}"
    title="中のファイルをまとめてWhat'sNoへ送る（フォルダーは作りません）" aria-label="中のファイルをまとめてWhat'sNoへ送る">
    <i class="fa-solid ${all ? 'fa-circle-check' : 'fa-cloud-arrow-up'}"></i></button>`;
}

function wnSendBulkBtnHtml(n) {
  if (!wnSend.available || !n) return '';
  return `<button type="button" class="btn btn-sm wn-send-bulk-btn" ${wnSend.busy ? 'disabled' : ''}>
    <i class="fa-solid fa-cloud-arrow-up"></i> What'sNoへ送る</button>`;
}

/* 保存先の表示。既定はフォルダーに入れない（ファイルのまま） */
function wnDestPathHtml(d = wnSend.dest) {
  if (!d.folder_id) {
    return `<i class="fa-regular fa-file"></i>フォルダーに入れない（ファイルのまま）<span class="wn-tagchip"><i class="fa-solid fa-tag"></i>SOLID</span>`;
  }
  const icon = !wnSend.personal ? 'fa-folder' : d.folder_shared ? 'fa-building' : 'fa-user';
  return `<i class="fa-solid ${icon}"></i>` + (d.folder_path || []).map(wnEsc).join(' <i class="fa-solid fa-chevron-right wn-sep"></i> ')
    + `<span class="wn-tagchip"><i class="fa-solid fa-tag"></i>SOLID</span>`;
}

/* 3Dモデル欄の上の帯（保存先＋まとめて選ぶ） */
function renderWnSendBand(show) {
  const el = document.getElementById('wnSendBand');
  if (!el) return;
  if (!wnSend.available || !show) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.style.display = '';
  el.innerHTML = `
    <div class="wn-band-dest">
      <span class="wn-band-label"><i class="fa-solid fa-cloud-arrow-up"></i>What'sNoの保存先</span>
      <span class="wn-band-path">${wnDestPathHtml()}</span>
      <button type="button" class="wn-band-change" data-wn-act="dest">変更</button>
    </div>
    <div class="wn-band-pick">
      <span class="wn-band-pick-label">まとめて選ぶ：</span>
      <button type="button" class="wn-pick-chip" data-wn-pick="handoff">PDF・STL・STEP だけ</button>
      <button type="button" class="wn-pick-chip" data-wn-pick="unsent">まだ送っていないもの</button>
    </div>`;
}

/* 送信状態が変わったら、一覧を作り直さずにボタンだけ差し替える */
function wnRefreshButtons() {
  document.querySelectorAll('.wn-send-btn[data-file-id]').forEach(btn => {
    const id = Number(btn.dataset.fileId);
    const f = (project?.files || []).find(x => x.id === id) || { id };
    btn.outerHTML = wnSendRowBtn(f);
  });
  document.querySelectorAll('.wn-send-folder-btn').forEach(btn => {
    const ids = (btn.dataset.fileIds || '').split(',').filter(Boolean).map(Number);
    btn.outerHTML = wnSendFolderBtn(ids);
  });
  if (typeof renderBulkBar === 'function') renderBulkBar();
}

/* ── 送信 ── */
async function wnPost(ids) {
  const res = await api.post(`/projects/${projId}/files/send-to-wn`, { file_ids: ids });
  const d = res?.data || { sent: [], failed: ids.map(id => ({ file_id: id })) };
  if (d.tag_id) wnSend.tagId = d.tag_id;
  return d;
}

async function wnSendOne(file) {
  if (wnSend.sending.has(file.id)) return;
  wnSend.sending.add(file.id);
  wnRefreshButtons();
  try {
    const r = await wnPost([file.id]);
    wnSend.sending.delete(file.id);
    const s = r.sent?.[0];
    if (s) {
      wnMarkSent(s);
      const note = s.version > 1 ? `（新しいバージョン v${s.version}）`
        : s.renamed ? `（同じ名前のファイルがあったので「${wnEsc(s.file_name)}」で保存）` : '';
      wnToast(`${wnEsc(file.file_name)} を What'sNo に保存しました${note}`, wnFileUrl(s.wn_file_id));
    } else {
      showToast(`${wnEsc(file.file_name)} を送れませんでした`, 'danger');
    }
  } catch (e) {
    wnSend.sending.delete(file.id);
    showToast("What'sNo への保存に失敗しました: " + wnEsc(e.message || ''), 'danger');
  }
  wnRefreshButtons();
}

function wnToast(html, url) {
  const c = document.getElementById('toastContainer');
  if (!c) return;
  const t = document.createElement('div');
  t.className = 'toast toast-success wn-toast';
  t.innerHTML = `<i class="fa-solid fa-check-circle"></i><span>${html}</span>
    ${url ? `<a href="${url}" target="_blank" rel="noopener">What'sNoで開く</a>` : ''}`;
  c.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

/* 保存済みの行ボタンを押したときの小さなメニュー */
function wnOpenSentPop(btn, file) {
  wnClosePop();
  const pop = document.createElement('div');
  pop.className = 'wn-pop';
  pop.innerHTML = `
    <div class="wn-pop-title"><i class="fa-solid fa-circle-check"></i> What'sNoに保存済み</div>
    <div class="wn-pop-actions">
      <button type="button" class="btn btn-outline btn-sm" data-wn-pop="resend">もう一度送る</button>
      <button type="button" class="btn btn-sm wn-btn-primary" data-wn-pop="open">What'sNoで開く</button>
    </div>
    <div class="wn-pop-note">もう一度送ると What'sNo では同じファイルの新しいバージョンになります</div>
    ${wnCanClearMark() ? `<button type="button" class="wn-pop-clear" data-wn-pop="clear">
      <i class="fa-solid fa-eraser"></i> この印を消す<span>What'sNo のファイルは消えません</span></button>` : ''}`;
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect();
  const w = pop.offsetWidth;
  pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + 'px';
  const below = r.bottom + 6 + pop.offsetHeight < window.innerHeight;
  pop.style.top = (below ? r.bottom + 6 : r.top - pop.offsetHeight - 6) + window.scrollY + 'px';
  pop.addEventListener('click', e => {
    const act = e.target.closest('[data-wn-pop]')?.dataset.wnPop;
    if (!act) return;
    wnClosePop();
    if (act === 'resend') wnSendOne(file);
    if (act === 'clear') wnClearMarks([file]);
    if (act === 'open') {
      const wnId = wnSend.where.get(file.id);
      window.open(wnId ? wnFileUrl(wnId) : wnListUrl(null), '_blank', 'noopener');
    }
  });
}
function wnClosePop() { document.querySelectorAll('.wn-pop').forEach(p => p.remove()); }

/* 緑の印（送信済み）を消せるのはスーパー管理者だけ。API 側でも同じ判定で止める */
function wnCanClearMark() {
  return typeof isSuperAdmin === 'function' && isSuperAdmin(user);
}

/* 印を消す（What'sNo のファイルは残る。送り直すとまた付く） */
async function wnClearMarks(files) {
  const targets = files.filter(f => wnSend.sent.has(f.id));
  if (!targets.length || !wnCanClearMark()) return;
  if (targets.length > 1 && !confirm(`${targets.length}件の「What'sNoに保存済み」の印を消します。\nWhat'sNo のファイルは消えません。`)) return;
  let ok = 0, ng = 0;
  for (const f of targets) {
    try {
      await api.delete(`/projects/${projId}/files/${f.id}/wn-sent`);
      wnSend.sent.delete(f.id);
      wnSend.where.delete(f.id);
      ok++;
    } catch (e) { ng++; }
  }
  wnRefreshButtons();
  if (ok) showToast(`${ok}件の印を消しました`, 'success');
  if (ng) showToast(`${ng}件は印を消せませんでした`, 'danger');
}

function wnClearBulkBtnHtml(files) {
  if (!wnSend.available || !wnCanClearMark()) return '';
  const n = files.filter(f => wnSend.sent.has(f.id)).length;
  if (!n) return '';
  return `<button type="button" class="btn btn-sm btn-outline wn-clear-bulk-btn">
    <i class="fa-solid fa-eraser"></i> 保存済みの印を消す ${n}件</button>`;
}

function wnMarkSent(s) {
  const id = Number(s.file_id);
  wnSend.sent.add(id);
  if (s.wn_file_id) wnSend.where.set(id, s.wn_file_id);
}

/* ── まとめて送る（確認 → 5件ずつ送信） ── */
function openWnSendBulk(files) {
  if (!wnSend.available || !files.length || wnSend.busy) return;
  const again = files.filter(f => wnSend.sent.has(f.id)).length;
  const total = files.reduce((s, f) => s + (f.file_size || 0), 0);
  const ov = wnModal(`
    <div class="modal-header">
      <span class="modal-title"><i class="fa-solid fa-cloud-arrow-up" style="color:#2563eb;margin-right:6px;"></i>What'sNoへ送る（${files.length}件 · ${formatBytes(total)}）</span>
      <button class="modal-close" data-wn-close><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="wn-modal-body">
      <div class="wn-lbl">送るファイル</div>
      <div class="wn-flist">${files.map(f => `
        <div data-row="${f.id}">${getFileIcon(f.file_name)}<span class="wn-fname">${wnEsc(f.file_name)}</span>
          ${wnSend.sent.has(f.id) ? '<span class="wn-again">送信済み→新バージョン</span>' : ''}
          <span class="wn-st">${formatBytes(f.file_size)}</span></div>`).join('')}</div>
      ${again ? `<div class="wn-warn"><i class="fa-solid fa-clock-rotate-left"></i> ${again}件はすでに送っています。What'sNo では同じファイルの<b>新しいバージョン</b>として保存されます（重複はしません）。</div>` : ''}
      <div class="wn-lbl">保存先</div>
      <div class="wn-dest-row"><div class="wn-path">${wnDestPathHtml()}</div><button type="button" class="wn-band-change" data-wn-act="dest-inline">変更</button></div>
      <div class="wn-prog" style="display:none;"><div class="progress-bar-bg"><div class="progress-bar-fill" style="width:0%"></div></div><span class="wn-prog-label"></span></div>
      <div class="wn-note">フォルダーは作らず、ファイルのまま保存して「SOLID」タグを付けます。SOLID のファイルはそのまま残ります。
        ほかの物件の同じ名前のファイルがあるときは、名前に物件名を足して別のファイルにします。</div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" data-wn-close>やめる</button>
      <button class="btn wn-btn-primary" data-wn-go><i class="fa-solid fa-paper-plane"></i> ${files.length}件を送る</button>
    </div>`);

  ov.querySelector('[data-wn-act="dest-inline"]').addEventListener('click', () =>
    openWnDestModal(() => { ov.querySelector('.wn-path').innerHTML = wnDestPathHtml(); }));

  ov.querySelector('[data-wn-go]').addEventListener('click', async () => {
    wnSend.busy = true;
    ov.querySelectorAll('[data-wn-go],[data-wn-act]').forEach(b => b.disabled = true);
    const closeBtn = ov.querySelector('.modal-footer [data-wn-close]');
    closeBtn.textContent = '閉じる（裏で続けます）';
    ov.querySelector('.wn-prog').style.display = '';
    const fill = ov.querySelector('.progress-bar-fill');
    const label = ov.querySelector('.wn-prog-label');
    const ids = files.map(f => f.id);
    ids.forEach(id => wnSend.sending.add(id));
    wnRefreshButtons();

    let ok = 0, ng = 0, last = null;
    for (let i = 0; i < ids.length; i += WN_SEND_CHUNK) {
      const chunk = ids.slice(i, i + WN_SEND_CHUNK);
      chunk.forEach(id => { const st = ov.querySelector(`[data-row="${id}"] .wn-st`); if (st) st.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 送信中'; });
      let r;
      try { r = await wnPost(chunk); }
      catch (e) { r = { sent: [], failed: chunk.map(id => ({ file_id: id })) }; }
      last = r;
      (r.sent || []).forEach(s => {
        ok++; wnMarkSent(s);
        const st = ov.querySelector(`[data-row="${s.file_id}"] .wn-st`);
        if (st) st.innerHTML = '<span class="wn-ok"><i class="fa-solid fa-check"></i> 保存済み</span>';
      });
      (r.failed || []).forEach(fl => {
        ng++;
        const st = ov.querySelector(`[data-row="${fl.file_id}"] .wn-st`);
        if (st) st.innerHTML = '<span class="wn-ng"><i class="fa-solid fa-xmark"></i> 送れませんでした</span>';
      });
      chunk.forEach(id => wnSend.sending.delete(id));
      const done = Math.min(i + WN_SEND_CHUNK, ids.length);
      fill.style.width = Math.round(done / ids.length * 100) + '%';
      label.textContent = `${done} / ${ids.length}`;
      wnRefreshButtons();
    }
    wnSend.busy = false;

    if (ok && typeof clearSelection === 'function') clearSelection();
    if (ng) {
      closeBtn.textContent = '閉じる';
      label.textContent = `${ok}件を保存、${ng}件は送れませんでした`;
    } else {
      ov.remove();
    }
    if (ok) wnToast(`${ok}件を What'sNo に保存しました`, wnListUrl(last));
    wnRefreshButtons();
  });
}

/* ── 送り先の変更 ── */
function openWnDestModal(onSaved) {
  const draft = { folder_id: wnSend.dest.folder_id };
  const byParent = new Map();
  wnSend.folders.forEach(f => {
    const k = f.parent_id ?? 0;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(f);
  });
  const tree = (pid, depth) => (byParent.get(pid) || []).map(f => `
    <button type="button" class="wn-tree-item" data-folder="${f.id}" style="padding-left:${12 + depth * 18}px">
      <i class="fa-solid fa-folder"></i>${wnEsc(f.name)}${wnSend.personal ? `<span class="wn-tree-tag">${f.shared ? '社内共有' : '自分だけ'}</span>` : ''}
    </button>${depth < 6 ? tree(f.id, depth + 1) : ''}`).join('');

  const ov = wnModal(`
    <div class="modal-header">
      <span class="modal-title"><i class="fa-solid fa-cloud-arrow-up" style="color:#2563eb;margin-right:6px;"></i>What'sNoの保存先</span>
      <button class="modal-close" data-wn-close><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="wn-modal-body">
      <div class="wn-tree">
        <button type="button" class="wn-tree-item" data-folder=""><i class="fa-regular fa-file" style="color:#2563eb"></i>フォルダーに入れない（ファイルのまま）<span class="wn-tree-tag">おすすめ${wnSend.personal ? '・自分だけ' : ''}</span></button>
        ${wnSend.folders.length ? `<div class="wn-tree-sep">既存のフォルダーに入れる</div>${tree(0, 0)}` : ''}
      </div>
      <div class="wn-note">フォルダーは新しく作りません。What'sNo では「SOLID」タグで絞り込めます。この設定はあなたのアカウントに保存され、ほかの物件でも同じになります。</div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-outline" data-wn-close>キャンセル</button>
      <button class="btn wn-btn-primary" data-wn-save><i class="fa-solid fa-check"></i> この保存先にする</button>
    </div>`, true);

  const mark = () => ov.querySelectorAll('.wn-tree-item').forEach(b =>
    b.classList.toggle('is-on', String(b.dataset.folder) === String(draft.folder_id ?? '')));
  mark();
  ov.querySelectorAll('.wn-tree-item').forEach(b => b.addEventListener('click', () => {
    draft.folder_id = b.dataset.folder ? Number(b.dataset.folder) : null; mark();
  }));
  ov.querySelector('[data-wn-save]').addEventListener('click', async e => {
    e.target.disabled = true;
    try {
      const res = await api.put('/solid/wn-send', draft);
      if (res?.data) wnApplySettings(res.data);
      ov.remove();
      renderWnSendBand(true);
      onSaved?.();
      showToast("What'sNo の保存先を変更しました", 'success');
    } catch (err) {
      e.target.disabled = false;
      showToast('保存先を変更できませんでした: ' + wnEsc(err.message || ''), 'danger');
    }
  });
}

function wnModal(inner, stacked = false) {
  const ov = document.createElement('div');
  ov.className = 'modal-overlay wn-send-overlay' + (stacked ? ' is-stacked' : '');
  ov.innerHTML = `<div class="modal wn-send-modal">${inner}</div>`;
  document.body.appendChild(ov);
  ov.addEventListener('click', e => {
    if (e.target === ov && !wnSend.busy) ov.remove();
    if (e.target.closest('[data-wn-close]')) ov.remove();
  });
  return ov;
}

/* ── クリックの受け口（一覧は3秒ごとに作り直されるので委譲で受ける） ── */
document.addEventListener('click', e => {
  if (!e.target.closest('.wn-pop')) wnClosePop();
  if (!wnSend.available) return;

  const rowBtn = e.target.closest('.wn-send-btn[data-file-id]');
  if (rowBtn) {
    e.stopPropagation();
    const f = (project?.files || []).find(x => x.id === Number(rowBtn.dataset.fileId));
    if (!f) return;
    if (wnSend.sent.has(f.id) && !wnSend.sending.has(f.id)) wnOpenSentPop(rowBtn, f);
    else wnSendOne(f);
    return;
  }
  const folderBtn = e.target.closest('.wn-send-folder-btn');
  if (folderBtn) {
    e.stopPropagation();
    const ids = (folderBtn.dataset.fileIds || '').split(',').filter(Boolean).map(Number);
    openWnSendBulk((project?.files || []).filter(f => ids.includes(f.id)));
    return;
  }
  if (e.target.closest('.wn-clear-bulk-btn')) {
    wnClearMarks(selectedFilesList());
    return;
  }
  if (e.target.closest('.wn-send-bulk-btn')) {
    openWnSendBulk(selectedFilesList());
    return;
  }
  if (e.target.closest('#wnSendBand [data-wn-act="dest"]')) {
    openWnDestModal();
    return;
  }
  const pick = e.target.closest('#wnSendBand [data-wn-pick]');
  if (pick) {
    const all = document.getElementById('modelSelectAll');
    const shownIds = (all?.dataset.fileIds || '').split(',').filter(Boolean).map(Number);
    const files = (project?.files || []).filter(f => shownIds.includes(f.id));
    const targets = pick.dataset.wnPick === 'handoff'
      ? files.filter(f => WN_SEND_HANDOFF_EXTS.includes(String(f.file_name).split('.').pop().toLowerCase()) && !wnIs3dPdf(f))
      : files.filter(f => !wnSend.sent.has(f.id));
    selectedFileIds.clear();
    targets.forEach(f => selectedFileIds.add(f.id));
    refreshSelectionUI();
    if (!targets.length) showToast(pick.dataset.wnPick === 'handoff' ? 'PDF・STL・STEP のファイルはありません' : 'まだ送っていないファイルはありません');
  }
}, true);

/* 画面固有のスタイル（このファイルだけで完結させ、共通CSSのキャッシュ更新を増やさない） */
function wnInjectStyle() {
  if (document.getElementById('wnSendStyle')) return;
  const s = document.createElement('style');
  s.id = 'wnSendStyle';
  s.textContent = `
  .wn-send-btn{width:32px;height:32px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;color:#2563eb;background:none;border:none;cursor:pointer;font-size:15px;flex-shrink:0;}
  .wn-send-btn:hover{background:#eaf1ff;}
  .wn-send-btn i{color:inherit !important;font-size:16px !important;}
  .wn-send-btn.is-sent{color:#0a8a5c;}
  .wn-send-btn.is-sending{color:var(--muted);cursor:default;}
  #wnSendBand{margin:0 0 10px;display:flex;flex-direction:column;gap:6px;}
  .wn-band-dest{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;background:#eaf1ff;border:1px solid #c7d8fb;color:#1e3a8a;border-radius:8px;padding:7px 12px;}
  .wn-band-label{font-weight:700;color:#2563eb;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;}
  .wn-band-path,.wn-path{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;font-weight:700;word-break:break-all;}
  .wn-sep{font-size:9px;opacity:.55;}
  .wn-band-change{margin-left:auto;font-size:12px;font-weight:700;color:#2563eb;text-decoration:underline;background:none;border:none;cursor:pointer;white-space:nowrap;}
  .wn-band-change:disabled{opacity:.4;cursor:default;}
  .wn-band-pick{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--muted);}
  .wn-pick-chip{border:1px dashed #b9c3d0;border-radius:99px;padding:3px 10px;font-size:12px;font-weight:700;color:var(--text);background:#fff;cursor:pointer;}
  .wn-pick-chip:hover{border-color:#2563eb;color:#2563eb;}
  .wn-send-bulk-btn{background:#2563eb;color:#fff;border:1px solid #2563eb;}
  .wn-btn-primary{background:#2563eb;color:#fff;border:1px solid #2563eb;}
  .wn-btn-primary:disabled{opacity:.5;}
  .wn-send-overlay.is-stacked{z-index:1010;}
  .wn-send-modal{max-width:560px;padding:22px;max-height:calc(100vh - 48px);overflow:auto;}
  .wn-modal-body{display:flex;flex-direction:column;gap:8px;}
  .wn-lbl{font-size:12px;font-weight:700;color:var(--muted);margin-top:4px;}
  .wn-flist{border:1px solid var(--border);border-radius:8px;max-height:220px;overflow:auto;}
  .wn-flist>div{display:flex;align-items:center;gap:8px;font-size:12.5px;padding:7px 10px;border-bottom:1px solid #f2f4f7;}
  .wn-flist>div:last-child{border-bottom:none;}
  .wn-fname{flex:1;min-width:0;word-break:break-all;}
  .wn-st{margin-left:auto;color:var(--muted);font-size:11.5px;white-space:nowrap;}
  .wn-ok{color:#0a8a5c;font-weight:700;} .wn-ng{color:#c0392b;font-weight:700;}
  .wn-again{font-size:10.5px;color:#2563eb;font-weight:700;white-space:nowrap;}
  .wn-warn{font-size:12px;color:#8a6d00;background:#fff8db;border:1px solid #f3e2a0;border-radius:8px;padding:8px 10px;line-height:1.6;}
  .wn-dest-row{display:flex;align-items:center;gap:8px;}
  .wn-dest-row .wn-path{flex:1;font-size:12.5px;background:#eaf1ff;border:1px solid #c7d8fb;color:#1e3a8a;border-radius:8px;padding:8px 10px;}
  .wn-prog{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--muted);}
  .wn-prog .progress-bar-bg{flex:1;}
  .wn-note{font-size:11.5px;color:var(--muted);line-height:1.7;background:#f7f8fa;border-radius:8px;padding:8px 10px;}
  .wn-tree{border:1px solid var(--border);border-radius:8px;padding:4px;max-height:280px;overflow:auto;}
  .wn-tree-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:8px 12px;border-radius:6px;font-size:13px;background:none;border:none;cursor:pointer;color:var(--text);}
  .wn-tree-item i{color:#f0b429;}
  .wn-tree-item:hover{background:#f2f4f7;}
  .wn-tree-item.is-on{background:#eaf1ff;color:#2563eb;font-weight:700;}
  .wn-tree-tag{margin-left:auto;font-size:10.5px;color:var(--muted);font-weight:500;white-space:nowrap;}
  .wn-tree-sep{font-size:11px;font-weight:700;color:var(--muted);padding:8px 12px 2px;border-top:1px solid var(--border);margin-top:4px;}
  .wn-tagchip{display:inline-flex;align-items:center;gap:3px;font-size:10.5px;font-weight:700;color:#2563eb;background:#fff;border:1px solid #c7d8fb;border-radius:99px;padding:0 7px;margin-left:6px;}
  .wn-tagchip i{font-size:9px;}
  .wn-chk{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.6;margin-top:6px;cursor:pointer;}
  .wn-chk input{width:16px;height:16px;margin-top:3px;flex-shrink:0;}
  .wn-chk small{display:block;color:var(--muted);font-size:11.5px;}
  .wn-pop{position:absolute;z-index:1100;background:#fff;border:1px solid var(--border);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.15);padding:12px;width:280px;font-size:12.5px;line-height:1.6;}
  .wn-pop-title{font-weight:700;color:#0a8a5c;}
  .wn-pop-path{color:var(--muted);margin-top:4px;display:flex;align-items:center;gap:4px;flex-wrap:wrap;word-break:break-all;}
  .wn-pop-actions{display:flex;gap:6px;margin-top:10px;}
  .wn-pop-actions .btn{flex:1;justify-content:center;}
  .wn-pop-note{font-size:11px;color:var(--muted);margin-top:6px;}
  .wn-pop-clear{display:block;width:100%;text-align:left;margin-top:10px;padding:8px 4px 0;border:none;border-top:1px solid var(--border);background:none;color:#c0392b;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;}
  .wn-pop-clear span{display:block;font-size:10.5px;font-weight:500;color:var(--muted);margin:2px 0 0 18px;}
  .wn-toast a{color:#fff;font-weight:700;text-decoration:underline;margin-left:10px;white-space:nowrap;}
  @media (max-width:768px){ .wn-send-modal{padding:16px;} .wn-band-change{margin-left:0;} }`;
  document.head.appendChild(s);
}
