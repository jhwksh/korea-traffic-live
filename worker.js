/**
 * 지금도로 — Cloudflare Workers 프록시 (worker.js)
 *
 * ⚠ 보관용이에요. openapi.its.go.kr:9443 호출에서 HTTP 525 에러가 나서
 *   지금은 Vercel 프록시(api/traffic.js)를 써요. 쓰지 않아도 돼요.
 *
 * 하는 일
 *  1) its.go.kr 돌발상황 API 를 대신 불러와요 (API 키는 여기 서버 안에만 있어요)
 *  2) 응답을 앱이 읽는 "표준 모양"으로 바꿔요  ← 항목 이름이 달라지면 normalize() 만 고치면 돼요
 *  3) 60초 동안 결과를 캐시해서 호출 횟수를 아껴요
 *
 * 설정 (Cloudflare 대시보드 → Workers → Settings → Variables and Secrets)
 *  - ITS_API_KEY   (Secret)  : its.go.kr 에서 발급받은 키       ← 코드에 직접 쓰지 마세요!
 *  - ALLOW_ORIGIN  (Text)    : 앱 주소 (예: https://road.jhw.kr). 비우면 모두 허용(테스트용)
 *
 * ⚠ 아래 ITS 주소·응답 항목 이름은 일반적인 형태로 적어 둔 거예요.
 *   키를 받은 뒤 its.go.kr 의 "돌발상황정보" 안내서와 한 번 맞춰 보세요. (API키_연결방법.md 참고)
 */

const ITS_URL = 'https://openapi.its.go.kr:9443/eventInfo';
const SOURCE = '국토교통부 ITS 국가교통정보센터';

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers: cors });

    // 60초 캐시
    const cache = caches.default;
    const cacheKey = new Request(new URL(request.url).origin + '/incidents', { method: 'GET' });
    const hit = await cache.match(cacheKey);
    if (hit) return withCors(hit, cors);

    if (!env.ITS_API_KEY) return json({ error: 'ITS_API_KEY 가 설정되지 않았어요' }, 500, cors);

    try {
      const url = `${ITS_URL}?apiKey=${encodeURIComponent(env.ITS_API_KEY)}`
        + '&type=all&eventType=all&minX=124&maxX=132&minY=33&maxY=39&getType=json';
      const res = await fetch(url, { cf: { cacheTtl: 30 } });
      if (!res.ok) throw new Error('ITS HTTP ' + res.status);
      const raw = await res.json();

      const rows = raw?.body?.items ?? raw?.items ?? [];
      const items = (Array.isArray(rows) ? rows : [rows]).map(normalize).filter(Boolean);

      const body = JSON.stringify({ updated: new Date().toISOString(), source: SOURCE, items });
      const out = new Response(body, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
      });
      ctx.waitUntil(cache.put(cacheKey, out.clone()));
      return withCors(out, cors);
    } catch (e) {
      return json({ error: String(e.message || e) }, 502, cors);
    }
  },
};

/* ===== 변환 함수: ITS 한 건 → 앱 표준 모양 (API가 바뀌면 여기만 고치세요) ===== */
function normalize(r) {
  if (!r) return null;
  const text = `${r.eventType ?? ''} ${r.eventDetailType ?? ''} ${r.message ?? ''}`;
  const type = /사고/.test(text) ? 'accident'
    : /통제|차단/.test(text) ? 'control'
    : /공사|작업/.test(text) ? 'work'
    : /기상|눈|비|안개|결빙|우천|폭설/.test(text) ? 'weather'
    : /행사|집회/.test(text) ? 'event' : 'control';

  const lanes = String(r.lanesBlockType ?? '');
  const severity = type === 'accident' ? 3
    : (type === 'control' || /전면|전체/.test(lanes)) ? (/전면|전체/.test(lanes) ? 3 : 2)
    : type === 'weather' ? 2 : 1;

  const road = r.roadName || r.roadNo || '도로 정보 없음';
  return {
    id: String(r.id ?? `${road}-${r.startDate}-${r.coordX}-${r.coordY}`),
    type,
    severity,
    road,
    direction: r.roadDrcType || r.roadDrcTypeName || '',
    location: r.message ? String(r.message).slice(0, 60) : (r.eventDetailType || r.eventType || ''),
    lat: toNum(r.coordY),
    lng: toNum(r.coordX),
    desc: [r.eventDetailType, lanes && `차로 ${lanes}`].filter(Boolean).join(' · ') || String(r.message ?? ''),
    time: parseTime(r.startDate),
    isHighway: /고속|고속도로/.test(`${road} ${r.type ?? ''}`) || String(r.type ?? '') === 'ex',
  };
}

function toNum(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function parseTime(s) { // 예: 20261221143200 → ISO (한국 시간)
  const m = String(s ?? '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?/);
  return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}+09:00`).toISOString() : new Date().toISOString();
}

/* ===== 공통 ===== */
function corsHeaders(request, env) {
  const allow = env.ALLOW_ORIGIN || '*';
  return { 'Access-Control-Allow-Origin': allow, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Vary': 'Origin' };
}
function withCors(res, cors) { const r = new Response(res.body, res); Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v)); return r; }
function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors } });
}
