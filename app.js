/* 지금도로 app.js
 * 구조: [설정] → [저장] → [데이터 가져오기·표준화] → [필터] → [화면 그리기] → [기능들]
 * 화면은 "표준 모양" 데이터만 읽어요. API가 바뀌면 worker.js(변환)만 고치면 돼요.
 *
 * 표준 모양: { id, type, severity, road, direction, location, lat, lng, desc, time, isHighway }
 *   type: accident(사고) | control(통제) | work(공사) | weather(날씨) | event(행사)
 *   severity: 1~3 (3이 가장 급함)
 */

/* ============ 1. 설정 (여기만 바꾸면 돼요) ============ */
const CONFIG = {
  USE_DUMMY: false,         // true 면 테스트용 가짜 데이터, false 면 실제 데이터
  API_URL: '/api/traffic',  // Vercel 프록시 (앱과 같은 사이트라서 이 주소 그대로 쓰면 돼요)
  REFRESH_MS: 2 * 60 * 1000, // 2분마다 자동 갱신
  SOURCE_LABEL: '국토교통부 ITS 국가교통정보센터',
  // ※ 나중에 "경로 위 사고" 기능을 붙일 자리: ROUTE_API_URL 을 여기에 추가하고
  //   아래 getRouteIncidents() 를 채우면 돼요.
};

/* 놀러 갈 곳 목록: 한 줄 추가하면 지역이 늘어요 (이름, 중심 위도·경도, 반경 km) */
const REGIONS = [
  { name: '서울',     lat: 37.5665, lng: 126.9780, r: 25 },
  { name: '경기 북부', lat: 37.8500, lng: 127.1000, r: 35 },
  { name: '강릉',     lat: 37.7519, lng: 128.8761, r: 35 },
  { name: '속초·양양', lat: 38.1900, lng: 128.5900, r: 35 },
  { name: '부산',     lat: 35.1796, lng: 129.0756, r: 30 },
  { name: '대구',     lat: 35.8714, lng: 128.6014, r: 30 },
  { name: '대전',     lat: 36.3504, lng: 127.3845, r: 30 },
  { name: '광주',     lat: 35.1595, lng: 126.8526, r: 30 },
  { name: '전주',     lat: 35.8242, lng: 127.1480, r: 25 },
  { name: '제주',     lat: 33.4996, lng: 126.5312, r: 45 },
];

/* 도로 이름 별칭: 공공데이터 표기가 달라도 같은 길로 보게 해요 */
const ROAD_ALIASES = {
  '경부고속도로': ['경부선', '경부', '1번국도고속'],
  '영동고속도로': ['영동선', '영동'],
  '서해안고속도로': ['서해안선', '서해안'],
  '중부고속도로': ['중부선', '중부'],
  '중앙고속도로': ['중앙선', '중앙'],
  '올림픽대로': ['올림픽대로'],
  '강변북로': ['강변북로'],
  '내부순환로': ['내부순환로', '내부순환'],
  '서울양양고속도로': ['서울양양', '양양선'],
  '제2경인고속도로': ['제2경인', '2경인'],
};

/* ============ 2. 저장 (폰 안에만 · 한 곳에 모아 둠) ============ */
const store = {
  get(k, d) { try { const v = localStorage.getItem('jgdr:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('jgdr:' + k, JSON.stringify(v)); } catch {} },
};

/* ============ 3. 상태 ============ */
const state = {
  items: [],
  updated: null,
  tab: 'all',
  roads: store.get('roads', []),
  region: store.get('region', REGIONS[0].name),
  pos: null,               // 내 위치 {lat,lng}
  big: store.get('big', false),
  sound: store.get('sound', false),
  failed: false,
};

/* ============ 4. 도구 함수 ============ */
const $ = (id) => document.getElementById(id);
const TYPE_LABEL = { accident: '🚨 사고', control: '⛔ 통제', work: '🚧 공사', weather: '❄️ 날씨', event: '📣 행사' };

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return '방금';
  if (m < 60) return m + '분 전';
  const h = Math.floor(m / 60);
  return h < 24 ? h + '시간 전' : Math.floor(h / 24) + '일 전';
}
function hhmm(d) { return new Date(d).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }); }

function km(a, b) { // 두 좌표 사이 거리(km)
  const R = 6371, rad = (x) => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function canon(name) { // 별칭을 대표 이름으로 맞춰요
  const n = String(name || '').replace(/\s+/g, '');
  for (const [main, list] of Object.entries(ROAD_ALIASES)) {
    if (n.includes(main) || list.some((a) => n.includes(a))) return main;
  }
  return n;
}
function matchRoad(it, saved) {
  const c = canon(saved);
  if (!c) return false;
  return canon(it.road).includes(c) || canon(it.location).includes(c) || c.includes(canon(it.road)) && canon(it.road).length > 1;
}
function inRegion(it, rg) { return it.lat != null && km({ lat: it.lat, lng: it.lng }, rg) <= rg.r; }

/* ============ 5. 데이터 가져오기 ============ */
function dummyData() {
  const now = Date.now(), min = (m) => new Date(now - m * 60000).toISOString();
  return {
    updated: new Date().toISOString(),
    source: '테스트용 더미 데이터',
    items: [
      { id: 'd1', type: 'accident', severity: 3, road: '경부고속도로', direction: '서울방향', location: '오산IC 부근 (약 372km 지점)', lat: 37.1500, lng: 127.0500, desc: '3중 추돌 · 2·3차로 통제', time: min(4), isHighway: true },
      { id: 'd2', type: 'control', severity: 2, road: '올림픽대로', direction: '하남방향', location: '반포대교 부근', lat: 37.5105, lng: 126.9965, desc: '차량 고장 · 1차로 통제', time: min(18), isHighway: false },
      { id: 'd3', type: 'weather', severity: 2, road: '영동고속도로', direction: '강릉방향', location: '강릉JC 부근', lat: 37.7500, lng: 128.8800, desc: '노면 결빙 · 서행 운전', time: min(42), isHighway: true },
      { id: 'd4', type: 'work', severity: 1, road: '강변북로', direction: '일산방향', location: '성수대교 부근', lat: 37.5330, lng: 127.0420, desc: '야간 도로 보수 작업 · 1차로', time: min(95), isHighway: false },
      { id: 'd5', type: 'control', severity: 3, road: '제주 1139번 도로', direction: '양방향', location: '1100고지 구간', lat: 33.3600, lng: 126.4600, desc: '눈으로 대형차 통제', time: min(130), isHighway: false },
    ],
  };
}

async function loadData() {
  if (CONFIG.USE_DUMMY) return dummyData();
  const res = await fetch(CONFIG.API_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json(); // worker.js 가 표준 모양으로 변환해서 줘요
}

async function refresh() {
  try {
    const data = await loadData();
    const seen = new Set(store.get('seen', []));
    const firstRun = seen.size === 0;
    const fresh = data.items.filter((i) => !seen.has(i.id));
    state.items = data.items;
    state.updated = data.updated;
    state.source = data.source || CONFIG.SOURCE_LABEL;
    state.failed = false;
    store.set('cache', { items: data.items, updated: data.updated, source: state.source });
    store.set('seen', data.items.map((i) => i.id));
    render(!firstRun && fresh.some((i) => i.severity >= 2));
    if (!firstRun && fresh.length) notifyNew(fresh.length);
  } catch (e) {
    state.failed = true;
    render(false);
  }
}

/* ============ 6. 필터 ============ */
function sortItems(list) {
  return list.slice().sort((a, b) => b.severity - a.severity || new Date(b.time) - new Date(a.time));
}
function visibleItems() {
  const all = state.items;
  let list;
  switch (state.tab) {
    case 'my': list = all.filter((it) => state.roads.some((r) => matchRoad(it, r))); break;
    case 'hw': list = all.filter((it) => it.isHighway); break;
    case 'seoul': list = all.filter((it) => inRegion(it, REGIONS[0])); break;
    case 'trip': { const rg = REGIONS.find((r) => r.name === state.region); list = rg ? all.filter((it) => inRegion(it, rg)) : []; break; }
    case 'near': {
      if (!state.pos) return [];
      const r = Number($('radius').value);
      list = all.filter((it) => it.lat != null).map((it) => ({ ...it, dist: km(state.pos, it) })).filter((it) => it.dist <= r)
        .sort((a, b) => a.dist - b.dist);
      return list;
    }
    default: list = all;
  }
  return sortItems(list);
}

/* ============ 7. 화면 그리기 ============ */
function render(blink) {
  // 상단 정보
  const meta = $('meta');
  if (state.updated) meta.textContent = `${state.source || CONFIG.SOURCE_LABEL} 기준 ${hhmm(state.updated)} · 2분마다 자동 갱신`;
  else meta.textContent = '불러오는 중…';
  $('source').textContent = '출처: ' + (state.source || CONFIG.SOURCE_LABEL);

  // 끊김 안내
  const st = $('status');
  if (state.failed) {
    st.hidden = false;
    st.textContent = state.updated
      ? `잠시 정보를 못 가져왔어요. 마지막 정보는 ${hhmm(state.updated)}이에요.`
      : '잠시 정보를 못 가져왔어요. 잠시 뒤 다시 시도할게요.';
  } else st.hidden = true;

  // 🚨 긴급 배너 (전체 중 가장 급하고 최근 것)
  const top = sortItems(state.items).find((i) => i.severity >= 3);
  const ban = $('alertBanner');
  if (top) {
    const fresh = Date.now() - new Date(top.time).getTime() < 10 * 60000;
    ban.hidden = false;
    ban.className = 'alert' + (top.type === 'accident' ? '' : ' orange') + (blink ? ' blink' : '');
    ban.innerHTML = `${fresh ? '[방금 발생] ' : '[속보] '}${esc(top.road)} ${esc(top.direction)} · ${esc(top.location)}<small>${esc(top.desc)}</small>`;
  } else ban.hidden = true;

  // 목록
  const list = visibleItems();
  const box = $('list');
  if (!list.length) {
    box.innerHTML = `<p class="empty">${emptyText()}</p>`;
  } else {
    box.innerHTML = list.map(cardHTML).join('');
  }
}

function emptyText() {
  if (state.tab === 'my') return state.roads.length ? '내 길에는 지금 사고가 없어요. 👍' : '위에서 자주 가는 길을 추가해 보세요.';
  if (state.tab === 'near') return state.pos ? '이 반경 안에는 지금 사고가 없어요. 👍' : '“📍 내 위치 찾기”를 눌러 주세요.';
  if (state.tab === 'trip') return `${esc(state.region)} 근처에는 지금 사고가 없어요. 👍`;
  return '지금 들어온 돌발 상황이 없어요. 👍';
}

function cardHTML(it) {
  const mapLink = it.lat != null ? kakaoMap(it) : '';
  const naviLink = it.lat != null ? kakaoNavi(it) : '';
  return `<article class="card t-${esc(it.type)}">
    <div class="head"><span class="badge">${TYPE_LABEL[it.type] || '정보'}</span><span class="time">${ago(it.time)}</span></div>
    <p class="road">${esc(it.road)} <span class="dir">${esc(it.direction)}</span></p>
    <p class="loc">${esc(it.location)}${it.dist != null ? ` · <span class="dist">내 위치에서 ${it.dist.toFixed(1)}km</span>` : ''}</p>
    <p class="desc">${esc(it.desc)}</p>
    <div class="actions">
      ${mapLink ? `<a class="btn ghost small" href="${mapLink}" target="_blank" rel="noopener">🗺 지도로 보기</a>` : ''}
      ${naviLink ? `<a class="btn ghost small" href="${naviLink}" target="_blank" rel="noopener">🧭 내비로 가기</a>` : ''}
      <button class="btn ghost small" data-share="${esc(it.id)}">📤 공유</button>
    </div>
  </article>`;
}

/* ============ 8. 지도·내비·공유 ============ */
function kakaoMap(it) { return `https://map.kakao.com/link/map/${encodeURIComponent(it.road + ' ' + it.location)},${it.lat},${it.lng}`; }
function kakaoNavi(it) { return `https://map.kakao.com/link/to/${encodeURIComponent(it.location)},${it.lat},${it.lng}`; }

async function share(id) {
  const it = state.items.find((i) => i.id === id);
  if (!it) return;
  const text = `[${(TYPE_LABEL[it.type] || '').replace(/^\S+\s/, '')}] ${it.road} ${it.direction} ${it.location} - ${it.desc} (${ago(it.time)})` + (it.lat != null ? `\n${kakaoMap(it)}` : '');
  try {
    if (navigator.share) await navigator.share({ title: '지금도로', text });
    else { await navigator.clipboard.writeText(text); toast('내용을 복사했어요. 붙여넣어 보내세요.'); }
  } catch {}
}
function toast(msg) {
  const st = $('status'); st.hidden = false; st.textContent = msg;
  setTimeout(() => render(false), 2500);
}

/* ============ 9. 알림 (기본 꺼짐) ============ */
function notifyNew() {
  if (!state.sound) return;
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch {}
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.value = 880; g.gain.value = 0.15;
    o.start(); o.stop(ctx.currentTime + 0.4);
  } catch {}
}

/* ============ 10. 내 길 · 놀러 갈 곳 · 근처 ============ */
function drawRoadChips() {
  $('roadChips').innerHTML = state.roads.map((r, i) =>
    `<span class="chip">${esc(r)}<button class="x" data-del="${i}" aria-label="${esc(r)} 삭제" style="background:none;border:0;color:inherit;cursor:pointer">✕</button></span>`).join('');
}
function drawRegionChips() {
  $('regionChips').innerHTML = REGIONS.map((r) =>
    `<button class="chip${r.name === state.region ? ' on' : ''}" data-region="${esc(r.name)}">${esc(r.name)}</button>`).join('');
}
function locate() {
  const st = $('status');
  if (!navigator.geolocation) { st.hidden = false; st.textContent = '이 폰에서는 위치 찾기를 쓸 수 없어요.'; return; }
  st.hidden = false; st.textContent = '위치를 찾는 중이에요…';
  navigator.geolocation.getCurrentPosition(
    (p) => { state.pos = { lat: p.coords.latitude, lng: p.coords.longitude }; render(false); },
    () => { st.hidden = false; st.textContent = '위치를 못 찾았어요. 위치 허용을 확인해 주세요.'; },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
  );
}

/* (나중에) 경로 위 사고 — 출발지·도착지 경로를 길찾기 API로 받아 좌표들을 만든 뒤,
 * 각 사고와의 거리가 가까운 것만 걸러내는 자리예요. 지금은 비워 둬요. */
function getRouteIncidents(/* routePoints */) { return []; }

/* ============ 11. 탭 · 이벤트 연결 ============ */
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => { const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  $('ctrlMy').hidden = tab !== 'my';
  $('ctrlTrip').hidden = tab !== 'trip';
  $('ctrlNear').hidden = tab !== 'near';
  render(false);
}

function init() {
  document.body.classList.toggle('big', state.big);
  $('btnFont').textContent = state.big ? '가' : '가+';
  $('btnSound').textContent = state.sound ? '🔔' : '🔕';
  $('btnSound').setAttribute('aria-pressed', state.sound);

  // 마지막 정보가 있으면 먼저 바로 보여 줘요 (빠르게 열림)
  const c = store.get('cache', null);
  if (c && !CONFIG.USE_DUMMY) { state.items = c.items; state.updated = c.updated; state.source = c.source; }
  drawRoadChips(); drawRegionChips(); render(false);

  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('.tab'); if (b) setTab(b.dataset.tab); });
  $('btnFont').addEventListener('click', () => { state.big = !state.big; store.set('big', state.big); document.body.classList.toggle('big', state.big); $('btnFont').textContent = state.big ? '가' : '가+'; });
  $('btnSound').addEventListener('click', () => { state.sound = !state.sound; store.set('sound', state.sound); $('btnSound').textContent = state.sound ? '🔔' : '🔕'; $('btnSound').setAttribute('aria-pressed', state.sound); if (state.sound) notifyNew(); });

  $('roadForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('roadInput').value.trim();
    if (v && !state.roads.includes(v)) { state.roads.push(v); store.set('roads', state.roads); drawRoadChips(); render(false); }
    $('roadInput').value = '';
  });
  $('roadChips').addEventListener('click', (e) => { const b = e.target.closest('[data-del]'); if (!b) return; state.roads.splice(Number(b.dataset.del), 1); store.set('roads', state.roads); drawRoadChips(); render(false); });
  $('regionChips').addEventListener('click', (e) => { const b = e.target.closest('[data-region]'); if (!b) return; state.region = b.dataset.region; store.set('region', state.region); drawRegionChips(); render(false); });
  $('btnLocate').addEventListener('click', locate);
  $('radius').addEventListener('change', () => render(false));
  $('list').addEventListener('click', (e) => { const b = e.target.closest('[data-share]'); if (b) share(b.dataset.share); });

  refresh();
  setInterval(refresh, CONFIG.REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); }); // 다시 열면 바로 갱신
  setInterval(() => render(false), 60 * 1000); // "몇 분 전" 표시 갱신
}
init();
