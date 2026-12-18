/* 즐부 허브 — 담당 대출상담사 1명 응답 API
 *
 *   GET /api/loan-agent?region=서울/수도권&index=3
 *   GET /api/loan-agent?address=서울 송파구 석촌동 12-3&index=0
 *   GET /api/loan-agent                     → 준비 상태 점검 (연락처는 내보내지 않는다)
 *
 *   응답: { ok:true, region, total, index, next, agent:{ name, phone, display, note } }
 *         { ok:false, code, message }
 *
 * 명단(196명)은 Vercel 환경변수 LOAN_AGENTS_B64 에만 있고 저장소에는 두지 않는다.
 * 이 엔드포인트는 한 번에 한 명만 돌려준다 — 전체 명단을 내려 주지 않는다.
 */

import { gunzipSync } from "node:zlib";
import { handlePreflight, sendJson } from "./_lib/http.js";

const FALLBACK_REGION = "서울/수도권";

/* 지역 판독 — 좁은 지역(시·군)을 먼저 보고, 마지막에 광역(서울·경기)을 본다.
   repo-zlbu/loan.js 의 REGION_RULES 와 같은 순서를 유지한다. */
const REGION_RULES = [
  { r: "부천/인천", re: /(인천|부천)/ },
  { r: "성남", re: /성남/ },
  { r: "의정부", re: /의정부/ },
  { r: "여주/이천/광주", re: /(여주|이천|경기[^\n]{0,14}광주)/ },
  { r: "대전", re: /대전/ },
  { r: "충청도", re: /(세종(?:특별자치시|시)|충청|충북|충남|청주|천안|아산|공주시|논산|보령|서산|당진|제천|충주|음성|진천|옥천|영동|괴산|단양|증평|홍성|예산|태안|금산|부여|서천|청양)/ },
  { r: "강원도(춘천)", re: /(강원|춘천|원주|강릉|속초|동해|태백|삼척|홍천|횡성|영월|평창|정선|철원|화천|양구|인제|양양)/ },
  { r: "경북", re: /((?:^|[\s(])대구(?:광역시)?|경북|포항|구미|안동|경주|김천|영주|영천|상주|문경|칠곡|성주|고령|군위|의성|청송|영양|영덕|봉화|울진|울릉|예천)/ },
  { r: "부산/경남", re: /(부산|울산|경남|창원|진주|통영|사천|김해|밀양|거제|양산|의령|함안|창녕|남해|하동|산청|함양|거창|합천)/ },
  { r: "전라도", re: /(광주|전라|전북|전남|전주|군산|익산|정읍|남원|김제|완주|진안|무주|장수|임실|순창|고창|부안|목포|여수|순천|나주|광양|담양|곡성|구례|고흥|보성|화순|장흥|강진|해남|영암|무안|함평|영광|장성|완도|진도|신안)/ },
  { r: "서울/수도권", re: /(서울|경기|수원|용인|고양|화성|평택|안산|안양|김포|광명|군포|오산|시흥|하남|파주|구리|남양주|양주|동두천|과천|포천|연천|가평|양평)/ }
];

/* 환경변수(LOAN_AGENTS_B64) → { v, pools } 한 번만 풀어 두고 재사용한다. */
let cache = null;

function loadPools() {
  if (cache) return cache;
  const b64 = String(process.env.LOAN_AGENTS_B64 || "").trim();
  if (!b64) {
    return null;
  }
  try {
    const buf = Buffer.from(b64, "base64");
    let raw = buf.toString("utf-8");
    let parsed = null;
    try {
      parsed = JSON.parse(raw);            // 평문 JSON 을 base64 로 넣은 경우
    } catch (e) {
      raw = gunzipSync(buf).toString("utf-8"); // gzip 압축본을 base64 로 넣은 경우(기본)
      parsed = JSON.parse(raw);
    }
    const pools = parsed && parsed.pools;
    if (!pools || typeof pools !== "object") throw new Error("pools 없음");
    cache = { v: String(parsed.v || ""), pools };
    return cache;
  } catch (e) {
    return null;
  }
}

function loadError() {
  const b64 = String(process.env.LOAN_AGENTS_B64 || "").trim();
  return b64 ? "명단 데이터를 읽지 못했습니다. LOAN_AGENTS_B64 값을 확인해 주세요." : "LOAN_AGENTS_B64 환경변수가 설정되지 않았습니다.";
}

function findRegion(text) {
  const s = String(text || "").replace(/[\s,·ㆍ]+/g, " ").trim();
  if (!s) return "";
  for (const rule of REGION_RULES) {
    const m = s.match(rule.re);
    if (m) return rule.r;
  }
  return "";
}

function displayPhone(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length === 11) return d.slice(0, 3) + "-" + d.slice(3, 7) + "-" + d.slice(7);
  if (d.length === 10) return d.slice(0, 3) + "-" + d.slice(3, 6) + "-" + d.slice(6);
  return String(phone || "");
}

function allowedOrigin(origin) {
  return (
    !origin ||
    origin === "https://zlbu.kr" ||
    origin === "https://www.zlbu.kr" ||
    /^https:\/\/(?:www\.)?zlbu\.kr$/i.test(origin) ||
    origin === "https://zlbu.github.io" ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin)
  );
}

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  if (req.method !== "GET") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 으로 불러 주세요." });
  }

  /* 다른 사이트가 이 API로 명단을 긁어 가지 못하게 막는다(즐부 페이지·로컬만 허용). */
  const origin = String(req.headers.origin || "");
  if (!allowedOrigin(origin)) {
    return sendJson(req, res, 403, { ok: false, code: "ORIGIN_NOT_ALLOWED", message: "허용되지 않은 곳에서 온 요청입니다." });
  }

  const data = loadPools();
  if (!data) {
    return sendJson(req, res, 503, { ok: false, code: "NO_DATA", message: loadError() });
  }

  const q = req.query || {};
  const regionAsked = String(q.region || "").trim();
  const address = String(q.address || "").trim();

  /* 점검용 — 지역 이름만 알려 주고 연락처는 내보내지 않는다. */
  if (!regionAsked && !address) {
    const keys = Object.keys(data.pools);
    return sendJson(req, res, 200, {
      ok: true,
      service: "zlbu-loan-agent",
      ready: true,
      version: data.v,
      regions: keys.length,
      total: keys.reduce((n, k) => n + data.pools[k].length, 0)
    });
  }

  let region = regionAsked;
  let pool = region && Array.isArray(data.pools[region]) ? data.pools[region] : null;
  let fallback = false;

  if (!pool && address) {
    const byAddress = findRegion(address);
    if (byAddress && Array.isArray(data.pools[byAddress]) && data.pools[byAddress].length) {
      region = byAddress;
      pool = data.pools[byAddress];
    }
  }

  if (!pool) {
    region = FALLBACK_REGION;
    pool = data.pools[region] || [];
    fallback = true;
  }

  const total = pool.length;
  if (!total) {
    return sendJson(req, res, 404, { ok: false, code: "EMPTY_REGION", message: "이 지역 담당 상담사가 없습니다." });
  }

  const askedIndex = Number(String(q.index == null ? "0" : q.index).replace(/[^\d-]/g, ""));
  const index = Number.isFinite(askedIndex) ? ((Math.trunc(askedIndex) % total) + total) % total : 0;
  const row = pool[index] || [];
  const phone = String(row[1] || "");

  return sendJson(req, res, 200, {
    ok: true,
    region,
    total,
    index,
    order: index + 1,
    next: total > 1 ? (index + 1) % total : 0,
    fallback,
    agent: {
      name: String(row[0] || ""),
      phone,
      display: displayPhone(phone),
      note: String(row[2] || "")
    }
  });
}
