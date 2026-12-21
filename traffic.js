/**
 * 지금도로 — Vercel 프록시 (api/traffic.js)
 * 주소: https://(내 사이트)/api/traffic
 *
 * 왜 Vercel?  Cloudflare Workers 는 openapi.its.go.kr:9443 호출 때 525 에러가 났어요.
 *             Vercel 서버는 포트 제한이 없어서 그대로 불러올 수 있어요.
 *
 * 하는 일: ① ITS 돌발상황 API 를 대신 불러요(키는 서버 안에만)  ② 앱이 읽는 표준 모양으로 바꿔요
 *          ③ 60초 캐시(s-maxage)
 *
 * 설정: Vercel → Project → Settings → Environment Variables
 *   ITS_API_KEY  (Sensitive 로 체크)  ← 코드에 직접 쓰지 마세요!
 *
 * ⚠ ITS 주소·응답 항목 이름은 일반적인 형태로 적어 둔 거예요. 키를 받은 뒤 안내서와 맞춰 보세요.
 *   달라지면 아래 normalize() 한 곳만 고치면 돼요.
 */

const ITS_URL = 'https://openapi.its.go.kr:9443/eventInfo';
const SOURCE = '국토교통부 ITS 국가교통정보센터';

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOW_ORIGIN || '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });

  const key = process.env.ITS_API_KEY;
  if (!key) return res.status(500).json({ error: 'ITS_API_KEY 가 설정되지 않았어요' });

  try {
    const url = `${ITS_URL}?apiKey=${encodeURIComponent(key)}`
      + '&type=all&eventType=all&minX=124&maxX=132&minY=33&maxY=39&getType=json';
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('ITS HTTP ' + r.status);
    const raw = await r.json();

    const rows = raw?.body?.items ?? raw?.items ?? [];
    const items = (Array.isArray(rows) ? rows : [rows]).map(normalize).filter(Boolean);

    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({ updated: new Date().toISOString(), source: SOURCE, items });
  } catch (e) {
    // "fetch failed" 만으로는 이유를 몰라서, 진짜 이유(cause)와 서버 지역을 같이 알려 줘요 (키는 절대 안 담아요)
    const c = e && e.cause;
    return res.status(502).json({
      error: String((e && e.message) || e),
      cause: c ? String(c.code || c.message || c) : null,
      region: process.env.VERCEL_REGION || null,
    });
  }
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
