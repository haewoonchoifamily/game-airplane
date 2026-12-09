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
      gearHeight: ac.kind === 'light' ? 1.6 : ac.D * (ac.hz || 1) / 2 + ac.D * 0.45,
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
    stall: false, loc: LOCATIONS[0], frame: 0,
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
    if (viewer) { buildPlane(); resetFlight(); updateStatus(); }
  }
  let bgMode = '';
  function updateStatus() { statusEl.textContent = AC.name + ' · 배경: ' + bgMode; }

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
  function buildPlane() {
    if (planePrim) viewer.scene.primitives.remove(planePrim);
    const VF = C.PerInstanceColorAppearance.VERTEX_FORMAT;
    const qAxis = (axis, deg) => C.Quaternion.fromAxisAngle(axis, deg * DEG);
    const parts = AC.kind === 'light' ? partsLight(AC) : partsJet(AC);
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
    planePrim = viewer.scene.primitives.add(new C.Primitive({
      geometryInstances: instances,
      appearance: new C.PerInstanceColorAppearance({ translucent: false }),
      asynchronous: false,
    }));
  }
  function updatePlaneMatrix() {
    const { f, r, u, pos: p } = S, l = mul(r, -1);
    planePrim.modelMatrix = new C.Matrix4(
      f.x, l.x, u.x, p.x,
      f.y, l.y, u.y, p.y,
      f.z, l.z, u.z, p.z,
      0, 0, 0, 1);
    planePrim.show = S.view === 'external';
  }

  // ---------- 초기화 / 재시작 ----------
  function resetFlight(loc = S.loc) {
    S.loc = loc;
    S.pos = V3.fromDegrees(loc.lon, loc.lat, loc.alt);
    const { e, n, up } = enu(S.pos), h = loc.hdg * DEG;
    S.f = add(mul(n, Math.cos(h)), mul(e, Math.sin(h)));
    S.r = sub(mul(e, Math.cos(h)), mul(n, Math.sin(h)));
    S.u = up;
    S.speed = AC.v0; S.sink = 0; S.throttle = AC.kind === 'light' ? 0.75 : 0.6;
    S.camDist = AC.kind === 'light' ? 22 : AC.span * 1.3 + 15;
    S.crashed = false; S.onGround = false; S.groundH = undefined; S.camPos = undefined;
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
  // 왼쪽 스틱 = 롤/피치, 오른쪽 스틱 X = 요, 오른쪽 스틱 Y = 스로틀(위로 = 증가)
  // Start = 일시정지, Y = 시점 전환
  const PAD_DZ = 0.12;
  const padShape = (v) => {
    if (Math.abs(v) < PAD_DZ) return 0;
    const a = (Math.abs(v) - PAD_DZ) / (1 - PAD_DZ), s = Math.sign(v);
    return s * (0.45 * a + 0.55 * a * a);
  };
  const pad = { x: 0, y: 0, yaw: 0, thr: 0, on: false, prev: [] };
  function readPad() {
    const list = navigator.getGamepads ? navigator.getGamepads() : [];
    let gp = null;
    for (const g of list) if (g && g.connected) { gp = g; break; }
    pad.on = !!gp;
    if (!gp) { pad.x = pad.y = pad.yaw = pad.thr = 0; return; }
    const a = gp.axes;
    pad.x = padShape(a[0] || 0);
    pad.y = padShape(a[1] || 0);
    pad.yaw = padShape(a[2] || 0);
    pad.thr = -padShape(a[3] || 0);
    const edge = (i) => {
      const p = !!(gp.buttons[i] && gp.buttons[i].pressed), was = pad.prev[i];
      pad.prev[i] = p;
      return p && !was;
    };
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
      if (e.button === 0) S.stickActive = !S.stickActive;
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
        case 'KeyP': case 'Space': togglePause(); e.preventDefault(); break;
        case 'KeyR': resetFlight(); break;
        case 'KeyI': toggleInvert(); break;
        case 'KeyT': toggleTerrain(); break;
        case 'KeyH': $('help').classList.toggle('hidden'); break;
        case 'KeyF': document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); break;
        case 'Escape': S.stickActive = false; break;
      }
    });
    addEventListener('keyup', (e) => { S.keys[e.code] = false; });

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
    $('selLoc').onchange = (e) => { resetFlight(LOCATIONS[+e.target.value]); e.target.blur(); };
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
        const h = viewer.scene.sampleHeight(carto, [planePrim]);
        if (h !== undefined) S.groundH = h;
      }
    } else {
      S.groundH = viewer.scene.globe.getHeight(carto) ?? 0;
    }
  }

  // ---------- 물리 ----------
  function physics(dt) {
    const k = S.keys;
    if (k.KeyW || k.ShiftLeft) S.throttle = clamp(S.throttle + 0.4 * dt, 0, 1);
    if (k.KeyS || k.ControlLeft) S.throttle = clamp(S.throttle - 0.4 * dt, 0, 1);
    S.throttle = clamp(S.throttle + pad.thr * 0.6 * dt, 0, 1);

    const stick = stickInput();
    const pitchIn = (S.invert ? 1 : -1) * clamp(stick.y + pad.y, -1, 1); // 기본: 위 = 기수 상승
    const rollIn = clamp((S.rudderHeld ? 0 : stick.x) + pad.x, -1, 1);
    let yawIn = (S.rudderHeld ? stick.x : 0) + pad.yaw;
    if (k.KeyQ || k.KeyA) yawIn -= 1;
    if (k.KeyE || k.KeyD) yawIn += 1;
    yawIn = clamp(yawIn, -1, 1);

    const up = norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    const eff = clamp(S.speed / (P.vStall * 1.4), 0.15, 1);              // 저속에서는 조종면 효율 저하

    // 1) 조종 입력 → 기체 축 회전
    rotateBody(S.r, pitchIn * P.maxPitch * eff * dt);
    rotateBody(S.f, rollIn * P.maxRoll * eff * dt);
    rotateBody(S.u, -yawIn * P.maxYaw * eff * dt);

    // 2) 경사 선회: 뱅크각에 따라 지면 기준 방위 회전
    const bank = Math.atan2(-dot(S.r, up), dot(S.u, up));
    const lift = clamp((S.speed / P.vStall) ** 2, 0, 1);
    const turn = clamp(G * Math.sin(bank) / Math.max(S.speed, 30), -0.6, 0.6) * lift;
    if (!S.onGround) rotateBody(up, -turn * dt);

    // 3) 실속 시 기수가 중력 방향으로 떨어짐
    S.stall = !S.onGround && S.speed < P.vStall;
    if (S.stall) {
      const axis = cross(S.f, mul(up, -1));
      const m = V3.magnitude(axis);
      if (m > 1e-3) rotateBody(mul(axis, 1 / m), (1 - lift) * 0.9 * dt);
    }
    orthonormalize();

    // 4) 속도: 추력 - 항력 - 경로상 중력 성분
    const rho = Math.exp(-Math.max(0, C.Cartographic.fromCartesian(S.pos).height) / 8500);
    let acc = S.throttle * P.thrustAcc - P.dragK * rho * S.speed * S.speed - G * dot(S.f, up);
    if (S.onGround) acc -= (S.throttle < 0.05 ? 3 : 0.3);  // 바퀴 마찰/브레이크
    S.speed = Math.max(0, S.speed + acc * dt);

    // 5) 양력 부족분만큼 침하
    S.sink += (G * (1 - lift) - S.sink * 0.8) * dt;
    if (S.onGround) S.sink = 0;
    const vel = sub(mul(S.f, S.speed), mul(up, S.sink));
    S.pos = add(S.pos, mul(vel, dt));
    S.vs = dot(vel, up);

    // 6) 지면 충돌 / 착륙
    if (S.frame % 3 === 0) sampleGround();
    if (S.groundH !== undefined) {
      const carto = C.Cartographic.fromCartesian(S.pos);
      const agl = carto.height - S.groundH;
      S.agl = agl;
      if (agl < P.gearHeight) {
        const pitch = Math.asin(clamp(dot(S.f, up), -1, 1));
        const gentle = S.vs > -7 && Math.abs(bank) < 20 * DEG && pitch > -10 * DEG && pitch < 25 * DEG;
        if (gentle || S.onGround) {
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
  function crash() {
    S.crashed = true;
    msg.innerHTML = '💥 추락했습니다<br><span style="font-size:16px">R 키 또는 [재시작]으로 다시 출발</span>';
    msg.style.display = 'block';
  }

  // ---------- 카메라 ----------
  function updateCamera(dt) {
    const cam = viewer.camera;
    const up = norm(V3.clone(C.Ellipsoid.WGS84.geodeticSurfaceNormal(S.pos)));
    if (S.view === 'cockpit') {
      const eye = AC.kind === 'light' ? [1.4, 0.75] : [AC.L * 0.38, AC.D * 0.3 * (AC.hz || 1)];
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

    // 경고
    ctx.font = '700 20px "Malgun Gothic", sans-serif';
    if (S.stall && !S.crashed && (Date.now() / 300 | 0) % 2) { ctx.fillStyle = '#ff4d4d'; ctx.fillText('STALL 실속', cx, cy - H * 0.22); }
    if (S.agl !== undefined && S.agl < 150 && S.vs < -15 && !S.crashed) { ctx.fillStyle = '#ffb02e'; ctx.fillText('PULL UP', cx, cy + H * 0.2); }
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

    // 마우스 조준점
    if (S.stickActive) {
      ctx.strokeStyle = 'rgba(255,255,255,.7)';
      ctx.beginPath(); ctx.arc(S.mouseX, S.mouseY, 9, 0, 7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(S.mouseX, S.mouseY); ctx.setLineDash([3, 5]); ctx.stroke(); ctx.setLineDash([]);
    }
    $('throttle').querySelector('.fill').style.height = `calc(${S.throttle * 100}% - 6px)`;
  }

  // ---------- 메인 루프 ----------
  let last = performance.now();
  function tick() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    S.frame++;
    readPad();
    if (!S.paused && !S.crashed) physics(dt);
    updatePlaneMatrix();
    updateCamera(dt);
    drawHUD();
  }

  // ---------- 시작 ----------
  async function start(useGoogle) {
    const key = $('apiKey').value.trim();
    if ($('remember').checked && key) localStorage.setItem('flightsim.gmapsKey', key);
    if (!$('remember').checked) localStorage.removeItem('flightsim.gmapsKey');
    const loc = LOCATIONS[+$('startLoc').value];
    $('selLoc').value = $('startLoc').value;
    $('start').style.display = 'none';

    viewer = new C.Viewer('cesium', {
      baseLayer: false, animation: false, timeline: false, geocoder: false, homeButton: false,
      sceneModePicker: false, baseLayerPicker: false, navigationHelpButton: false, fullscreenButton: false,
      infoBox: false, selectionIndicator: false, requestRenderMode: false,
    });
    const scene = viewer.scene;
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
          { showCreditsOnScreen: true, maximumScreenSpaceError: 12 });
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
    buildPlane();
    resetFlight(loc);
    updateStatus();
    scene.preUpdate.addEventListener(tick);
  }

  window.__flightSim = S; // 디버깅용
  applyAircraft(AC);
  fillLocationSelects();
  resize();
  addEventListener('resize', resize);
  setupInput();
  $('apiKey').value = localStorage.getItem('flightsim.gmapsKey') || '';
  $('goGoogle').onclick = () => start(true);
  $('goFlat').onclick = () => start(false);
  $('btnPick').onclick = openPicker;
})();
