/* 즐부 물건분석 API — 대법원 법원경매정보(courtauction.go.kr) 사건 조회 클라이언트 */

import { fetchText } from "./http.js";
import COURTS from "./courts-data.js";

const SEARCH_URL = "https://www.courtauction.go.kr/pgj/pgj15A/selectAuctnCsSrchRslt.on";
const HEADERS = {
  "Content-Type": "application/json;charset=UTF-8",
  Accept: "application/json, text/javascript, */*; q=0.01",
  "X-Requested-With": "XMLHttpRequest",
  Referer: "https://www.courtauction.go.kr/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ159M00.xml",
  Origin: "https://www.courtauction.go.kr",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8"
};

/** 법원명(줄임말 포함) → 법원 사무소 코드(B000xxx). 예: "부산지법 동부지원" → "B000412" */
export function resolveCourtCode(name) {
  const raw = String(name || "").trim();
  if (!raw) return "";
  if (/^B\d{6}$/i.test(raw)) return raw.toUpperCase();

  const norm = (s) => String(s).replace(/\s+/g, "").replace(/지법/g, "지방법원");
  const target = norm(raw);

  let hit = COURTS.find((c) => norm(c.name) === target);
  if (hit) return hit.code;

  const m = target.match(/^(.+?)지방법원(.+)$/);
  if (m) {
    const [, base, rest] = m;
    hit = COURTS.find((c) => norm(c.name) === base + rest);
    if (hit) return hit.code;
    hit = COURTS.find((c) => norm(c.name) === rest);
    if (hit) return hit.code;
  }

  hit = COURTS.find((c) => norm(c.name).endsWith(target) || target.endsWith(norm(c.name)));
  return hit ? hit.code : "";
}

export function courtNameOf(code) {
  const hit = COURTS.find((c) => c.code === String(code).toUpperCase());
  return hit ? hit.name : "";
}

export const COURT_DEEP_LINK =
  "https://www.courtauction.go.kr/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ159M00.xml";

/* 사건검색 API는 사건검색 페이지를 먼저 열었을 때 받는 세션 쿠키를 요구한다.
   (쿠키 없이 바로 POST하면 500 오류가 난다) */
let sessionCache = { cookie: "", at: 0 };
const SESSION_TTL_MS = 1000 * 60 * 10;

async function getSessionCookie() {
  if (sessionCache.cookie && Date.now() - sessionCache.at < SESSION_TTL_MS) return sessionCache.cookie;
  try {
    const res = await fetchText(
      COURT_DEEP_LINK,
      { headers: { "User-Agent": HEADERS["User-Agent"], Accept: "text/html,application/xhtml+xml" } },
      15000
    );
    const jar = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    const cookie = jar.map((c) => c.split(";")[0]).join("; ");
    if (cookie) sessionCache = { cookie, at: Date.now() };
    return cookie;
  } catch {
    return "";
  }
}

/**
 * 사건번호로 경매사건을 조회한다.
 * @param {{courtName:string, caseNo:string}} params courtName 은 법원명(예: "부산지법 동부지원")
 */
export async function searchCase({ courtName, caseNo }) {
  const courtCode = resolveCourtCode(courtName);
  const cookie = await getSessionCookie();
  const payloads = [
    JSON.stringify({ dma_srchCsDtlInf: { cortOfcCd: courtCode || courtName, csNo: caseNo } })
  ];

  const attempts = [];
  for (const body of payloads) {
    let res;
    const headers = { ...HEADERS };
    if (cookie) headers.Cookie = cookie;
    try {
      res = await fetchText(SEARCH_URL, { method: "POST", headers, body }, 15000);
    } catch (err) {
      attempts.push({ error: String(err && err.message ? err.message : err) });
      continue;
    }
    let json = null;
    try {
      json = JSON.parse(res.text);
    } catch {
      json = null;
    }

    if (!json) {
      attempts.push({ status: res.status, note: "non-json", text: res.text.slice(0, 200) });
      continue;
    }
    if (json?.data?.ipcheck === false || String(json?.message || "").includes("차단")) {
      return {
        ok: false,
        code: "IP_BLOCKED",
        message: json.message || "대법원 서버가 이 서버의 IP를 차단했습니다.",
        attempts
      };
    }
    if (json?.errors) {
      return {
        ok: false,
        code: "COURT_ERROR",
        message: json.errors.errorMessage || "대법원 조회 중 오류",
        attempts
      };
    }
    if (json?.status === 204) {
      return {
        ok: false,
        code: "NOT_FOUND",
        message: json.message || "조회되는 사건번호 정보가 없습니다.",
        attempts
      };
    }
    if (json?.status && json.status !== 200) {
      attempts.push({ status: json.status, message: json.message });
      continue;
    }
    return { ok: true, code: "OK", raw: json, courtCode };
  }

  return { ok: false, code: "NO_RESPONSE", message: "대법원 조회 응답을 해석하지 못했습니다.", attempts };
}

/** 객체를 평평한 key→value 표로 만든다. (배열은 index 포함) */
export function flatten(value, prefix = "", out = {}) {
  if (value === null || typeof value !== "object") {
    if (prefix) out[prefix] = value;
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => flatten(v, prefix ? `${prefix}[${i}]` : `[${i}]`, out));
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    flatten(v, prefix ? `${prefix}.${k}` : k, out);
  }
  return out;
}

/** 후보 정규식에 처음 걸리는 값을 찾는다. */
function pick(flat, patterns, { numeric = false } = {}) {
  const keys = Object.keys(flat);
  for (const pattern of patterns) {
    for (const key of keys) {
      if (pattern.test(key)) {
        const value = flat[key];
        if (value === null || value === undefined) continue;
        if (typeof value === "object") continue;
        const str = String(value).trim();
        if (!str) continue;
        if (numeric && !/[0-9]/.test(str)) continue;
        return { key, value: str };
      }
    }
  }
  return null;
}

const FIELD_PATTERNS = {
  court: [/cortOfcNm$/i, /cortOfcNm\./i, /(^|\.)cortNm$/i, /courtNm/i, /법원/],
  csNo: [/(^|\.)csNo$/i, /사건번호/],
  caseName: [/(^|\.)csNm$/i, /saGeonNm/i, /사건명/],
  status: [/(^|\.)csStatNm$/i, /auctnStatNm/i, /dspslStatNm/i, /progStatNm/i, /상태/],
  address: [/(^|\.)rletAdrs$/i, /(^|\.)adrs$/i, /bldAdrs/i, /pstAdrs/i, /소재지/],
  roadAddress: [/(^|\.)roadNmAdrs$/i, /dlvrAdrs/i, /도로명/],
  appraisal: [/apalAmt/i, /aeevlAmt/i, /gamsjeongAmt/i, /감정가/],
  minPrice: [/lowstBidAmt/i, /chdrAmt/i, /dspslMinAmt/i, /minBidAmt/i, /최저/],
  saleDate: [/dspslDxdyYmd/i, /dspslDxdy/i, /maemgiil/i, /매각기일/],
  area: [/(^|\.)rprsAr$/i, /(^|\.)area$/i, /excluAr/i, /면적/],
  useName: [/(^|\.)gdsUseNm$/i, /rletDvsNm/i, /useNm/i, /용도/],
  buildNo: [/(^|\.)bldDno$/i, /(^|\.)bldNm$/i, /(^|\.)gdsDno$/i],
  deposit: [/jntrsDpstAmt/i, /dpstAmt/i, /보증금/],
  baseRight: [/malsoGijun/i, /mlsoAmt/i, /최선순위/],
  registryNote: [/deunggi/i, /registry/i, /특이/]
};

/**
 * 응답에서 사건 정보를 최대한 뽑아낸다.
 * 응답 구조가 개편될 수 있으므로 '값이 있는 첫 후보'를 쓰고, 원본 키 목록도 함께 남긴다.
 */
export function extractCaseInfo(raw) {
  const flat = flatten(raw);
  const get = (name, opts) => {
    const hit = pick(flat, FIELD_PATTERNS[name] || [], opts);
    return hit ? hit.value : "";
  };

  const appraisal = get("appraisal", { numeric: true });
  const minPrice = get("minPrice", { numeric: true });

  const info = {
    court: get("court"),
    caseNo: get("csNo"),
    caseName: get("caseName"),
    status: get("status"),
    address: get("address"),
    roadAddress: get("roadAddress"),
    appraisal,
    minPrice,
    saleDate: get("saleDate", { numeric: true }),
    area: get("area", { numeric: true }),
    useName: get("useName"),
    buildNo: get("buildNo"),
    deposit: get("deposit", { numeric: true })
  };

  return { info, flatKeys: Object.keys(flat).slice(0, 400) };
}
