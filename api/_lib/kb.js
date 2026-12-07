/* 즐부 물건분석 API — KB부동산(kbland.kr) 시세 클라이언트
   ------------------------------------------------------------------
   KB부동산 공개 웹(비로그인)이 쓰는 JSON API 세 개를 조합합니다.
     1) /land-complex/serch/intgraSerch      단지명 검색 → 단지기본일련번호
     2) /land-complex/complex/mpriByType     단지의 평형(타입)별 KB시세
     3) /land-price/price/WholQuotList       해당 평형의 월별 시세(최근 기준년월)
   시세가 없는 단지·비아파트·차단 시에는 값을 지어내지 않고 ok:false 로 돌려줍니다.
*/

import { fetchJson } from "./http.js";

const BASE = "https://api.kbland.kr";
const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://kbland.kr/",
  Origin: "https://kbland.kr",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8"
};

const MEMO_TTL_MS = 1000 * 60 * 60 * 3;
const MEMO_MAX = 300;
const memo = new Map();

function memoGet(key) {
  const hit = memo.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > MEMO_TTL_MS) {
    memo.delete(key);
    return null;
  }
  return hit.value;
}

function memoSet(key, value) {
  if (memo.size >= MEMO_MAX) {
    const oldest = memo.keys().next().value;
    if (oldest) memo.delete(oldest);
  }
  memo.set(key, { at: Date.now(), value });
}

async function kbGet(path, params, timeout = 9000) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) qs.append(k, String(v));
  const url = `${BASE}${path}?${qs.toString()}`;
  let res;
  try {
    res = await fetchJson(url, { headers: HEADERS, cache: "no-store" }, timeout);
  } catch (err) {
    return { ok: false, code: "NETWORK", message: String(err && err.message ? err.message : err) };
  }
  if (!res.ok) {
    return { ok: false, code: "HTTP_" + res.status, message: `KB부동산 응답 HTTP ${res.status}` };
  }
  const body = res.json && res.json.dataBody;
  if (!body) {
    return { ok: false, code: "BAD_RESPONSE", message: "KB부동산 응답을 해석하지 못했습니다." };
  }
  const code = Number(body.resultCode || res.json?.dataHeader?.resultCode || 0);
  if (code === 33210) return { ok: true, code: "NO_DATA", data: null };
  if (code && code !== 11000 && code !== 10000) {
    return { ok: false, code: "KB_" + code, message: body.message || `KB부동산 resultCode ${code}` };
  }
  return { ok: true, code: "OK", data: body.data ?? null };
}

function norm(v) {
  return String(v || "")
    .replace(/\s+/g, "")
    .replace(/아파트|apt/gi, "")
    .toLowerCase();
}

/** 주소 문자열에서 단지명일 만한 마지막 토큰을 고른다. */
export function guessComplexName(address) {
  const tokens = String(address || "")
    .replace(/[(),]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const skip = /(시|도|군|구|동|읍|면|리|로|길|가|번지|호|층|동호수)$/;
  const SIDO = /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)/;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (/^\d/.test(t)) continue;
    if (SIDO.test(t)) continue;
    if (/(로|길)$/.test(t)) continue; /* 도로명은 단지명이 아니다 */
    if (skip.test(t) && t.length <= 6) continue;
    if (/^[가-힣A-Za-z0-9()]+$/.test(t) && t.length >= 2) return t;
  }
  return "";
}

async function searchComplexList(keyword) {
  const res = await kbGet("/land-complex/serch/intgraSerch", {
    검색설정명: "SRC_HSCM",
    검색키워드: keyword,
    출력갯수: 10,
    페이지설정값: 1
  });
  if (!res.ok) return { ok: false, code: res.code, message: res.message };
  const list = res.data?.data?.HSCM?.data || res.data?.HSCM?.data || [];
  return { ok: true, list };
}

/** 검색 결과 중 입력한 단지·동과 가장 잘 맞는 단지를 고른다. */
function pickComplex(list, { keyword, umdNm }) {
  if (!Array.isArray(list) || !list.length) return null;
  const key = norm(keyword);
  let best = null;
  let bestScore = -1;
  for (const item of list) {
    const nm = norm(item.HSCM_NM);
    if (!nm) continue;
    let score = 0;
    if (key && nm === key) score += 100;
    else if (key && key.includes(nm) && nm.length >= 2) score += 70;
    else if (key && nm.includes(key) && key.length >= 2) score += 60;
    else if (key && nm.length >= 3 && key.length >= 3) {
      // "더샵센텀그린" ↔ "해운대더샵센텀그린" 처럼 한쪽이 다른 쪽을 품는 경우만
      if (nm.includes(key.slice(0, 3)) || key.includes(nm.slice(0, 3))) score += 25;
    }
    if (score === 0) continue;
    if (umdNm && String(item.BUBADDR || item.JUSO_ARNO || "").includes(umdNm)) score += 40;
    if (String(item.SLND_PERTY_CD) === "01") score += 10;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/** 평형 목록에서 대상 전용면적과 가장 가까운 타입을 고른다. */
function pickType(types, area) {
  const usable = (types || []).filter(
    (t) => String(t["시세제공여부"] || "1") === "1" && Number(t["매매일반거래가"]) > 0
  );
  if (!usable.length) return null;

  const want = Number(area) || 0;
  if (!want) return null;

  let best = null;
  let diff = Infinity;
  for (const t of usable) {
    const a = Number(t["전용면적"]);
    if (!Number.isFinite(a) || a <= 0) continue;
    const d = Math.abs(a - want);
    if (d < diff) {
      diff = d;
      best = t;
    }
  }
  return best && diff <= Math.max(6, want * 0.12) ? best : null;
}

/** 면적을 모를 때 KB가 단지 대표로 내세우는 평형(대표면적일련번호)을 쓴다. */
async function representativeType(complexNo, propertyCode, types) {
  const usable = (types || []).filter(
    (t) => String(t["시세제공여부"] || "1") === "1" && Number(t["매매일반거래가"]) > 0
  );
  if (!usable.length) return null;
  const main = await kbGet("/land-complex/complex/main", {
    단지기본일련번호: complexNo,
    매물종별구분: propertyCode
  });
  const repNo = main.ok ? main.data?.["대표면적일련번호"] : null;
  if (repNo) {
    const hit = usable.find((t) => String(t["면적일련번호"]) === String(repNo));
    if (hit) return hit;
  }
  // 그래도 없으면 세대수가 가장 많은 평형
  return usable.slice().sort((a, b) => Number(b["세대수"] || 0) - Number(a["세대수"] || 0))[0];
}

function ymdOfMonth(ym) {
  const s = String(ym || "").replace(/[^0-9]/g, "");
  if (s.length !== 6) return "";
  return `${s.slice(0, 4)}-${s.slice(4, 6)}`;
}

/**
 * KB시세 조회.
 * @param {{aptName?:string, address?:string, umdNm?:string, area?:number}} input
 * @returns {Promise<{ok:boolean, code:string, message?:string, price?:object}>}
 */
export async function lookupKbPrice({ aptName, address, umdNm, area } = {}) {
  const keyword = String(aptName || "").trim() || guessComplexName(address);
  if (!keyword) {
    return {
      ok: false,
      code: "NO_KEYWORD",
      message: "KB시세는 단지명이 있어야 조회됩니다. 주소에 단지명을 함께 적어 주세요(예: 호평동 호평파라곤)."
    };
  }

  const memoKey = `kb:${norm(keyword)}:${Math.round(Number(area) || 0)}`;
  const cached = memoGet(memoKey);
  if (cached) return cached;

  const search = await searchComplexList(keyword);
  if (!search.ok) {
    return { ok: false, code: search.code, message: search.message || "KB부동산 검색에 실패했습니다." };
  }
  let list = search.list;
  /* KB 검색은 '미주비치아파트'처럼 뒤에 붙인 말을 붙이면 결과가 없다.
     접미어를 떼거나 마지막 단어만으로 한 번 더 찾는다. */
  if (!list.length) {
    const alt = keyword.replace(/\s*(아파트|단지|빌라|타워|맨션|주상복합|오피스텔)\s*$/, "").trim();
    if (alt && alt !== keyword) {
      const s2 = await searchComplexList(alt);
      if (s2.ok) list = s2.list;
    }
  }
  if (!list.length && /\s/.test(keyword.trim())) {
    const last = keyword.trim().split(/\s+/).pop();
    if (last && last.length >= 2 && last !== keyword) {
      const s3 = await searchComplexList(last);
      if (s3.ok) list = s3.list;
    }
  }
  const complex = pickComplex(list, { keyword, umdNm });
  if (!complex) {
    const out = {
      ok: false,
      code: "NOT_FOUND",
      message: `KB부동산에서 '${keyword}' 단지를 찾지 못했습니다.`
    };
    memoSet(memoKey, out);
    return out;
  }

  const complexNo = complex.COMPLEX_NO;
  const propertyCode = String(complex.SLND_PERTY_CD || "01") || "01";
  const typesRes = await kbGet("/land-complex/complex/mpriByType", {
    단지기본일련번호: complexNo,
    매물종별구분: propertyCode
  });
  if (!typesRes.ok) {
    return { ok: false, code: typesRes.code, message: typesRes.message || "KB부동산 평형 시세 조회에 실패했습니다." };
  }
  const type = pickType(typesRes.data, area) || (await representativeType(complexNo, propertyCode, typesRes.data));
  if (!type) {
    const out = {
      ok: false,
      code: "NO_PRICE",
      message: `KB부동산에 '${complex.HSCM_NM}' 시세가 등록되어 있지 않습니다(비아파트이거나 50세대 미만).`
    };
    memoSet(memoKey, out);
    return out;
  }

  // 시세 기준년월 — 최근 2개년을 훑어 가장 최근 값을 쓴다
  let baseMonth = "";
  let jeonse = Number(type["전세일반거래가"]) || 0;
  const thisYear = new Date(Date.now() + 9 * 3600 * 1000).getUTCFullYear();
  for (const year of [thisYear, thisYear - 1]) {
    const quot = await kbGet("/land-price/price/WholQuotList", {
      단지기본일련번호: complexNo,
      면적일련번호: type["면적일련번호"],
      기준년: year
    });
    const items = quot.ok ? quot.data?.시세?.[0]?.items || [] : [];
    if (items.length) {
      const latest = items.slice().sort((a, b) => String(b["기준년월"]).localeCompare(String(a["기준년월"])))[0];
      baseMonth = ymdOfMonth(latest["기준년월"]);
      if (Number(latest["전세일반거래가"])) jeonse = Number(latest["전세일반거래가"]);
      break;
    }
  }

  const price = {
    name: complex.HSCM_NM || keyword,
    complexNo,
    propertyType: complex.SLND_PERTY_NM || "아파트",
    address: complex.JUSO_ARNO || complex.BUBADDR || "",
    roadAddress: complex.NEWADDRESS || "",
    dong: complex.BUBADDR_SHORT || "",
    areaM2: Number(type["전용면적"]) || null,
    supplyM2: Number(type["공급면적"]) || null,
    pyeong: type["전용면적평"] ? String(type["전용면적평"]) : "",
    supplyPyeong: type["공급면적평"] ? String(type["공급면적평"]) : "",
    typeName: type["주택형타입내용"] || "",
    households: Number(type["세대수"] || complex.THS_NUM) || null,
    typeHouseholds: Number(type["세대수"]) || null,
    totalHouseholds: Number(complex.THS_NUM) || null,
    buildYear: Number(String(complex.MVIHS_DATE || "").slice(0, 4)) || null,
    low: Number(type["매매하한가"]) || 0,
    general: Number(type["매매일반거래가"]) || 0,
    high: Number(type["매매상한가"]) || 0,
    jeonse,
    tradeCount: Number(type["매매건수"]) || 0,
    baseMonth,
    ai: String(type["AI시세여부"] || "0") === "1",
    source: "KB부동산 KB시세"
  };

  const out = { ok: true, code: "OK", price };
  memoSet(memoKey, out);
  return out;
}
