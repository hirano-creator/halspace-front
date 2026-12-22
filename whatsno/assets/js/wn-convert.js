'use strict';
/* What'sNo ファイル形式の変換（一覧の一括変換・ファイル詳細で共用）

   PDF・画像・TIFF を JPG / PNG / TIF / PDF / WebP に変換する。すべてブラウザ内で行い、
   サーバーでは処理しない。1ページずつ canvas に描いては書き出して捨てる（メモリを抑えるため）。
   依存: wn-api.js（TIFF読み込み）、pdf.js、pdf-lib、heic2any */

const WN_CONVERT_TARGETS = [
  { value: 'jpg',  label: 'JPG',  mime: 'image/jpeg', quality: true },
  { value: 'png',  label: 'PNG',  mime: 'image/png' },
  { value: 'tif',  label: 'TIF',  mime: 'image/tiff' },
  { value: 'pdf',  label: 'PDF',  mime: 'application/pdf' },
  { value: 'webp', label: 'WebP', mime: 'image/webp', quality: true },
];
const WN_CONVERT_IMG_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic', 'heif', 'tif', 'tiff'];
const WN_CONVERT_PDF_DPI  = 200;   // 図面の細線と寸法文字がつぶれない解像度

function wnConvertExt(fileName) {
  const m = /\.([^.]+)$/.exec(fileName || '');
  const ext = m ? m[1].toLowerCase() : '';
  return { jpeg: 'jpg', tiff: 'tif' }[ext] || ext;
}

/* 'ok' = 変換できる / 'same' = すでにその形式 / 'unsupported' = 対象外 */
function wnConvertState(fileName, target) {
  const ext = wnConvertExt(fileName);
  if (ext !== 'pdf' && !WN_CONVERT_IMG_EXTS.includes(ext)) return 'unsupported';
  return ext === target ? 'same' : 'ok';
}

/* 1枚の canvas に載せてよい画素数。iOS は約1670万画素を超えると真っ白になる */
function wnConvertMaxPixels() {
  return wnIsMobileDevice() ? 16e6 : 60e6;
}

function wnConvertCanvas(w, h, white) {
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w));
  cv.height = Math.max(1, Math.round(h));
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (white) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height); }
  return cv;
}

function wnConvertLoadImage(blob) {
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload  = () => resolve(img);
    img.onerror = () => reject(new Error('この画像はブラウザで開けません'));
    img.src = url;
  }).finally(() => setTimeout(() => URL.revokeObjectURL(url), 60_000));
}

/* ファイルを1ページずつ canvas にして cb(canvas, ページ番号, 全ページ数, dpi) に渡す */
async function wnConvertEachPage(ext, buf, target, cb) {
  const maxPx = wnConvertMaxPixels();

  if (ext === 'pdf') {
    if (typeof pdfjsLib === 'undefined') throw new Error('PDFの部品を読み込めませんでした');
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument({
      data: buf,
      cMapUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/cmaps/', cMapPacked: true,
    }).promise;
    try {
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(WN_CONVERT_PDF_DPI / 72, Math.sqrt(maxPx / (base.width * base.height)));
        const viewport = page.getViewport({ scale });
        const cv = wnConvertCanvas(viewport.width, viewport.height, true);
        await page.render({ canvasContext: cv.getContext('2d'), viewport }).promise;
        await cb(cv, i, pdf.numPages, scale * 72);
        cv.width = cv.height = 0;
        page.cleanup();
      }
    } finally {
      pdf.destroy();
    }
    return;
  }

  if (ext === 'tif') {
    await wnLoadTiffLib();
    const ifds  = UTIF.decode(buf);
    let pages = ifds.filter(i => i.t256 && i.t257);
    /* 縮小版（サムネイル用）のページは NewSubfileType の1ビット目が立つ。本体ではないので除く */
    const full = pages.filter(i => !((i.t254?.[0] ?? 0) & 1));
    if (full.length) pages = full;
    if (!pages.length) throw new Error('TIFの画像が見つかりません');
    for (let i = 0; i < pages.length; i++) {
      const cv  = wnTiffPageToCanvas(buf, pages[i], ifds);
      const r0  = pages[i].t282?.[0];           // 分数のまま [分子, 分母] で来ることがある
      const res = Array.isArray(r0) ? r0[0] / r0[1] : Number(r0);
      const cm  = pages[i].t296?.[0] === 3;
      await cb(cv, i + 1, pages.length, res > 1 ? res * (cm ? 2.54 : 1) : 96);
      cv.width = cv.height = 0;
      delete pages[i].data;
    }
    return;
  }

  let blob = new Blob([buf], ext === 'svg' ? { type: 'image/svg+xml' } : {});
  let img;
  try {
    img = await wnConvertLoadImage(blob);
  } catch (e) {
    /* HEIC は Safari 以外の <img> で開けない */
    if (!['heic', 'heif'].includes(ext) || typeof heic2any === 'undefined') throw e;
    const out = await heic2any({ blob: new Blob([buf], { type: 'image/heic' }), toType: 'image/jpeg', quality: 0.95 });
    img = await wnConvertLoadImage(Array.isArray(out) ? out[0] : out);
  }
  const w = img.naturalWidth || 1600, h = img.naturalHeight || 1200;
  const s = wnIsMobileDevice() ? Math.min(1, Math.sqrt(maxPx / (w * h))) : 1;
  /* 透過を持てる PNG / WebP 以外は背景を白にする（黒くなるのを防ぐ） */
  const cv = wnConvertCanvas(w * s, h * s, !['png', 'webp'].includes(target));
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  await cb(cv, 1, 1, 96);
  cv.width = cv.height = 0;
}

async function wnCanvasToImageBlob(cv, target, quality) {
  const mime = WN_CONVERT_TARGETS.find(t => t.value === target).mime;
  const blob = await new Promise(r => cv.toBlob(r, mime, quality));
  if (!blob) throw new Error('画像を書き出せませんでした（サイズが大きすぎる可能性があります）');
  /* Safari は WebP を書き出せず、黙って PNG を返す。拡張子と中身がずれるので止める */
  if (blob.type !== mime) throw new Error(`このブラウザは${target.toUpperCase()}の書き出しに対応していません`);
  return blob;
}

/* 1ファイルを変換して [{ name, blob }] を返す。
   TIF・PDF は複数ページでも1ファイル、JPG・PNG・WebP は1ページ1ファイルになる。
   onPage(ページ番号, 全ページ数) は各ページの処理前に呼ぶ。例外を投げれば中断できる */
async function wnConvertFile(fileName, buf, target, { quality = 0.8, onPage } = {}) {
  const ext  = wnConvertExt(fileName);
  const base = (fileName || 'file').replace(/\.[^.]+$/, '');
  const out  = [];
  const tiffPages = [];
  let doc = null;
  if (target === 'pdf') {
    if (typeof PDFLib === 'undefined') throw new Error('PDFの部品を読み込めませんでした');
    doc = await PDFLib.PDFDocument.create();
  }

  await wnConvertEachPage(ext, buf, target, async (cv, n, total, dpi) => {
    await onPage?.(n, total);
    if (target === 'tif') {
      tiffPages.push(wnTiffEncodePage(cv, dpi));
    } else if (target === 'pdf') {
      /* 一覧の「結合」と同じ仕上がり（A4・画像の向きに合わせる・余白約10mm） */
      const jpg = await wnCanvasToImageBlob(cv, 'jpg', 0.92);
      const img = await doc.embedJpg(await jpg.arrayBuffer());
      const [pw, ph] = cv.width > cv.height ? [841.89, 595.28] : [595.28, 841.89];
      const s = Math.min((pw - 56) / cv.width, (ph - 56) / cv.height);
      const dw = cv.width * s, dh = cv.height * s;
      doc.addPage([pw, ph]).drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
    } else {
      const suffix = total > 1 ? `_p${String(n).padStart(3, '0')}` : '';
      out.push({ name: `${base}${suffix}.${target}`, blob: await wnCanvasToImageBlob(cv, target, quality) });
    }
  });

  if (target === 'tif') out.push({ name: `${base}.tif`, blob: wnTiffBuild(tiffPages) });
  if (target === 'pdf') out.push({ name: `${base}.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }) });
  return out;
}

/* ── TIFF の書き出し ──
   ブラウザの canvas は TIFF を書き出せないので自前で作る。
   可逆の LZW 圧縮（ほぼすべての閲覧ソフトが対応）。白黒・グレーだけのページは
   1画素1バイトのグレースケールにして容量を約1/3にする。 */
const WN_TIFF_STRIP_ROWS = 256;

function wnTiffEncodePage(cv, dpi) {
  const w = cv.width, h = cv.height;
  const ctx = cv.getContext('2d');
  let gray = true;
  for (let y = 0; y < h && gray; y += WN_TIFF_STRIP_ROWS) {
    const d = ctx.getImageData(0, y, w, Math.min(WN_TIFF_STRIP_ROWS, h - y)).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] !== d[i + 1] || d[i] !== d[i + 2]) { gray = false; break; }
    }
  }
  const spp = gray ? 1 : 3;
  const strips = [];
  for (let y = 0; y < h; y += WN_TIFF_STRIP_ROWS) {
    const rows = Math.min(WN_TIFF_STRIP_ROWS, h - y);
    const d = ctx.getImageData(0, y, w, rows).data;
    const raw = new Uint8Array(w * rows * spp);
    if (gray) for (let i = 0, o = 0; i < d.length; i += 4) raw[o++] = d[i];
    else for (let i = 0, o = 0; i < d.length; i += 4) { raw[o++] = d[i]; raw[o++] = d[i + 1]; raw[o++] = d[i + 2]; }
    strips.push(wnLzwEncode(raw));
  }
  return { w, h, spp, dpi: Math.max(1, Math.round(dpi || 96)), strips };
}

/* TIFF 方式の LZW（MSB から詰める・符号長は1つ早く伸ばす） */
const wnLzwTable = { tab: null, gen: 0 };
function wnLzwEncode(src) {
  const st = wnLzwTable;
  if (!st.tab) st.tab = new Uint32Array(4096 * 256);
  const tab = st.tab;
  /* 表の消去は重いので、世代番号が合う項目だけを有効とみなす */
  const nextGen = () => { if (++st.gen >= 1048575) { tab.fill(0); st.gen = 1; } };
  nextGen();

  const out = new Uint8Array(Math.ceil(src.length * 1.6) + 64);
  let op = 0, acc = 0, bits = 0, width = 9, next = 258;
  const emit = code => {
    acc = (acc << width) | code;
    bits += width;
    while (bits >= 8) { bits -= 8; out[op++] = (acc >>> bits) & 255; }
    acc &= (1 << bits) - 1;
  };
  const grow = () => {
    if (next === 4094) { emit(256); nextGen(); width = 9; next = 258; }
    else if (next === 512 || next === 1024 || next === 2048) width++;
  };

  emit(256);
  let cur = src[0];
  for (let i = 1; i < src.length; i++) {
    const k = src[i], key = cur * 256 + k, v = tab[key];
    if ((v >>> 12) === st.gen) { cur = v & 4095; continue; }
    emit(cur);
    tab[key] = st.gen * 4096 + next;
    next++;
    grow();
    cur = k;
  }
  emit(cur);
  next++;
  grow();
  emit(257);
  if (bits > 0) out[op++] = (acc << (8 - bits)) & 255;
  return out.slice(0, op);
}

function wnTiffBuild(pages) {
  const parts = [];
  let pos = 8;
  const push = u8 => { parts.push(u8); pos += u8.length; if (pos & 1) { parts.push(new Uint8Array(1)); pos++; } };

  /* 各ページの画像データ → 最後に IFD をまとめて置く */
  pages.forEach(p => {
    p.offsets = p.strips.map(s => { const at = pos; push(s); return at; });
    p.counts  = p.strips.map(s => s.length);
    p.strips  = null;
  });

  const firstIfd = pos;
  pages.forEach((p, idx) => {
    const n = p.offsets.length;
    const SHORT = 3, LONG = 4, RATIONAL = 5;
    const tags = [
      [254, LONG, [pages.length > 1 ? 2 : 0]],
      [256, LONG, [p.w]], [257, LONG, [p.h]],
      [258, SHORT, Array(p.spp).fill(8)],
      [259, SHORT, [5]],                       // LZW
      [262, SHORT, [p.spp === 1 ? 1 : 2]],     // 0=黒のグレー / RGB
      [273, LONG, p.offsets],
      [277, SHORT, [p.spp]],
      [278, LONG, [WN_TIFF_STRIP_ROWS]],
      [279, LONG, p.counts],
      [282, RATIONAL, [p.dpi, 1]], [283, RATIONAL, [p.dpi, 1]],
      [284, SHORT, [1]], [296, SHORT, [2]],
      [297, SHORT, [idx, pages.length]],
    ];
    const head = 2 + tags.length * 12 + 4;
    const size = ([, type, v]) => v.length * (type === SHORT ? 2 : 4);
    const extra = tags.reduce((s, t) => s + (size(t) > 4 ? size(t) + (size(t) & 2) : 0), 0);
    const buf = new ArrayBuffer(head + extra);
    const dv = new DataView(buf);
    dv.setUint16(0, tags.length, true);
    let ep = head;
    tags.forEach((t, i) => {
      const [tag, type, v] = t, at = 2 + i * 12;
      dv.setUint16(at, tag, true);
      dv.setUint16(at + 2, type, true);
      dv.setUint32(at + 4, type === RATIONAL ? v.length / 2 : v.length, true);
      let vp = at + 8;
      if (size(t) > 4) { dv.setUint32(vp, pos + ep, true); vp = ep; ep += size(t) + (size(t) & 2); }
      v.forEach((x, j) => type === SHORT ? dv.setUint16(vp + j * 2, x, true) : dv.setUint32(vp + j * 4, x, true));
    });
    dv.setUint32(head - 4, idx < pages.length - 1 ? pos + buf.byteLength : 0, true);
    push(new Uint8Array(buf));
  });

  const header = new Uint8Array(8);
  const hv = new DataView(header.buffer);
  hv.setUint16(0, 0x4949, true);
  hv.setUint16(2, 42, true);
  hv.setUint32(4, firstIfd, true);
  return new Blob([header, ...parts], { type: 'image/tiff' });
}
