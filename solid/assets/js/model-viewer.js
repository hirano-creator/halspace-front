'use strict';
/* 3Dモデル（STL / STEP）の表示。SolidWorks の「エッジ付きシェーディング」に近い見た目にする。

   使い方: SolidModelViewer.open(container, geometry, { toolbar })   ※ THREE と OrbitControls を先に読んでおく
   - グレーの立体 ＋ 角の稜線だけを黒い線で描く（STL の三角形の分割線は出さない）
   - 明るいグラデーション背景、遠近なしの平行投影、左下に座標軸
   - 等角・正面・上面・右側面の切り替え
   STL は面ごとにばらばらの三角形で届くので、そのままだと円筒がカクカクに見える。
   隣り合う面の角度が小さいところだけ法線をならして、曲面はなめらかに、角はくっきり見せる */
const SolidModelViewer = (() => {
  const CREASE_DEG = 30;              // これより急な折れ目は「角」として扱う（線を引く・法線をならさない）
  const MAX_SMOOTH_TRIS = 1500000;    // これより細かいモデルはならし処理を省く（待ち時間が長くなるため）
  const MAX_EDGE_TRIS   = 3000000;

  /* 三角形がばらばらのジオメトリ（STL）に、折れ目を残した法線を付ける */
  function creasedNormals(THREE, geo) {
    const pos = geo.attributes.position.array, vcount = pos.length / 3, tcount = vcount / 3;
    const fn = new Float32Array(tcount * 3), fa = new Float32Array(tcount * 3);
    for (let t = 0; t < tcount; t++) {
      const i = t * 9;
      const ax = pos[i + 3] - pos[i], ay = pos[i + 4] - pos[i + 1], az = pos[i + 5] - pos[i + 2];
      const bx = pos[i + 6] - pos[i], by = pos[i + 7] - pos[i + 1], bz = pos[i + 8] - pos[i + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz) || 1;
      fa[t * 3] = nx; fa[t * 3 + 1] = ny; fa[t * 3 + 2] = nz;                 // 面積で重み付けした法線
      fn[t * 3] = nx / len; fn[t * 3 + 1] = ny / len; fn[t * 3 + 2] = nz / len;
    }
    geo.computeBoundingBox();
    const size = geo.boundingBox.getSize(new THREE.Vector3());
    const inv = 1 / ((Math.max(size.x, size.y, size.z) || 1) * 1e-5);
    /* 同じ位置の頂点をまとめる */
    const ids = new Map(), groups = [], vid = new Int32Array(vcount);
    for (let v = 0; v < vcount; v++) {
      const key = Math.round(pos[v * 3] * inv) + ',' + Math.round(pos[v * 3 + 1] * inv) + ',' + Math.round(pos[v * 3 + 2] * inv);
      let id = ids.get(key);
      if (id === undefined) { id = groups.length; ids.set(key, id); groups.push([]); }
      groups[id].push(v); vid[v] = id;
    }
    const cos = Math.cos(CREASE_DEG * Math.PI / 180), out = new Float32Array(pos.length);
    for (let v = 0; v < vcount; v++) {
      const t = (v / 3 | 0) * 3, g = groups[vid[v]];
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < g.length; k++) {
        const t2 = (g[k] / 3 | 0) * 3;
        if (fn[t] * fn[t2] + fn[t + 1] * fn[t2 + 1] + fn[t + 2] * fn[t2 + 2] >= cos) { x += fa[t2]; y += fa[t2 + 1]; z += fa[t2 + 2]; }
      }
      const len = Math.hypot(x, y, z) || 1;
      out[v * 3] = x / len; out[v * 3 + 1] = y / len; out[v * 3 + 2] = z / len;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  }

  /* 角の線を作る。three.js の EdgesGeometry は「相手の三角形が見つからない辺」も全部線にするので、
     頂点がぴったり揃っていないところ（面の境目の T 字つなぎなど）で三角形の分割線が模様のように出てしまう。
     - STEP（geometry.userData.faceIds あり）: 元の CAD の面と面の境目だけを線にする
     - STL: 2枚の三角形が CREASE_DEG より急に折れている辺だけを線にし、相手のいない辺は描かない */
  function featureEdges(THREE, geo, creaseDeg = CREASE_DEG) {
    const pos = geo.attributes.position.array, vcount = pos.length / 3;
    const index = geo.index ? geo.index.array : null;
    const tcount = (index ? index.length : vcount) / 3;
    const faceIds = geo.userData && geo.userData.faceIds && geo.userData.faceIds.length === tcount ? geo.userData.faceIds : null;
    const vert = (t, k) => index ? index[t * 3 + k] : t * 3 + k;

    /* 同じ位置の頂点を1つにまとめる（モデルの大きさに対する比率で丸める） */
    geo.computeBoundingBox();
    const size = geo.boundingBox.getSize(new THREE.Vector3());
    const inv = 1 / ((Math.max(size.x, size.y, size.z) || 1) * 1e-5);
    const ids = new Map(), vid = new Int32Array(vcount);
    for (let v = 0; v < vcount; v++) {
      const key = Math.round(pos[v * 3] * inv) + ',' + Math.round(pos[v * 3 + 1] * inv) + ',' + Math.round(pos[v * 3 + 2] * inv);
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      vid[v] = id;
    }
    const n = ids.size;

    let fn = null;
    if (!faceIds) {
      fn = new Float32Array(tcount * 3);
      for (let t = 0; t < tcount; t++) {
        const a = vert(t, 0) * 3, b = vert(t, 1) * 3, c = vert(t, 2) * 3;
        const ax = pos[b] - pos[a], ay = pos[b + 1] - pos[a + 1], az = pos[b + 2] - pos[a + 2];
        const bx = pos[c] - pos[a], by = pos[c + 1] - pos[a + 1], bz = pos[c + 2] - pos[a + 2];
        const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const len = Math.hypot(nx, ny, nz) || 1;
        fn[t * 3] = nx / len; fn[t * 3 + 1] = ny / len; fn[t * 3 + 2] = nz / len;
      }
    }
    const cos = Math.cos(creaseDeg * Math.PI / 180);
    const open = new Map();   // まだ相手が見つかっていない辺 → [三角形, 頂点a, 頂点b]
    const out = [];
    const push = (a, b) => out.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
    for (let t = 0; t < tcount; t++) {
      for (let k = 0; k < 3; k++) {
        const a = vert(t, k), b = vert(t, (k + 1) % 3);
        const ia = vid[a], ib = vid[b];
        if (ia === ib) continue;                       // つぶれた三角形の辺
        const key = ia < ib ? ia * n + ib : ib * n + ia;
        const o = open.get(key);
        if (!o) { open.set(key, [t, a, b]); continue; }
        open.delete(key);
        const t2 = o[0];
        const draw = faceIds
          ? faceIds[t] !== faceIds[t2]
          : fn[t * 3] * fn[t2 * 3] + fn[t * 3 + 1] * fn[t2 * 3 + 1] + fn[t * 3 + 2] * fn[t2 * 3 + 2] < cos;
        if (draw) push(a, b);
      }
    }
    /* 相手のいない辺: STEP では面の外周（境目の T 字つなぎ・穴の縁）なので描く。STL では分割線の可能性が高いので描かない */
    if (faceIds) open.forEach(o => push(o[1], o[2]));

    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    return eg;
  }

  /* occt-import-js の結果を1つのジオメトリにまとめる。三角形ごとに元の CAD の面番号を userData.faceIds に残す */
  function fromOcct(THREE, result) {
    const positions = [], normals = [], indices = [], faces = [];
    let offset = 0, faceBase = 0;
    for (const m of (result.meshes || [])) {
      const pos = m.attributes?.position?.array || [];
      const nor = m.attributes?.normal?.array || [];
      const idx = m.index?.array || [];
      for (const v of pos) positions.push(v);
      for (const v of nor) normals.push(v);
      for (const i of idx) indices.push(i + offset);
      const tri = idx.length / 3, fid = new Array(tri).fill(-1);
      (m.brep_faces || []).forEach((f, j) => { for (let t = f.first; t <= f.last && t < tri; t++) fid[t] = faceBase + j; });
      for (let t = 0; t < tri; t++) faces.push(fid[t] < 0 ? -1 - faceBase : fid[t]);   // 面の情報が無い三角形は部品ごとに1つの面扱い
      faceBase += (m.brep_faces || []).length + 1;
      offset += pos.length / 3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (normals.length === positions.length) geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    if (indices.length) geo.setIndex(indices);
    /* 面の情報が全部の部品にあるときだけ使う（無ければ STL と同じく折れ目の角度で線を引く） */
    const meshes = (result.meshes || []).filter(m => (m.index?.array || []).length);
    if (meshes.length && meshes.every(m => (m.brep_faces || []).length)) geo.userData.faceIds = Int32Array.from(faces);
    return geo;
  }

  function label(THREE, text, color) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.font = '700 44px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = color;
    ctx.fillText(text, 32, 34);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    s.scale.set(.5, .5, 1);
    return s;
  }

  function open(container, geometry, { toolbar } = {}) {
    const THREE = window.THREE;
    const tris = (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3;

    if (!geometry.index && tris <= MAX_SMOOTH_TRIS) creasedNormals(THREE, geometry);
    else if (!geometry.attributes.normal) geometry.computeVertexNormals();

    const scene = new THREE.Scene();
    container.style.background = 'linear-gradient(#b9c6d4, #eef2f6 70%, #f7f9fb)';
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    container.appendChild(renderer.domElement);

    /* 立体。線と重なってちらつかないよう、面をわずかに奥へずらす */
    const mesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
      /* つやは弱めにする（強いと、正面を向いた面が真っ白に飛んで穴や段差が見えなくなる） */
      color: 0xb4bcc8, specular: 0x0c0c0c, shininess: 12, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }));
    scene.add(mesh);
    let edges = null;
    if (tris <= MAX_EDGE_TRIS) {
      edges = new THREE.LineSegments(featureEdges(THREE, geometry), new THREE.LineBasicMaterial({ color: 0x1b1f24 }));
      scene.add(edges);
    }

    const box = new THREE.Box3().setFromObject(mesh);
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;

    /* 平行投影。光はカメラに付けて、どの向きから見ても同じ明るさにする */
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, radius * .01, radius * 40);
    scene.add(camera);
    scene.add(new THREE.AmbientLight(0xffffff, .42));
    const key = new THREE.DirectionalLight(0xffffff, .6); key.position.set(.4, .5, 1);
    const fill = new THREE.DirectionalLight(0xffffff, .3); fill.position.set(-1, .8, .4);
    /* 光の向き先(target)もカメラに付ける。付けないと原点を向いたままになり、2つの光が同じ向きに重なって面が白く飛ぶ */
    [key, fill].forEach(l => { camera.add(l); camera.add(l.target); });

    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = .12;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };   // 中ボタンでも回せる（SolidWorks と同じ）
    controls.zoomSpeed = 1.2;

    let w = 1, h = 1;
    function frame() {
      w = container.clientWidth || 1; h = container.clientHeight || 1;
      const a = w / h, half = radius * 1.15;
      const top = a >= 1 ? half : half / a, right = a >= 1 ? half * a : half;
      camera.left = -right; camera.right = right; camera.top = top; camera.bottom = -top;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    }
    const VIEWS = {
      iso:   [1, 1, 1],
      front: [0, 0, 1],
      top:   [0, 1, 1e-4],        // 真上はカメラの上向きが決まらないので、ごくわずかに手前へ倒す
      right: [1, 0, 0],
    };
    function setView(name) {
      const d = new THREE.Vector3(...VIEWS[name]).normalize();
      camera.position.copy(center).addScaledVector(d, radius * 10);
      camera.zoom = 1; camera.updateProjectionMatrix();
      controls.target.copy(center);
      controls.update();
    }

    /* 左下の座標軸 */
    const triScene = new THREE.Scene(), triCam = new THREE.OrthographicCamera(-1.7, 1.7, 1.7, -1.7, .1, 20);
    [[1, 0, 0, '#d92b2b', 'X'], [0, 1, 0, '#1f9d3a', 'Y'], [0, 0, 1, '#2456d6', 'Z']].forEach(([x, y, z, col, name]) => {
      const dir = new THREE.Vector3(x, y, z);
      triScene.add(new THREE.ArrowHelper(dir, new THREE.Vector3(), 1, col, .3, .16));
      const l = label(THREE, name, col); l.position.copy(dir).multiplyScalar(1.3); triScene.add(l);
    });

    if (toolbar) {
      toolbar.innerHTML = `
        <button class="tb-btn" data-view="iso"><i class="fa-solid fa-cube"></i> 等角</button>
        <button class="tb-btn" data-view="front">正面</button>
        <button class="tb-btn" data-view="top">上面</button>
        <button class="tb-btn" data-view="right">右側面</button>
        <div class="tb-sep"></div>
        <button class="tb-btn" data-edges title="角の線を表示／隠す"><i class="fa-solid fa-border-all"></i> エッジ</button>
        <div class="tb-sep"></div>
        <span style="font-size:11px;color:var(--muted);">
          <i class="fa-solid fa-circle-info"></i> 左／中ドラッグ: 回転 ・ 右ドラッグ: 移動 ・ ホイール: ズーム
        </span>`;
      toolbar.classList.add('visible');
      toolbar.onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.view) setView(b.dataset.view);
        else if (edges) { edges.visible = !edges.visible; b.style.opacity = edges.visible ? 1 : .5; }
      };
      if (!edges) toolbar.querySelector('[data-edges]').style.display = 'none';
    }

    frame(); setView('iso');
    const ro = new ResizeObserver(frame);
    ro.observe(container);

    /* 描くたびに呼ぶ処理（What'sNo の寸法表示が、3Dの動きに合わせて線と数字を置き直すのに使う） */
    const frameHooks = [];
    let raf = 0, dead = false;
    const dir = new THREE.Vector3();
    (function loop() {
      if (dead) return;
      raf = requestAnimationFrame(loop);
      controls.update();
      renderer.clear();
      renderer.setViewport(0, 0, w, h);
      renderer.render(scene, camera);
      for (let i = 0; i < frameHooks.length; i++) frameHooks[i](w, h);
      const s = Math.min(110, Math.max(70, Math.min(w, h) * .16));
      renderer.clearDepth();
      renderer.setViewport(6, 6, s, s);
      dir.copy(camera.position).sub(controls.target).normalize();
      triCam.position.copy(dir).multiplyScalar(6); triCam.quaternion.copy(camera.quaternion);
      renderer.render(triScene, triCam);
    })();

    /* サムネイル用の静止画（What'sNo の一覧で使う）。座標軸は入れず、背景のグラデーションを焼き込む。
       WebGL の描画内容は次の表示更新で消えるので、描いた直後に同じ処理の中で写し取る */
    function snapshot() {
      renderer.clear();
      renderer.setViewport(0, 0, w, h);
      renderer.render(scene, camera);
      const src = renderer.domElement;
      const out = document.createElement('canvas');
      out.width = src.width; out.height = src.height;
      const ctx = out.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, 0, out.height);
      g.addColorStop(0, '#b9c6d4'); g.addColorStop(.7, '#eef2f6'); g.addColorStop(1, '#f7f9fb');
      ctx.fillStyle = g; ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(src, 0, 0);
      return out;
    }

    return {
      setView,
      snapshot,
      ctx: { THREE, scene, camera, controls, renderer, mesh, edges, center, radius },
      onFrame(fn) { frameHooks.push(fn); },
      destroy() { dead = true; cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); renderer.dispose(); renderer.domElement.remove(); },
    };
  }

  return { open, featureEdges, fromOcct };
})();
