/* 즐부 물건분석 API — 국토교통부 아파트 매매 실거래가(공공데이터포털) 클라이언트 */

import { fetchText, mapLimit } from "./http.js";
import { parseWon } from "./format.js";

const ENDPOINTS = {
  dev: "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev",
  classic: "https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade"
};

const memo = new Map();
const MEMO_TTL_MS = 1000 * 60 * 30;

export function serviceKey() {
  return process.env.DATA_GO_KR_SERVICE_KEY || process.env.DATA_GO_KR_KEY || "";
}

/** 서비스키는 인코딩키/디코딩키 둘 다 올 수 있다. */
function keyParam(raw) {
  if (raw.includes("%")) return raw; // 이미 인코딩된 키
  return encodeURIComponent(raw);
}

function pickImmutable(name, value, out) {
  if (out[name] === undefined || out[name] === "") out[name] = value;
}

/** 응답 항목을 표준 형태로 정리한다. */
function normalizeItem(item, lawdCd, ym) {
  const price = parseWon(item.dealAmount);
  const area = Number(String(item.excluUseAr || "").replace(/[^0-9.]/g, ""));
  const year = Number(item.dealYear);
  const month = Number(item.dealMonth);
  const day = Number(item.dealDay);
  const bonbun = String(item.bonbun ?? "").replace(/^0+/, "");
  const bubun = String(item.bubun ?? "").replace(/^0+/, "");
  const jibun = bonbun
    ? `${bonbun}${bubun ? `-${bubun}` : ""}`
    : String(item.jibun || "").trim();
  return {
    lawdCd,
    ym,
    aptSeq: String(item.aptSeq || "").trim(),
    aptDong: String(item.aptDong || "").trim(),
    aptNm: String(item.aptNm || item.아파트 || "").trim(),
    umdNm: String(item.umdNm || item.법정동 || "").trim(),
    jibun,
    roadNm: String(item.roadNm || "").trim(),
    buildYear: Number(item.buildYear) || null,
    area: Number.isFinite(area) ? area : null,
    floor: Number(item.floor) || null,
    price,
    year: Number.isFinite(year) ? year : null,
    month: Number.isFinite(month) ? month : null,
    day: Number.isFinite(day) ? day : null,
    dealingGbn: String(item.dealingGbn || "").trim(),
    canceled: Boolean(String(item.cdealType || "").trim()),
    canceledDay: String(item.cdealDay || "").trim(),
    rgstDate: String(item.rgstDate || "").trim()
  };
}

/**
 * 한 달치 실거래가를 가져온다.
 * @param {string} lawdCd 5자리 시군구 코드
 * @param {string} ym YYYYMM
 */
export async function fetchMonth(lawdCd, ym, { endpoint = "dev" } = {}) {
  const key = serviceKey();
  if (!key) {
    return { ok: false, code: "NO_KEY", items: [], message: "DATA_GO_KR_SERVICE_KEY 미설정" };
  }
  const memoKey = `${endpoint}:${lawdCd}:${ym}`;
  const hit = memo.get(memoKey);
  if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit.value;

  const base = ENDPOINTS[endpoint] || ENDPOINTS.dev;
  const url = `${base}?serviceKey=${keyParam(key)}&LAWD_CD=${lawdCd}&DEAL_YMD=${ym}&numOfRows=1000&pageNo=1&_type=json`;

  let result;
  try {
    const res = await fetchText(url, { headers: { Accept: "application/json" } }, 15000);
    if (res.status === 403 || res.text.includes("SERVICE_KEY_IS_NOT_REGISTERED")) {
      result = { ok: false, code: "KEY_REJECTED", items: [], message: "서비스키가 거부되었습니다(활용신청 승인 여부 확인)" };
    } else {
      let json = null;
      try {
        json = JSON.parse(res.text);
      } catch {
        json = null;
      }
      if (!json) {
        // 키 오류 등은 XML로 떨어지는 경우가 많다.
        const msg = (res.text.match(/<returnAuthMsg>([^<]*)</) || [])[1] || res.text.slice(0, 200);
        result = { ok: false, code: "XML_RESPONSE", items: [], message: msg };
      } else {
        const code = json?.response?.header?.resultCode;
        if (code && !["00", "000", "0000"].includes(String(code))) {
          result = {
            ok: false,
            code: "API_ERROR",
            items: [],
            message: json?.response?.header?.resultMsg || `resultCode ${code}`
          };
        } else {
          const raw = json?.response?.body?.items?.item;
          const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
          result = { ok: true, code: "OK", items: list.map((it) => normalizeItem(it, lawdCd, ym)) };
        }
      }
    }
  } catch (err) {
    result = { ok: false, code: "NETWORK", items: [], message: String(err && err.message ? err.message : err) };
  }

  // 성공 응답만 캐시한다. 실패를 캐시하면 워크 인스턴스가 30분간 빈 값을 돌려준다.
  if (result.ok) memo.set(memoKey, { at: Date.now(), value: result });
  return result;
}

/**
 * 여러 달치를 동시에 가져와 한 배열로 합친다.
 * @param {string[]} lawdCds
 * @param {string[]} months
 */
export async function fetchTrades(lawdCds, months, concurrency = 4) {
  const jobs = [];
  for (const lawdCd of lawdCds) {
    for (const ym of months) jobs.push({ lawdCd, ym });
  }
  const run = async ({ lawdCd, ym }, index) => {
    if (index) await new Promise((res) => setTimeout(res, Math.min(index * 80, 1200)));
    let r = await fetchMonth(lawdCd, ym);
    // 일시 실패(네트워크·서버 응답 깨짐)는 한 번만 다시 시도한다.
    if (!r.ok && ["NETWORK", "XML_RESPONSE", "API_ERROR"].includes(r.code)) {
      await new Promise((res) => setTimeout(res, 600));
      memo.delete(`dev:${lawdCd}:${ym}`);
      r = await fetchMonth(lawdCd, ym);
    }
    return { ...r, lawdCd, ym };
  };
  const results = await mapLimit(jobs, concurrency, run);
  const items = [];
  const errors = [];
  for (const r of results) {
    if (!r) continue;
    if (r.error) {
      errors.push({ code: "JOB_ERROR", message: r.error });
      continue;
    }
    if (r.ok) items.push(...r.items);
    else if (r.code && r.code !== "NO_KEY") {
      errors.push({ code: r.code, message: r.message, lawdCd: r.lawdCd, ym: r.ym });
    }
  }
  return { items, errors, requested: jobs.length };
}
