/* 즐부 물건분석 API — KB부동산(kbland.kr) 시세 클라이언트
   ------------------------------------------------------------------
   KB부동산 공개 웹(비로그인)이 쓰는 JSON API 세 개를 조합합니다.
     1) /land-complex/serch/intgraSerch      단지명 검색 → 단지기본일련번호
     2) /land-complex/complex/mpriByType     단지의 평형(타입)별 KB시세
     3) /land-price/price/WholQuotList       해당 평형의 월별 시세(최근 기준년월)
   시세가 없는 단지·비아파트·차단 시에는 값을 지어내지 않고 ok:false 로 돌려줍니다.

   [2026-12-09] '현대아파트'처럼 전국에 흔한 이름이면 다른 지역(서울 강남 개포동)의
   동명 단지를 끌어와 31억 원대 시세가 채워지던 문제를 고쳤습니다.
     · 물건 주소의 시/도·시/군/구가 일치하는 단지만 후보로 씁니다(regionMatchesAddress).
     · 같은 시/군/구에 후보가 없으면 '법정동 + 단지명'으로 한 번 더 찾고,
       그래도 없으면 다른 지역 단지로 대신 채우지 않고 미제공(ok:false)으로 돌려줍니다.
     · 같은 동에 동명 단지가 여럿이면 도로명주소(신주소)·지번으로 가장 정확한 단지를 고릅니다.
   ------------------------------------------------------------------ */

import { fetchJson } from "./http.js";
import { findRegion, regionMatchesAddress, sidoNameOf, sameSido } from "./regions.js";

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

function compact(v) {
  return String(v || "").replace(/\s+/g, "");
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

/**
 * 주소에 적힌 법정동(읍/면) 이름.
 * "(창전동,현대아파트)"처럼 괄호 안에 적힌 것을 먼저 보고, 없으면 토큰을 훑는다.
 * "101동 1007호"의 건물 동번호는 법정동이 아니므로 건너뛴다.
 */
export function dongOfAddress(address) {
  const s = String(address || "");
  const paren = s.match(/\(\s*([가-힣]{1,8}(?:동|읍|면|리))\s*[,)]/);
  if (paren) return paren[1];
  const tokens = s.replace(/[(),]/g, " ").split(/\s+/).filter(Boolean);
  for (const t of tokens) {
    if (!/(동|읍|면|리)$/.test(t)) continue;
    if (/^\d/.test(t)) continue; /* 101동 = 건물 동번호 */
    if (t.length < 2) continue;
    return t;
  }
  return "";
}

/** 주소의 도로명 + 건물번호 (예: "애련정로136번길 33-9" → {road:"애련정로136번길", no:"33-9"}) */
function roadPartsOf(address) {
  const s = String(address || "");
  const m = s.match(/([가-힣A-Za-z0-9]{1,20}(?:대로|로|길)\d{0,3}(?:번길|번로)?)\s*,?\s*(\d+(?:-\d+)?)/);
  if (!m) return null;
  return { road: m[1], no: m[2] };
}

function kbItemAddress(item) {
  return [item.JUSO_ARNO, item.BUBADDR, item.NEWADDRESS].filter(Boolean).join(" ");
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

/** 단지명이 검색어와 얼마나 맞는지 (이름만 보고 매기는 점수) */
function nameScore(item, key) {
  const nm = norm(item.HSCM_NM);
  if (!nm || !key) return 0;
  if (nm === key) return 100;
  if (key.includes(nm) && nm.length >= 2) return 70;
  if (nm.includes(key) && key.length >= 2) return 60;
  // "더샵센텀그린" ↔ "해운대더샵센텀그린" 처럼 한쪽이 다른 쪽을 품는 경우만
  if (nm.length >= 3 && key.length >= 3) {
    if (nm.includes(key.slice(0, 3)) || key.includes(nm.slice(0, 3))) return 25;
  }
  return 0;
}

/**
 * 검색 결과 → 후보 순위.
 * 주소의 시/도·시/군/구와 다른 지역 단지는 후보에서 아예 뺀다(타지역 오매칭 방지).
 */
function rankComplexes(list, { keyword, dong, region, address }) {
  if (!Array.isArray(list) || !list.length) return [];
  const key = norm(keyword);
  const out = [];
  for (const item of list) {
    if (!item || !item.COMPLEX_NO) continue;
    const addr = kbItemAddress(item);
    if (region && !regionMatchesAddress(region, addr)) continue;
    if (!region && address && !sameSido(address, addr)) continue;
    const base = nameScore(item, key);
    if (!base) continue;
    let score = base;
    if (dong && compact(addr).includes(compact(dong))) score += 40;
    if (String(item.SLND_PERTY_CD) === "01") score += 10;
    out.push({ item, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

async function complexMeta(complexNo, propertyCode) {
  const res = await kbGet("/land-complex/complex/main", {
    단지기본일련번호: complexNo,
    매물종별구분: propertyCode
  });
  return res.ok ? res.data || null : null;
}

/** 단지의 신주소·구주소가 물건 주소의 도로명·건물번호와 같은지 (같은 동 동명 단지 구분) */
function roadMatchScore(meta, road) {
  if (!meta || !road) return 0;
  const t = compact([meta["신주소"], meta["도로기본주소"], meta["구주소"]].filter(Boolean).join(" "));
  if (!t) return 0;
  if (!t.includes(compact(road.road))) return 0;
  if (road.no && !t.includes(compact(road.no))) return 0;
  return 120;
}

/** 평형 목록에서 대상 면적과 가장 가까운 타입을 고른다.
    전용면적으로 먼저 맞춰 보고, 맞는 타입이 없으면 공급면적으로 한 번 더 본다
    (법원·감정평가의 면적이 공급면적인 경우가 있다). */
function pickType(types, area) {
  const usable = (types || []).filter(
    (t) => String(t["시세제공여부"] || "1") === "1" && Number(t["매매일반거래가"]) > 0
  );
  if (!usable.length) return null;

  const want = Number(area) || 0;
  if (!want) return null;
  const tolerance = Math.max(6, want * 0.12);

  const nearestBy = (field) => {
    let best = null;
    let diff = Infinity;
    for (const t of usable) {
      const a = Number(t[field]);
      if (!Number.isFinite(a) || a <= 0) continue;
      const d = Math.abs(a - want);
      if (d < diff) {
        diff = d;
        best = t;
      }
    }
    return best && diff <= tolerance ? best : null;
  };

  return nearestBy("전용면적") || nearestBy("공급면적");
}

/** 면적을 모를 때 KB가 단지 대표로 내세우는 평형(대표면적일련번호)을 쓴다. */
async function representativeType(complexNo, propertyCode, types, meta) {
  const usable = (types || []).filter(
    (t) => String(t["시세제공여부"] || "1") === "1" && Number(t["매매일반거래가"]) > 0
  );
  if (!usable.length) return null;
  const info = meta || (await complexMeta(complexNo, propertyCode));
  const repNo = info ? info["대표면적일련번호"] : null;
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

  const addressText = String(address || "").trim();
  const region = addressText ? findRegion(addressText) : null;
  const sidoName = sidoNameOf(addressText);
  const passedDong = String(umdNm || "").trim();
  const dong = dongOfAddress(addressText) || (/^\d+동$/.test(passedDong) ? "" : passedDong);
  const areaNum = Math.round(Number(area) || 0);

  const memoKey = `kb:${norm(keyword)}:${areaNum}:${region ? region.code : ""}:${dong}:${sidoName}`;
  const cached = memoGet(memoKey);
  if (cached) return cached;

  /* 검색어 시도 순서
     ① 입력한 단지명 그대로
     ② '법정동 + 단지명' — 전국에 흔한 이름이면 동을 붙여야 그 동의 단지가 나온다
     ③ 접미어(아파트·단지…)를 뗀 이름
     ④ 단지명의 마지막 단어
     ⑤ '시/군/구 + 단지명' */
  const base = keyword.replace(/\s*(아파트|단지|빌라|타워|맨션|주상복합|오피스텔)\s*$/, "").trim();
  const sggShort = region ? String(region.name || "").split(" ").pop() : "";
  const attempts = [];
  const pushAttempt = (kw) => {
    const v = String(kw || "").trim();
    if (!v || attempts.some((a) => compact(a) === compact(v))) return;
    attempts.push(v);
  };
  pushAttempt(keyword);
  if (dong && base) pushAttempt(`${dong} ${base}`);
  if (base && base !== keyword) pushAttempt(base);
  if (/\s/.test(keyword.trim())) pushAttempt(keyword.trim().split(/\s+/).pop());
  if (sggShort && base) pushAttempt(`${sggShort} ${base}`);

  let ranked = [];
  let regionOnly = []; /* 같은 시/군/구지만 동이 다른 후보 — 더 나은 후보가 없을 때만 쓴다 */
  let sawAny = false;
  let firstError = null;
  let okSearches = 0;

  for (let i = 0; i < attempts.length; i++) {
    const search = await searchComplexList(attempts[i]);
    if (!search.ok) {
      if (!firstError) firstError = { code: search.code, message: search.message };
      continue;
    }
    okSearches += 1;
    if ((search.list || []).length) sawAny = true;
    const found = rankComplexes(search.list, { keyword, dong, region, address: addressText });
    if (!found.length) continue;
    if (!dong) {
      ranked = found;
      break;
    }
    const sameDong = found.filter((c) => compact(kbItemAddress(c.item)).includes(compact(dong)));
    if (sameDong.length) {
      ranked = sameDong;
      break;
    }
    if (!regionOnly.length) regionOnly = found;
  }

  if (!ranked.length && regionOnly.length) ranked = regionOnly;

  if (!ranked.length) {
    if (!okSearches && firstError) {
      return { ok: false, code: firstError.code, message: firstError.message || "KB부동산 검색에 실패했습니다." };
    }
    const where = region ? String(region.name || "") : "";
    const out = {
      ok: false,
      code: "NOT_FOUND",
      message: sawAny
        ? `KB부동산에 ${where ? `${where} ` : ""}'${keyword}' 단지의 시세가 없습니다. (다른 지역 동명 단지로 채우지 않습니다)`
        : `KB부동산에서 '${keyword}' 단지를 찾지 못했습니다.`
    };
    memoSet(memoKey, out);
    return out;
  }

  /* 같은 동에 동명 단지가 여럿이면 도로명주소(신주소)·지번이 같은 단지를 고른다.
     예) 이천 창전동 현대(1차)/현대(2차) — 애련정로136번길 33-9 는 현대(1차). */
  const road = roadPartsOf(addressText);
  if (ranked.length > 1 && road) {
    const top = ranked.slice(0, 4);
    const metas = await Promise.all(
      top.map((c) => complexMeta(c.item.COMPLEX_NO, String(c.item.SLND_PERTY_CD || "01") || "01"))
    );
    top.forEach((c, i) => {
      c.meta = metas[i];
      const bonus = roadMatchScore(metas[i], road);
      if (bonus) c.score += bonus;
    });
    top.sort((a, b) => b.score - a.score);
    ranked = top.concat(ranked.slice(4));
  }

  const complex = ranked[0].item;
  let chosen = null;
  /* 시세가 없는 후보는 건너뛰되, 이름이 사실상 같은 단지(예: '현대' → '현대(1차)')까지만 본다.
     '해운대두산위브더제니스'를 '해운대동백두산위브더제니스'로 대신 채우는 일은 없게. */
  const topName = norm(complex.HSCM_NM);

  for (const cand of ranked.slice(0, 4)) {
    const item = cand.item;
    const candName = norm(item.HSCM_NM);
    if (topName && candName && !(candName.includes(topName) || topName.includes(candName))) break;
    const complexNo = item.COMPLEX_NO;
    const propertyCode = String(item.SLND_PERTY_CD || "01") || "01";
    const typesRes = await kbGet("/land-complex/complex/mpriByType", {
      단지기본일련번호: complexNo,
      매물종별구분: propertyCode
    });
    if (!typesRes.ok) continue;
    const types = typesRes.data || [];
    const type = pickType(types, areaNum) || (await representativeType(complexNo, propertyCode, types, cand.meta));
    if (!type) continue; /* 시세가 등록되지 않은 단지(비아파트·소규모) — 다음 후보 */
    chosen = { item, propertyCode, type, meta: cand.meta || null };
    break;
  }

  if (!chosen) {
    const out = {
      ok: false,
      code: "NO_PRICE",
      message: `KB부동산에 '${complex.HSCM_NM}' 시세가 등록되어 있지 않습니다(비아파트이거나 50세대 미만).`
    };
    memoSet(memoKey, out);
    return out;
  }

  const pick = chosen.item;
  const complexNo = pick.COMPLEX_NO;
  const type = chosen.type;
  const meta = chosen.meta;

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
    name: pick.HSCM_NM || keyword,
    complexNo,
    propertyType: pick.SLND_PERTY_NM || "아파트",
    address: pick.JUSO_ARNO || pick.BUBADDR || "",
    roadAddress: pick.NEWADDRESS || (meta ? meta["신주소"] || "" : ""),
    dong: pick.BUBADDR_SHORT || "",
    areaM2: Number(type["전용면적"]) || null,
    supplyM2: Number(type["공급면적"]) || null,
    pyeong: type["전용면적평"] ? String(type["전용면적평"]) : "",
    supplyPyeong: type["공급면적평"] ? String(type["공급면적평"]) : "",
    typeName: type["주택형타입내용"] || "",
    households: Number(type["세대수"] || pick.THS_NUM) || null,
    typeHouseholds: Number(type["세대수"]) || null,
    totalHouseholds: Number(pick.THS_NUM) || null,
    buildYear: Number(String(pick.MVIHS_DATE || "").slice(0, 4)) || null,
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
