/* 3D 비행 시뮬레이터 — CesiumJS + Google Photorealistic 3D Tiles
 * 좌표계: 위치와 기체 축(f=전방, r=오른쪽, u=위)을 모두 ECEF 벡터로 보관한다.
 * 회전은 기체 축 기준 소각 회전(로드리게스)으로 적분하므로 짐벌락 없이 루프/배럴롤이 가능하다.
 */
(() => {
  'use strict';
  const C = Cesium;
  const V3 = C.Cartesian3;
  const DEG = Math.PI / 180;
  const G = 9.81;

  // ---------- 출발 위치 ----------
  const LOCATIONS = [
    { name: '서울 한강 (여의도)', lon: 126.905, lat: 37.522, alt: 450, hdg: 75 },
    { name: '부산 해운대', lon: 129.13, lat: 35.145, alt: 400, hdg: 45 },
    { name: '제주 한라산', lon: 126.45, lat: 33.30, alt: 2400, hdg: 60 },
    { name: '뉴욕 맨해튼', lon: -74.03, lat: 40.69, alt: 450, hdg: 30 },
    { name: '샌프란시스코 금문교', lon: -122.50, lat: 37.80, alt: 350, hdg: 90 },
    { name: '파리 에펠탑', lon: 2.26, lat: 48.85, alt: 400, hdg: 60 },
    { name: '그랜드캐니언', lon: -112.20, lat: 36.07, alt: 2700, hdg: 80 },
  ];

  // ---------- 기종 (치수는 실제 기체 근삿값, 성능은 아케이드용으로 단순화) ----------
  // thrustAcc: 최대 추력 가속도 m/s², vMax: 해면 최대속도 m/s (항력계수 산출용), vStall: 실속 m/s,
  // v0: 출발 속도, roll/pitch/yaw: 최대 각속도 rad/s, L: 전장, span: 날개폭, D: 동체 지름
  const AIRCRAFT = [
    { id: 'c172', name: '세스나 172 (경비행기)', kind: 'light', L: 8.3, span: 11, D: 1.3,
      thrustAcc: 3.2, vMax: 72, vStall: 26, v0: 55, roll: 1.6, pitch: 0.8, yaw: 0.6, tail: '#c0392b' },
    { id: 'a320', name: 'Airbus A320', kind: 'jet', L: 37.6, span: 35.8, D: 4.0, sweep: 25, engines: [0.34],
      thrustAcc: 3.0, vMax: 250, vStall: 62, v0: 135, roll: 0.65, pitch: 0.32, yaw: 0.2, tail: '#1f4e9c', stripe: '#1f4e9c' },
    { id: 'b737', name: 'Boeing 737-800', kind: 'jet', L: 39.5, span: 35.8, D: 3.8, sweep: 25, engines: [0.32], winglet: true,
      thrustAcc: 3.1, vMax: 245, vStall: 64, v0: 135, roll: 0.65, pitch: 0.32, yaw: 0.2, tail: '#16325c', stripe: '#d23b3b' },
    { id: 'b787', name: 'Boeing 787-9', kind: 'jet', L: 62.8, span: 60.1, D: 5.8, sweep: 32, engines: [0.3],
      thrustAcc: 2.8, vMax: 255, vStall: 66, v0: 145, roll: 0.5, pitch: 0.27, yaw: 0.16, tail: '#0f7c8c', stripe: '#0f7c8c' },
    { id: 'b747', name: 'Boeing 747-400', kind: 'jet', L: 70.7, span: 64.4, D: 6.5, sweep: 37, engines: [0.3, 0.6], hump: true, winglet: true,
      thrustAcc: 2.6, vMax: 262, vStall: 70, v0: 150, roll: 0.42, pitch: 0.24, yaw: 0.14, tail: '#2b3f8c', stripe: '#2b3f8c' },
    { id: 'a380', name: 'Airbus A380', kind: 'jet', L: 72.7, span: 79.8, D: 7.1, hz: 1.22, sweep: 33, engines: [0.28, 0.55], winglet: true,
      thrustAcc: 2.5, vMax: 260, vStall: 68, v0: 150, roll: 0.38, pitch: 0.22, yaw: 0.13, tail: '#3a2f7a', stripe: '#b8952e' },
    { id: 'f16', name: '전투기 (F-16 계열)', kind: 'fighter', L: 15, span: 9.8, D: 1.2, gear: 1.7, eye: [3.7, 0.95],
      thrustAcc: 14, vMax: 420, vStall: 55, v0: 200, roll: 3.2, pitch: 1.1, yaw: 0.45, tail: '#6d7880',
      weapons: { gun: { name: '20mm 기관포', ammo: 510, rate: 16, speed: 1050 }, msl: { name: '미사일', n: 6, speed: 750, turn: 1.6 } } },
    { id: 'ah64', name: 'AH-64 아파치 (공격 헬기)', kind: 'heli', L: 17.7, span: 14.6, D: 1.6, gear: 1.9, eye: [3.6, 0.8],
      thrustAcc: 0, vMax: 85, vStall: 0, v0: 25, roll: 0.9, pitch: 0.9, yaw: 1.2, tail: '#4a5a3a',
      weapons: { gun: { name: '30mm 기관포', ammo: 1200, rate: 10, speed: 800 }, msl: { name: '헬파이어', n: 8, speed: 420, turn: 1.3 } } },
  ];
  let AC = AIRCRAFT[1];
  let P = {};
  function applyAircraft(ac) {
    AC = ac;
    P = {
      thrustAcc: ac.thrustAcc,
      dragK: ac.thrustAcc / (ac.vMax * ac.vMax),
      vStall: ac.vStall,
      maxRoll: ac.roll, maxPitch: ac.pitch, maxYaw: ac.yaw,
      gearHeight: ac.gear ?? (ac.kind === 'light' ? 1.6 : ac.D * (ac.hz || 1) / 2 + ac.D * 0.45),
    };
  }

  // ---------- 상태 ----------
  const S = {
    pos: new V3(), f: new V3(), r: new V3(), u: new V3(),
    speed: 110, sink: 0, throttle: 0.55,
    groundH: undefined, onGround: false, crashed: false, paused: false,
    view: 'external', invert: false,
    stickActive: false, rudderHeld: false, mouseX: 0, mouseY: 0,
    keys: {}, camAz: 0, camEl: 12 * DEG, camDist: 38, camPos: undefined,
    stall: false, loc: LOCATIONS[0], frame: 0, timeScale: 1, route: null,
  };

  // ---------- 벡터 유틸 ----------
  const add = (a, b) => V3.add(a, b, new V3());
  const sub = (a, b) => V3.subtract(a, b, new V3());
  const mul = (a, s) => V3.multiplyByScalar(a, s, new V3());
  const dot = V3.dot;
  const cross = (a, b) => V3.cross(a, b, new V3());
  const norm = (a) => V3.normalize(a, new V3());
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  function rot(v, axis, ang) { // 로드리게스 회전 (axis 단위벡터)
    const c = Math.cos(ang), s = Math.sin(ang), k = dot(axis, v) * (1 - c), x = cross(axis, v);
    return new V3(v.x * c + x.x * s + axis.x * k, v.y * c + x.y * s + axis.y * k, v.z * c + x.z * s + axis.z * k);
  }
  function rotateBody(axis, ang) {
    if (!ang) return;
    S.f = rot(S.f, axis, ang); S.r = rot(S.r, axis, ang); S.u = rot(S.u, axis, ang);
  }
  function orthonormalize() {
    S.f = norm(S.f); S.r = norm(cross(S.f, S.u)); S.u = norm(cross(S.r, S.f));
  }
  function enu(pos) {
    const m = C.Transforms.eastNorthUpToFixedFrame(pos);
    const col = (i) => new V3(m[i * 4], m[i * 4 + 1], m[i * 4 + 2]);
    return { e: col(0), n: col(1), up: col(2) };
  }

  // ---------- 화면 요소 ----------
  const $ = (id) => document.getElementById(id);
  const hud = $('hud'), ctx = hud.getContext('2d');
  const msg = $('msg'), statusEl = $('status');
  let viewer, planePrim, tileset = null;
  // 3D 지형: ArcGIS World Elevation (API 키 불필요)
  const ELEV_URL = 'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer';
  let terrainProvider = null, terrainOn = false;

  function fillLocationSelects() {
    for (const sel of [$('selLoc'), $('startLoc')]) {
      LOCATIONS.forEach((l, i) => sel.add(new Option(l.name, i)));
    }
    for (const sel of [$('selAc'), $('startAc')]) {
      AIRCRAFT.forEach((a, i) => sel.add(new Option(a.name, i)));
      sel.value = String(AIRCRAFT.indexOf(AC));
    }
  }
  function setAircraft(i) {
    applyAircraft(AIRCRAFT[i]);
    $('selAc').value = String(i);
    if (viewer) {
      buildPlane();
      if (S.route) { const R = S.route; setRoute(planRoute(R.dep.icao, R.D0.code, R.arr.icao, R.A0.code, AC), true); }
      else resetFlight();
      updateStatus();
    }
  }
  let bgMode = '';
  function updateStatus() {
    statusEl.textContent = AC.name + ' · 배경: ' + bgMode + (GPU.name ? ` · GPU: ${GPU.name}${GPU.tier === 'high' ? ' (고화질)' : ''}` : '') +
      (GPU.fps ? ` · ${GPU.fps} FPS` : '');
    statusEl.style.color = GPU.tier === 'soft' ? '#ffb02e' : '';
  }

  // ---------- GPU 감지 ----------
  // 실제로 쓰이는 GPU 이름을 읽어 외장 GPU면 해상도·안티앨리어싱·지도 디테일을 높인다.
  // 소프트웨어 렌더링(하드웨어 가속 꺼짐)이면 경고한다.
  const GPU = { name: '', tier: 'normal', fps: 0, frames: 0, t0: 0 };
  function detectGpu(scene) {
    let raw = '';
    try {
      const gl = scene.context._gl;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      raw = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    } catch (err) { console.warn(err); }
    // "ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)" → "NVIDIA GeForce RTX 5070 Ti"
    const m = /ANGLE \([^,]*,\s*(.+?)(?:\s*\(0x[0-9a-f]+\))?\s*(?:Direct3D|OpenGL|Vulkan|Metal|,)/i.exec(raw);
    GPU.name = (m ? m[1] : raw).trim() || '알 수 없음';
    if (/SwiftShader|llvmpipe|Basic Render|Software/i.test(raw)) GPU.tier = 'soft';
    else if (/NVIDIA|GeForce|Quadro|RTX|Radeon RX|Radeon Pro|Arc\(TM\) A|Arc A\d/i.test(raw)) GPU.tier = 'high';
    console.info('WebGL GPU:', raw, '→', GPU.tier);
    if (GPU.tier === 'high') {
      viewer.useBrowserRecommendedResolution = false; // 고해상도 화면에서 실제 픽셀 수로 렌더링
      scene.msaaSamples = 4;
      scene.globe.maximumScreenSpaceError = 1.5;      // 지형·위성사진 디테일 상향 (기본 2)
    } else if (GPU.tier === 'soft') {
      alert('브라우저가 GPU를 쓰지 않고 있습니다 (소프트웨어 렌더링: ' + GPU.name + ').\n' +
        '브라우저 설정 → 시스템 → "가능한 경우 그래픽 가속 사용"을 켜고 브라우저를 다시 시작하세요.');
    }
  }
  function countFps(now) {
    GPU.frames++;
    if (!GPU.t0) GPU.t0 = now;
    if (now - GPU.t0 >= 1000) {
      GPU.fps = Math.round(GPU.frames * 1000 / (now - GPU.t0));
      GPU.frames = 0; GPU.t0 = now;
      updateStatus();
    }
  }

  // ---------- 구글 지도에서 출발 위치 선택 (Maps JavaScript API, 입력한 API 키 사용) ----------
  let pickMap = null, pickMarker = null, mapsLoading = null, customIdx = -1;
  function loadGoogleMaps(key) {
    if (window.google && window.google.maps) return Promise.resolve();
    if (mapsLoading) return mapsLoading;
    mapsLoading = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}`;
      s.async = true;
      s.onload = res;
      s.onerror = () => { mapsLoading = null; rej(new Error('Google 지도를 불러오지 못했습니다.')); };
      document.head.appendChild(s);
    });
    return mapsLoading;
  }
  async function openPicker() {
    const key = $('apiKey').value.trim();
    $('pickBox').style.display = 'block';
    if (!key) { $('pickInfo').textContent = '지도를 쓰려면 위에 Google Maps API 키(Maps JavaScript API 사용 설정)를 입력하세요.'; return; }
    try { await loadGoogleMaps(key); } catch (err) { $('pickInfo').textContent = err.message; return; }
    if (!pickMap) {
      pickMap = new google.maps.Map($('pickMap'), {
        center: { lat: 37.52, lng: 126.9 }, zoom: 9, mapTypeId: 'hybrid',
        streetViewControl: false, fullscreenControl: false, mapTypeControl: false,
      });
      pickMap.addListener('click', (e) => setPicked(e.latLng.lat(), e.latLng.lng()));
    }
    $('pickInfo').textContent = '지도를 클릭하면 그 위치가 출발 위치가 됩니다.';
  }
  function setPicked(lat, lon) {
    if (!pickMarker) pickMarker = new google.maps.Marker({ map: pickMap });
    pickMarker.setPosition({ lat, lng: lon });
    const name = `지도 선택 (${lat.toFixed(3)}, ${lon.toFixed(3)})`;
    const loc = { name, lon, lat, alt: 450, hdg: 75, custom: true };
    if (customIdx < 0) {
      LOCATIONS.push(loc);
      customIdx = LOCATIONS.length - 1;
      for (const sel of [$('selLoc'), $('startLoc')]) sel.add(new Option(name, customIdx));
    } else {
      LOCATIONS[customIdx] = loc;
      for (const sel of [$('selLoc'), $('startLoc')]) {
        [...sel.options].find((o) => +o.value === customIdx).text = name;
      }
    }
    $('startLoc').value = String(customIdx);
    $('pickInfo').textContent = '선택됨: ' + name + ' — 아래 "시작"으로 출발하세요.';
  }

  // ---------- 비행기 모델 (박스·원통 조합 프리미티브) ----------
  // 기체 좌표: x=전방, y=왼쪽, z=위. box: d=[x,y,z 크기], cyl: x축 방향 원통(len, rf=앞 반지름, rb=뒤 반지름, sz=높이 배율)
  const WHITE = '#eef2f5', GREY = '#b9c2ca', DARK = '#2a3038', ENGINE = '#8d969e';
  function partsLight(ac) {
    return [
      { t: 'box', c: [0, 0, 0], d: [6.5, 1.15, 1.3], col: WHITE },
      { t: 'cyl', c: [3.6, 0, -0.05], len: 1.2, rf: 0.4, rb: 0.6, col: GREY },
      { t: 'box', c: [4.25, 0, -0.05], d: [0.08, 0.12, 1.9], col: DARK },            // 프로펠러
      { t: 'box', c: [1.2, 0, 0.55], d: [1.6, 1.05, 0.5], col: '#4b88c8' },          // 창
      { t: 'box', c: [0.9, 0, 0.95], d: [1.6, ac.span, 0.14], col: WHITE },          // 고익
      { t: 'box', c: [0.9, ac.span / 2 - 0.15, 0.95], d: [1.6, 0.3, 0.16], col: '#e03030' },
      { t: 'box', c: [0.9, -ac.span / 2 + 0.15, 0.95], d: [1.6, 0.3, 0.16], col: '#20b040' },
      { t: 'box', c: [0.6, 1.4, 0.2], d: [0.12, 0.08, 1.6], col: GREY, roll: 35 },   // 지주
      { t: 'box', c: [0.6, -1.4, 0.2], d: [0.12, 0.08, 1.6], col: GREY, roll: -35 },
      { t: 'cyl', c: [-4.1, 0, 0.15], len: 2.2, rf: 0.6, rb: 0.2, col: WHITE },
      { t: 'box', c: [-4.6, 0, 0.2], d: [1.1, 3.4, 0.1], col: WHITE },
      { t: 'box', c: [-4.6, 0, 1.0], d: [1.3, 0.12, 1.5], col: ac.tail, pitch: -20 },
      { t: 'box', c: [1.0, 0, -0.95], d: [0.25, 2.4, 0.08], col: DARK },             // 주 착륙장치
    ];
  }
  function partsJet(ac) {
    const { L, span, D } = ac, R = D / 2, hz = ac.hz || 1, sw = ac.sweep * DEG;
    const p = [];
    const bodyLen = L * 0.66;
    p.push({ t: 'cyl', c: [0, 0, 0], len: bodyLen, rf: R, rb: R, sz: hz, col: WHITE });
    p.push({ t: 'cyl', c: [bodyLen / 2 + L * 0.06, 0, -R * 0.1], len: L * 0.12, rf: R * 0.18, rb: R, sz: hz, col: WHITE });
    p.push({ t: 'cyl', c: [-bodyLen / 2 - L * 0.1, 0, R * 0.3], len: L * 0.2, rf: R, rb: R * 0.15, sz: hz * 0.9, col: WHITE });
    p.push({ t: 'box', c: [bodyLen / 2 + L * 0.075, 0, R * 0.35 * hz], d: [L * 0.03, R * 1.1, R * 0.28], col: DARK }); // 조종석 창
    p.push({ t: 'box', c: [0, 0, R * 0.25 * hz], d: [bodyLen, D + 0.04, R * 0.12], col: DARK });  // 객실 창 띠
    if (ac.stripe) p.push({ t: 'box', c: [0, 0, -R * 0.25 * hz], d: [bodyLen, D + 0.05, R * 0.2], col: ac.stripe });
    if (ac.hump) p.push({ t: 'cyl', c: [bodyLen * 0.28, 0, R * 0.55], len: L * 0.3, rf: R * 0.55, rb: R * 0.7, col: WHITE });

    // 주익 (후퇴각 반영해 회전한 박스), 엔진
    const wingX = L * 0.04, half = span / 2 - R, chord = span * 0.17, wz = -R * 0.45 * hz;
    const along = (s) => [wingX - s * Math.tan(sw), R + s]; // 날개 시작점에서 s만큼 바깥
    for (const side of [1, -1]) {
      const segLen = half / Math.cos(sw);
      p.push({ t: 'box', c: [wingX - (half / 2) * Math.tan(sw), side * (R + half / 2), wz], d: [chord * 0.75, segLen, D * 0.08],
        col: GREY, yaw: side * ac.sweep });
      p.push({ t: 'box', c: [wingX + chord * 0.15, side * R * 1.2, wz], d: [chord * 1.1, R * 1.4, D * 0.1], col: GREY }); // 날개 뿌리
      if (ac.winglet) {
        const [tx, ty] = along(half);
        p.push({ t: 'box', c: [tx - chord * 0.15, side * ty, wz + D * 0.3], d: [chord * 0.3, D * 0.05, D * 0.6], col: ac.tail, pitch: -30 });
      }
      for (const fr of ac.engines) {
        const [ex, ey] = along(half * fr);
        const er = D * 0.28, el = D * 1.05;
        p.push({ t: 'cyl', c: [ex + el * 0.3, side * ey, wz - er * 1.15], len: el, rf: er, rb: er * 0.75, col: ENGINE });
        p.push({ t: 'cyl', c: [ex + el * 0.3 + el / 2 + 0.02, side * ey, wz - er * 1.15], len: 0.05, rf: er * 0.85, rb: er * 0.85, col: DARK });
        p.push({ t: 'box', c: [ex, side * ey, wz - er * 0.45], d: [el * 0.7, D * 0.05, er * 0.9], col: GREY });
      }
    }
    // 꼬리날개
    const tx = -bodyLen / 2 - L * 0.13, hs = span * 0.18;
    for (const side of [1, -1]) {
      p.push({ t: 'box', c: [tx - (hs / 2) * Math.tan(sw), side * (R * 0.4 + hs / 2), R * 0.35], d: [chord * 0.45, hs / Math.cos(sw), D * 0.05],
        col: GREY, yaw: side * ac.sweep });
    }
    const finH = D * 1.65 * hz;
    p.push({ t: 'box', c: [tx - finH * 0.35, 0, R * hz * 0.6 + finH / 2], d: [chord * 0.7, D * 0.06, finH], col: ac.tail, pitch: -(ac.sweep + 8) });
    return p;
  }
  function partsFighter(ac) {
    const CAM = '#8a959e', p = [];
    p.push({ t: 'cyl', c: [0, 0, 0], len: 10, rf: 0.62, rb: 0.6, col: CAM });
    p.push({ t: 'cyl', c: [6.2, 0, -0.05], len: 2.4, rf: 0.06, rb: 0.6, col: CAM });               // 기수
    p.push({ t: 'cyl', c: [-5.6, 0, 0], len: 1.2, rf: 0.6, rb: 0.45, col: '#3b3f44' });            // 배기구
    p.push({ t: 'box', c: [3.3, 0, 0.6], d: [2.6, 0.62, 0.5], col: '#5d8fb5', pitch: -4 });        // 캐노피
    p.push({ t: 'box', c: [1.3, 0, -0.62], d: [3.2, 1.0, 0.55], col: '#5f676e' });                // 흡입구
    for (const side of [1, -1]) {
      p.push({ t: 'box', c: [-1.2, side * 2.7, -0.05], d: [2.6, 4.4, 0.12], col: CAM, yaw: side * 35 });   // 주익
      p.push({ t: 'box', c: [0.9, side * 0.85, -0.02], d: [5.4, 1.2, 0.1], col: CAM });                  // 스트레이크
      p.push({ t: 'box', c: [-5.0, side * 1.75, -0.05], d: [1.5, 2.4, 0.08], col: CAM, yaw: side * 35 });  // 수평 꼬리날개
      p.push({ t: 'cyl', c: [-1.0, side * 4.9, -0.05], len: 3, rf: 0.1, rb: 0.1, col: WHITE });          // 날개 끝 미사일
      p.push({ t: 'cyl', c: [0.2, side * 2.6, -0.45], len: 3, rf: 0.11, rb: 0.11, col: WHITE });         // 날개 아래 미사일
    }
    p.push({ t: 'box', c: [-4.3, 0, 1.55], d: [2.4, 0.1, 2.6], col: ac.tail, pitch: -35 });           // 수직 꼬리날개
    return p;
  }
  function partsHeli(ac) {
    const OL = ac.tail, DK = '#2f3a28', p = [];
    p.push({ t: 'box', c: [0.5, 0, 0], d: [6.8, 1.3, 1.8], col: OL });                          // 동체
    p.push({ t: 'box', c: [4.3, 0, -0.25], d: [1.8, 1.0, 1.2], col: OL, pitch: 12 });           // 기수
    p.push({ t: 'cyl', c: [5.3, 0, -0.55], len: 0.6, rf: 0.35, rb: 0.4, col: DK });              // 센서 터릿
    p.push({ t: 'box', c: [2.6, 0, 1.05], d: [3.4, 0.95, 0.75], col: '#3d5868', pitch: -6 });   // 탠덤 조종석
    p.push({ t: 'cyl', c: [-5.4, 0, 0.45], len: 7.4, rf: 0.55, rb: 0.25, col: OL });            // 꼬리 붐
    p.push({ t: 'box', c: [-9.1, 0, 1.3], d: [1.2, 0.14, 2.3], col: OL, pitch: -20 });          // 수직 꼬리날개
    p.push({ t: 'box', c: [-8.6, 0, 0.35], d: [0.9, 3.4, 0.08], col: OL });                     // 수평 안정판
    p.push({ t: 'box', c: [-9.3, 0.3, 1.7], d: [2.6, 0.05, 0.25], col: DK });                   // 꼬리 로터
    p.push({ t: 'box', c: [-9.3, 0.3, 1.7], d: [0.25, 0.05, 2.6], col: DK });
    p.push({ t: 'box', c: [0.5, 0, 1.4], d: [0.5, 0.5, 1.0], col: DK });                        // 로터 마스트
    p.push({ t: 'cyl', c: [3.4, 0, -1.15], len: 1.9, rf: 0.07, rb: 0.07, col: DK });            // 30mm 기관포
    p.push({ t: 'box', c: [-2.8, 0, -0.9], d: [0.2, 0.2, 0.8], col: DK });                      // 꼬리 바퀴
    for (const side of [1, -1]) {
      p.push({ t: 'cyl', c: [0.0, side * 0.95, 0.95], len: 2.8, rf: 0.38, rb: 0.42, col: OL }); // 엔진
      p.push({ t: 'box', c: [0.4, side * 1.7, 0.1], d: [1.3, 2.4, 0.12], col: OL });            // 날개
      p.push({ t: 'cyl', c: [0.5, side * 2.5, -0.35], len: 1.7, rf: 0.3, rb: 0.3, col: DK });   // 로켓 포드
      p.push({ t: 'cyl', c: [0.3, side * 1.4, -0.35], len: 1.5, rf: 0.1, rb: 0.1, col: '#c9c9b0' }); // 헬파이어
      p.push({ t: 'box', c: [2.3, side * 1.15, -1.35], d: [0.35, 0.2, 1.0], col: DK });         // 주 바퀴
    }
    return p;
  }
  const ROTOR_HUB = [0.5, 0, 1.95];
  function makePrim(parts, translucent) {
    const VF = C.PerInstanceColorAppearance.VERTEX_FORMAT;
    const qAxis = (axis, deg) => C.Quaternion.fromAxisAngle(axis, deg * DEG);
    const instances = parts.map((pt) => {
      let q = C.Quaternion.IDENTITY.clone();
      if (pt.yaw) q = C.Quaternion.multiply(q, qAxis(V3.UNIT_Z, pt.yaw), new C.Quaternion());
      if (pt.pitch) q = C.Quaternion.multiply(q, qAxis(V3.UNIT_Y, pt.pitch), new C.Quaternion());
      if (pt.roll) q = C.Quaternion.multiply(q, qAxis(V3.UNIT_X, pt.roll), new C.Quaternion());
      let geometry, scale = new V3(1, 1, 1);
      if (pt.t === 'box') {
        geometry = C.BoxGeometry.fromDimensions({ dimensions: new V3(...pt.d), vertexFormat: VF });
      } else { // 원통: 로컬 z축 → 기체 x축(전방). 로컬 x축은 기체 -z(높이) 방향이 되므로 sz는 x에 적용
        geometry = new C.CylinderGeometry({ length: pt.len, topRadius: pt.rf, bottomRadius: pt.rb, slices: 24, vertexFormat: VF });
        q = C.Quaternion.multiply(q, qAxis(V3.UNIT_Y, 90), new C.Quaternion());
        scale = new V3(pt.sz || 1, 1, 1);
      }
      return new C.GeometryInstance({
        geometry,
        modelMatrix: C.Matrix4.fromTranslationRotationScale(new C.TranslationRotationScale(new V3(...pt.c), q, scale)),
        attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(pt.col)) },
      });
    });
    return viewer.scene.primitives.add(new C.Primitive({
      geometryInstances: instances,
      appearance: new C.PerInstanceColorAppearance({ translucent: !!translucent }),
      asynchronous: false,
    }));
  }
  let rotorPrim = null;
  function buildPlane() {
    if (planePrim) viewer.scene.primitives.remove(planePrim);
    if (rotorPrim) { viewer.scene.primitives.remove(rotorPrim); rotorPrim = null; }
    const parts = { light: partsLight, jet: partsJet, fighter: partsFighter, heli: partsHeli }[AC.kind](AC);
    planePrim = makePrim(parts);
    if (AC.kind === 'heli') { // 주 로터는 따로 만들어 매 프레임 회전 (반투명으로 회전감 표현)
      const R = AC.span;
      rotorPrim = makePrim([
        { t: 'box', c: [0, 0, 0], d: [R, 0.55, 0.06], col: 'rgba(30,34,30,0.6)' },
        { t: 'box', c: [0, 0, 0], d: [0.55, R, 0.06], col: 'rgba(30,34,30,0.6)' },
        { t: 'box', c: [0, 0, 0], d: [0.9, 0.9, 0.4], col: '#2f3a28' },
      ], true);
    }
  }
  function updatePlaneMatrix() {
    const { f, r, u, pos: p } = S, l = mul(r, -1);
    planePrim.modelMatrix = new C.Matrix4(
      f.x, l.x, u.x, p.x,
      f.y, l.y, u.y, p.y,
      f.z, l.z, u.z, p.z,
      0, 0, 0, 1);
    planePrim.show = S.view === 'external';
    if (rotorPrim) {
      const local = C.Matrix4.fromTranslationQuaternionRotationScale(new V3(...ROTOR_HUB),
        C.Quaternion.fromAxisAngle(V3.UNIT_Z, S.rotorAng || 0), new V3(1, 1, 1));
      rotorPrim.modelMatrix = C.Matrix4.multiply(planePrim.modelMatrix, local, new C.Matrix4());
      rotorPrim.show = S.view === 'external';
    }
  }

  // ---------- 초기화 / 재시작 ----------
  function resetFlight(loc = S.loc) {
    S.loc = loc;
    const onRwy = !!loc.airport;
    S.pos = V3.fromDegrees(loc.lon, loc.lat, onRwy ? loc.groundH + P.gearHeight : loc.alt);
    const { e, n, up } = enu(S.pos), h = loc.hdg * DEG;
    S.f = add(mul(n, Math.cos(h)), mul(e, Math.sin(h)));
    S.r = sub(mul(e, Math.cos(h)), mul(n, Math.sin(h)));
    S.u = up;
    S.speed = AC.v0; S.sink = 0; S.throttle = { light: 0.75, fighter: 0.55, heli: 0.5 }[AC.kind] ?? 0.6;
    S.vel = mul(S.f, AC.v0); S.hHdg = h; S.hPitch = 0; S.hRoll = 0;
    resetWeapons();
    S.camDist = AC.kind === 'light' ? 22 : AC.span * 1.3 + 15;
    S.crashed = false; S.onGround = false; S.groundH = undefined; S.camPos = undefined; S.pullUp = false;
    S.arrived = false; S.landCfg = false;
    if (onRwy) { // 활주로 위 정지 상태에서 출발
      S.speed = 0; S.vel = new V3(); S.throttle = 0; S.onGround = true; S.groundH = loc.groundH;
    }
    if (AP.on) apSet(true); // 단계·목표 다시 잡기
    NAV.track = [];
    msg.style.display = 'none';
    setDaylight(loc.lon);
  }
  function setDaylight(lon) { // 현지 정오 무렵으로 고정해 기체 조명이 밝게 보이도록
    const d = new Date();
    d.setUTCHours(12, 0, 0, 0);
    d.setTime(d.getTime() - (lon / 15) * 3600e3);
    viewer.clock.currentTime = C.JulianDate.fromDate(d);
    viewer.clock.shouldAnimate = false;
  }

  // ---------- 조이스틱(게임패드) ----------
  // 축 규약은 마우스 조종간과 같다: 오른쪽/아래 = +
  // 왼쪽 스틱 = 롤/피치, 오른쪽 스틱 = 스로틀(위로 = 증가, 놓으면 그 값 유지)
  // LB/RB·LT/RT = 요(방향타), Start = 일시정지, Y = 시점 전환
  const PAD_DZ = 0.12;
  const padShape = (v) => {
    if (Math.abs(v) < PAD_DZ) return 0;
    const a = (Math.abs(v) - PAD_DZ) / (1 - PAD_DZ), s = Math.sign(v);
    return s * (0.45 * a + 0.55 * a * a);
  };
  const pad = { x: 0, y: 0, yaw: 0, thr: 0, fire: false, on: false, prev: [] };
  function readPad() {
    const list = navigator.getGamepads ? navigator.getGamepads() : [];
    let gp = null;
    for (const g of list) if (g && g.connected) { gp = g; break; }
    pad.on = !!gp;
    if (!gp) { pad.x = pad.y = pad.yaw = pad.thr = 0; pad.fire = false; return; }
    const a = gp.axes;
    pad.x = padShape(a[0] || 0);
    pad.y = padShape(a[1] || 0);
    const bv = (i) => (gp.buttons[i] ? (gp.buttons[i].value || (gp.buttons[i].pressed ? 1 : 0)) : 0);
    pad.yaw = clamp(bv(7) - bv(6) + bv(5) - bv(4), -1, 1);
    pad.thr = -padShape(a[3] || 0);
    const edge = (i) => {
      const p = !!(gp.buttons[i] && gp.buttons[i].pressed), was = pad.prev[i];
      pad.prev[i] = p;
      return p && !was;
    };
    pad.fire = !!(gp.buttons[0] && gp.buttons[0].pressed);
    if (edge(1)) fireMissile();
    if (edge(9)) togglePause();
    if (edge(3)) toggleView();
  }

  // ---------- 입력 ----------
  function stickInput() {
    if (!S.stickActive) return { x: 0, y: 0 };
    const shape = (v) => {
      const dz = 0.06, a = Math.max(0, Math.abs(v) - dz) / (1 - dz);
      const s = Math.sign(v) * Math.min(1, a);
      return 0.45 * s + 0.55 * s * Math.abs(s); // 중앙은 부드럽게
    };
    const x = (S.mouseX - innerWidth / 2) / (innerWidth * 0.35);
    const y = (S.mouseY - innerHeight / 2) / (innerHeight * 0.35);
    return { x: shape(x), y: shape(y) };
  }

  function setupInput() {
    const isUI = (e) => e.target.closest && e.target.closest('.ui, #start, .cesium-widget-credits, .cesium-credit-lightbox-overlay');
    addEventListener('pointermove', (e) => { S.mouseX = e.clientX; S.mouseY = e.clientY; S.rudderHeld = (e.buttons & 2) !== 0; });
    addEventListener('pointerdown', (e) => {
      if (isUI(e)) return;
      if (e.button === 0) {
        S.stickActive = !S.stickActive;
        if (S.stickActive && AP.on) { apSet(false); showTip('자동조종 해제 — 수동 조종'); }
      }
      if (e.button === 2) { S.rudderHeld = true; if (!S.stickActive) S.stickActive = true; }
    });
    addEventListener('pointerup', (e) => { if (e.button === 2) S.rudderHeld = false; });
    addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('wheel', (e) => {
      if (isUI(e) && !e.target.closest('#throttle')) return;
      S.throttle = clamp(S.throttle - Math.sign(e.deltaY) * 0.05, 0, 1);
      e.preventDefault();
    }, { passive: false });
    addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      S.keys[e.code] = true;
      switch (e.code) {
        case 'KeyC': toggleView(); break;
        case 'KeyP': togglePause(); break;
        case 'Space': e.preventDefault(); if (!AC.weapons && !e.repeat) showTip('이 기종은 무장이 없습니다 (전투기·아파치 선택)'); break;
        case 'KeyV': fireMissile(); break;
        case 'KeyO': apSet(); break;
        case 'KeyG': if (AC.kind !== 'heli') { S.landCfg = !S.landCfg; showTip('플랩·착륙장치 ' + (S.landCfg ? '내림' : '올림')); } break;
        case 'BracketRight': setTimeScale(S.timeScale * 2); break;
        case 'BracketLeft': setTimeScale(S.timeScale / 2); break;
        case 'PageUp': case 'PageDown': e.preventDefault(); break;
        case 'KeyR': resetFlight(); break;
        case 'KeyI': toggleInvert(); break;
        case 'KeyT': toggleTerrain(); break;
        case 'KeyM': toggleSound(); break;
        case 'KeyH': $('help').classList.toggle('hidden'); break;
        case 'KeyF': document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); break;
        case 'Escape': S.stickActive = false; break;
      }
    });
    addEventListener('keyup', (e) => { S.keys[e.code] = false; if (e.code === 'Space') e.preventDefault(); });

    // 스로틀 막대 드래그
    const thr = $('throttle');
    let dragging = false;
    const setFromY = (y) => { const b = thr.getBoundingClientRect(); S.throttle = clamp((b.bottom - 3 - y) / (b.height - 6), 0, 1); };
    thr.addEventListener('pointerdown', (e) => { dragging = true; setFromY(e.clientY); e.preventDefault(); });
    addEventListener('pointermove', (e) => { if (dragging) setFromY(e.clientY); });
    addEventListener('pointerup', () => { dragging = false; });

    $('btnView').onclick = toggleView;
    $('btnInvert').onclick = toggleInvert;
    $('btnPause').onclick = togglePause;
    $('btnReset').onclick = () => resetFlight();
    $('btnHelp').onclick = () => $('help').classList.toggle('hidden');
    $('btnTerrain').onclick = toggleTerrain;
    $('btnSound').onclick = () => { initAudio(); toggleSound(); };
    $('selLoc').onchange = (e) => { setRoute(null); resetFlight(LOCATIONS[+e.target.value]); e.target.blur(); };
    $('btnAP').onclick = () => apSet();
    $('selTime').onchange = (e) => { setTimeScale(+e.target.value); e.target.blur(); };
    $('btnBrief').onclick = () => $('briefPanel').classList.toggle('hidden');
    $('selAc').onchange = (e) => { setAircraft(+e.target.value); e.target.blur(); };
  }
  function toggleView() {
    S.view = S.view === 'external' ? 'cockpit' : 'external';
    $('btnView').textContent = '시점: ' + (S.view === 'external' ? '외부' : '조종사');
    S.camPos = undefined;
  }
  function toggleInvert() {
    S.invert = !S.invert;
    $('btnInvert').textContent = '마우스 상하 반전: ' + (S.invert ? '켬' : '끔');
    $('btnInvert').classList.toggle('on', S.invert);
  }
  function toggleTerrain() {
    if (!terrainProvider) { statusEl.textContent = '3D 지형을 사용할 수 없습니다 (위성사진 모드에서만, 로딩 성공 시)'; return; }
    terrainOn = !terrainOn;
    viewer.terrainProvider = terrainOn ? terrainProvider : new C.EllipsoidTerrainProvider();
    $('btnTerrain').textContent = '지형: ' + (terrainOn ? '3D' : '평지');
    $('btnTerrain').classList.toggle('on', terrainOn);
    bgMode = 'Esri 위성사진' + (terrainOn ? ' + 3D 지형' : ' (평지)');
    updateStatus();
    if (S.route) setupRouteGround(S.route).then(() => { S.loc = routeStartLoc(S.route); drawRoute3D(S.route); });
  }
  function setTimeScale(v) {
    S.timeScale = clamp(Math.round(v), 1, 64);
    $('selTime').value = String(S.timeScale);
    showTip('시간 배속 ×' + S.timeScale);
  }
  // 경로 적용 (null이면 자유 비행). restart면 출발 활주로에서 다시 시작
  async function setRoute(R, restart) {
    S.route = R;
    NAV.dest = null;
    if (!R) { drawRoute3D(null); $('btnBrief').style.display = 'none'; $('briefPanel').classList.add('hidden'); return; }
    await setupRouteGround(R);
    drawRoute3D(R);
    $('briefPanel').innerHTML = '<div class="close" onclick="this.parentNode.classList.add(\'hidden\')">✕</div>' + briefHtml(R);
    $('btnBrief').style.display = '';
    NAV.fit = true;
    if (restart) { AP.wp = 1; resetFlight(routeStartLoc(R)); }
  }
  function togglePause() {
    S.paused = !S.paused;
    $('btnPause').classList.toggle('on', S.paused);
    $('btnPause').textContent = S.paused ? '계속' : '일시정지';
  }

  // ---------- 지면 높이 ----------
  const scratchCarto = new C.Cartographic();
  function sampleGround() {
    const carto = C.Cartographic.fromCartesian(S.pos, undefined, scratchCarto);
    if (tileset) {
      if (viewer.scene.sampleHeightSupported) {
        const h = viewer.scene.sampleHeight(carto, [planePrim, rotorPrim, fx && fx.pts].filter(Boolean));
        if (h !== undefined) S.groundH = h;
      }
    } else {
      const h = viewer.scene.globe.getHeight(carto);
      if (h !== undefined) S.groundH = h; else if (S.groundH === undefined) S.groundH = 0; // 타일 로딩 전이면 이전 값 유지
    }
  }

  // ---------- 물리 ----------
  function physics(dt) {
    const k = S.keys;
    if (!AP.on) {
      if (k.KeyW || k.ShiftLeft) S.throttle = clamp(S.throttle + 0.4 * dt, 0, 1);
      if (k.KeyS || k.ControlLeft) S.throttle = clamp(S.throttle - 0.4 * dt, 0, 1);
      S.throttle = clamp(S.throttle + pad.thr * 0.8 * dt, 0, 1);
    }

    const stick = stickInput();
    let pitchIn = (S.invert ? 1 : -1) * clamp(stick.y + pad.y, -1, 1); // 기본: 위 = 기수 상승
    let rollIn = clamp((S.rudderHeld ? 0 : stick.x) + pad.x, -1, 1);
    let yawIn = (S.rudderHeld ? stick.x : 0) + pad.yaw;
    if (k.KeyQ || k.KeyA) yawIn -= 1;
    if (k.KeyE || k.KeyD) yawIn += 1;
    yawIn = clamp(yawIn, -1, 1);

    const up = norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    if (AP.on) ({ pitchIn, rollIn, yawIn } = (AC.kind === 'heli' ? apHeli : apFixedWing)(dt, fstate(up)));
    if (!AP.on && S.route && S.onGround && S.speed < 2 && !S.arrived && S.agl !== undefined &&
        gcDist(fstate(up), S.route.aim).d < 5000) arrive(); // 수동으로 도착 공항에 착륙·정지
    if (AC.kind === 'heli') { physicsHeli(dt, pitchIn, rollIn, yawIn, up); return; }
    const eff = clamp(S.speed / (P.vStall * 1.4), 0.15, 1);              // 저속에서는 조종면 효율 저하

    // 1) 조종 입력 → 기체 축 회전
    rotateBody(S.r, pitchIn * P.maxPitch * eff * dt);
    rotateBody(S.f, rollIn * P.maxRoll * eff * dt);
    rotateBody(S.u, -yawIn * P.maxYaw * eff * dt);

    // 2) 경사 선회: 뱅크각에 따라 지면 기준 방위 회전
    const bank = Math.atan2(-dot(S.r, up), dot(S.u, up));
    const vS = P.vStall * (S.landCfg ? 0.85 : 1);           // 플랩을 내리면 실속 속도 감소
    const lift = clamp((S.speed / vS) ** 2, 0, 1);
    const turn = clamp(G * Math.sin(bank) / Math.max(S.speed, 30), -0.6, 0.6) * lift;
    if (!S.onGround) rotateBody(up, -turn * dt);

    // 3) 실속 시 기수가 중력 방향으로 떨어짐
    S.stall = !S.onGround && S.speed < vS;
    if (S.stall) {
      const axis = cross(S.f, mul(up, -1));
      const m = V3.magnitude(axis);
      if (m > 1e-3) rotateBody(mul(axis, 1 / m), (1 - lift) * 0.9 * dt);
    }
    orthonormalize();

    // 4) 속도: 추력 - 항력 - 경로상 중력 성분
    const rho = Math.exp(-Math.max(0, C.Cartographic.fromCartesian(S.pos).height) / 8500);
    let acc = S.throttle * P.thrustAcc - P.dragK * (S.landCfg ? 3.2 : 1) * rho * S.speed * S.speed - G * dot(S.f, up);
    if (S.onGround) acc -= (S.throttle < 0.05 ? 3 : 0.3);  // 바퀴 마찰/브레이크
    S.speed = Math.max(0, S.speed + acc * dt);

    // 5) 양력 부족분만큼 침하
    S.sink += (G * (1 - lift) - S.sink * 0.8) * dt;
    if (S.onGround) S.sink = 0;
    const vel = sub(mul(S.f, S.speed), mul(up, S.sink));
    S.vel = vel;
    S.pos = add(S.pos, mul(vel, dt));
    S.vs = dot(vel, up);

    // 6) 지면 충돌 / 착륙
    if (S.groundDue) { S.groundDue = false; sampleGround(); }
    if (S.groundH !== undefined) {
      const carto = C.Cartographic.fromCartesian(S.pos);
      const agl = carto.height - S.groundH;
      S.agl = agl;
      S.pullUp = agl < 150 && S.vs < -15;
      // 지상에 있는 동안은 (렌더링 지형과 계산 높이가 조금 달라도) 지면에 붙어 있게 한다
      if (agl < P.gearHeight || (S.onGround && S.vs <= 0.5)) {
        const pitch = Math.asin(clamp(dot(S.f, up), -1, 1));
        const gentle = S.vs > -7 && Math.abs(bank) < 20 * DEG && pitch > -10 * DEG && pitch < 25 * DEG;
        if (gentle || S.onGround) {
          if (!S.onGround) playTouchdown();
          S.onGround = true;
          carto.height = S.groundH + P.gearHeight;
          S.pos = C.Cartographic.toCartesian(carto);
          // 기수가 땅을 향하면 수평으로 보정, 뱅크 제거
          if (dot(S.f, up) < 0) { S.f = norm(sub(S.f, mul(up, dot(S.f, up)))); }
          S.u = norm(sub(up, mul(S.f, dot(up, S.f))));
          orthonormalize();
          if (!gentle && S.speed > 20) crash();
        } else crash();
      } else if (agl > P.gearHeight + 0.5) {
        S.onGround = false;
      }
    } else S.agl = undefined;
  }
  // ---------- 헬리콥터 물리 ----------
  // 스로틀 = 콜렉티브(로터 추력, 50% 근처에서 정지 비행). 조종간 = 기체 자세(앞으로 밀면 기수가 숙어 전진),
  // 요 = 꼬리 로터. 추력은 기체 위 방향(u)으로 작용하므로 기울인 만큼 수평으로 가속한다.
  function physicsHeli(dt, pitchIn, rollIn, yawIn, up) {
    const { e, n } = enu(S.pos);
    const tP = pitchIn * 28 * DEG, tR = rollIn * 32 * DEG;
    const k = Math.min(1, 2.5 * dt);
    S.hPitch += ((S.onGround ? Math.max(0, Math.min(tP, 5 * DEG)) : tP) - S.hPitch) * k;
    S.hRoll += ((S.onGround ? 0 : tR) - S.hRoll) * k;
    const vUp = dot(S.vel, up), vH = sub(S.vel, mul(up, vUp)), hs = V3.magnitude(vH);
    // 전진 중 뱅크 → 선회, 요 입력 → 제자리 회전
    S.hHdg += yawIn * AC.yaw * dt + (S.onGround ? 0 : clamp(G * Math.tan(S.hRoll) / Math.max(hs, 12), -0.8, 0.8) * clamp(hs / 20, 0, 1) * dt);
    const f0 = add(mul(n, Math.cos(S.hHdg)), mul(e, Math.sin(S.hHdg)));
    const r0 = sub(mul(e, Math.cos(S.hHdg)), mul(n, Math.sin(S.hHdg)));
    const cp = Math.cos(S.hPitch), sp = Math.sin(S.hPitch), cr = Math.cos(S.hRoll), sr = Math.sin(S.hRoll);
    const f1 = add(mul(f0, cp), mul(up, sp)), u1 = sub(mul(up, cp), mul(f0, sp));
    S.f = f1; S.r = sub(mul(r0, cr), mul(u1, sr)); S.u = add(mul(u1, cr), mul(r0, sr));
    orthonormalize();

    const rho = Math.exp(-Math.max(0, C.Cartographic.fromCartesian(S.pos).height) / 8500);
    const lift = S.throttle * 2 * G * (0.4 + 0.6 * rho) * (1 + 0.15 * clamp(hs / 30, 0, 1)); // 전진 양력 약간 증가
    let acc = sub(mul(S.u, lift), mul(up, G));
    acc = sub(acc, add(mul(vH, 0.055), mul(up, vUp * 0.8)));
    S.vel = add(S.vel, mul(acc, dt));
    if (S.onGround) { // 지상: 마찰, 아래로는 못 내려감
      const vu = dot(S.vel, up);
      S.vel = sub(S.vel, mul(up, Math.min(0, vu)));
      const h2 = sub(S.vel, mul(up, dot(S.vel, up)));
      S.vel = sub(S.vel, mul(h2, Math.min(1, 3 * dt)));
    }
    S.pos = add(S.pos, mul(S.vel, dt));
    S.vs = dot(S.vel, up);
    S.speed = V3.magnitude(sub(S.vel, mul(up, S.vs)));
    S.stall = false;

    if (S.groundDue) { S.groundDue = false; sampleGround(); }
    if (S.groundH === undefined) { S.agl = undefined; return; }
    const carto = C.Cartographic.fromCartesian(S.pos);
    const agl = carto.height - S.groundH;
    S.agl = agl;
    S.pullUp = agl < 60 && S.vs < -8;
    if (agl < P.gearHeight || (S.onGround && S.vs <= 0.3)) {
      const gentle = S.vs > -5 && Math.abs(S.hRoll) < 20 * DEG && Math.abs(S.hPitch) < 20 * DEG && S.speed < 25;
      if (gentle || S.onGround) {
        if (!S.onGround) playTouchdown();
        S.onGround = true;
        carto.height = S.groundH + P.gearHeight;
        S.pos = C.Cartographic.toCartesian(carto);
      } else crash();
    } else if (agl > P.gearHeight + 0.3) S.onGround = false;
  }

  function crash() {
    if (!S.crashed) playCrash();
    S.crashed = true;
    msg.innerHTML = '💥 추락했습니다<br><span style="font-size:16px">R 키 또는 [재시작]으로 다시 출발</span>';
    msg.style.display = 'block';
  }

  // ---------- 카메라 ----------
  function updateCamera(dt) {
    const cam = viewer.camera;
    const up = norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    if (S.view === 'cockpit') {
      const eye = AC.eye || (AC.kind === 'light' ? [1.4, 0.75] : [AC.L * 0.38, AC.D * 0.3 * (AC.hz || 1)]);
      cam.setView({
        destination: add(S.pos, add(mul(S.f, eye[0]), mul(S.u, eye[1]))),
        orientation: { direction: S.f, up: S.u },
      });
      return;
    }
    const k = S.keys;
    if (k.ArrowLeft) S.camAz -= 1.5 * dt;
    if (k.ArrowRight) S.camAz += 1.5 * dt;
    if (k.ArrowUp) S.camEl = clamp(S.camEl + 1.0 * dt, -1.2, 1.4);
    if (k.ArrowDown) S.camEl = clamp(S.camEl - 1.0 * dt, -1.2, 1.4);
    if (k.KeyZ) S.camDist = clamp(S.camDist * (1 - 1.2 * dt), 12, 600);
    if (k.KeyX) S.camDist = clamp(S.camDist * (1 + 1.2 * dt), 12, 600);

    let fh = sub(S.f, mul(up, dot(S.f, up)));
    fh = V3.magnitude(fh) < 1e-3 ? norm(S.u) : norm(fh);
    const back = rot(mul(fh, -1), up, -S.camAz);
    const target = add(S.pos, mul(up, 2));
    const desired = add(target, add(mul(back, S.camDist * Math.cos(S.camEl)), mul(up, S.camDist * Math.sin(S.camEl))));
    if (!S.camPos) S.camPos = desired;
    else S.camPos = V3.lerp(S.camPos, desired, 1 - Math.exp(-6 * dt), new V3());
    const dir = norm(sub(target, S.camPos));
    const right = norm(cross(dir, up));
    cam.setView({ destination: S.camPos, orientation: { direction: dir, up: cross(right, dir) } });
  }

  // ---------- HUD ----------
  let dpr = 1;
  function resize() {
    dpr = devicePixelRatio || 1;
    hud.width = innerWidth * dpr; hud.height = innerHeight * dpr;
    hud.style.width = innerWidth + 'px'; hud.style.height = innerHeight + 'px';
  }
  function drawHUD() {
    const W = innerWidth, H = innerHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const up = norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    const { e, n } = enu(S.pos);
    const pitch = Math.asin(clamp(dot(S.f, up), -1, 1));
    const bank = Math.atan2(-dot(S.r, up), dot(S.u, up));
    let hdg = Math.atan2(dot(S.f, e), dot(S.f, n)) / DEG;
    if (hdg < 0) hdg += 360;
    const alt = C.Cartographic.fromCartesian(S.pos).height;
    const green = '#5dffb0';
    ctx.strokeStyle = green; ctx.fillStyle = green; ctx.lineWidth = 1.6;
    ctx.font = '600 14px Consolas, monospace'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = 3;

    const cx = W / 2, cy = H / 2;
    if (S.view === 'cockpit') {
      // 피치 사다리 + 수평선
      const fovy = viewer.camera.frustum.fovy || 1;
      const ppr = (H / 2) / Math.tan(fovy / 2);
      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(-bank);
      ctx.beginPath(); ctx.rect(-W * 0.28, -H * 0.36, W * 0.56, H * 0.72); ctx.clip();
      for (let d = -90; d <= 90; d += 10) {
        const a = d * DEG - pitch;
        if (Math.abs(a) > 0.7) continue;
        const y = -Math.tan(a) * ppr;
        const len = d === 0 ? W * 0.5 : 110;
        ctx.setLineDash(d < 0 ? [8, 6] : []);
        ctx.beginPath();
        if (d === 0) { ctx.moveTo(-len / 2, y); ctx.lineTo(len / 2, y); }
        else { ctx.moveTo(-len / 2, y); ctx.lineTo(-25, y); ctx.moveTo(25, y); ctx.lineTo(len / 2, y); }
        ctx.stroke();
        if (d) { ctx.textAlign = 'right'; ctx.fillText(d, -len / 2 - 6, y); ctx.textAlign = 'left'; ctx.fillText(d, len / 2 + 6, y); }
      }
      ctx.setLineDash([]);
      ctx.restore();
      // 기체 기준 표시 (W 마크)
      ctx.beginPath();
      ctx.moveTo(cx - 40, cy); ctx.lineTo(cx - 14, cy); ctx.lineTo(cx - 7, cy + 8); ctx.lineTo(cx, cy);
      ctx.lineTo(cx + 7, cy + 8); ctx.lineTo(cx + 14, cy); ctx.lineTo(cx + 40, cy); ctx.stroke();
      // 뱅크 눈금
      ctx.beginPath(); ctx.arc(cx, cy, H * 0.3, -Math.PI / 2 - 1.05, -Math.PI / 2 + 1.05); ctx.stroke();
      for (const t of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
        const a = -Math.PI / 2 + t * DEG, r1 = H * 0.3, r2 = r1 + (t % 30 === 0 ? 12 : 7);
        ctx.beginPath(); ctx.moveTo(cx + r1 * Math.cos(a), cy + r1 * Math.sin(a)); ctx.lineTo(cx + r2 * Math.cos(a), cy + r2 * Math.sin(a)); ctx.stroke();
      }
      const ba = -Math.PI / 2 - bank, br = H * 0.3 - 4;
      ctx.beginPath(); ctx.moveTo(cx + br * Math.cos(ba), cy + br * Math.sin(ba));
      ctx.lineTo(cx + (br - 12) * Math.cos(ba - 0.03), cy + (br - 12) * Math.sin(ba - 0.03));
      ctx.lineTo(cx + (br - 12) * Math.cos(ba + 0.03), cy + (br - 12) * Math.sin(ba + 0.03)); ctx.closePath(); ctx.fill();
      // 계기판 하단 프레임
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(25,28,32,.92)';
      ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(0, H * 0.86); ctx.quadraticCurveTo(W / 2, H * 0.78, W, H * 0.86); ctx.lineTo(W, H); ctx.fill();
      ctx.fillStyle = green; ctx.shadowBlur = 3;
    } else {
      // 외부 시점: 소형 자세계
      const ax = W - 90, ay = H - 250, R = 50;
      ctx.save(); ctx.beginPath(); ctx.arc(ax, ay, R, 0, 7); ctx.clip();
      ctx.translate(ax, ay); ctx.rotate(-bank);
      const py = pitch / DEG * 1.6;
      ctx.fillStyle = '#2c7fc8'; ctx.fillRect(-R * 2, -R * 2 + py, R * 4, R * 2);
      ctx.fillStyle = '#7a5530'; ctx.fillRect(-R * 2, py, R * 4, R * 2);
      ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.moveTo(-R, py); ctx.lineTo(R, py); ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(ax - 30, ay); ctx.lineTo(ax - 10, ay); ctx.moveTo(ax + 10, ay); ctx.lineTo(ax + 30, ay); ctx.stroke();
      ctx.strokeStyle = green; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(ax, ay, R, 0, 7); ctx.stroke();
    }

    // 속도 / 고도 / 방위 / 수직속도
    ctx.textAlign = 'left';
    const box = (x, y, label, val) => {
      ctx.strokeRect(x, y - 16, 120, 32);
      ctx.font = '11px Consolas, monospace'; ctx.fillText(label, x + 4, y - 26);
      ctx.font = '600 18px Consolas, monospace'; ctx.fillText(val, x + 8, y);
    };
    box(cx - W * 0.28 - 130, cy, '속도 km/h', (S.speed * 3.6).toFixed(0));
    box(cx + W * 0.28 + 10, cy, '고도 m', alt.toFixed(0));
    ctx.font = '12px Consolas, monospace';
    ctx.fillText('대지 ' + (S.agl === undefined ? '--' : S.agl.toFixed(0)) + ' m', cx + W * 0.28 + 12, cy + 30);
    ctx.fillText('승강 ' + (S.vs || 0).toFixed(1) + ' m/s', cx + W * 0.28 + 12, cy + 48);
    ctx.fillText((S.speed * 1.944).toFixed(0) + ' kt', cx - W * 0.28 - 126, cy + 30);
    // 방위 테이프
    ctx.save(); ctx.beginPath(); ctx.rect(cx - 160, 40, 320, 40); ctx.clip();
    for (let d = Math.floor(hdg / 10) * 10 - 40; d <= hdg + 40; d += 5) {
      const x = cx + (d - hdg) * 4, dd = ((d % 360) + 360) % 360;
      ctx.beginPath(); ctx.moveTo(x, 70); ctx.lineTo(x, d % 10 ? 64 : 58); ctx.stroke();
      if (d % 10 === 0) {
        ctx.textAlign = 'center'; ctx.font = '12px Consolas, monospace';
        ctx.fillText({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[dd] ?? String(dd / 10).padStart(2, '0'), x, 48);
      }
    }
    ctx.restore();
    ctx.beginPath(); ctx.moveTo(cx, 72); ctx.lineTo(cx - 6, 80); ctx.lineTo(cx + 6, 80); ctx.closePath(); ctx.fill();
    ctx.textAlign = 'center'; ctx.font = '600 14px Consolas, monospace';
    ctx.fillText(hdg.toFixed(0).padStart(3, '0') + '°', cx, 92);
    // 자동조종·배속 표시
    if (AP.on || S.timeScale > 1 || S.landCfg) {
      const t = [];
      if (AP.on) t.push('AP ' + (PHASE_KO[AP.phase] || AP.phase));
      if (AP.on && AP.tgtHdg !== undefined) t.push('HDG ' + String(Math.round((AP.tgtHdg + 360) % 360)).padStart(3, '0'));
      if (AP.on && AP.tgtAlt !== undefined) t.push('ALT ' + Math.round(AP.tgtAlt).toLocaleString() + ' m');
      if (AP.on && typeof AP.tgtSpd === 'number') t.push('SPD ' + Math.round(AP.tgtSpd * 3.6) + ' km/h');
      if (AP.on && AP.tgtSpd === 'max') t.push('추력 최대');
      if (AP.on && AP.tgtSpd === 'idle') t.push('추력 아이들');
      if (S.landCfg) t.push('플랩·기어');
      if (S.timeScale > 1) t.push('×' + S.timeScale);
      const txt = t.join('  ·  ');
      ctx.save(); ctx.font = '600 13px "Malgun Gothic", Consolas, sans-serif'; ctx.textAlign = 'center';
      const w = ctx.measureText(txt).width + 20;
      ctx.shadowBlur = 0; ctx.fillStyle = 'rgba(10,25,40,.75)'; ctx.fillRect(cx - w / 2, 120, w, 22);
      ctx.fillStyle = AP.on ? '#7dff9b' : '#ffd34d'; ctx.fillText(txt, cx, 131);
      ctx.restore();
    }
    // 목적지 방위 표시 (분홍 마름모)
    if (NAV.brg !== undefined) {
      const rel = ((NAV.brg - hdg + 540) % 360) - 180, bx = cx + clamp(rel, -38, 38) * 4;
      ctx.save(); ctx.fillStyle = '#ff3fc8';
      ctx.beginPath(); ctx.moveTo(bx, 60); ctx.lineTo(bx + 6, 66); ctx.lineTo(bx, 72); ctx.lineTo(bx - 6, 66); ctx.closePath(); ctx.fill();
      ctx.font = '600 12px "Malgun Gothic", sans-serif';
      ctx.fillText((S.route ? '다음 경유점 ' : '목적지 ') + (NAV.dist / 1000).toFixed(1) + ' km', cx, 110);
      ctx.restore();
    }

    // 경고
    ctx.font = '700 20px "Malgun Gothic", sans-serif';
    if (S.stall && !S.crashed && (Date.now() / 300 | 0) % 2) { ctx.fillStyle = '#ff4d4d'; ctx.fillText('STALL 실속', cx, cy - H * 0.22); }
    if (S.pullUp && !S.crashed) { ctx.fillStyle = '#ffb02e'; ctx.fillText('PULL UP', cx, cy + H * 0.2); }
    if (S.onGround && !S.crashed) { ctx.fillStyle = '#9fe8ff'; ctx.fillText('지상', cx, cy + H * 0.2); }
    if (S.paused) { ctx.fillStyle = '#fff'; ctx.fillText('일시정지', cx, cy - H * 0.28); }
    ctx.fillStyle = green;

    // 가상 조종간 표시
    const st0 = stickInput(), sx = W - 140, sy = H - 150, sz = 90;
    const st = { x: clamp(st0.x + pad.x, -1, 1), y: clamp(st0.y + pad.y, -1, 1) };
    ctx.strokeStyle = S.stickActive ? green : 'rgba(200,200,200,.6)';
    ctx.strokeRect(sx, sy, sz, sz);
    ctx.beginPath(); ctx.moveTo(sx + sz / 2, sy); ctx.lineTo(sx + sz / 2, sy + sz); ctx.moveTo(sx, sy + sz / 2); ctx.lineTo(sx + sz, sy + sz / 2); ctx.stroke();
    ctx.fillStyle = S.rudderHeld ? '#ffd34d' : green;
    ctx.beginPath(); ctx.arc(sx + sz / 2 + st.x * sz / 2, sy + sz / 2 + st.y * sz / 2, 6, 0, 7); ctx.fill();
    ctx.fillStyle = green; ctx.font = '11px "Malgun Gothic", sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(S.stickActive ? (S.rudderHeld ? '요(방향타) 조종' : '피치 / 롤 조종') : '클릭하면 조종 시작', sx + sz / 2, sy + sz + 14);
    ctx.fillText('스로틀 ' + Math.round(S.throttle * 100) + '%', sx + sz / 2, sy + sz + 30);
    if (pad.on) ctx.fillText('🎮 조이스틱 사용 중', sx + sz / 2, sy + sz + 46);

    drawWeaponsHUD(ctx, W, H, green);
    if (S.tip && performance.now() < S.tipUntil) {
      ctx.fillStyle = '#ffd34d'; ctx.font = '600 15px "Malgun Gothic", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(S.tip, cx, cy + H * 0.27);
    }
    ctx.fillStyle = green;
    // 마우스 조준점
    if (S.stickActive) {
      ctx.strokeStyle = 'rgba(255,255,255,.7)';
      ctx.beginPath(); ctx.arc(S.mouseX, S.mouseY, 9, 0, 7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(S.mouseX, S.mouseY); ctx.setLineDash([3, 5]); ctx.stroke(); ctx.setLineDash([]);
    }
    $('throttle').querySelector('.fill').style.height = `calc(${S.throttle * 100}% - 6px)`;
  }

  // ---------- 공항 → 공항 경로 ----------
  // 실제 공항·활주로 좌표(OurAirports)로 출발 활주로 → 대권(최단) 경로 → 도착 활주로 3° 최종접근 경로를 만든다.
  // 순항 고도는 비행 방향에 따른 반원 규칙(동쪽 홀수 FL, 서쪽 짝수 FL)과 거리로 정한다. 실제 항공로(airway)와 바람은 반영하지 않는다.
  const AIRPORTS = window.AIRPORTS || [];
  const R_E = 6371000, TAN3 = Math.tan(3 * DEG);
  const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  function gcDest(lat, lon, brgDeg, d) {
    const p1 = lat * DEG, l1 = lon * DEG, th = brgDeg * DEG, dl = d / R_E;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(dl) + Math.cos(p1) * Math.sin(dl) * Math.cos(th));
    const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(dl) * Math.cos(p1), Math.cos(dl) - Math.sin(p1) * Math.sin(p2));
    return { lat: p2 / DEG, lon: ((l2 / DEG + 540) % 360) - 180 };
  }
  function gcInterp(a, b, f) {
    const p1 = a.lat * DEG, l1 = a.lon * DEG, p2 = b.lat * DEG, l2 = b.lon * DEG;
    const d = gcDist(a, b).d / R_E;
    if (d < 1e-9) return { lat: a.lat, lon: a.lon };
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    return { lat: Math.atan2(z, Math.hypot(x, y)) / DEG, lon: Math.atan2(y, x) / DEG };
  }
  const apByIcao = (icao) => AIRPORTS.find((a) => a.icao === icao);
  function rwyEnd(ap, code) { // code = '활주로번호:a|b' (a = le 끝에서 he 방향으로 이착륙)
    const [i, s] = code.split(':'), r = ap.rwy[+i];
    const A = { lat: r.le[0], lon: r.le[1], elev: r.leE, disp: r.leDisp }, B = { lat: r.he[0], lon: r.he[1], elev: r.heE, disp: r.heDisp };
    const from = s === 'a' ? A : B, to = s === 'a' ? B : A;
    return { code, ident: s === 'a' ? r.a : r.b, len: r.len, from, to, hdg: gcDist(from, to).brg, elev: from.elev };
  }
  function runwayCodes(ap) { return ap.rwy.flatMap((_, i) => [i + ':a', i + ':b']); }
  function bestRunway(ap, course) {
    let best = null, bd = 1e9;
    for (const c of runwayCodes(ap)) {
      const re = rwyEnd(ap, c), d = Math.abs(wrap180(re.hdg - course)) - re.len / 1e5; // 같은 방향이면 긴 활주로
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
  function perf(ac) {
    if (ac.kind === 'light') return { cruiseSpd: 60, climbSpd: 42, appSpd: 34, vsMax: 3.5, vsMin: -4.5, bankMax: 25, flare: 4 };
    if (ac.kind === 'fighter') return { cruiseSpd: 260, climbSpd: 180, appSpd: 75, vsMax: 40, vsMin: -30, bankMax: 45, flare: 7 };
    if (ac.kind === 'heli') return { cruiseSpd: 65, climbSpd: 40, appSpd: 15, vsMax: 6, vsMin: -5, bankMax: 20, flare: 0 };
    return { cruiseSpd: 230, climbSpd: 140, appSpd: Math.round(ac.vStall * 1.3), vsMax: 12, vsMin: -15, bankMax: 25, flare: 9 };
  }
  function cruiseLevel(ac, dist, course, depElev, arrElev) {
    const east = ((course % 360) + 360) % 360 < 180;
    if (ac.kind === 'heli') return { m: Math.max(depElev, arrElev) + 450, label: '대지 약 450 m (시계비행)', rule: '' };
    const pf = perf(ac), tanClimb = pf.vsMax / pf.climbSpd;
    const fit = (alt) => (alt - depElev) / tanClimb + (alt - arrElev) / TAN3 < dist * 0.85; // 상승+강하가 경로 안에 들어가는지
    if (ac.kind === 'light') {
      let ft = dist < 150e3 ? (east ? 3500 : 4500) : (east ? 5500 : 6500);
      while (ft > 1500 && !fit(ft * 0.3048)) ft -= 2000;
      return { m: ft * 0.3048, label: ft.toLocaleString() + ' ft (' + Math.round(ft * 0.3048).toLocaleString() + ' m)',
        rule: (east ? '동쪽 방향: 홀수천+500 ft' : '서쪽 방향: 짝수천+500 ft') + ' (시계비행 반원 규칙)' };
    }
    const km = dist / 1000;
    let k = km < 200 ? 16 : km < 400 ? 22 : km < 700 ? 28 : km < 1500 ? 34 : 36; // 천 ft 단위
    if ((k % 2 === 1) !== east) k += 1;
    while (k > 6 && !fit(k * 1000 * 0.3048)) k -= 2;
    return { m: k * 1000 * 0.3048, label: 'FL' + String(k * 10).padStart(3, '0') + ' (' + Math.round(k * 304.8).toLocaleString() + ' m)',
      rule: (east ? '동쪽 방향(000~179°): 홀수 FL' : '서쪽 방향(180~359°): 짝수 FL') + ' (반원 규칙)' };
  }
  function planRoute(depIcao, depCode, arrIcao, arrCode, ac) {
    const dep = apByIcao(depIcao), arr = apByIcao(arrIcao);
    if (!dep || !arr || dep === arr) return null;
    const D0 = rwyEnd(dep, depCode), A0 = rwyEnd(arr, arrCode), pf = perf(ac), heli = ac.kind === 'heli', light = ac.kind === 'light';
    const wps = [{ name: dep.icao + ' ' + D0.ident, lat: D0.from.lat, lon: D0.from.lon, kind: 'dep' }];
    const out = gcDest(D0.to.lat, D0.to.lon, D0.hdg, heli ? 1500 : light ? 3000 : 6000);
    wps.push({ name: '출발 상승', lat: out.lat, lon: out.lon, kind: 'climb' });
    const aim = gcDest(A0.from.lat, A0.from.lon, A0.hdg, (A0.from.disp || 0) + (heli ? 0 : light ? 150 : 300));
    const back = (A0.hdg + 180) % 360;
    const faf = gcDest(aim.lat, aim.lon, back, light ? 5000 : 11000), iaf = gcDest(aim.lat, aim.lon, back, light ? 10000 : 28000);
    const enrEnd = heli ? aim : iaf;
    const dEnr = gcDist(out, enrEnd).d, nSeg = Math.max(1, Math.ceil(dEnr / 150e3));
    for (let i = 1; i < nSeg; i++) wps.push({ name: 'WP' + i, ...gcInterp(out, enrEnd, i / nSeg), kind: 'enr' });
    let idxFAF;
    if (heli) { idxFAF = wps.length; wps.push({ name: arr.icao + ' 착륙 지점', ...aim, kind: 'aim' }); }
    else {
      wps.push({ name: 'IAF (최초접근)', ...iaf, kind: 'iaf' });
      idxFAF = wps.length;
      wps.push({ name: 'FAF (최종접근)', ...faf, kind: 'faf' });
      wps.push({ name: arr.icao + ' ' + A0.ident + ' 접지점', ...aim, kind: 'aim' });
    }
    let acc = 0;
    for (let i = 0; i < wps.length; i++) { if (i) acc += gcDist(wps[i - 1], wps[i]).d; wps[i].cum = acc; }
    const total = acc;
    for (const w of wps) w.toAim = total - w.cum;
    const g = gcDist(dep, arr), course = gcDist(out, enrEnd).brg, finalCourse = (gcDist(enrEnd, out).brg + 180) % 360;
    const cl = cruiseLevel(ac, total, course, D0.elev, A0.elev);
    const R = { dep, arr, D0, A0, wps, aim, idxFAF, total, gcd: g.d, course, finalCourse, cruise: cl.m, cruiseLabel: cl.label, rule: cl.rule,
      pf, depGround: D0.elev, aimGround: A0.elev, heli, light, acName: ac.name, tanClimb: pf.vsMax / pf.climbSpd };
    // 계획 고도 프로파일·예상 시간 (무풍, 1 km 간격 적분)
    let t = 0, toc = null, tod = null;
    for (let x = 0; x < total; x += 1000) {
      const alt = profileAlt(R, x), spd = profileSpd(R, x, alt);
      if (toc === null && alt >= R.cruise - 1) toc = x;
      if (toc !== null && tod === null && alt < R.cruise - 1) tod = total - x;
      t += Math.min(1000, total - x) / spd;
    }
    R.toc = toc; R.tod = tod; R.timeSec = t + (heli ? 60 : 90); // 이륙 활주 등
    for (const w of wps) w.alt = profileAlt(R, w.cum);
    return R;
  }
  function profileAlt(R, x) { // 출발점에서 x m 지점의 계획 고도 (해발 m)
    const dRem = R.total - x;
    if (R.heli) return Math.min(R.cruise, R.depGround + 30 + x * 0.1, R.aimGround + Math.max(0, dRem - 300) * 0.1);
    return Math.min(R.cruise, R.depGround + x * R.tanClimb, R.aimGround + dRem * TAN3);
  }
  function profileSpd(R, x, alt) {
    const dRem = R.total - x, pf = R.pf;
    if (dRem < (R.light ? 12e3 : 45e3)) return Math.max(pf.appSpd, R.heli ? 25 : 0);
    return alt - R.depGround < 3000 && !R.heli ? pf.climbSpd : pf.cruiseSpd;
  }
  const fmtDur = (s) => s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.round((s % 3600) / 60)}분` : `${Math.max(1, Math.round(s / 60))}분`;
  const fmtLat = (v, p, m) => Math.abs(v).toFixed(4) + '°' + (v >= 0 ? p : m);
  function briefHtml(R, compact) {
    const kmh = (v) => Math.round(v * 3.6) + ' km/h', kt = (v) => Math.round(v * 1.944) + ' kt';
    const pf = R.pf;
    let h = `<b>${R.dep.icao} ${R.dep.name}</b> → <b>${R.arr.icao} ${R.arr.name}</b><br>` +
      `출발 활주로 <b>${R.D0.ident}</b> (길이 ${R.D0.len.toLocaleString()} m, 표고 ${Math.round(R.D0.elev)} m, 방위 ${R.D0.hdg.toFixed(0)}°)<br>` +
      `도착 활주로 <b>${R.A0.ident}</b> (길이 ${R.A0.len.toLocaleString()} m, 표고 ${Math.round(R.A0.elev)} m, 방위 ${R.A0.hdg.toFixed(0)}°)<br>` +
      `공항 간 대권 거리 <b>${(R.gcd / 1000).toFixed(0)} km</b> (${(R.gcd / 1852).toFixed(0)} NM) · 비행 경로 ${(R.total / 1000).toFixed(0)} km<br>` +
      `순항 진로 ${R.course.toFixed(0)}° (진북 기준) · 순항 고도 <b>${R.cruiseLabel}</b>${R.rule ? '<br><small>' + R.rule + '</small>' : ''}<br>` +
      `순항 속도 ${kmh(pf.cruiseSpd)} (${kt(pf.cruiseSpd)}) · 접근 속도 ${kmh(Math.max(pf.appSpd, 1))}<br>` +
      (R.heli ? '' : `상승 완료(TOC) 출발 후 ${R.toc != null ? (R.toc / 1000).toFixed(0) + ' km' : '—'} · ` +
        `강하 시작(TOD) 도착 전 ${R.tod != null ? (R.tod / 1000).toFixed(0) + ' km' : '—'} · 최종접근 활공각 3°<br>`) +
      `예상 비행시간 <b>${fmtDur(R.timeSec)}</b> (${R.acName}, 무풍 기준)`;
    if (!compact) {
      h += '<table><tr><th>경유점</th><th>위치</th><th>계획 고도</th><th>누적</th></tr>' +
        R.wps.map((w) => `<tr><td>${w.name}</td><td>${fmtLat(w.lat, 'N', 'S')} ${fmtLat(w.lon, 'E', 'W')}</td>` +
          `<td>${Math.round(w.alt).toLocaleString()} m</td><td>${(w.cum / 1000).toFixed(0)} km</td></tr>`).join('') + '</table>';
    }
    h += '<small>※ 공항·활주로 좌표와 표고는 실제 데이터(OurAirports)입니다. 경로는 실제 항공로·관제 지시가 아니라 대권 경로와 표준 상승·3° 강하로 계산했고, 바람은 반영하지 않았습니다.</small>';
    return h;
  }
  let routeEnts = [];
  function drawRoute3D(R) {
    for (const e of routeEnts) viewer.entities.remove(e);
    routeEnts = [];
    if (!R) return;
    const pts = [];
    for (let i = 1; i < R.wps.length; i++) {
      const a = R.wps[i - 1], b = R.wps[i], seg = b.cum - a.cum, n = Math.max(1, Math.ceil(seg / 4000));
      for (let k = i === 1 ? 0 : 1; k <= n; k++) {
        const p = gcInterp(a, b, k / n), x = a.cum + seg * k / n;
        pts.push(V3.fromDegrees(p.lon, p.lat, profileAlt(R, x) + (x < 1 ? 3 : 0)));
      }
    }
    const mat = C.Color.fromCssColorString('#ff3fc8').withAlpha(0.85);
    routeEnts.push(viewer.entities.add({ polyline: { positions: pts, width: 3, material: mat, depthFailMaterial: mat.withAlpha(0.35), arcType: C.ArcType.NONE } }));
    for (const w of R.wps) {
      if (w.kind === 'enr' || w.kind === 'climb') continue;
      routeEnts.push(viewer.entities.add({
        position: V3.fromDegrees(w.lon, w.lat, w.alt + 5),
        point: { pixelSize: 8, color: C.Color.fromCssColorString('#ff3fc8'), outlineColor: C.Color.WHITE, outlineWidth: 1.5,
          disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: { text: w.name, font: '13px "Malgun Gothic", sans-serif', fillColor: C.Color.WHITE, outlineColor: C.Color.BLACK, outlineWidth: 3,
          style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -16), disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, 4e5) },
      }));
    }
  }
  async function groundHeightAt(lat, lon, fallback) {
    const c = C.Cartographic.fromDegrees(lon, lat);
    try {
      if (tileset) {
        const [r] = await viewer.scene.sampleHeightMostDetailed([c], [planePrim, rotorPrim].filter(Boolean));
        if (r && r.height != null && isFinite(r.height)) return r.height;
      } else if (terrainOn && terrainProvider) {
        const [r] = await C.sampleTerrainMostDetailed(terrainProvider, [c]);
        if (r && isFinite(r.height)) return r.height;
      } else return 0; // 평지(타원체)
    } catch (err) { console.warn(err); }
    return fallback;
  }
  async function setupRouteGround(R) { // 실제로 그려지는 지면 높이에 맞춰 출발·도착 기준 고도를 잡는다
    R.depGround = await groundHeightAt(R.D0.from.lat, R.D0.from.lon, R.D0.elev);
    R.aimGround = await groundHeightAt(R.aim.lat, R.aim.lon, R.A0.elev);
    for (const w of R.wps) w.alt = profileAlt(R, w.cum);
  }
  function routeStartLoc(R) {
    return { name: R.dep.icao + ' 활주로 ' + R.D0.ident, lat: R.D0.from.lat, lon: R.D0.from.lon, hdg: R.D0.hdg,
      airport: true, groundH: R.depGround, alt: R.depGround + 3 };
  }

  // ---------- 자동조종 (O 키) ----------
  // 자유 비행: 켠 순간의 방위·고도·속도 유지 (W/S 속도, Q/E 방위, PageUp/PageDown 고도 조절, 지도 목적지가 있으면 그쪽으로)
  // 공항 → 공항: 이륙 활주 → 상승 → 순항 → 3° 강하 → 활주로 중심선 정렬 → 플레어 → 착륙 활주·정지까지 자동
  const AP = { on: false, phase: '', wp: 1, hdg: 0, alt: 0, spd: 0, prevSpd: 0 };
  const PHASE_KO = { TO_ROLL: '이륙 활주', ROTATE: '이륙', CLIMB: '상승', CRUISE: '순항', DESCENT: '강하', APPROACH: '접근',
    FINAL: '최종접근', FLARE: '플레어', ROLLOUT: '착륙 활주', LAND: '착륙(수직 하강)', HOVER: '정지 비행', HOLD: '고도·방위 유지', ARRIVED: '도착' };
  function fstate(up) {
    up = up || norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    const { e, n } = enu(S.pos), c = C.Cartographic.fromCartesian(S.pos);
    return { lat: c.latitude / DEG, lon: c.longitude / DEG, alt: c.height,
      hdg: (Math.atan2(dot(S.f, e), dot(S.f, n)) / DEG + 360) % 360,
      pitch: Math.asin(clamp(dot(S.f, up), -1, 1)), bank: Math.atan2(-dot(S.r, up), dot(S.u, up)),
      spd: S.speed, vs: S.vs || 0, up, e, n };
  }
  function apSet(on) {
    AP.on = on === undefined ? !AP.on : on;
    if (AP.on) {
      const st = fstate();
      AP.hdg = st.hdg; AP.alt = st.alt; AP.spd = AC.kind === 'heli' ? Math.max(0, st.spd) : Math.max(st.spd, P.vStall * 1.4);
      AP.prevSpd = st.spd;
      if (S.route) {
        if (S.onGround && S.speed < 20) { AP.phase = 'TO_ROLL'; AP.wp = 1; }
        else { AP.phase = 'CLIMB'; AP.wp = nextWpIndex(st); }
      } else AP.phase = 'HOLD';
      S.stickActive = false;
    }
    $('btnAP').textContent = '자동조종: ' + (AP.on ? '켬' : '끔');
    $('btnAP').classList.toggle('on', AP.on);
  }
  function nextWpIndex(st) { // 지금 지나고 있는 구간(경유점 i-1 → i)을 찾아 i를 돌려준다
    const R = S.route;
    let best = 1, bd = 1e12;
    for (let i = 1; i < R.wps.length; i++) {
      const a = R.wps[i - 1], b = R.wps[i];
      const excess = gcDist(st, a).d + gcDist(st, b).d - (b.cum - a.cum); // 구간에서 벗어난 정도
      if (excess < bd) { bd = excess; best = i; }
    }
    return best;
  }
  function finalGeom(R) { // 도착 활주로 중심선 기준 (조준점에서 앞쪽 = 착륙 방향)
    if (!R.fw) {
      const p = V3.fromDegrees(R.aim.lon, R.aim.lat, 0), { e, n } = enu(p), h = R.A0.hdg * DEG;
      R.aimPos = p; R.fw = add(mul(n, Math.cos(h)), mul(e, Math.sin(h))); R.rt = sub(mul(e, Math.cos(h)), mul(n, Math.sin(h)));
    }
    const v = sub(S.pos, R.aimPos);
    return { along: dot(v, R.fw), cross: dot(v, R.rt) };
  }
  function arrive() {
    AP.phase = 'ARRIVED';
    apSet(false);
    const R = S.route;
    showMsg('🛬 ' + (R ? R.arr.icao + ' ' + R.arr.name + ' 도착!' : '착륙 완료') +
      '<br><span style="font-size:16px">' + (R ? '비행 거리 ' + (R.total / 1000).toFixed(0) + ' km · R 키로 다시 출발' : '') + '</span>');
    S.arrived = true;
  }
  // 자유 비행 중 키로 목표값 조절
  function apKeys(dt) {
    const k = S.keys;
    if (k.KeyW || k.ShiftLeft) AP.spd += 10 * dt;
    if (k.KeyS || k.ControlLeft) AP.spd = Math.max(AC.kind === 'heli' ? 0 : P.vStall * 1.2, AP.spd - 10 * dt);
    if (k.KeyQ || k.KeyA) AP.hdg = (AP.hdg - 25 * dt + 360) % 360;
    if (k.KeyE || k.KeyD) AP.hdg = (AP.hdg + 25 * dt) % 360;
    if (k.PageUp) AP.alt += 100 * dt;
    if (k.PageDown) AP.alt -= 100 * dt;
  }
  function autoThrottle(dt, st, spdT) {
    if (spdT === 'max') { S.throttle = Math.min(1, S.throttle + 0.8 * dt); return; }
    if (spdT === 'idle') { S.throttle = Math.max(0, S.throttle - 1.0 * dt); return; }
    const acc = (st.spd - AP.prevSpd) / Math.max(dt, 1e-3);
    S.throttle = clamp(S.throttle + clamp(0.03 * (spdT - st.spd) - 0.2 * acc, -0.5, 0.5) * dt, 0, 1);
  }
  function apFixedWing(dt, st) {
    const R = S.route, pf = perf(AC);
    let hdgT = AP.hdg, vsd = 0, spdT = AP.spd, pitchT = null;
    const eff = clamp(S.speed / (P.vStall * 1.4), 0.15, 1);
    if (!R) {
      apKeys(dt);
      if (NAV.dest) hdgT = gcDist(st, NAV.dest).brg;
      vsd = clamp(0.08 * (AP.alt - st.alt), pf.vsMin, pf.vsMax);
      S.landCfg = false; AP.tgtAlt = AP.alt; AP.phase = 'HOLD';
    } else if (AP.phase === 'TO_ROLL' || AP.phase === 'ROTATE') {
      hdgT = R.D0.hdg; spdT = 'max'; S.landCfg = false;
      if (AP.phase === 'TO_ROLL' && st.spd > P.vStall * 1.2) AP.phase = 'ROTATE';
      if (AP.phase === 'ROTATE') { pitchT = (AC.kind === 'light' ? 9 : AC.kind === 'fighter' ? 12 : 8) * DEG; }
      if (AP.phase === 'ROTATE' && !S.onGround && (S.agl ?? 99) > 25) AP.phase = 'CLIMB';
    } else if (AP.phase === 'ROLLOUT') {
      hdgT = R.A0.hdg; spdT = 'idle';
      if (st.spd < 1.5) { arrive(); return { pitchIn: 0, rollIn: 0, yawIn: 0 }; }
    } else {
      // 경유점 진행 (선회 반경만큼 미리 다음 경유점으로)
      let wp = R.wps[AP.wp], dWp = gcDist(st, wp);
      if (AP.wp < R.wps.length - 1) {
        const nx = R.wps[AP.wp + 1], turn = Math.abs(wrap180(gcDist(wp, nx).brg - dWp.brg));
        const rT = st.spd * st.spd / (G * Math.tan(pf.bankMax * DEG));
        if (dWp.d < Math.max(rT * Math.tan(Math.min(turn, 120) * DEG / 2) + 300, 900)) { AP.wp++; wp = R.wps[AP.wp]; dWp = gcDist(st, wp); }
      }
      let dRem = dWp.d + wp.toAim;
      const final = AP.wp >= R.idxFAF;
      if (final) { // 활주로 중심선 추적 (오차 100 m당 2°, 최대 30°로 진입)
        const g = finalGeom(R);
        hdgT = R.A0.hdg - clamp(g.cross * 0.02, -30, 30);
        dRem = Math.max(0, -g.along);
      } else hdgT = dWp.brg;
      const aimAlt = R.aimGround + P.gearHeight;
      const tgtAlt = Math.min(R.cruise, aimAlt + dRem * TAN3);
      const onPath = tgtAlt < R.cruise - 1;
      vsd = clamp(0.08 * (tgtAlt - st.alt) + (onPath ? -st.spd * TAN3 : 0), pf.vsMin, pf.vsMax);
      const appD = AC.kind === 'light' ? 12e3 : 45e3;
      spdT = dRem < appD ? pf.appSpd : (st.alt - R.depGround < 3000 ? pf.climbSpd : pf.cruiseSpd);
      S.landCfg = dRem < appD + 8e3;
      AP.phase = final ? 'FINAL' : dRem < appD + 20e3 && onPath ? 'APPROACH' : onPath ? 'DESCENT' : st.alt < R.cruise - 60 ? 'CLIMB' : 'CRUISE';
      if (final && S.agl !== undefined && S.agl < pf.flare + P.gearHeight) { AP.phase = 'FLARE'; vsd = -1.2; spdT = 'idle'; hdgT = R.A0.hdg; }
      if (final && S.onGround) AP.phase = 'ROLLOUT';
      AP.tgtAlt = tgtAlt; AP.dRem = dRem;
    }
    AP.tgtSpd = spdT; AP.tgtHdg = hdgT;
    // 횡 조종: 방위 오차 → 목표 뱅크 → 롤 / 지상에서는 방향타로 조향
    const hErr = wrap180(hdgT - st.hdg);
    let rollIn, yawIn = 0, pitchIn;
    if (S.onGround) { rollIn = clamp(-st.bank * 3, -1, 1); yawIn = clamp(hErr * 0.2, -1, 1); }
    else {
      const bankT = clamp(hErr * 1.5, -pf.bankMax, pf.bankMax) * DEG;
      rollIn = clamp((bankT - st.bank) * 2.5 / (P.maxRoll * eff), -1, 1);
    }
    // 종 조종: 목표 승강률 → 목표 경로각 → 피치
    if (pitchT !== null) pitchIn = clamp((pitchT - st.pitch) * 2 / (P.maxPitch * eff), -1, 1);
    else if (S.onGround) pitchIn = st.pitch > 0.5 * DEG ? -1 : 0;
    else {
      const gamT = Math.asin(clamp(vsd / Math.max(st.spd, 1), -0.6, 0.6)), gam = Math.asin(clamp(st.vs / Math.max(st.spd, 1), -1, 1));
      pitchIn = clamp(1.6 * (gamT - gam) / (P.maxPitch * eff * Math.max(0.5, Math.cos(st.bank))), -1, 1);
    }
    autoThrottle(dt, st, spdT);
    AP.prevSpd = st.spd;
    return { pitchIn, rollIn, yawIn };
  }
  function apHeli(dt, st) {
    const R = S.route, pf = perf(AC);
    let hdgT = AP.hdg, altT = AP.alt, spdT = AP.spd, land = false, brgT = null; // brgT: 이동 방향(없으면 기수 방향)
    if (!R) {
      apKeys(dt);
      if (NAV.dest) { const g = gcDist(st, NAV.dest); if (g.d > 60) hdgT = g.brg; brgT = g.brg; spdT = Math.min(AP.spd || pf.cruiseSpd, g.d * 0.05); }
      AP.phase = spdT < 1 ? 'HOVER' : 'HOLD';
    } else if (AP.phase === 'TO_ROLL') {
      hdgT = R.D0.hdg; altT = R.depGround + 60; spdT = 0;
      if ((S.agl ?? 0) > 25) AP.phase = 'CLIMB';
    } else if (AP.phase === 'LAND') {
      hdgT = AP.hdg; spdT = 0; land = true;
      if (S.onGround) { arrive(); return { pitchIn: 0, rollIn: 0, yawIn: 0 }; }
    } else {
      let wp = R.wps[AP.wp], dWp = gcDist(st, wp);
      if (AP.wp < R.wps.length - 1 && dWp.d < 300) { AP.wp++; wp = R.wps[AP.wp]; dWp = gcDist(st, wp); }
      const dRem = dWp.d + wp.toAim;
      if (dWp.d > 60) hdgT = dWp.brg; else hdgT = AP.hdgHold ?? (AP.hdgHold = st.hdg);
      if (dWp.d > 60) AP.hdgHold = undefined;
      brgT = dWp.brg;
      altT = Math.min(R.cruise, R.aimGround + 30 + Math.max(0, dRem - 300) * 0.1);
      spdT = Math.min(pf.cruiseSpd, Math.max(0, dRem - 18) * 0.1);
      AP.phase = dRem < 1500 ? 'APPROACH' : st.alt < R.cruise - 30 ? 'CLIMB' : 'CRUISE';
      if (dRem < 25 && st.spd < 4) { AP.phase = 'LAND'; AP.hdg = st.hdg; }
      AP.tgtAlt = altT; AP.dRem = dRem;
    }
    AP.tgtSpd = spdT; AP.tgtHdg = hdgT; AP.tgtAlt = land ? undefined : altT;
    const { e, n } = st, h = st.hdg * DEG;
    const f0 = add(mul(n, Math.cos(h)), mul(e, Math.sin(h))), r0 = sub(mul(e, Math.cos(h)), mul(n, Math.sin(h)));
    const fwd = dot(S.vel, f0), lat = dot(S.vel, r0);
    const rel = brgT === null ? 0 : wrap180(brgT - st.hdg) * DEG;   // 목표 이동 방향을 기체 기준 전·측방 속도로 나눔
    const yawIn = clamp(wrap180(hdgT - st.hdg) * 0.05, -1, 1);
    const pitchIn = clamp(-(spdT * Math.cos(rel) - fwd) * 0.06, -1, 1);
    const rollIn = clamp((spdT * Math.sin(rel) - lat) * 0.08, -1, 1);
    const vsd = land ? -1.6 : clamp(0.15 * (altT - st.alt), pf.vsMin, pf.vsMax);
    S.throttle = clamp(S.throttle + clamp(0.3 * (vsd - st.vs), -0.6, 0.6) * dt, 0, 1);
    return { pitchIn, rollIn, yawIn };
  }

  // ---------- 무장: 기관포·유도 미사일, 표적 풍선 ----------
  // Space(누르고 있기) = 기관포, V = 미사일(전방 25° 안의 가장 가까운 표적을 자동 조준·추적)
  const W = { gunAmmo: 0, msl: 0, cool: 0, bullets: [], missiles: [], smoke: [], booms: [], targets: [], kills: 0, lock: null, respawnAt: 0 };
  let fx = null; // { pts: PointPrimitiveCollection }
  const WPN = W; // W라는 이름을 지역 변수(화면 폭)로 가리는 함수에서 쓰는 별칭
  function resetWeapons() {
    const wp = AC.weapons;
    W.gunAmmo = wp ? wp.gun.ammo : 0;
    W.msl = wp ? wp.msl.n : 0;
    W.cool = 0; W.lock = null;
    if (!fx) return;
    for (const b of W.bullets) fx.pts.remove(b.p);
    for (const m of W.missiles) fx.pts.remove(m.p);
    for (const s of W.smoke) fx.pts.remove(s.p);
    for (const x of W.booms) fx.pts.remove(x.p);
    W.bullets = []; W.missiles = []; W.smoke = []; W.booms = [];
    spawnTargets();
  }
  function spawnTargets() {
    for (const t of W.targets) viewer.entities.remove(t.ent);
    W.targets = [];
    W.kills = 0;
    if (!AC.weapons || S.route) return;
    const { e, n, up } = enu(S.pos);
    const base = C.Cartographic.fromCartesian(S.pos).height;
    const hdg = Math.atan2(dot(S.f, e), dot(S.f, n));
    const heli = AC.kind === 'heli';
    for (let i = 0; i < 10; i++) {
      const a = hdg + (Math.random() - 0.5) * 140 * DEG;
      const d = heli ? 600 + Math.random() * 2400 : 1500 + Math.random() * 5000;
      const dz = heli ? -20 + Math.random() * 80 : -80 + Math.random() * 300;
      const pos = add(S.pos, add(mul(add(mul(n, Math.cos(a)), mul(e, Math.sin(a))), d), mul(up, Math.max(dz, 120 - base + 30))));
      const ent = viewer.entities.add({
        position: pos,
        ellipsoid: { radii: new V3(7, 7, 8.5), material: C.Color.fromCssColorString('#e8312f') },
        point: { pixelSize: 7, color: C.Color.fromCssColorString('#ff4040'), outlineColor: C.Color.WHITE, outlineWidth: 1.5,
          distanceDisplayCondition: new C.DistanceDisplayCondition(800, 1e7) },
      });
      W.targets.push({ pos, ent, alive: true });
    }
  }
  const pointOpts = (pos, size, css) => ({ position: pos, pixelSize: size, color: C.Color.fromCssColorString(css),
    scaleByDistance: new C.NearFarScalar(200, 1.6, 8000, 0.35) });
  function fireGun() {
    const wp = AC.weapons;
    if (!wp || W.gunAmmo <= 0 || W.cool > 0) return;
    W.cool = 1 / wp.gun.rate; W.gunAmmo--;
    const spread = () => (Math.random() - 0.5) * 0.004;
    const dir = norm(add(S.f, add(mul(S.r, spread()), mul(S.u, spread()))));
    const muzzle = add(S.pos, add(mul(S.f, AC.L * 0.45), mul(S.u, AC.kind === 'heli' ? -1.1 : 0)));
    const vel = add(S.vel || mul(S.f, S.speed), mul(dir, wp.gun.speed));
    const b = { pos: muzzle, vel, life: 3.5 };
    b.p = fx.pts.add(pointOpts(muzzle, 5, '#ffe066'));
    W.bullets.push(b);
    sndGun();
  }
  function findLock() {
    let best = null, bestD = AC.kind === 'heli' ? 6000 : 9000;
    for (const t of W.targets) {
      if (!t.alive) continue;
      const v = sub(t.pos, S.pos), d = V3.magnitude(v);
      if (d < bestD && dot(norm(v), S.f) > Math.cos(25 * DEG)) { best = t; bestD = d; }
    }
    return best;
  }
  function fireMissile() {
    const wp = AC.weapons;
    if (!wp || W.msl <= 0 || S.paused || S.crashed) return;
    W.msl--;
    const side = (W.msl % 2 ? 1 : -1) * (AC.kind === 'heli' ? 1.4 : 2.6);
    const pos = add(S.pos, add(mul(S.r, side), mul(S.u, -0.6)));
    const m = { pos, vel: add(S.vel || mul(S.f, S.speed), mul(S.f, 15)), dir: V3.clone(S.f), spd: S.speed + 15,
      life: 14, target: W.lock, puff: 0 };
    m.p = fx.pts.add(pointOpts(pos, 7, '#ffffff'));
    W.missiles.push(m);
    sndMissile();
  }
  function boom(pos, big) {
    const x = { pos, t: 0, dur: big ? 1.6 : 0.5, size: big ? 60 : 14 };
    x.p = fx.pts.add(pointOpts(pos, 4, '#ffb030'));
    W.booms.push(x);
    if (big) sndBoom();
  }
  function groundAt(pos) {
    const carto = C.Cartographic.fromCartesian(pos);
    let h;
    if (tileset) h = viewer.scene.sampleHeightSupported ? viewer.scene.sampleHeight(carto, [planePrim, rotorPrim, fx.pts].filter(Boolean)) : undefined;
    else h = viewer.scene.globe.getHeight(carto) ?? 0;
    return { h, alt: carto.height };
  }
  function hitTarget(a, b, radius) { // 선분 a→b 와 표적 구 충돌
    const ab = sub(b, a), L2 = dot(ab, ab) || 1;
    for (const t of W.targets) {
      if (!t.alive) continue;
      const tt = clamp(dot(sub(t.pos, a), ab) / L2, 0, 1);
      if (V3.distance(add(a, mul(ab, tt)), t.pos) < radius) return t;
    }
    return null;
  }
  function killTarget(t) {
    t.alive = false;
    viewer.entities.remove(t.ent);
    W.kills++;
    boom(t.pos, true);
    if (W.kills === W.targets.length) {
      showMsg('🎯 표적 ' + W.kills + '개 모두 격추!<br><span style="font-size:16px">잠시 후 새 표적이 나타납니다</span>');
      W.respawnAt = performance.now() + 4000;
    }
  }
  function showTip(t) { S.tip = t; S.tipUntil = performance.now() + 2500; }
  function showMsg(html) { msg.innerHTML = html; msg.style.display = 'block'; }
  function updateWeapons(dt, now) {
    if (!fx) return;
    if (W.respawnAt && now > W.respawnAt) { W.respawnAt = 0; msg.style.display = 'none'; spawnTargets(); }
    const run = !S.paused && !S.crashed;
    if (AC.weapons) W.lock = run ? findLock() : W.lock;
    if (!run) return;
    W.cool = Math.max(0, W.cool - dt);
    if (S.keys.Space || pad.fire) fireGun();
    const up = norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    let checks = 0;
    // 탄환
    W.bullets = W.bullets.filter((b) => {
      const a = b.pos;
      b.vel = sub(b.vel, mul(up, G * dt));
      b.pos = add(b.pos, mul(b.vel, dt));
      b.life -= dt;
      const t = hitTarget(a, b.pos, 9);
      let dead = b.life <= 0;
      if (t) { killTarget(t); dead = true; }
      else if (!dead && checks < 6 && (S.frame + W.bullets.indexOf(b)) % 3 === 0) {
        checks++;
        const g = groundAt(b.pos);
        if (g.h !== undefined && g.alt < g.h) { boom(b.pos, false); dead = true; }
      }
      if (dead) fx.pts.remove(b.p); else b.p.position = b.pos;
      return !dead;
    });
    // 미사일: 목표 방향으로 제한된 회전율로 선회, 최고 속도까지 가속, 연기 꼬리
    const wp = AC.weapons;
    W.missiles = W.missiles.filter((m) => {
      const a = m.pos;
      if (m.target && m.target.alive) {
        const want = norm(sub(m.target.pos, m.pos));
        const ang = Math.acos(clamp(dot(m.dir, want), -1, 1));
        if (ang > 1e-4) {
          const axis = norm(cross(m.dir, want));
          m.dir = norm(rot(m.dir, axis, Math.min(ang, (wp ? wp.msl.turn : 1.5) * dt)));
        }
      }
      m.spd = Math.min(wp ? wp.msl.speed : 600, m.spd + 260 * dt);
      m.pos = add(m.pos, mul(m.dir, m.spd * dt));
      m.life -= dt;
      m.puff -= dt;
      if (m.puff <= 0) {
        m.puff = 0.04;
        const s = { pos: m.pos, t: 0 };
        s.p = fx.pts.add(pointOpts(m.pos, 6, 'rgba(230,230,230,0.7)'));
        W.smoke.push(s);
      }
      const t = hitTarget(a, m.pos, 16);
      let dead = m.life <= 0;
      if (t) { killTarget(t); dead = true; }
      else if (!dead && S.frame % 2 === 0) {
        const g = groundAt(m.pos);
        if (g.h !== undefined && g.alt < g.h) { boom(m.pos, true); dead = true; }
      }
      if (dead) fx.pts.remove(m.p); else m.p.position = m.pos;
      return !dead;
    });
    W.smoke = W.smoke.filter((s) => {
      s.t += dt;
      const k = s.t / 2.5;
      if (k >= 1) { fx.pts.remove(s.p); return false; }
      s.p.pixelSize = 6 + 14 * k;
      s.p.color = new C.Color(0.85, 0.85, 0.85, 0.6 * (1 - k));
      return true;
    });
    W.booms = W.booms.filter((x) => {
      x.t += dt;
      const k = x.t / x.dur;
      if (k >= 1) { fx.pts.remove(x.p); return false; }
      x.p.pixelSize = 4 + x.size * Math.sqrt(k);
      x.p.color = new C.Color(1, 0.55 + 0.4 * (1 - k), 0.15, 1 - k);
      return true;
    });
  }
  const toScreen = (pos) => (C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates)(viewer.scene, pos);
  function drawWeaponsHUD(ctx2, Wd, Hd, green) {
    if (!AC.weapons) return;
    const wp = AC.weapons;
    // 기관포 조준점: 600 m 앞
    const aim = toScreen(add(S.pos, mul(S.f, 600)));
    if (aim) {
      ctx2.strokeStyle = green; ctx2.lineWidth = 1.6;
      ctx2.beginPath(); ctx2.arc(aim.x, aim.y, 14, 0, 7); ctx2.stroke();
      ctx2.beginPath(); ctx2.arc(aim.x, aim.y, 1.8, 0, 7); ctx2.fill();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx2.beginPath(); ctx2.moveTo(aim.x + dx * 18, aim.y + dy * 18); ctx2.lineTo(aim.x + dx * 26, aim.y + dy * 26); ctx2.stroke();
      }
    }
    // 표적 표시
    ctx2.font = '11px Consolas, monospace'; ctx2.textAlign = 'center';
    for (const t of W.targets) {
      if (!t.alive) continue;
      const camDir = viewer.camera.directionWC;
      if (dot(sub(t.pos, viewer.camera.positionWC), camDir) <= 0) continue;
      const sp = toScreen(t.pos);
      if (!sp) continue;
      const locked = t === W.lock;
      ctx2.strokeStyle = locked ? '#ff3b3b' : 'rgba(255,120,120,.85)';
      ctx2.lineWidth = locked ? 2.4 : 1.2;
      const r = locked ? 16 : 9;
      ctx2.save(); ctx2.translate(sp.x, sp.y);
      if (locked) ctx2.strokeRect(-r, -r, 2 * r, 2 * r);
      else { ctx2.rotate(Math.PI / 4); ctx2.strokeRect(-r / 1.4, -r / 1.4, r * 1.4, r * 1.4); }
      ctx2.restore();
      ctx2.fillStyle = locked ? '#ff3b3b' : 'rgba(255,160,160,.9)';
      ctx2.fillText((V3.distance(t.pos, S.pos) / 1000).toFixed(1) + 'km' + (locked ? ' LOCK' : ''), sp.x, sp.y + r + 10);
    }
    ctx2.fillStyle = green; ctx2.font = '600 13px "Malgun Gothic", sans-serif'; ctx2.textAlign = 'left';
    const alive = W.targets.filter((t) => t.alive).length;
    const lines = [
      `${wp.gun.name} ${W.gunAmmo}  [Space]`,
      `${wp.msl.name} ${W.msl}  [V]${W.lock ? '  ◆ 조준됨' : ''}`,
      `격추 ${W.kills} / ${W.targets.length}  (남은 표적 ${alive})`,
    ];
    ctx2.textAlign = 'center';
    lines.forEach((l, i) => ctx2.fillText(l, Wd / 2, Hd - 74 + i * 18));
  }

  // ---------- 내비게이션 미니맵 (좌측 상단) ----------
  // API 키가 있으면 Google 지도(Maps JavaScript API), 없거나 실패하면 Esri 타일을 캔버스에 직접 그린다.
  // 두 지도 모두 웹 메르카토르(256px 타일)라서 같은 좌표 계산으로 비행기·항적·목적지를 겹쳐 그린다.
  const NAV = { z: 12, gmap: null, mode: 'tile', sat: false, dest: null, track: [], lastTrack: 0,
    cLat: 0, cLon: 0, gx: 0, gy: 0, tiles: new Map(), lat: 0, lon: 0, hdg: 0, ready: false };
  const navCv = $('navCv'), nctx = navCv.getContext('2d');
  const tileUrl = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/${NAV.sat ? 'World_Imagery' : 'World_Street_Map'}/MapServer/tile/${z}/${y}/${x}`;
  const merc = (lat, lon, z) => {
    const s = 256 * 2 ** z, sl = clamp(Math.sin(lat * DEG), -0.9999, 0.9999);
    return { x: (lon + 180) / 360 * s, y: (0.5 - Math.log((1 + sl) / (1 - sl)) / (4 * Math.PI)) * s };
  };
  const unmerc = (x, y, z) => {
    const s = 256 * 2 ** z, n = Math.PI - 2 * Math.PI * y / s;
    return { lat: Math.atan(Math.sinh(n)) / DEG, lon: x / s * 360 - 180 };
  };
  function gcDist(a, b) { // 대권 거리 m, 초기 방위 °
    const p1 = a.lat * DEG, p2 = b.lat * DEG, dl = (b.lon - a.lon) * DEG;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    const brg = Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / DEG;
    return { d: 2 * 6371000 * Math.asin(Math.sqrt(h)), brg: (brg + 360) % 360 };
  }
  async function initNav(key) {
    $('nav').style.display = 'block';
    NAV.z = AC.kind === 'light' ? 13 : 11;
    const r = navCv.getBoundingClientRect();
    navCv.width = r.width * dpr; navCv.height = r.height * dpr;
    if (key) {
      window.gm_authFailure = () => navFallback('Google 지도 인증 실패 → Esri 지도로 표시');
      try {
        await loadGoogleMaps(key);
        NAV.gmap = new google.maps.Map($('navMap'), {
          center: { lat: S.loc.lat, lng: S.loc.lon }, zoom: NAV.z, mapTypeId: 'roadmap',
          disableDefaultUI: true, gestureHandling: 'none', keyboardShortcuts: false, clickableIcons: false,
        });
        NAV.mode = 'google';
      } catch (err) { navFallback(err.message + ' → Esri 지도로 표시'); }
    }
    NAV.ready = true;
    navCv.addEventListener('pointerdown', (e) => {
      const b = navCv.getBoundingClientRect(), c = merc(NAV.cLat, NAV.cLon, NAV.z);
      NAV.dest = unmerc(c.x + e.clientX - b.left - b.width / 2, c.y + e.clientY - b.top - b.height / 2, NAV.z);
      e.preventDefault();
    });
    navCv.addEventListener('wheel', (e) => { navZoom(-Math.sign(e.deltaY)); e.preventDefault(); e.stopPropagation(); }, { passive: false });
    $('navIn').onclick = () => navZoom(1);
    $('navOut').onclick = () => navZoom(-1);
    $('navClear').onclick = () => { NAV.dest = null; };
    $('navFit').onclick = () => { NAV.fit = !NAV.fit; $('navFit').classList.toggle('on', NAV.fit); };
    $('navBig').onclick = () => { $('nav').classList.toggle('big'); $('navBig').textContent = $('nav').classList.contains('big') ? '작게' : '크게'; navResize(); };
    $('navFit').classList.toggle('on', !!NAV.fit);
    $('navType').onclick = () => {
      NAV.sat = !NAV.sat;
      $('navType').textContent = NAV.sat ? '지도' : '위성';
      if (NAV.gmap) NAV.gmap.setMapTypeId(NAV.sat ? 'hybrid' : 'roadmap');
      NAV.tiles.clear();
    };
  }
  function navFallback(why) {
    console.warn(why);
    NAV.mode = 'tile'; NAV.gmap = null;
    $('navMap').innerHTML = ''; $('navMap').style.display = 'none';
    NAV.note = why;
  }
  function routeFit(R, W, H) {
    const key = W + 'x' + H;
    if (R.fitKey === key) return R.fit;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    const lon0 = R.wps[0].lon;
    for (const w of R.wps) {
      const m = merc(w.lat, w.lon + 360 * Math.round((lon0 - w.lon) / 360), 0);
      x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y);
    }
    const z = clamp(Math.floor(Math.log2(Math.min(W * 0.8 / Math.max(x1 - x0, 1e-6), H * 0.75 / Math.max(y1 - y0, 1e-6)))), 2, 13);
    const ctr = unmerc((x0 + x1) / 2, (y0 + y1) / 2, 0);
    R.fitKey = key; R.fit = { lat: ctr.lat, lon: ((ctr.lon + 540) % 360) - 180, z };
    return R.fit;
  }
  function drawRouteOn(g, R, px, active) { // 2D 지도(미니맵·시작 화면)에 경로 그리기
    g.save();
    g.lineWidth = 3; g.strokeStyle = '#ff3fc8'; g.lineJoin = 'round';
    g.beginPath();
    R.wps.forEach((w, i) => {
      if (i === 0) { g.moveTo(...px(w.lat, w.lon)); return; }
      const a = R.wps[i - 1], n = Math.max(1, Math.ceil((w.cum - a.cum) / 50e3));
      for (let k = 1; k <= n; k++) { const q = gcInterp(a, w, k / n); g.lineTo(...px(q.lat, q.lon)); }
    });
    g.stroke();
    g.font = '600 11px "Malgun Gothic", sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    R.wps.forEach((w, i) => {
      const [x, y] = px(w.lat, w.lon);
      g.fillStyle = i === active ? '#ffe600' : '#ff3fc8'; g.strokeStyle = '#fff'; g.lineWidth = 1.2;
      g.beginPath(); g.arc(x, y, i === active ? 5 : 3.2, 0, 7); g.fill(); g.stroke();
    });
    for (const [ap, w] of [[R.dep, R.wps[0]], [R.arr, R.wps[R.wps.length - 1]]]) {
      const [x, y] = px(w.lat, w.lon);
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.75)'; g.fillStyle = '#fff';
      g.strokeText(ap.icao, x + 7, y - 9); g.fillText(ap.icao, x + 7, y - 9);
    }
    g.restore();
  }
  function navResize() {
    const r = navCv.getBoundingClientRect();
    navCv.width = r.width * dpr; navCv.height = r.height * dpr;
    if (S.route) S.route.fitKey = null;
    if (NAV.gmap) google.maps.event.trigger(NAV.gmap, 'resize');
  }
  function navZoom(d) {
    NAV.fit = false; $('navFit').classList.toggle('on', false);
    NAV.z = clamp(NAV.z + d, 4, 17);
    if (NAV.gmap) NAV.gmap.setZoom(NAV.z);
  }
  function getTile(z, x, y) {
    const k = `${NAV.sat ? 's' : 'm'}/${z}/${x}/${y}`;
    let img = NAV.tiles.get(k);
    if (!img) {
      if (NAV.tiles.size > 400) NAV.tiles.clear();
      img = new Image(); img.src = tileUrl(z, x, y); NAV.tiles.set(k, img);
    }
    return img;
  }
  function updateNav(now) {
    if (!NAV.ready) return;
    const carto = C.Cartographic.fromCartesian(S.pos);
    NAV.lat = carto.latitude / DEG; NAV.lon = carto.longitude / DEG;
    const { e, n } = enu(S.pos);
    NAV.hdg = (Math.atan2(dot(S.f, e), dot(S.f, n)) / DEG + 360) % 360;
    if (now - NAV.lastTrack > 1000) {
      NAV.lastTrack = now;
      const lp = NAV.track[NAV.track.length - 1];
      if (!lp || Math.abs(lp.lat - NAV.lat) + Math.abs(lp.lon - NAV.lon) > 1e-5) NAV.track.push({ lat: NAV.lat, lon: NAV.lon });
      if (NAV.track.length > 1500) NAV.track.shift();
    }
    // 지도 중심 = 비행기 (전체 경로 보기면 경로 전체가 들어오게). Google 지도는 1px 이상 움직였을 때만 갱신
    let cLat = NAV.lat, cLon = NAV.lon, z = NAV.z;
    if (NAV.fit && S.route) ({ lat: cLat, lon: cLon, z } = routeFit(S.route, navCv.width / dpr, navCv.height / dpr));
    NAV.zEff = z;
    const p = merc(cLat, cLon, z);
    if (NAV.gmap) {
      if (Math.abs(p.x - NAV.gx) >= 1 || Math.abs(p.y - NAV.gy) >= 1 || NAV.gz !== z) {
        NAV.gmap.moveCamera({ center: { lat: cLat, lng: cLon }, zoom: z });
        NAV.gx = p.x; NAV.gy = p.y; NAV.gz = z; NAV.cLat = cLat; NAV.cLon = cLon;
      }
    } else { NAV.cLat = cLat; NAV.cLon = cLon; }
    drawNav();
  }
  function drawNav() {
    const W = navCv.width / dpr, H = navCv.height / dpr, z = NAV.zEff ?? NAV.z;
    const c = merc(NAV.cLat, NAV.cLon, z), x0 = c.x - W / 2, y0 = c.y - H / 2;
    const px = (lat, lon) => { const m = merc(lat, lon + 360 * Math.round((NAV.cLon - lon) / 360), z); return [m.x - x0, m.y - y0]; };
    nctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    nctx.clearRect(0, 0, W, H);
    if (NAV.mode === 'tile') {
      const nT = 2 ** z;
      for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + H) / 256); ty++) {
        if (ty < 0 || ty >= nT) continue;
        for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + W) / 256); tx++) {
          const img = getTile(z, ((tx % nT) + nT) % nT, ty);
          if (img.complete && img.naturalWidth) nctx.drawImage(img, tx * 256 - x0, ty * 256 - y0);
        }
      }
    }
    // 항적
    if (NAV.track.length > 1) {
      nctx.strokeStyle = 'rgba(0,140,255,.9)'; nctx.lineWidth = 2.5; nctx.beginPath();
      NAV.track.forEach((t, i) => { const [x, y] = px(t.lat, t.lon); i ? nctx.lineTo(x, y) : nctx.moveTo(x, y); });
      nctx.lineTo(...px(NAV.lat, NAV.lon)); nctx.stroke();
    }
    const [ax, ay] = px(NAV.lat, NAV.lon);
    if (S.route) drawRouteOn(nctx, S.route, px, AP.on ? AP.wp : -1);
    // 표적
    for (const t of WPN.targets) {
      if (!t.alive) continue;
      const c2 = C.Cartographic.fromCartesian(t.pos);
      const [tx, ty] = px(c2.latitude / DEG, c2.longitude / DEG);
      nctx.fillStyle = t === WPN.lock ? '#ff0000' : '#ff5050'; nctx.strokeStyle = '#fff'; nctx.lineWidth = 1;
      nctx.beginPath(); nctx.arc(clamp(tx, 4, W - 4), clamp(ty, 4, H - 4), t === WPN.lock ? 5 : 3.5, 0, 7); nctx.fill(); nctx.stroke();
    }
    // 목적지
    let info;
    if (NAV.dest) {
      const [dx, dy] = px(NAV.dest.lat, NAV.dest.lon);
      nctx.strokeStyle = '#ff3fc8'; nctx.lineWidth = 2; nctx.setLineDash([6, 5]);
      nctx.beginPath(); nctx.moveTo(ax, ay); nctx.lineTo(dx, dy); nctx.stroke(); nctx.setLineDash([]);
      const ex = clamp(dx, 8, W - 8), ey = clamp(dy, 8, H - 8);
      nctx.fillStyle = '#ff3fc8'; nctx.strokeStyle = '#fff'; nctx.lineWidth = 1.5;
      nctx.beginPath(); nctx.arc(ex, ey, 6, 0, 7); nctx.fill(); nctx.stroke();
      const g = gcDist({ lat: NAV.lat, lon: NAV.lon }, NAV.dest);
      NAV.brg = g.brg; NAV.dist = g.d;
      let turn = ((g.brg - NAV.hdg + 540) % 360) - 180;
      const eta = S.speed > 5 ? g.d / S.speed : Infinity;
      const etaTxt = isFinite(eta) ? (eta > 3600 ? (eta / 3600).toFixed(1) + '시간' : Math.round(eta / 60) + '분') : '--';
      info = g.d < 800 ? '<b>🎯 목적지 도착!</b>' :
        `<b>목적지</b> ${(g.d / 1000).toFixed(1)} km · 방위 ${g.brg.toFixed(0).padStart(3, '0')}° · 약 ${etaTxt}<br>` +
        (Math.abs(turn) < 5 ? '정면 방향 유지' : (turn > 0 ? '오른쪽' : '왼쪽') + `으로 ${Math.abs(turn).toFixed(0)}° 선회`);
    } else if (S.route) {
      const R = S.route, st = { lat: NAV.lat, lon: NAV.lon };
      const i = AP.on ? AP.wp : nextWpIndex(st), wp = R.wps[Math.min(i, R.wps.length - 1)], g = gcDist(st, wp);
      const dRem = AP.on && AP.dRem !== undefined ? AP.dRem : g.d + wp.toAim;
      NAV.brg = g.brg; NAV.dist = g.d;
      info = `<b>${R.dep.icao} → ${R.arr.icao}</b> · 남은 ${(dRem / 1000).toFixed(dRem < 1e4 ? 1 : 0)} km · ` +
        `도착 약 ${fmtDur(dRem / Math.max(S.speed, R.heli ? 15 : 60))}<br>다음 <b>${wp.name}</b> ${(g.d / 1000).toFixed(1)} km · 방위 ${g.brg.toFixed(0).padStart(3, '0')}°` +
        (AP.on ? '' : '<br><small>O 키 = 자동조종</small>');
    } else {
      NAV.brg = undefined;
      info = '지도를 클릭하면 목적지를 설정합니다.<br>' +
        `${NAV.lat.toFixed(4)}°, ${NAV.lon.toFixed(4)}° · 확대 ${z}`;
    }
    if (NAV.note) info += `<br><small style="color:#ffb02e">${NAV.note}</small>`;
    if (info !== NAV.lastInfo) { $('navInfo').innerHTML = info; NAV.lastInfo = info; }
    // 비행기 아이콘
    nctx.save(); nctx.translate(ax, ay); nctx.rotate(NAV.hdg * DEG);
    nctx.fillStyle = '#ffd400'; nctx.strokeStyle = '#000'; nctx.lineWidth = 1.2;
    nctx.beginPath();
    nctx.moveTo(0, -11); nctx.lineTo(2, -4); nctx.lineTo(10, 1); nctx.lineTo(10, 3); nctx.lineTo(2, 1);
    nctx.lineTo(1.5, 7); nctx.lineTo(4.5, 9.5); nctx.lineTo(4.5, 11); nctx.lineTo(0, 9.5);
    nctx.lineTo(-4.5, 11); nctx.lineTo(-4.5, 9.5); nctx.lineTo(-1.5, 7); nctx.lineTo(-2, 1);
    nctx.lineTo(-10, 3); nctx.lineTo(-10, 1); nctx.lineTo(-2, -4); nctx.closePath();
    nctx.fill(); nctx.stroke(); nctx.restore();
    // 북쪽 표시
    nctx.fillStyle = 'rgba(10,25,40,.8)'; nctx.beginPath(); nctx.arc(W - 16, 16, 11, 0, 7); nctx.fill();
    nctx.fillStyle = '#fff'; nctx.font = '700 12px sans-serif'; nctx.textAlign = 'center'; nctx.textBaseline = 'middle';
    nctx.fillText('N', W - 16, 16.5);
    nctx.font = '10px sans-serif'; nctx.textAlign = 'left'; nctx.fillStyle = 'rgba(0,0,0,.75)';
    nctx.fillText(NAV.mode === 'google' ? '' : '© Esri', 4, H - 7);
  }

  // ---------- 사운드 (Web Audio 합성, 외부 파일 없음) ----------
  const SND = { ctx: null, on: localStorage.getItem('flightsim.sound') !== 'off' };
  function initAudio() {
    if (SND.ctx) { SND.ctx.resume(); return; }
    const ACtx = window.AudioContext || window.webkitAudioContext;
    if (!ACtx) return;
    const ac = new ACtx();
    SND.ctx = ac;
    const master = ac.createGain(); master.gain.value = SND.on ? 0.8 : 0; master.connect(ac.destination);
    SND.master = master;
    const buf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    SND.buf = buf;
    const noise = () => { const s = ac.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; };
    const osc = (type, f) => { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; o.start(); return o; };
    const filt = (type, f, q = 0.7) => { const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const gain = () => { const g = ac.createGain(); g.gain.value = 0; return g; };
    const link = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); n[n.length - 1].connect(master); };
    // 제트 엔진 굉음 + 팬 휘슬
    SND.roarF = filt('lowpass', 400); SND.roarG = gain(); link(noise(), SND.roarF, SND.roarG);
    SND.whine = osc('sawtooth', 1500); SND.whineF = filt('bandpass', 2000, 4); SND.whineG = gain(); link(SND.whine, SND.whineF, SND.whineG);
    // 프로펠러: 블레이드 통과 주파수의 톱니파 + 반 주파수 사각파
    SND.prop = osc('sawtooth', 60); SND.prop2 = osc('square', 30); SND.propF = filt('lowpass', 600); SND.propG = gain();
    SND.prop.connect(SND.propF); SND.prop2.connect(SND.propF); link(SND.propF, SND.propG);
    // 바람 소리
    SND.windF = filt('bandpass', 600, 0.6); SND.windG = gain(); link(noise(), SND.windF, SND.windG);
    // 경보음
    SND.alarm = osc('square', 440); SND.alarmF = filt('lowpass', 2500); SND.alarmG = gain(); link(SND.alarm, SND.alarmF, SND.alarmG);
    updateSoundButton();
  }
  function updateAudio() {
    if (!SND.ctx) return;
    const t = SND.ctx.currentTime;
    const set = (p, v, T = 0.08) => p.setTargetAtTime(v, t, T);
    const run = !S.paused && !S.crashed;
    const thr = run ? S.throttle : 0;
    const vol = S.view === 'external' ? 1 : 0.55;        // 조종석 안에서는 엔진이 작게 들림
    const spd = clamp(S.speed / AC.vMax, 0, 1.2);
    if (AC.kind === 'heli') { // 로터 블레이드 '두두두' + 터빈 휘슬
      const f = 16 + 8 * thr;
      set(SND.prop.frequency, f); set(SND.prop2.frequency, f / 2);
      set(SND.propF.frequency, 180 + 250 * thr);
      set(SND.propG.gain, run ? (0.25 + 0.2 * thr) * vol : 0);
      set(SND.roarF.frequency, 500 + 600 * thr); set(SND.roarG.gain, run ? (0.05 + 0.06 * thr) * vol : 0);
      const wf = 3200 + 900 * thr;
      set(SND.whine.frequency, wf, 0.4); set(SND.whineF.frequency, wf, 0.4);
      set(SND.whineG.gain, run ? 0.012 * vol : 0);
    } else if (AC.kind === 'light') {
      const f = 40 + 65 * thr;
      set(SND.prop.frequency, f); set(SND.prop2.frequency, f / 2);
      set(SND.propF.frequency, 350 + 900 * thr);
      set(SND.propG.gain, run ? (0.07 + 0.13 * thr) * vol : 0);
      set(SND.roarF.frequency, 300 + 500 * thr); set(SND.roarG.gain, run ? (0.04 + 0.06 * thr) * vol : 0);
      set(SND.whineG.gain, 0);
    } else {
      set(SND.propG.gain, 0);
      set(SND.roarF.frequency, 250 + 1300 * thr); set(SND.roarG.gain, run ? (0.12 + 0.4 * thr) * vol : 0);
      const wf = 1200 + 2800 * thr;
      set(SND.whine.frequency, wf, 0.4); set(SND.whineF.frequency, wf, 0.4);
      set(SND.whineG.gain, run ? (0.015 + 0.03 * thr) * vol : 0);
    }
    set(SND.windF.frequency, 300 + 1400 * spd);
    set(SND.windG.gain, run ? 0.35 * spd * spd * (S.view === 'cockpit' ? 0.7 : 1) : 0);
    let a = 0, f = 440;
    const ms = Date.now();
    if (run && S.stall) { f = 400; a = (ms / 220 | 0) % 2 ? 0.06 : 0; }
    else if (run && S.pullUp) { f = 900; a = (ms / 120 | 0) % 2 ? 0.05 : 0; }
    set(SND.alarm.frequency, f, 0.005); set(SND.alarmG.gain, a, 0.01);
  }
  function playCrash() {
    if (!SND.ctx) return;
    const ac = SND.ctx, t = ac.currentTime;
    const s = ac.createBufferSource(); s.buffer = SND.buf;
    const f = ac.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(2500, t); f.frequency.exponentialRampToValueAtTime(80, t + 2);
    const g = ac.createGain(); g.gain.setValueAtTime(1.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + 2.2);
    s.connect(f); f.connect(g); g.connect(SND.master); s.start(t); s.stop(t + 2.3);
  }
  function burst(dur, peak, ftype, f0, f1, q = 1) { // 잡음 한 번 재생 (필터 주파수 f0 → f1)
    if (!SND.ctx) return;
    const ac = SND.ctx, t = ac.currentTime;
    const s = ac.createBufferSource(); s.buffer = SND.buf;
    s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ac.createBiquadFilter(); f.type = ftype; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ac.createGain(); g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(SND.master); s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  const sndGun = () => burst(0.09, AC.kind === 'heli' ? 0.45 : 0.3, 'lowpass', 2200, 300);
  const sndMissile = () => burst(1.4, 0.5, 'bandpass', 600, 3000, 0.8);
  const sndBoom = () => burst(1.6, 0.9, 'lowpass', 1500, 60);
  function playTouchdown() {
    if (!SND.ctx) return;
    const ac = SND.ctx, t = ac.currentTime;
    const s = ac.createBufferSource(); s.buffer = SND.buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 1.5;
    const g = ac.createGain(); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    s.connect(f); f.connect(g); g.connect(SND.master); s.start(t); s.stop(t + 0.4);
  }
  function toggleSound() {
    SND.on = !SND.on;
    localStorage.setItem('flightsim.sound', SND.on ? 'on' : 'off');
    if (SND.master) SND.master.gain.setTargetAtTime(SND.on ? 0.8 : 0, SND.ctx.currentTime, 0.05);
    updateSoundButton();
  }
  function updateSoundButton() {
    $('btnSound').textContent = '소리: ' + (SND.on ? '켬' : '끔');
    $('btnSound').classList.toggle('on', SND.on);
  }

  // ---------- 메인 루프 ----------
  let last = performance.now();
  function tick() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    S.frame++;
    readPad();
    if (S.frame % 3 === 0) S.groundDue = true;
    for (let i = 0; i < S.timeScale && !S.paused && !S.crashed; i++) physics(dt); // 시간 배속
    if (!S.paused && !S.crashed) S.rotorAng = ((S.rotorAng || 0) + dt * (8 + 22 * S.throttle)) % (2 * Math.PI);
    updateWeapons(dt, now);
    countFps(now);
    updatePlaneMatrix();
    updateCamera(dt);
    drawHUD();
    updateNav(now);
    updateAudio();
  }

  // ---------- 시작 ----------
  async function start(useGoogle) {
    const key = $('apiKey').value.trim();
    if ($('remember').checked && key) localStorage.setItem('flightsim.gmapsKey', key);
    if (!$('remember').checked) localStorage.removeItem('flightsim.gmapsKey');
    const routeMode = $('startMode').value === 'route';
    let loc = LOCATIONS[+$('startLoc').value];
    $('selLoc').value = $('startLoc').value;
    $('start').style.display = 'none';
    initAudio(); // 클릭(사용자 동작) 안에서 오디오를 켜야 브라우저가 허용한다

    viewer = new C.Viewer('cesium', {
      baseLayer: false, animation: false, timeline: false, geocoder: false, homeButton: false,
      sceneModePicker: false, baseLayerPicker: false, navigationHelpButton: false, fullscreenButton: false,
      infoBox: false, selectionIndicator: false, requestRenderMode: false,
      // 노트북처럼 내장/외장 GPU가 둘 다 있으면 외장(고성능) GPU를 요청
      contextOptions: { webgl: { powerPreference: 'high-performance', antialias: true, failIfMajorPerformanceCaveat: false } },
    });
    const scene = viewer.scene;
    detectGpu(scene);
    scene.screenSpaceCameraController.enableInputs = false;
    scene.camera.frustum.near = 0.5;
    viewer.cesiumWidget.creditContainer.style.cssText += ';left:auto;right:10px;bottom:4px';

    let mode = 'Esri 위성사진 (평지)';
    $('btnTerrain').style.display = 'none';
    if (useGoogle && key) {
      try {
        statusEl.textContent = '구글 3D 타일 불러오는 중…';
        tileset = await C.Cesium3DTileset.fromUrl(
          `https://tile.googleapis.com/v1/3dtiles/root.json?key=${encodeURIComponent(key)}`,
          { showCreditsOnScreen: true, maximumScreenSpaceError: GPU.tier === 'high' ? 6 : 12 });
        scene.primitives.add(tileset);
        scene.globe.show = false;
        mode = 'Google 포토리얼리스틱 3D 타일';
      } catch (err) {
        console.error(err);
        tileset = null;
        alert('구글 3D 타일을 불러오지 못했습니다.\nAPI 키와 Map Tiles API 사용 설정을 확인하세요.\n위성사진 모드로 시작합니다.\n\n' + err);
      }
    }
    if (!tileset) {
      viewer.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maximumLevel: 19, credit: 'Imagery © Esri, Maxar, Earthstar Geographics',
      }));
      mode = 'Esri 위성사진';
      try {
        statusEl.textContent = '3D 지형 준비 중…';
        terrainProvider = await C.ArcGISTiledElevationTerrainProvider.fromUrl(ELEV_URL);
      } catch (err) {
        console.error(err);
        terrainProvider = null;
      }
      if (terrainProvider && $('terrain').checked) {
        viewer.terrainProvider = terrainProvider;
        terrainOn = true;
        mode += ' + 3D 지형';
      } else if (!terrainProvider) {
        mode += ' (평지, 지형 로딩 실패)';
      } else {
        mode += ' (평지)';
      }
      $('btnTerrain').style.display = '';
      $('btnTerrain').textContent = '지형: ' + (terrainOn ? '3D' : '평지');
      $('btnTerrain').classList.toggle('on', terrainOn);
    }
    bgMode = mode;

    // 지도에서 고른 위치는 지형 높이 위에서 시작하도록 고도를 보정
    if (loc.custom && terrainOn && terrainProvider) {
      try {
        const [c] = await C.sampleTerrainMostDetailed(terrainProvider, [C.Cartographic.fromDegrees(loc.lon, loc.lat)]);
        loc.alt = Math.max(loc.alt, (c.height || 0) + 300);
      } catch (err) { console.error(err); }
    }

    applyAircraft(AIRCRAFT[+$('startAc').value]);
    $('selAc').value = $('startAc').value;
    fx = { pts: scene.primitives.add(new C.PointPrimitiveCollection()) };
    buildPlane();
    if (routeMode) {
      const R = planRoute($('depAp').value, $('depRwy').value, $('arrAp').value, $('arrRwy').value, AC);
      if (R) {
        statusEl.textContent = '출발 활주로 높이 확인 중…';
        await setRoute(R);
        loc = routeStartLoc(R);
        $('briefPanel').classList.remove('hidden');
        showTip('O 키 = 자동조종 (이륙부터 착륙까지) · [ ] = 시간 배속');
      }
    }
    resetFlight(loc);
    updateStatus();
    initNav(useGoogle ? key : '');
    scene.preUpdate.addEventListener(tick);
  }

  function setupRouteUI() {
    if (!AIRPORTS.length) { $('startMode').options[1].disabled = true; return; }
    for (const id of ['depAp', 'arrAp']) AIRPORTS.forEach((a) => $(id).add(new Option(`${a.icao}${a.iata ? '/' + a.iata : ''} ${a.name}`, a.icao)));
    $('depAp').value = 'RKSS'; $('arrAp').value = 'RKPC';
    const fillRwy = (apId, rwyId, course) => {
      const ap = apByIcao($(apId).value), sel = $(rwyId);
      sel.innerHTML = '';
      for (const c of runwayCodes(ap)) { const r = rwyEnd(ap, c); sel.add(new Option(`${r.ident} (${r.len.toLocaleString()} m, ${r.hdg.toFixed(0)}°)`, c)); }
      sel.value = bestRunway(ap, course);
    };
    const update = (keepRwy) => {
      const dep = apByIcao($('depAp').value), arr = apByIcao($('arrAp').value);
      if (!keepRwy) {
        fillRwy('depAp', 'depRwy', gcDist(dep, arr).brg);
        fillRwy('arrAp', 'arrRwy', (gcDist(arr, dep).brg + 180) % 360);
      }
      if (dep === arr) { $('briefStart').innerHTML = '출발과 도착 공항을 다르게 고르세요.'; drawRoutePreview(null); return; }
      const R = planRoute(dep.icao, $('depRwy').value, arr.icao, $('arrRwy').value, AIRCRAFT[+$('startAc').value]);
      $('briefStart').innerHTML = R ? briefHtml(R, true) : '';
      drawRoutePreview(R);
    };
    $('depAp').onchange = () => update(false);
    $('arrAp').onchange = () => update(false);
    $('depRwy').onchange = () => update(true);
    $('arrRwy').onchange = () => update(true);
    $('startAc').addEventListener('change', () => update(true));
    const mode = () => {
      const r = $('startMode').value === 'route';
      $('routeBox').style.display = r ? '' : 'none';
      $('freeBox').style.display = r ? 'none' : '';
      if (r) update(true);
    };
    $('startMode').onchange = mode;
    update(false); mode();
  }
  function drawRoutePreview(R) { // 시작 화면 경로 지도 (Esri 타일)
    const cv = $('routeCv'), g = cv.getContext('2d'), b = cv.getBoundingClientRect();
    if (!b.width) return;
    cv.width = b.width * dpr; cv.height = b.height * dpr;
    const W = b.width, H = b.height;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#1b2a36'; g.fillRect(0, 0, W, H);
    if (!R) return;
    R.fitKey = null;
    const f = routeFit(R, W, H), z = f.z, c = merc(f.lat, f.lon, z), x0 = c.x - W / 2, y0 = c.y - H / 2;
    const px = (lat, lon) => { const m = merc(lat, lon + 360 * Math.round((f.lon - lon) / 360), z); return [m.x - x0, m.y - y0]; };
    const nT = 2 ** z;
    let pending = 0;
    for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + H) / 256); ty++) {
      if (ty < 0 || ty >= nT) continue;
      for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + W) / 256); tx++) {
        const img = getTile(z, ((tx % nT) + nT) % nT, ty);
        if (img.complete && img.naturalWidth) g.drawImage(img, tx * 256 - x0, ty * 256 - y0);
        else { pending++; img.addEventListener('load', () => { if (drawRoutePreview.last === R) drawRoutePreview(R); }, { once: true }); }
      }
    }
    drawRoutePreview.last = R;
    drawRouteOn(g, R, px, -1);
    g.font = '10px sans-serif'; g.fillStyle = 'rgba(0,0,0,.7)'; g.fillText('© Esri · 공항 데이터 OurAirports', 4, H - 6);
  }

  window.__flightSim = S; window.__flightSnd = SND; // 디버깅용
  window.__flightDbg = { W, step(n, dt = 1 / 30) { for (let i = 0; i < n; i++) { S.frame++; if (i % 3 === 0) S.groundDue = true; if (!S.paused && !S.crashed) physics(dt); updateWeapons(dt, performance.now()); } }, setAircraft, fireMissile, AP, apSet, planRoute, setTimeScale };
  applyAircraft(AC);
  fillLocationSelects();
  setupRouteUI();
  resize();
  addEventListener('resize', resize);
  setupInput();
  $('apiKey').value = localStorage.getItem('flightsim.gmapsKey') || '';
  $('goGoogle').onclick = () => start(true);
  $('goFlat').onclick = () => start(false);
  $('btnPick').onclick = openPicker;
  updateSoundButton();
})();
