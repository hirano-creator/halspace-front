'use strict';
/* ファイル一覧のサムネイル（PDF / STL / STEP）

   - 画像はブラウザで作り、POST /files/{id}/thumb で R2 に保存する（サーバーでは描かない）。
     一覧 API は thumb_url に署名付き URL を返すので、表示に API の往復は増えない
   - 作るきっかけは2つ
       1) アップロード直後: 手元の File から作る（ダウンロードが要らない）
       2) 一覧を開いたとき: まだ無いファイルが画面に入ったら、本体を取ってきて作る
   - 作るのは PC（マウス操作の端末）だけ・30MB まで。スマホは表示だけ（STEP の解析でメモリが足りなくなるため）
   - 3D PDF（PRC/U3D）は 3D 部分を描けないので作らない。thumb_url='none' の印を付けて、作り直しに行かない
   - 先に保存されたものを正とする（API が上書きしない）。作り方を変えても既存の画像は変わらない */
const FileThumbs = (() => {
  const EXTS = ['pdf', 'stl', 'stp', 'step'];
  const MAX_BYTES = 30 * 1024 * 1024;
  const OUT = 160;                       // 保存する画像の一辺(px)。表示は 68px なので高解像度画面でも足りる
  /* 作り方の版。描き方を変えたら上げる（API は版が上がったときだけ上書きを受け付ける）。
     3D: 2 = 灰色の立体＋輪郭線（CAD のシェーディング表示）。1 は青一色だった */
  const VER = { pdf: 1, stl: 2, stp: 2, step: 2 };
  const BG = '#f4f6fa';
  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const THREE_BASE = 'https://cdn.jsdelivr.net/npm/three@0.128.0/';
  const OCCT = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.21/dist/occt-import-js.js';

  const canGenerate = window.matchMedia('(pointer: fine)').matches;
  const urlCache = new Map();            // id → { url, at }  再描画のたびに署名 URL が変わって読み直すのを防ぐ
  const busy = new Set();                // 作成中・作成済み（同じファイルを二重に作らない）
  const queue = [];
  let running = false;

  const extOf = name => String(name || '').split('.').pop().toLowerCase();
  const isTarget = f => EXTS.includes(extOf(f.file_name));
  const needVer = f => VER[extOf(f.file_name)] || 1;
  /* まだ無い、または古い版の画像（'none' は作り直さない） */
  const isStale = f => !f.thumb_url || (f.thumb_url !== 'none' && (f.thumb_ver || 1) < needVer(f));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function stableUrl(f) {
    const u = f.thumb_url;
    const hit = urlCache.get(f.id);
    // この画面で作った直後は、取り直した一覧にまだ thumb_url が無いことがある
    if (hit && Date.now() - hit.at < 5 * 3600 * 1000) return hit.url;
    if (!u || u === 'none') return null;
    urlCache.set(f.id, { url: u, at: Date.now() });
    return u;
  }

  function imgHtml(url, name) {
    return `<img class="file-thumb-img" src="${esc(url)}" alt="" loading="lazy" decoding="async"
                 onerror="this.parentNode.classList.add('is-broken');this.remove();" title="${esc(name)}">`;
  }

  /* 一覧の行のアイコン部分。対象外のファイルは従来のアイコンだけ */
  function slot(f, iconHtml) {
    if (!isTarget(f)) return iconHtml;
    const url = stableUrl(f);
    return `<span class="file-thumb-slot${url ? ' has-thumb' : ''}" data-thumb-id="${f.id}">${url ? imgHtml(url, f.file_name) : ''}<span class="file-thumb-icon">${iconHtml}</span></span>`;
  }

  function applyToDom(id, url, name) {
    urlCache.set(id, { url, at: Date.now(), fresh: true });
    document.querySelectorAll(`.file-thumb-slot[data-thumb-id="${id}"]`).forEach(el => {
      el.querySelector('.file-thumb-img')?.remove();   // 古い版の画像は差し替える
      el.insertAdjacentHTML('afterbegin', imgHtml(url, name));
      el.classList.add('has-thumb');
    });
  }

  /* ── 保存 ── */
  async function save(f, blob) {
    const token = sessionStorage.getItem('space_token');
    const fd = new FormData();
    if (blob) fd.append('thumb', blob, 'thumb.jpg'); else fd.append('none', '1');
    fd.append('ver', String(needVer(f)));
    const res = await fetch(`${API_BASE}/files/${f.id}/thumb`, {
      method: 'POST',
      headers: { 'Accept': 'application/json', ...(token ? { 'Authorization': `Bearer ${token}` } : {}) },
      body: fd,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    f.thumb_url = data.thumb_url;
    f.thumb_ver = data.thumb_ver;
    if (data.thumb_url && data.thumb_url !== 'none') applyToDom(f.id, data.thumb_url, f.file_name);
  }

  /* ── 順番に1件ずつ作る（WebGL・WASM を同時に何本も動かさない） ── */
  function enqueue(job) {
    if (busy.has(job.f.id)) return;
    busy.add(job.f.id);
    queue.push(job);
    pump();
  }
  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const job = queue.shift();
      try {
        const buf = job.buf ? await job.buf() : await fetchBody(job.f);
        let blob = null;
        try {
          blob = await render(job.f, buf);
        } catch (err) {
          // 読めないデータ（壊れた・非対応の中身）。作り直しに行かないよう「なし」で保存する
          console.warn('[thumbs] 作成できませんでした:', job.f.file_name, err?.message ?? err);
        }
        await save(job.f, blob);
      } catch (err) {
        // 通信の失敗は印を付けない（次に開いたときにまた作る）
        console.warn('[thumbs] 保存できませんでした:', job.f.file_name, err?.message ?? err);
        busy.delete(job.f.id);
      }
      await new Promise(r => setTimeout(r, 50));
    }
    running = false;
  }

  async function fetchBody(f) {
    const token = sessionStorage.getItem('space_token');
    const res = await fetch(`${API_BASE}/files/${f.id}/view`, {
      headers: { 'Accept': '*/*', ...(token ? { 'Authorization': `Bearer ${token}` } : {}) },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let body = res;
    if ((res.headers.get('Content-Type') || '').includes('application/json')) {
      const { url } = await res.json();
      body = await fetch(url);
      if (!body.ok) throw new Error(`HTTP ${body.status}`);
    }
    return body.arrayBuffer();
  }

  /* ── 描画 ── */
  async function render(f, buf) {
    const ext = extOf(f.file_name);
    if (ext === 'pdf') {
      if (/\/Subtype\s*\/(?:PRC|U3D|3D)[^A-Za-z]/.test(new TextDecoder('latin1').decode(buf))) {
        return null;   // 3D PDF は作らない
      }
      return renderPdf(buf);
    }
    return render3d(ext, buf);
  }

  const scripts = {};
  function loadScript(src) {
    return scripts[src] || (scripts[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { delete scripts[src]; reject(new Error('ライブラリの読み込みに失敗しました: ' + src)); };
      document.head.appendChild(s);
    }));
  }

  function toJpeg(canvas) {
    return new Promise((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('画像にできませんでした'))), 'image/jpeg', 0.85));
  }

  /* 大きく描いたものを半分ずつ縮める（一度に縮めると図面の細い線が消える） */
  function shrinkTo(src) {
    let cur = src;
    while (Math.max(cur.width, cur.height) > OUT * 2) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(cur.width / 2));
      c.height = Math.max(1, Math.round(cur.height / 2));
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(cur, 0, 0, c.width, c.height);
      cur = c;
    }
    const out = document.createElement('canvas');
    out.width = out.height = OUT;
    const ctx = out.getContext('2d');
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, OUT, OUT);
    ctx.imageSmoothingQuality = 'high';
    const s = OUT / Math.max(cur.width, cur.height);
    const w = cur.width * s, h = cur.height * s;
    ctx.drawImage(cur, (OUT - w) / 2, (OUT - h) / 2, w, h);
    return out;
  }

  async function renderPdf(buf) {
    if (typeof pdfjsLib === 'undefined') await loadScript(PDFJS);
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    try {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = (OUT * 4) / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      return toJpeg(shrinkTo(c));
    } finally {
      doc.destroy();
    }
  }

  let occtPromise = null;
  let gl = null;   // WebGL の描画器は1つを使い回す（作りすぎるとブラウザが古いものを捨てる）

  async function render3d(ext, buf) {
    if (!window.THREE) await loadScript(THREE_BASE + 'build/three.min.js');
    const THREE = window.THREE;
    let geometry;
    if (ext === 'stl') {
      if (!THREE.STLLoader) await loadScript(THREE_BASE + 'examples/js/loaders/STLLoader.js');
      geometry = new THREE.STLLoader().parse(buf);
    } else {
      if (typeof occtimportjs === 'undefined') await loadScript(OCCT);
      occtPromise = occtPromise || occtimportjs();
      const occt = await occtPromise;
      const result = occt.ReadStepFile(new Uint8Array(buf), null);
      if (!result?.success && !(result?.meshes || []).length) throw new Error('STEPを読めませんでした');
      geometry = occtToGeometry(THREE, result);
    }
    if (!geometry.attributes.position || !geometry.attributes.position.count) throw new Error('形状がありません');

    const SIZE = OUT * 2;
    if (!gl) {
      gl = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      gl.setPixelRatio(1);
      gl.setSize(SIZE, SIZE);
    }
    /* CAD の「シェーディング＋エッジ表示」に寄せる: 灰色の立体に、面の折れ目だけ濃い線を引く */
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BG);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f98, 0.65));

    geometry.computeVertexNormals();
    const mat = new THREE.MeshPhongMaterial({
      color: 0xc3c8cf, specular: 0x333333, shininess: 35, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,   // 輪郭線が面に埋もれないように
    });
    const mesh = new THREE.Mesh(geometry, mat);
    scene.add(mesh);
    const edgeGeo = new THREE.EdgesGeometry(geometry, 30);
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x2d3139 });
    scene.add(new THREE.LineSegments(edgeGeo, edgeMat));

    const box = new THREE.Box3().setFromObject(mesh);
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1;
    const camera = new THREE.PerspectiveCamera(35, 1, radius / 100, radius * 100);
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(35 / 2)) * 1.05;
    camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1.2).normalize().multiplyScalar(dist));
    camera.lookAt(center);
    // 光はカメラの斜め上から当てる（どの向きの部品でも手前の面が暗くならない）
    const key = new THREE.DirectionalLight(0xffffff, 0.75);
    key.position.copy(camera.position).add(new THREE.Vector3(0, radius, 0));
    key.target.position.copy(center);
    scene.add(key, key.target);

    gl.render(scene, camera);
    const c = document.createElement('canvas');
    c.width = c.height = SIZE;
    c.getContext('2d').drawImage(gl.domElement, 0, 0);

    geometry.dispose();
    mat.dispose();
    edgeGeo.dispose();
    edgeMat.dispose();
    return toJpeg(shrinkTo(c));
  }

  function occtToGeometry(THREE, result) {
    const positions = [], normals = [], indices = [];
    let offset = 0;
    for (const m of (result.meshes || [])) {
      const pos = m.attributes?.position?.array || [];
      const nor = m.attributes?.normal?.array || [];
      const idx = m.index?.array || [];
      for (const v of pos) positions.push(v);
      for (const n of nor) normals.push(n);
      for (const i of idx) indices.push(i + offset);
      offset += pos.length / 3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (normals.length === positions.length) geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    if (indices.length) geo.setIndex(indices);
    return geo;
  }

  /* ── 一覧を描いたあとに呼ぶ: まだ無いものを、画面に入ったときに作る ── */
  let observer = null;
  function fill(area, files) {
    if (!canGenerate || !area) return;
    const byId = new Map(files.map(f => [f.id, f]));
    observer = observer || new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (!en.isIntersecting) return;
        observer.unobserve(en.target);
        const f = en.target._thumbFile;
        if (f && isStale(f)) enqueue({ f });
      });
    }, { rootMargin: '200px' });
    area.querySelectorAll('.file-thumb-slot').forEach(el => {
      const f = byId.get(Number(el.dataset.thumbId));
      if (!f || !isStale(f) || busy.has(f.id) || urlCache.get(f.id)?.fresh || (f.file_size || 0) > MAX_BYTES) return;
      el._thumbFile = f;
      observer.observe(el);
    });
  }

  /* ── アップロード直後: 手元のファイルから作る ── */
  function fromLocal(record, file) {
    if (!canGenerate || !record?.id || !file || !isTarget(record) || file.size > MAX_BYTES) return;
    enqueue({ f: record, buf: () => file.arrayBuffer() });
  }

  return { slot, fill, fromLocal };
})();
window.FileThumbs = FileThumbs;
