/* 디어스 (Dearth) 3D — low-poly 테라포밍 프로토타입
   로컬 three.js r128 (lib/three.min.js) + GLTFExporter (lib/GLTFExporter.js) 사용.
   외부 네트워크 요청 없음. */
(function () {
  'use strict';

  // =====================================================================
  // 1. 유틸리티
  // =====================================================================
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));
  const rand = (a, b) => a + Math.random() * (b - a);
  const easeOutBack = (x) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  };
  const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
  const srgb = (hex) => new THREE.Color(hex).convertSRGBToLinear();
  const round4 = (v) => Math.round(v * 10000) / 10000;
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // =====================================================================
  // 2. 행성 노이즈 지형
  // =====================================================================
  const R = 2.0;                 // 행성 기본 반지름
  const TERRAIN_AMP = 0.52;      // 지형 높낮이 진폭
  const UP = new THREE.Vector3(0, 1, 0);

  function hash3(ix, iy, iz) {
    const n = Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7) * 43758.5453123;
    return n - Math.floor(n);
  }
  function fade(t) { return t * t * (3 - 2 * t); }
  function vnoise(x, y, z) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
    const c000 = hash3(ix, iy, iz), c100 = hash3(ix + 1, iy, iz);
    const c010 = hash3(ix, iy + 1, iz), c110 = hash3(ix + 1, iy + 1, iz);
    const c001 = hash3(ix, iy, iz + 1), c101 = hash3(ix + 1, iy, iz + 1);
    const c011 = hash3(ix, iy + 1, iz + 1), c111 = hash3(ix + 1, iy + 1, iz + 1);
    const x00 = c000 + (c100 - c000) * fx, x10 = c010 + (c110 - c010) * fx;
    const x01 = c001 + (c101 - c001) * fx, x11 = c011 + (c111 - c011) * fx;
    const y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
    return y0 + (y1 - y0) * fz;
  }
  function fbm(x, y, z, oct) {
    let a = 0.5, f = 1, s = 0, m = 0;
    for (let i = 0; i < oct; i++) {
      s += a * vnoise(x * f, y * f, z * f);
      m += a; a *= 0.5; f *= 2.03;
    }
    return s / m;
  }
  // dir: 단위 벡터 → 0..1 고도
  function elevation(dir) {
    const n1 = fbm(dir.x * 1.55 + 3.2, dir.y * 1.55 + 7.7, dir.z * 1.55 + 1.4, 4);
    const n2 = fbm(dir.x * 3.7 - 2.5, dir.y * 3.7 + 4.1, dir.z * 3.7 + 8.8, 3);
    let h = n1 * 0.74 + n2 * 0.26;
    h = (h - 0.5) * 2.55 + 0.5;
    return clamp(h, 0, 1);
  }
  function surfaceRadius(dir) {
    return R + (elevation(dir) - 0.5) * TERRAIN_AMP;
  }
  // 물 높이(0..1) → 바다 구면 반지름
  function waterRadius(lvl) {
    return R + (-0.34 + 0.36 * lvl);
  }
  function waterLevel(step) { return step / 4; }

  // =====================================================================
  // 3. 상태 · 저장
  // =====================================================================
  const W = { water: 25, green: 25, artifact: 30, cloud: 20 };
  const BATCH = [15, 15, 16, 16];         // 생명 심기 4회 = 62그루
  const CLOUD_COUNTS = [0, 7, 13, 20];    // 대기·구름 단계별 구름 수
  const TREE_FULL = 60;                   // 초록 물듦 100% 기준 나무 수
  const TREE_CAP = 220;
  const WALK_SPEED = 0.62;                // 표면 걷기 속도 (units/s)
  const STAGE_AWAKEN = 30;
  const STAGE_EARTH = 82;

  const state = {
    waterStep: 0, waterVisual: 0,
    greenPress: 0, greenVisual: 0,
    artifacts: 0, clouds: 0,
    trees: []           // { d:[x,y,z], s:scale, k:kind }
  };

  const K = {
    water: 'dearth.water', greens: 'dearth.greens', trees: 'dearth.trees',
    artifacts: 'dearth.artifacts', clouds: 'dearth.clouds'
  };
  const store = {
    get(key, def) {
      try {
        const v = localStorage.getItem(K[key]);
        if (v === null) return def;
        return JSON.parse(v);
      } catch (e) { return def; }
    },
    set(key, val) {
      try { localStorage.setItem(K[key], JSON.stringify(val)); } catch (e) { /* 저장 불가 환경 무시 */ }
    },
    clear() {
      try { Object.keys(K).forEach((k) => localStorage.removeItem(K[k])); } catch (e) { /* ignore */ }
    }
  };

  // =====================================================================
  // 4. 렌더러 · 씬 · 조명 · 별
  // =====================================================================
  const canvas = document.getElementById('gl');

  let renderer = null;
  const rendererOptions = [
    { canvas: canvas, antialias: true, alpha: true, powerPreference: 'high-performance' },
    { canvas: canvas, antialias: true, alpha: true },
    { canvas: canvas, antialias: false, alpha: true }
  ];
  for (let i = 0; i < rendererOptions.length && !renderer; i++) {
    try {
      renderer = new THREE.WebGLRenderer(rendererOptions[i]);
    } catch (e) {
      renderer = null;
    }
  }
  if (!renderer) {
    const msg = document.getElementById('toast');
    if (msg) { msg.textContent = '이 기기에서는 3D 화면을 열 수 없어요'; msg.classList.add('is-on'); }
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.05, 400);
  const dummyCam = new THREE.PerspectiveCamera();
  dummyCam.near = 0.05; dummyCam.far = 400;

  // 조명: 따뜻한 태양광 + 반구광 + 차가운 림라이트
  const sun = new THREE.DirectionalLight(srgb('#fff0d2'), 1.25);
  sun.position.set(-4.5, 3.4, 4.4);
  scene.add(sun);
  const hemi = new THREE.HemisphereLight(srgb('#8db4ff'), srgb('#3a2440'), 0.55);
  scene.add(hemi);
  const rimLight = new THREE.DirectionalLight(srgb('#7fa4ff'), 0.65);
  rimLight.position.set(4.0, -2.2, -4.6);
  scene.add(rimLight);
  const amb = new THREE.AmbientLight(srgb('#5a5f95'), 0.3);
  scene.add(amb);

  // 텍스처(캔버스로 생성)
  function radialTexture(size, stops) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    stops.forEach((s) => g.addColorStop(s[0], s[1]));
    ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    return tex;
  }
  const glowTex = radialTexture(128, [
    [0, 'rgba(255,255,255,1)'], [0.22, 'rgba(255,255,255,0.6)'],
    [0.55, 'rgba(255,255,255,0.14)'], [1, 'rgba(255,255,255,0)']
  ]);
  const dotTex = radialTexture(64, [
    [0, 'rgba(255,255,255,1)'], [0.35, 'rgba(255,255,255,0.75)'], [1, 'rgba(255,255,255,0)']
  ]);

  function makeWingTexture() {
    const c = document.createElement('canvas'); c.width = 128; c.height = 160;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 128, 160);
    // 부드러운 날개깃 3겹
    const feathers = [
      { x: 78, y: 58, rx: 40, ry: 54, rot: -0.35, a: 0.75 },
      { x: 88, y: 92, rx: 34, ry: 46, rot: -0.15, a: 0.6 },
      { x: 72, y: 110, rx: 28, ry: 38, rot: 0.08, a: 0.45 }
    ];
    feathers.forEach((f) => {
      ctx.save();
      ctx.translate(f.x, f.y); ctx.rotate(f.rot);
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, f.rx * 1.4);
      g.addColorStop(0, 'rgba(255,255,255,' + f.a + ')');
      g.addColorStop(0.45, 'rgba(190,240,255,' + (f.a * 0.55) + ')');
      g.addColorStop(1, 'rgba(140,200,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.ellipse(0, 0, f.rx, f.ry, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    });
    const tex = new THREE.CanvasTexture(c);
    return tex;
  }
  const wingTex = makeWingTexture();

  // 별빛 파티클 (두 겹: 작은 별 다수 + 큰 별 소수)
  const starGroup = new THREE.Group();
  (function buildStars() {
    const layers = [
      { n: 950, r0: 46, r1: 120, size: 0.55, op: 0.9 },
      { n: 150, r0: 34, r1: 85, size: 1.25, op: 0.95 }
    ];
    const tints = ['#ffffff', '#ffffff', '#d6e4ff', '#fff0d6', '#e3d2ff', '#c7f0ff'];
    layers.forEach((L) => {
      const pos = new Float32Array(L.n * 3), col = new Float32Array(L.n * 3);
      const tmpC = new THREE.Color();
      for (let i = 0; i < L.n; i++) {
        const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2;
        const s = Math.sqrt(1 - u * u);
        const r = lerp(L.r0, L.r1, Math.pow(Math.random(), 0.65));
        pos[i * 3] = s * Math.cos(th) * r;
        pos[i * 3 + 1] = u * r;
        pos[i * 3 + 2] = s * Math.sin(th) * r;
        tmpC.copy(srgb(tints[Math.floor(Math.random() * tints.length)]));
        col[i * 3] = tmpC.r; col[i * 3 + 1] = tmpC.g; col[i * 3 + 2] = tmpC.b;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const m = new THREE.PointsMaterial({
        size: L.size, map: dotTex, transparent: true, opacity: L.op, depthWrite: false,
        blending: THREE.AdditiveBlending, vertexColors: true, sizeAttenuation: true
      });
      starGroup.add(new THREE.Points(g, m));
    });
  })();
  scene.add(starGroup);

  // =====================================================================
  // 5. 행성 본체 (지형 · 바다 · 대기)
  // =====================================================================
  const planetRoot = new THREE.Group();
  planetRoot.name = 'Dearth_Planet';
  scene.add(planetRoot);

  // ---- 지형 메시 (로우폴리 이코사헤드론 + 노이즈 변위 + 평면 셰이딩)
  const terrainGeo = new THREE.IcosahedronGeometry(1, 5);
  const tPos = terrainGeo.attributes.position;
  const VCOUNT = tPos.count;
  const elevArr = new Float32Array(VCOUNT);
  const varyArr = new Float32Array(VCOUNT);
  const _v = new THREE.Vector3();
  for (let i = 0; i < VCOUNT; i++) {
    _v.fromBufferAttribute(tPos, i).normalize();
    const h = elevation(_v);
    const r = R + (h - 0.5) * TERRAIN_AMP;
    tPos.setXYZ(i, _v.x * r, _v.y * r, _v.z * r);
    elevArr[i] = h;
    varyArr[i] = vnoise(_v.x * 5.3 + 2.1, _v.y * 5.3 - 1.7, _v.z * 5.3 + 4.4);
  }
  terrainGeo.computeVertexNormals();
  const terrColors = new Float32Array(VCOUNT * 3);
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(terrColors, 3));

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, roughness: 0.94, metalness: 0.0
  });
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.name = 'Terrain';
  planetRoot.add(terrain);

  // 색 팔레트 (sRGB → linear)
  const DEARTH_STOPS = [
    [0.00, srgb('#5b4637')], [0.24, srgb('#8a6a4d')], [0.46, srgb('#b48a5d')],
    [0.66, srgb('#c69d6b')], [0.84, srgb('#98826e')], [1.00, srgb('#c9b9a5')]
  ];
  const LUSH_STOPS = [
    [0.00, srgb('#b9a777')], [0.44, srgb('#e9d9a3')], [0.55, srgb('#7fd47a')],
    [0.66, srgb('#4cbc69')], [0.80, srgb('#2f9a58')], [0.92, srgb('#6fae86')], [1.00, srgb('#eef6ef')]
  ];
  function sampleStops(stops, h, out) {
    if (h <= stops[0][0]) { out.copy(stops[0][1]); return out; }
    for (let i = 1; i < stops.length; i++) {
      if (h <= stops[i][0]) {
        const a = stops[i - 1], b = stops[i];
        const t = (h - a[0]) / (b[0] - a[0]);
        out.copy(a[1]).lerp(b[1], t);
        return out;
      }
    }
    out.copy(stops[stops.length - 1][1]);
    return out;
  }
  const _cA = new THREE.Color(), _cB = new THREE.Color();
  const DEARTH_ROCK = srgb('#6b5443');
  function paintTerrain(g) {
    const gg = clamp(g, 0, 1);
    for (let i = 0; i < VCOUNT; i++) {
      const h = elevArr[i];
      sampleStops(DEARTH_STOPS, h, _cA);
      // 메마른 땅에 바위·모래 결의 얼룩
      const rockK = clamp((varyArr[i] - 0.46) * 1.3 + (h - 0.45) * 0.35, 0, 0.62);
      if (rockK > 0) _cA.lerp(DEARTH_ROCK, rockK);
      if (gg > 0.001) {
        sampleStops(LUSH_STOPS, h, _cB);
        const t = clamp(gg * (0.72 + 0.55 * varyArr[i]), 0, 1);
        const e = t * t * (3 - 2 * t);
        terrColors[i * 3] = _cA.r + (_cB.r - _cA.r) * e;
        terrColors[i * 3 + 1] = _cA.g + (_cB.g - _cA.g) * e;
        terrColors[i * 3 + 2] = _cA.b + (_cB.b - _cA.b) * e;
      } else {
        terrColors[i * 3] = _cA.r; terrColors[i * 3 + 1] = _cA.g; terrColors[i * 3 + 2] = _cA.b;
      }
    }
    terrainGeo.attributes.color.needsUpdate = true;
  }

  // ---- 바다 (반투명 구면, 저지대부터 서서히 차오름)
  const waterGeo = new THREE.IcosahedronGeometry(1, 5);
  const waterMat = new THREE.MeshPhongMaterial({
    color: srgb('#2f9ee8'), emissive: srgb('#0b2d57'), emissiveIntensity: 0.55,
    specular: srgb('#e3f6ff'), shininess: 95, flatShading: true,
    transparent: true, opacity: 0.8, depthWrite: false
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.name = 'Ocean';
  water.visible = false;
  water.renderOrder = 1;
  planetRoot.add(water);

  // ---- 대기권 글로우 (프레넬 후광 셰이더)
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: srgb('#ffb27a').clone() },
      uIntensity: { value: 0.34 },
      uPower: { value: 2.8 }
    },
    vertexShader: [
      'varying vec3 vN;',
      'void main() {',
      '  vN = normalize(normalMatrix * normal);',
      '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 uColor; uniform float uIntensity; uniform float uPower;',
      'varying vec3 vN;',
      'void main() {',
      '  float d = abs(dot(normalize(vN), vec3(0.0, 0.0, 1.0)));',
      '  float rim = pow(clamp(1.0 - d, 0.0, 1.0), uPower);',
      '  gl_FragColor = vec4(uColor * (0.55 + rim), rim * uIntensity);',
      '}'
    ].join('\n'),
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false
  });
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), atmoMat);
  atmo.name = 'Atmosphere';
  atmo.scale.setScalar(R + 0.62);
  atmo.renderOrder = 2;
  atmo.userData.noExport = true;
  atmo.visible = false;       // 첫 프레임에 켜짐 (터레인은 내부라 가려짐)
  planetRoot.add(atmo);
  const ATMO_WARM = srgb('#ffb27a'), ATMO_COOL = srgb('#5fc8ff');

  // ---- 가장 높은 봉우리 3곳 (수정 아티팩트 위치)
  const peaks = (function findPeaks() {
    const N = 520, ga = Math.PI * (3 - Math.sqrt(5));
    const dirs = [];
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2;
      const rad = Math.sqrt(Math.max(0, 1 - y * y));
      const th = ga * i;
      dirs.push(new THREE.Vector3(Math.cos(th) * rad, y, Math.sin(th) * rad));
    }
    dirs.sort((a, b) => elevation(b) - elevation(a));
    const out = [];
    for (let i = 0; i < dirs.length && out.length < 3; i++) {
      const d = dirs[i];
      let ok = true;
      for (let j = 0; j < out.length; j++) { if (out[j].dot(d) > 0.28) { ok = false; break; } }
      if (ok) out.push(d.clone());
    }
    return out;
  })();

  // =====================================================================
  // 6. 나무 · 풀 (표면 법선 방향으로 톡톡 솟아남)
  // =====================================================================
  const treeGroups = [];
  const popAnims = [];      // { obj, t, dur, target }
  const TG = {
    trunk: new THREE.CylinderGeometry(0.012, 0.02, 0.085, 5),
    cone: new THREE.ConeGeometry(1, 1, 6),
    blob: new THREE.IcosahedronGeometry(1, 0),
    tuft: new THREE.ConeGeometry(1, 1, 4)
  };
  const TM = {
    trunk: new THREE.MeshStandardMaterial({ color: srgb('#7a5637'), roughness: 0.95, flatShading: true }),
    leaves: ['#3ea95b', '#59c66d', '#7fd882', '#2f8f5c'].map((hex) => {
      const c = srgb(hex);
      return new THREE.MeshStandardMaterial({
        color: c.clone(), emissive: c.clone().multiplyScalar(0.1), emissiveIntensity: 0.6,
        roughness: 0.85, flatShading: true
      });
    })
  };

  function buildTreeMesh(kind, seed) {
    const g = new THREE.Group();
    const rnd = mulberry32(seed);
    const trunk = new THREE.Mesh(TG.trunk, TM.trunk);
    trunk.position.y = 0.042;
    g.add(trunk);
    const mat = TM.leaves[Math.floor(rnd() * TM.leaves.length) % TM.leaves.length];
    if (kind === 0) { // 소나무 (원뿔 3단)
      for (let i = 0; i < 3; i++) {
        const m = new THREE.Mesh(TG.cone, mat);
        const sc = 1 - i * 0.22;
        m.scale.set(0.075 * sc, 0.105 * sc, 0.075 * sc);
        m.position.y = 0.1 + i * 0.052;
        m.rotation.y = rnd() * Math.PI;
        g.add(m);
      }
    } else if (kind === 1) { // 둥근 나무
      trunk.scale.y = 1.4; trunk.position.y = 0.055;
      const m = new THREE.Mesh(TG.blob, mat);
      m.scale.set(0.075, 0.066, 0.075); m.position.y = 0.158;
      m.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      g.add(m);
      const m2 = new THREE.Mesh(TG.blob, mat);
      m2.scale.set(0.048, 0.042, 0.048); m2.position.set(0.042, 0.12, 0.018);
      m2.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      g.add(m2);
    } else { // 덤불
      trunk.visible = false;
      const m = new THREE.Mesh(TG.blob, mat);
      m.scale.set(0.062, 0.05, 0.062); m.position.y = 0.032;
      m.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      g.add(m);
      const m2 = new THREE.Mesh(TG.blob, mat);
      m2.scale.set(0.045, 0.036, 0.045); m2.position.set(0.048, 0.024, -0.02);
      m2.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
      g.add(m2);
    }
    // 풀잎 두 포기
    const tuftMat = TM.leaves[2];
    for (let i = 0; i < 2; i++) {
      const t = new THREE.Mesh(TG.tuft, tuftMat);
      t.scale.set(0.016, 0.045 + rnd() * 0.015, 0.016);
      t.position.set((rnd() - 0.5) * 0.12, 0.018, (rnd() - 0.5) * 0.12);
      t.rotation.z = (rnd() - 0.5) * 0.5;
      g.add(t);
    }
    return g;
  }

  let treeSerial = 0;
  function spawnTree(rec, instant) {
    const dir = _v.set(rec.d[0], rec.d[1], rec.d[2]).clone().normalize();
    const seed = Math.floor(Math.abs(rec.d[0] * 99991 + rec.d[1] * 7331 + rec.d[2] * 31337)) + 1;
    const g = buildTreeMesh(rec.k, seed);
    g.name = 'Tree_' + (++treeSerial);
    g.position.copy(dir).multiplyScalar(surfaceRadius(dir) - 0.006);
    g.quaternion.setFromUnitVectors(UP, dir);
    g.rotateY((seed % 628) / 100);
    const s = rec.s || 1;
    g.userData.targetScale = s;
    if (instant) {
      g.scale.setScalar(s);
    } else {
      g.scale.setScalar(0.0001);
      popAnims.push({ obj: g, t: 0, dur: 0.55 + Math.random() * 0.2, target: s });
    }
    planetRoot.add(g);
    treeGroups.push(g);
    return g;
  }

  function pickKind() {
    const r = Math.random();
    return r < 0.38 ? 0 : r < 0.78 ? 1 : 2;
  }
  function treesGreen() { return clamp(state.trees.length / TREE_FULL, 0, 1); }
  function currentWaterR() {
    return Math.max(waterRadius(waterLevel(state.waterStep)), waterRadius(state.waterVisual));
  }
  function isLand(dir) {
    return surfaceRadius(dir) > currentWaterR() + 0.012;
  }
  function randomLandDir() {
    for (let k = 0; k < 90; k++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const d = new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th));
      if (!isLand(d)) continue;
      const h = elevation(d);
      if (h < 0.55 && Math.random() < 0.7) continue;   // 숲은 중간 고도에
      let ok = true;
      for (let i = 0; i < state.trees.length; i++) {
        const t = state.trees[i];
        const dot = d.x * t.d[0] + d.y * t.d[1] + d.z * t.d[2];
        if (dot > 0.9984) { ok = false; break; }
      }
      if (ok) return d;
    }
    for (let k = 0; k < 200; k++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const d = new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th));
      if (isLand(d)) return d;
    }
    return null;
  }
  function addTree(dir, chain, instant) {
    const rec = {
      d: [round4(dir.x), round4(dir.y), round4(dir.z)],
      s: Math.round(rand(1.0, 1.45) * 100) / 100,
      k: pickKind()
    };
    state.trees.push(rec);
    spawnTree(rec, instant);
    return rec;
  }
  function plantBatch(n) {
    let planted = 0;
    for (let i = 0; i < n; i++) {
      if (state.trees.length >= TREE_CAP) break;
      const d = randomLandDir();
      if (!d) break;
      addTree(d, null, false);
      planted++;
    }
    return planted;
  }
  function plantAt(dir) {
    if (state.trees.length >= TREE_CAP) { toast('🌳 행성이 숲으로 가득 찼어요'); return false; }
    if (!isLand(dir)) { toast('💧 물속에는 나무를 심을 수 없어요'); return false; }
    addTree(dir, null, false);
    store.set('trees', state.trees);
    updateHUD();
    if (state.trees.length <= 3 || Math.random() < 0.3) toast('🌱 나무를 심었어요');
    fadeHint();
    return true;
  }

  // =====================================================================
  // 7. 아티팩트 (고대 수정 기둥)
  // =====================================================================
  const crystalItems = [];
  const CRYSTAL_DEFS = [
    { main: '#8feaff', osc: '#3fc4ff', glow: '#7fe8ff' },
    { main: '#c9acff', osc: '#8f6bff', glow: '#b28cff' },
    { main: '#ffe4a3', osc: '#ffb84d', glow: '#ffd36b' }
  ];
  const crystGeo = new THREE.OctahedronGeometry(1, 0);

  function createCrystal(idx, instant) {
    const def = CRYSTAL_DEFS[idx];
    const dir = peaks[idx];
    const g = new THREE.Group();
    g.name = 'Crystal_' + (idx + 1);
    g.position.copy(dir).multiplyScalar(surfaceRadius(dir) - 0.02);
    // 수정이 서 있는 방향: 표면 법선 + 살짝 기울임
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rand(-0.12, 0.12));
    g.quaternion.copy(q).multiply(tilt);

    const mat = new THREE.MeshStandardMaterial({
      color: srgb(def.main), emissive: srgb(def.osc), emissiveIntensity: 1.3,
      roughness: 0.18, metalness: 0.15, flatShading: true
    });
    const parts = [
      { sx: 0.058, sy: 0.25, sz: 0.058, px: 0, py: 0.2, pz: 0, rz: 0 },
      { sx: 0.04, sy: 0.155, sz: 0.04, px: 0.07, py: 0.11, pz: 0.02, rz: -0.38 },
      { sx: 0.033, sy: 0.12, sz: 0.033, px: -0.06, py: 0.09, pz: -0.03, rz: 0.42 },
      { sx: 0.028, sy: 0.095, sz: 0.028, px: 0.025, py: 0.07, pz: 0.065, rz: 0.18 }
    ];
    parts.forEach((p) => {
      const m = new THREE.Mesh(crystGeo, mat);
      m.scale.set(p.sx, p.sy, p.sz);
      m.position.set(p.px, p.py, p.pz);
      m.rotation.z = p.rz;
      m.rotation.y = rand(0, Math.PI);
      g.add(m);
    });

    const spr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: srgb(def.glow), transparent: true, opacity: 0.82,
      blending: THREE.AdditiveBlending, depthWrite: false
    }));
    spr.scale.set(0.95, 0.95, 1);
    spr.position.y = 0.22;
    spr.userData.noExport = true;
    g.add(spr);

    const light = new THREE.PointLight(srgb(def.osc), 1.35, 1.7, 2);
    light.position.y = 0.32;
    light.userData.noExport = true;
    g.add(light);

    const BASE = 1.28;
    g.userData.targetScale = BASE;
    g.userData.glow = spr;
    g.userData.light = light;
    g.userData.phase = idx * 1.7;
    if (instant) {
      g.scale.setScalar(BASE);
    } else {
      g.scale.setScalar(0.0001);
      popAnims.push({ obj: g, t: 0, dur: 0.75, target: BASE });
    }
    planetRoot.add(g);
    crystalItems.push({ idx: idx, group: g, spr: spr, light: light, mat: mat });
    return g;
  }

  // =====================================================================
  // 8. 구름 · 대기
  // =====================================================================
  const cloudItems = [];
  const cloudMat = new THREE.MeshStandardMaterial({
    color: srgb('#ffffff'), emissive: srgb('#a9c2ff'), emissiveIntensity: 0.34,
    roughness: 1.0, metalness: 0.0, flatShading: true, transparent: true, opacity: 0.9
  });
  const cloudGeo = new THREE.IcosahedronGeometry(1, 0);
  let cloudSerial = 0;

  function createCloud(instant) {
    const g = new THREE.Group();
    g.name = 'Cloud_' + (++cloudSerial);
    const n = 4 + Math.floor(Math.random() * 2);
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(cloudGeo, cloudMat);
      m.scale.set(rand(0.095, 0.185), rand(0.03, 0.05), rand(0.075, 0.14));
      m.position.set((i - (n - 1) / 2) * rand(0.09, 0.13) + rand(-0.02, 0.02), rand(-0.02, 0.024), rand(-0.05, 0.05));
      m.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
      g.add(m);
    }
    const axis = new THREE.Vector3(rand(-1, 1), rand(-0.6, 0.6), rand(-1, 1)).normalize();
    const item = {
      group: g, axis: axis,
      angle: rand(0, Math.PI * 2), speed: rand(0.05, 0.14),
      radius: R + rand(0.56, 0.8),
      spin: rand(-0.28, 0.28), spinAngle: rand(0, 6.28),
      size: rand(0.82, 1.2)
    };
    g.userData.targetScale = item.size;
    if (instant) g.scale.setScalar(item.size);
    else {
      g.scale.setScalar(0.0001);
      popAnims.push({ obj: g, t: 0, dur: 0.85, target: item.size });
    }
    planetRoot.add(g);
    cloudItems.push(item);
    return item;
  }

  const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
  const _dir = new THREE.Vector3();
  function updateClouds(dt) {
    for (let i = 0; i < cloudItems.length; i++) {
      const c = cloudItems[i];
      c.angle += dt * c.speed;
      _dir.set(1, 0, 0).applyAxisAngle(c.axis, c.angle);
      c.group.position.copy(_dir).multiplyScalar(c.radius);
      _q1.setFromUnitVectors(UP, _dir);
      _q2.setFromAxisAngle(UP, c.spinAngle + c.angle * (c.spin > 0 ? 14 : -14) * Math.abs(c.spin) / 4);
      c.group.quaternion.copy(_q1).multiply(_q2);
      // 표면 탐험 중 카메라 바로 앞을 가로막는 구름은 잠시 숨김
      const nearCam = view.blend > 0.35 && c.group.position.distanceTo(camera.position) < 0.95;
      c.group.visible = !nearCam;
    }
  }

  let atmoIntensity = 0.34;
  function updateAtmosphere(dt) {
    const cloudK = state.clouds / 3;
    const pct = computeProgress();
    const target = 0.32 + cloudK * 0.85;
    atmoIntensity = damp(atmoIntensity, target, 1.6, dt);
    const lightK = clamp(pct / 55, 0, 1);
    atmoMat.uniforms.uColor.value.copy(ATMO_WARM).lerp(ATMO_COOL, lightK);
    atmoMat.uniforms.uIntensity.value = atmoIntensity;
  }

  // =====================================================================
  // 9. 아바타 — 하얗게 빛나는 마네킹 (무지한 지적 생명체)
  // =====================================================================
  const avatar = new THREE.Group();
  avatar.name = 'Avatar';
  const avatarBody = new THREE.Group();
  avatar.add(avatarBody);
  planetRoot.add(avatar);

  const AV_MAT = new THREE.MeshStandardMaterial({
    color: srgb('#ffffff'), emissive: srgb('#9db9ff'), emissiveIntensity: 0.55,
    roughness: 0.3, metalness: 0.05, flatShading: true
  });
  let legL, legR, armL, armR, halo, shardsGroup, wingsGroup, wingsMat, auraSprite;
  (function buildAvatar() {
    function add(geo, x, y, z, sx, sy, sz, parent) {
      const m = new THREE.Mesh(geo, AV_MAT);
      m.position.set(x, y, z);
      if (sx !== undefined) m.scale.set(sx, sy, sz);
      (parent || avatarBody).add(m);
      return m;
    }
    // 몸통 · 골반 · 어깨
    add(new THREE.CylinderGeometry(0.034, 0.046, 0.115, 6), 0, 0.166, 0);
    add(new THREE.SphereGeometry(0.044, 6, 4), 0, 0.108, 0, 1, 0.72, 0.9);
    add(new THREE.CylinderGeometry(0.014, 0.018, 0.03, 6), 0, 0.23, 0);
    // 어깨 구슬
    add(new THREE.SphereGeometry(0.022, 6, 4), 0.048, 0.209, 0);
    add(new THREE.SphereGeometry(0.022, 6, 4), -0.048, 0.209, 0);
    // 머리 (살짝 갸름한 로우폴리 이코사)
    add(new THREE.IcosahedronGeometry(0.048, 1), 0, 0.272, 0, 0.9, 1.12, 0.95);

    // 다리 (골반 피벗)
    const legGeo = new THREE.CylinderGeometry(0.017, 0.014, 0.108, 5);
    function makeLeg(side) {
      const g = new THREE.Group();
      g.position.set(side * 0.024, 0.108, 0);
      const m = new THREE.Mesh(legGeo, AV_MAT);
      m.position.y = -0.054;
      g.add(m);
      const foot = new THREE.Mesh(new THREE.SphereGeometry(0.02, 5, 4), AV_MAT);
      foot.scale.set(1.0, 0.55, 1.55);
      foot.position.set(0, -0.102, 0.012);
      g.add(foot);
      avatarBody.add(g);
      return g;
    }
    legL = makeLeg(-1); legR = makeLeg(1);

    // 팔 (어깨 피벗)
    const armGeo = new THREE.CylinderGeometry(0.014, 0.011, 0.112, 5);
    function makeArm(side) {
      const g = new THREE.Group();
      g.position.set(side * 0.054, 0.205, 0);
      g.rotation.z = side * 0.15;
      const m = new THREE.Mesh(armGeo, AV_MAT);
      m.position.y = -0.056;
      g.add(m);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.014, 5, 4), AV_MAT);
      hand.position.y = -0.116;
      g.add(hand);
      avatarBody.add(g);
      return g;
    }
    armL = makeArm(-1); armR = makeArm(1);

    // 은은한 발광 오라
    auraSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: srgb('#cfe2ff'), transparent: true, opacity: 0.32,
      blending: THREE.AdditiveBlending, depthWrite: false
    }));
    auraSprite.scale.set(0.62, 0.62, 1);
    auraSprite.position.set(0, 0.16, 0);
    auraSprite.userData.noExport = true;
    avatar.add(auraSprite);

    // 아티팩트 1 — 빛의 고리
    halo = new THREE.Group();
    halo.position.y = 0.365;
    halo.visible = false;
    const haloMesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.066, 0.007, 6, 26),
      new THREE.MeshStandardMaterial({
        color: srgb('#fff3c8'), emissive: srgb('#ffc94f'), emissiveIntensity: 1.9,
        roughness: 0.25, metalness: 0.55, flatShading: true
      })
    );
    haloMesh.rotation.x = Math.PI / 2 + 0.36;
    halo.add(haloMesh);
    avatarBody.add(halo);

    // 아티팩트 2 — 궤도 빛 조각
    shardsGroup = new THREE.Group();
    shardsGroup.visible = false;
    const shardMat = new THREE.MeshStandardMaterial({
      color: srgb('#c8f6ff'), emissive: srgb('#55d4ff'), emissiveIntensity: 1.9,
      roughness: 0.2, metalness: 0.1, flatShading: true
    });
    const shardGeo = new THREE.OctahedronGeometry(0.017, 0);
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Mesh(shardGeo, shardMat);
      s.scale.set(1, 1.7, 1);
      s.userData.angle = (i * Math.PI * 2) / 3;
      shardsGroup.add(s);
    }
    avatarBody.add(shardsGroup);

    // 아티팩트 3 — 빛의 날개
    wingsGroup = new THREE.Group();
    wingsGroup.visible = false;
    wingsGroup.userData.noExport = true;
    wingsMat = new THREE.MeshBasicMaterial({
      map: wingTex, color: srgb('#c4efff'), transparent: true, opacity: 0.78,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
    });
    const wingGeo = new THREE.PlaneGeometry(0.24, 0.32);
    const wL = new THREE.Mesh(wingGeo, wingsMat);
    wL.position.set(-0.08, 0.19, -0.04); wL.rotation.set(0, 0.5, -0.42); wL.scale.x = -1;
    const wR = new THREE.Mesh(wingGeo, wingsMat);
    wR.position.set(0.08, 0.19, -0.04); wR.rotation.set(0, -0.5, 0.42);
    wingsGroup.add(wL, wR);
    avatarBody.add(wingsGroup);
  })();

  function updateAvatarAccessories() {
    halo.visible = state.artifacts >= 1;
    shardsGroup.visible = state.artifacts >= 2;
    wingsGroup.visible = state.artifacts >= 3;
    AV_MAT.emissiveIntensity = 0.55 + state.artifacts * 0.12;
  }

  // 아바타 위치 · 시선 상태 (행성 로컬 == 월드 좌표계)
  const avatarState = {
    posDir: new THREE.Vector3(0.55, 0.42, 0.72).normalize(),
    facing: new THREE.Vector3(0, 0, 1),
    quat: new THREE.Quaternion(),
    phase: 0,
    ready: false
  };
  (function pickStartDir() {
    // 시작 위치: 지형이 적당히 솟은 육지 (바다가 아닌 곳)
    const pref = new THREE.Vector3(0.55, 0.42, 0.72).normalize();
    let best = null, bestScore = -1e9;
    const N = 700, ga = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2;
      const rad = Math.sqrt(Math.max(0, 1 - y * y));
      const th = ga * i;
      const d = new THREE.Vector3(Math.cos(th) * rad, y, Math.sin(th) * rad);
      const h = elevation(d);
      if (h < 0.565 || h > 0.66) continue;
      const score = d.dot(pref) - Math.abs(h - 0.6) * 2.0;
      if (score > bestScore) { bestScore = score; best = d; }
    }
    if (best) avatarState.posDir.copy(best);
    // 초기 바라보는 방향: 표면 접선 위 +Z 성분 쪽
    const f = new THREE.Vector3(0.2, 0, 1);
    f.addScaledVector(avatarState.posDir, -f.dot(avatarState.posDir));
    if (f.lengthSq() < 1e-4) f.set(1, 0, 0);
    avatarState.facing.copy(f.normalize());
    // 초기 쿼터니언
    const xAxis = new THREE.Vector3().crossVectors(avatarState.posDir, avatarState.facing).normalize();
    const m = new THREE.Matrix4().makeBasis(xAxis, avatarState.posDir, avatarState.facing);
    avatarState.quat.setFromRotationMatrix(m);
  })();

  // =====================================================================
  // 10. 시점 · 입력 (궤도 뷰 ↔ 표면 탐험 뷰)
  // =====================================================================
  const view = {
    mode: 'orbit',
    blend: 0,
    theta: 0.62,
    phi: 1.04,
    dist: 9.0,
    targetDist: 9.0,
    lastInteract: 0
  };
  // 세로 화면에서는 가로 화각이 좁아지므로 세로 FOV를 키워 행성이 화면 폭에 알맞게 들어오게 한다
  const FOV_MIN_DIST = 5.4, FOV_MAX_DIST = 16.0;
  function orbitFov() {
    const aspect = window.innerWidth / window.innerHeight;
    if (aspect >= 1.05) return 42;
    const vf = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(20)) / Math.max(aspect, 0.3));
    return Math.min(THREE.MathUtils.radToDeg(vf), 76);
  }

  const keys = new Set();
  const joy = { x: 0, y: 0, id: null, cx: 0, cy: 0, max: 42 };
  let inputMag = 0;

  window.addEventListener('keydown', (e) => {
    if (view.mode === 'surface' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) e.preventDefault();
    keys.add(e.code);
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); });
  window.addEventListener('blur', () => { keys.clear(); });

  // 조이스틱
  const joyBase = document.getElementById('joyBase');
  const joyKnob = document.getElementById('joyKnob');
  function joyMove(e) {
    let dx = e.clientX - joy.cx, dy = e.clientY - joy.cy;
    const len = Math.hypot(dx, dy);
    if (len > joy.max) { dx = (dx / len) * joy.max; dy = (dy / len) * joy.max; }
    joyKnob.style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
    joy.x = dx / joy.max;
    joy.y = -dy / joy.max;
  }
  function joyReset() {
    joy.id = null; joy.x = 0; joy.y = 0;
    if (joyKnob) joyKnob.style.transform = 'translate(0px, 0px)';
  }
  joyBase.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    joy.id = e.pointerId;
    try { joyBase.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const r = joyBase.getBoundingClientRect();
    joy.cx = r.left + r.width / 2; joy.cy = r.top + r.height / 2;
    joyMove(e);
  });
  joyBase.addEventListener('pointermove', (e) => {
    if (joy.id !== e.pointerId) return;
    e.preventDefault();
    joyMove(e);
  });
  function joyEnd(e) { if (joy.id === e.pointerId) joyReset(); }
  joyBase.addEventListener('pointerup', joyEnd);
  joyBase.addEventListener('pointercancel', joyEnd);
  joyBase.addEventListener('lostpointercapture', joyEnd);

  // 궤도 드래그 / 핀치 / 휠
  const pointers = new Map();
  let drag = null;
  let pinchDist = 0;
  function pointerDistance() {
    const arr = Array.from(pointers.values());
    if (arr.length < 2) return 0;
    return Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (view.mode !== 'orbit') return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      drag = { id: e.pointerId, lx: e.clientX, ly: e.clientY, moved: 0, t0: performance.now() };
      canvas.classList.add('is-dragging');
    } else if (pointers.size === 2) {
      pinchDist = pointerDistance();
      drag = null;
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const d = pointerDistance();
      if (pinchDist > 0 && d > 0) {
        view.targetDist = clamp(view.targetDist * (pinchDist / d), FOV_MIN_DIST, FOV_MAX_DIST);
        view.lastInteract = performance.now();
      }
      pinchDist = d;
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.lx, dy = e.clientY - drag.ly;
    drag.lx = e.clientX; drag.ly = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved > 4) {
      view.theta -= dx * 0.0062;
      view.phi = clamp(view.phi - dy * 0.0062, 0.16, Math.PI - 0.16);
      view.lastInteract = performance.now();
    }
  });
  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (drag && drag.id === e.pointerId) {
      const dur = performance.now() - drag.t0;
      const wasTap = drag.moved < 8 && dur < 450;
      drag = null;
      canvas.classList.remove('is-dragging');
      if (wasTap && view.mode === 'orbit' && pointers.size === 0) tryPlantAt(e.clientX, e.clientY);
    }
    if (pointers.size < 2) pinchDist = 0;
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', (e) => {
    if (view.mode !== 'orbit') return;
    e.preventDefault();
    view.targetDist = clamp(view.targetDist * (1 + Math.sign(e.deltaY) * 0.09), FOV_MIN_DIST, FOV_MAX_DIST);
    view.lastInteract = performance.now();
  }, { passive: false });

  // 캔버스 탭 → 표면 클릭 지점에 나무 심기
  const raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  function tryPlantAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(_ndc, camera);
    planetRoot.updateMatrixWorld(true);
    const hits = raycaster.intersectObject(terrain, false);
    if (!hits.length) return;
    const local = planetRoot.worldToLocal(hits[0].point.clone());
    local.normalize();
    plantAt(local);
  }

  // =====================================================================
  // 11. HUD · 액션 버튼
  // =====================================================================
  const $ = (id) => document.getElementById(id);
  const stageEn = $('stageEn'), stageKr = $('stageKr'), stagePct = $('stagePct');
  const stageSub = $('stageSub'), barFill = $('barFill'), hintEl = $('hint');
  const btnView = $('btnView'), toastEl = $('toast');
  const dock = $('dock');

  const STAGES = [
    { en: 'Dearth', kr: '결핍', sub: '메마른 땅에 첫 숨을 불어넣어 보세요' },
    { en: 'Awakening', kr: '깨어나는 중', sub: '생명이 눈을 뜨고 있어요. 계속 가꿔 보세요' },
    { en: 'Dear.Earth', kr: '완성', sub: '당신만의 작은 지구가 완성됐어요 ✨' }
  ];
  function computeProgress() {
    const green = treesGreen();
    const p = (state.waterStep / 4) * W.water + green * W.green +
      (state.artifacts / 3) * W.artifact + (state.clouds / 3) * W.cloud;
    return clamp(p, 0, 100);
  }
  function stageIndex(pct) {
    return pct >= STAGE_EARTH ? 2 : pct >= STAGE_AWAKEN ? 1 : 0;
  }

  let toastTimer = 0;
  function toast(text, ms) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), ms || 2100);
  }
  let hintTimer = 0;
  function fadeHint() {
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hintEl.classList.add('is-faded'), 4500);
  }
  function restartHint() {
    hintEl.classList.remove('is-faded');
    clearTimeout(hintTimer);
    if (view.mode === 'orbit') hintTimer = setTimeout(() => hintEl.classList.add('is-faded'), 15000);
  }

  const actLevels = {
    water: () => state.waterStep,
    green: () => state.greenPress,
    artifact: () => state.artifacts,
    clouds: () => state.clouds
  };
  const actMax = { water: 4, green: 4, artifact: 3, clouds: 3 };

  function updateHUD() {
    const pct = Math.round(computeProgress());
    const st = STAGES[stageIndex(pct)];
    stageEn.textContent = st.en;
    stageKr.textContent = st.kr;
    stagePct.textContent = pct + '%';
    stageSub.textContent = st.sub;
    barFill.style.width = pct + '%';
    document.body.dataset.stage = String(stageIndex(pct));

    const btns = dock.querySelectorAll('.act');
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i], act = b.dataset.act;
      const lvl = actLevels[act]();
      const pips = b.querySelectorAll('.pips i');
      for (let j = 0; j < pips.length; j++) pips[j].classList.toggle('on', j < lvl);
      b.classList.toggle('is-max', lvl >= actMax[act]);
      b.setAttribute('aria-label', b.querySelector('.act-name').textContent + ' ' + lvl + '/' + actMax[act]);
    }
  }

  const TOASTS = {
    water: ['💧 첫 물방울이 고이기 시작해요', '💧 계곡에 물이 차오릅니다', '🌊 바다가 반짝이기 시작해요', '🌊 푸른 바다가 완성됐어요'],
    green: ['🌱 첫 새싹이 돋아났어요', '🌿 숲이 퍼져 나가요', '🌳 초록빛이 번져 갑니다', '🌳 푸른 숲이 완성됐어요'],
    artifact: ['✨ 고대 수정이 깨어났어요 — 빛의 고리 획득', '💫 두 번째 수정 — 궤도 빛 조각 획득', '🪽 세 번째 수정 — 빛의 날개 획득'],
    clouds: ['☁️ 하늘에 첫 구름이 떠올랐어요', '☁️ 대기권이 푸르게 맑아집니다', '🕊️ 구름과 대기가 완성됐어요']
  };

  function doAction(act) {
    if (act === 'water') {
      if (state.waterStep >= 4) return false;
      state.waterStep++;
      store.set('water', state.waterStep);
      toast(TOASTS.water[state.waterStep - 1]);
    } else if (act === 'green') {
      if (state.greenPress >= 4) return false;
      const n = BATCH[state.greenPress];
      state.greenPress++;
      plantBatch(n);
      store.set('greens', state.greenPress);
      store.set('trees', state.trees);
      toast(TOASTS.green[state.greenPress - 1]);
      fadeHint();
    } else if (act === 'artifact') {
      if (state.artifacts >= 3) return false;
      state.artifacts++;
      createCrystal(state.artifacts - 1, false);
      updateAvatarAccessories();
      store.set('artifacts', state.artifacts);
      toast(TOASTS.artifact[state.artifacts - 1]);
      fadeHint();
    } else if (act === 'clouds') {
      if (state.clouds >= 3) return false;
      const from = CLOUD_COUNTS[state.clouds];
      state.clouds++;
      const to = CLOUD_COUNTS[state.clouds];
      for (let i = from; i < to; i++) createCloud(false);
      store.set('clouds', state.clouds);
      toast(TOASTS.clouds[state.clouds - 1]);
      fadeHint();
    } else {
      return false;
    }
    updateHUD();
    return true;
  }

  dock.addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('.act') : null;
    if (!btn) return;
    doAction(btn.dataset.act);
  });

  function setMode(mode) {
    view.mode = mode;
    document.body.classList.toggle('surface', mode === 'surface');
    if (mode === 'surface') {
      btnView.textContent = '🌍 궤도 복귀';
      hintEl.textContent = 'WASD · 방향키 · 조이스틱으로 행성을 걸어 보세요';
      hintEl.classList.remove('is-faded');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => hintEl.classList.add('is-faded'), 9000);
      toast('🚶 표면에 착륙했어요 — 걸어 다녀 보세요');
    } else {
      btnView.textContent = '🚶 표면 착륙';
      hintEl.textContent = '행성을 끌어 돌리고 · 빈 땅을 콕 눌러 나무를 심어요';
      joyReset();
      restartHint();
    }
  }
  btnView.addEventListener('click', () => {
    setMode(view.mode === 'orbit' ? 'surface' : 'orbit');
  });

  // 초기화
  $('btnReset').addEventListener('click', resetAll);
  function resetAll() {
    store.clear();
    state.waterStep = 0; state.waterVisual = 0;
    state.greenPress = 0; state.greenVisual = 0;
    state.artifacts = 0; state.clouds = 0; state.trees = [];
    // 씬에서 제거
    treeGroups.forEach((g) => planetRoot.remove(g)); treeGroups.length = 0;
    crystalItems.forEach((c) => planetRoot.remove(c.group)); crystalItems.length = 0;
    cloudItems.forEach((c) => planetRoot.remove(c.group)); cloudItems.length = 0;
    popAnims.length = 0;
    water.visible = false;
    paintTerrain(0);
    updateAvatarAccessories();
    updateHUD();
    toast('↺ 처음의 메마른 행성으로 돌아왔어요');
  }

  // =====================================================================
  // 12. GLB 내보내기
  // =====================================================================
  const btnGlb = $('btnGlb');
  btnGlb.addEventListener('click', exportGLB);
  let exporting = false;
  function exportGLB() {
    if (exporting) return;
    exporting = true;
    try {
      planetRoot.updateMatrixWorld(true);
      const clone = planetRoot.clone(true);
      clone.traverse((o) => { o.visible = true; });
      const removeList = [];
      clone.traverse((o) => {
        if (o.isSprite || o.isPoints || o.isLight || o.isLine) { removeList.push(o); return; }
        if (o.material && o.material.isShaderMaterial) { removeList.push(o); return; }
        if (o.userData && o.userData.noExport) removeList.push(o);
      });
      removeList.forEach((o) => { if (o.parent) o.parent.remove(o); });
      clone.name = 'Dearth_Planet';
      clone.position.set(0, 0, 0);
      clone.rotation.set(0, 0, 0);

      const exporter = new THREE.GLTFExporter();
      exporter.parse(clone, function (result) {
        exporting = false;
        try {
          const blob = new Blob([result], { type: 'model/gltf-binary' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'dearth-planet.glb';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 6000);
          toast('⬇ 행성을 dearth-planet.glb 로 저장했어요');
        } catch (err) {
          toast('GLB 저장에 실패했어요');
        }
      }, { binary: true });
    } catch (err) {
      exporting = false;
      toast('GLB 저장에 실패했어요');
    }
  }

  // =====================================================================
  // 13. 상태 불러오기 · 초기 구성
  // =====================================================================
  function loadState() {
    state.waterStep = clamp(parseInt(store.get('water', 0), 10) || 0, 0, 4);
    state.greenPress = clamp(parseInt(store.get('greens', 0), 10) || 0, 0, 4);
    state.artifacts = clamp(parseInt(store.get('artifacts', 0), 10) || 0, 0, 3);
    state.clouds = clamp(parseInt(store.get('clouds', 0), 10) || 0, 0, 3);
    const savedTrees = store.get('trees', []);
    state.trees = [];
    if (Array.isArray(savedTrees)) {
      for (let i = 0; i < savedTrees.length && state.trees.length < TREE_CAP; i++) {
        const t = savedTrees[i];
        if (!t || !Array.isArray(t.d) || t.d.length !== 3) continue;
        const x = +t.d[0], y = +t.d[1], z = +t.d[2];
        const len = Math.sqrt(x * x + y * y + z * z);
        if (!isFinite(len) || len < 1e-6) continue;
        state.trees.push({
          d: [x / len, y / len, z / len],
          s: clamp(+t.s || 1, 0.6, 2.0),
          k: clamp(parseInt(t.k, 10) || 0, 0, 2)
        });
      }
    }
  }

  function applyLoadedState() {
    state.waterVisual = waterLevel(state.waterStep);
    state.greenVisual = treesGreen();
    paintTerrain(state.greenVisual);
    for (let i = 0; i < state.trees.length; i++) spawnTree(state.trees[i], true);
    for (let i = 0; i < state.artifacts; i++) createCrystal(i, true);
    for (let i = 0; i < CLOUD_COUNTS[state.clouds]; i++) createCloud(true);
    updateAvatarAccessories();
  }

  loadState();
  applyLoadedState();
  updateHUD();

  // 초기 아바타 배치
  avatar.position.copy(avatarState.posDir).multiplyScalar(surfaceRadius(avatarState.posDir) - 0.004);
  avatar.quaternion.copy(avatarState.quat);

  // =====================================================================
  // 14. 렌더 루프
  // =====================================================================
  const _orbitPos = new THREE.Vector3(), _surfPos = new THREE.Vector3(), _surfLook = new THREE.Vector3();
  const _orbitQuat = new THREE.Quaternion(), _surfQuat = new THREE.Quaternion();
  const _sphere = new THREE.Spherical();
  const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
  const _basisX = new THREE.Vector3(), _mat4 = new THREE.Matrix4(), _targetQuat = new THREE.Quaternion();

  function updateWater(dt, t) {
    if (state.waterVisual <= 0.003) { water.visible = false; return; }
    water.visible = true;
    water.scale.setScalar(waterRadius(state.waterVisual));
    water.rotation.y += dt * 0.035;
    waterMat.opacity = 0.55 + 0.28 * state.waterVisual;
    waterMat.emissiveIntensity = 0.42 + 0.22 * state.waterVisual + 0.1 * Math.sin(t * 1.25);
  }

  function updatePops(dt) {
    for (let i = popAnims.length - 1; i >= 0; i--) {
      const p = popAnims[i];
      p.t += dt;
      const k = Math.min(1, p.t / p.dur);
      p.obj.scale.setScalar(p.target * Math.max(0.0001, easeOutBack(k)));
      if (k >= 1) { p.obj.scale.setScalar(p.target); popAnims.splice(i, 1); }
    }
  }

  function updateAvatar(dt, t) {
    const up = avatarState.posDir;
    let ix = 0, iy = 0;
    if (view.mode === 'surface') {
      if (keys.has('KeyW') || keys.has('ArrowUp')) iy += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) iy -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
      ix += joy.x; iy += joy.y;
    }
    inputMag = Math.min(1, Math.hypot(ix, iy));
    const moving = view.mode === 'surface' && inputMag > 0.06;

    if (moving) {
      const right = _v1.crossVectors(avatarState.facing, up).normalize();
      const move = _v2.set(0, 0, 0).addScaledVector(avatarState.facing, iy).addScaledVector(right, ix);
      if (move.lengthSq() > 1e-8) {
        move.normalize();
        const ang = (WALK_SPEED * inputMag * dt) / R;
        const axis = _v3.crossVectors(up, move).normalize();
        avatarState.posDir.applyAxisAngle(axis, ang).normalize();
        avatarState.facing.applyAxisAngle(axis, ang);
        move.applyAxisAngle(axis, ang);
        avatarState.facing.lerp(move, 1 - Math.exp(-dt * 10));
        avatarState.facing.addScaledVector(avatarState.posDir, -avatarState.facing.dot(avatarState.posDir));
        if (avatarState.facing.lengthSq() < 1e-6) avatarState.facing.copy(move);
        avatarState.facing.normalize();
      }
    }
    const upNow = avatarState.posDir;

    // 표면(또는 물 위)에 발을 붙임
    const wr = waterRadius(state.waterVisual);
    const groundR = Math.max(surfaceRadius(upNow), wr) - 0.004;
    avatar.position.copy(upNow).multiplyScalar(groundR);

    // 표면 법선에 맞춘 자세
    _basisX.crossVectors(upNow, avatarState.facing).normalize();
    _mat4.makeBasis(_basisX, upNow, avatarState.facing);
    _targetQuat.setFromRotationMatrix(_mat4);
    avatarState.quat.slerp(_targetQuat, 1 - Math.exp(-dt * 9));
    avatar.quaternion.copy(avatarState.quat);

    // 걷기 애니메이션
    if (moving) {
      avatarState.phase += dt * 9.4;
    } else {
      avatarState.phase = damp(avatarState.phase, Math.round(avatarState.phase / Math.PI) * Math.PI, 7, dt);
    }
    const sw = moving ? Math.sin(avatarState.phase) * Math.min(1, inputMag * 1.4) : Math.sin(t * 1.7) * 0.04;
    legL.rotation.x = sw * 0.72; legR.rotation.x = -sw * 0.72;
    armL.rotation.x = -sw * 0.55; armR.rotation.x = sw * 0.55;
    avatarBody.position.y = moving ? Math.abs(Math.sin(avatarState.phase)) * 0.012 : Math.sin(t * 1.9) * 0.004;

    // 장식 애니메이션
    if (halo.visible) {
      halo.position.y = 0.365 + Math.sin(t * 2.1) * 0.008;
      halo.rotation.y = t * 1.4;
    }
    if (shardsGroup.visible) {
      for (let i = 0; i < shardsGroup.children.length; i++) {
        const s = shardsGroup.children[i];
        const a = t * 1.7 + s.userData.angle;
        s.position.set(Math.cos(a) * 0.175, 0.19 + Math.sin(t * 2.4 + i * 2.1) * 0.028, Math.sin(a) * 0.175);
        s.rotation.y = t * 2.2 + i;
        s.rotation.z = Math.sin(t * 1.6 + i) * 0.4;
      }
    }
    if (wingsGroup.visible) {
      wingsMat.opacity = 0.68 + 0.16 * Math.sin(t * 2.3);
      const ws = 1 + 0.035 * Math.sin(t * 2.3);
      wingsGroup.scale.set(ws, 1 + 0.02 * Math.sin(t * 2.3), ws);
    }
  }

  function updateCamera(dt, t) {
    const targetBlend = view.mode === 'surface' ? 1 : 0;
    view.blend = damp(view.blend, targetBlend, 4.0, dt);
    if (Math.abs(view.blend - targetBlend) < 0.002) view.blend = targetBlend;
    view.dist = damp(view.dist, view.targetDist, 9, dt);
    if (view.mode === 'orbit' && !drag && pointers.size === 0 && performance.now() - view.lastInteract > 5000) {
      view.theta += dt * 0.045;
    }

    // 궤도 포즈 (세로 화면에서는 행성이 HUD 아래 화면 중앙보다 살짝 아래에 오도록 시선점을 위로)
    const fovO = orbitFov();
    const aspect = window.innerWidth / window.innerHeight;
    const wide = aspect >= 1.05;
    const effDist = view.dist * (wide ? 1.26 : 1.0);
    _sphere.set(effDist, view.phi, view.theta);
    _orbitPos.setFromSpherical(_sphere);
    const lookY = (wide ? 0.075 : 0.045) * 2 * effDist * Math.tan(THREE.MathUtils.degToRad(fovO / 2));
    dummyCam.position.copy(_orbitPos);
    dummyCam.up.set(0, 1, 0);
    dummyCam.lookAt(0, lookY, 0);
    _orbitQuat.copy(dummyCam.quaternion);

    // 표면 추적 포즈 (아바타를 화면 중앙보다 약간 아래에 두고 앞쪽 지면을 내려다봄)
    const up = avatarState.posDir, f = avatarState.facing;
    const ap = avatar.position;
    const side = _v1.crossVectors(f, up).normalize();
    _surfPos.copy(ap).addScaledVector(up, 0.38).addScaledVector(f, -0.86).addScaledVector(side, 0.05);
    // 카메라가 지형에 파고들지 않게 최소 높이 보정
    const camDir = _v2.copy(_surfPos).normalize();
    const camGround = Math.max(surfaceRadius(camDir), waterRadius(state.waterVisual)) + 0.1;
    if (_surfPos.length() < camGround) _surfPos.setLength(camGround);
    _surfLook.copy(ap).addScaledVector(up, 0.04).addScaledVector(f, 1.15);
    dummyCam.position.copy(_surfPos);
    dummyCam.up.copy(up);
    dummyCam.lookAt(_surfLook);
    _surfQuat.copy(dummyCam.quaternion);

    const e = view.blend * view.blend * (3 - 2 * view.blend);
    camera.position.lerpVectors(_orbitPos, _surfPos, e);
    camera.quaternion.copy(_orbitQuat).slerp(_surfQuat, e);
    const fov = lerp(fovO, 60, e);
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  let lastT = performance.now();
  let firstFrame = false;
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
    lastT = now;
    const t = now / 1000;

    // 물 차오름
    const wTarget = waterLevel(state.waterStep);
    if (state.waterVisual !== wTarget) {
      state.waterVisual = damp(state.waterVisual, wTarget, 2.2, dt);
      if (Math.abs(state.waterVisual - wTarget) < 0.003) state.waterVisual = wTarget;
    }
    updateWater(dt, t);

    // 초록 물듦
    const gTarget = treesGreen();
    if (state.greenVisual !== gTarget) {
      state.greenVisual = damp(state.greenVisual, gTarget, 1.5, dt);
      if (Math.abs(state.greenVisual - gTarget) < 0.004) state.greenVisual = gTarget;
      paintTerrain(state.greenVisual);
    }

    updateClouds(dt);
    updateAtmosphere(dt);
    updatePops(dt);
    updateAvatar(dt, t);
    updateCamera(dt, t);

    // 수정 반짝임
    for (let i = 0; i < crystalItems.length; i++) {
      const c = crystalItems[i];
      const ph = c.group.userData.phase || 0;
      const pulse = 1 + 0.09 * Math.sin(t * 2.2 + ph);
      c.spr.scale.set(0.95 * pulse, 0.95 * pulse, 1);
      c.light.intensity = 1.25 + 0.35 * Math.sin(t * 2.6 + ph);
      c.spr.material.opacity = 0.74 + 0.14 * Math.sin(t * 2.0 + ph);
    }

    starGroup.rotation.y = t * 0.004;
    starGroup.rotation.x = Math.sin(t * 0.02) * 0.02;

    renderer.render(scene, camera);
    if (!firstFrame) {
      firstFrame = true;
      atmo.visible = true;
      window.__dearthReady = true;
    }
  }

  // 리사이즈
  function onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', () => setTimeout(onResize, 120));

  // 디버그/검증 훅
  window.__dearth = {
    state: state, view: view, avatarState: avatarState,
    computeProgress: computeProgress,
    doAction: doAction, setMode: setMode, plantAt: plantAt, resetAll: resetAll,
    exportGLB: exportGLB,
    terrain: terrain, water: water, avatar: avatar, planetRoot: planetRoot,
    get counts() {
      return { trees: treeGroups.length, clouds: cloudItems.length, crystals: crystalItems.length };
    }
  };

  restartHint();
  requestAnimationFrame(tick);
})();
