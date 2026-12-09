/* 즐부 물건분석 API — 시군구(법정동코드 5자리) 테이블 : 주소 → 지역코드, 주변 반경 계산 */

import regions from "./regions-data.js";

/* 시도 별칭 → 법정동코드 앞 2자리
   (2026-11-25 법정동코드 기준: 12 = 전남광주통합특별시, 36 = 세종, 51 = 강원, 52 = 전북) */
const SIDO_ALIASES = [
  { names: ["전남광주통합특별시", "전남광주"], codes: ["12"] },
  { names: ["서울"], codes: ["11"] },
  { names: ["부산"], codes: ["26"] },
  { names: ["대구"], codes: ["27"] },
  { names: ["인천"], codes: ["28"] },
  { names: ["광주"], codes: ["12"] },
  { names: ["대전"], codes: ["30"] },
  { names: ["울산"], codes: ["31"] },
  { names: ["세종"], codes: ["36"] },
  { names: ["경기"], codes: ["41"] },
  { names: ["강원"], codes: ["51"] },
  { names: ["충북", "충청북도"], codes: ["43"] },
  { names: ["충남", "충청남도"], codes: ["44"] },
  { names: ["전북", "전라북도"], codes: ["52"] },
  { names: ["전남", "전라남도"], codes: ["12"] },
  { names: ["경북", "경상북도"], codes: ["47"] },
  { names: ["경남", "경상남도"], codes: ["48"] },
  { names: ["제주"], codes: ["50"] }
];

/** 주소 문자열에서 시도 후보 코드 목록을 찾는다. */
function sidoCodesOf(address) {
  for (const alias of SIDO_ALIASES) {
    for (const name of alias.names) {
      if (address.includes(name)) return alias.codes;
    }
  }
  return null;
}

/** 주소에서 시/군/구 토큰을 뽑는다. (예: "부산광역시 해운대구 반여동 123" → ["해운대구"]) */
function sggTokens(address) {
  const parts = String(address).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const out = [];
  for (const part of parts) {
    const token = part.replace(/[(),.]/g, "");
    if ((/(구|군|시)$/.test(token) && token.length <= 6) || token === "세종특별자치시") out.push(token);
  }
  return out;
}

function nameParts(region) {
  return String(region.name || "").split(" ").filter(Boolean);
}

/** 토큰이 그 지역 이름과 맞는지 */
function tokenMatches(region, token) {
  const parts = nameParts(region);
  if (!parts.length) return false;
  if (region.name === token) return true;
  if (parts.includes(token)) return true;
  if (parts[parts.length - 1] === token) return true;
  // "수원시장안구" 처럼 붙여 쓴 경우
  if (region.name.replace(/\s/g, "") === token) return true;
  return false;
}

/* 시도 전체 이름 — KB부동산 단지 주소("경기도 이천시 창전동 1-2")에서 시도를 알아낼 때 쓴다.
   접두 2글자로 비교하므로 "강원도"↔"강원특별자치도", "전북도"↔"전북특별자치도" 같은 표기 차이는 걸러진다. */
export const SIDO_FULL_NAMES = [
  "서울특별시",
  "부산광역시",
  "대구광역시",
  "인천광역시",
  "광주광역시",
  "대전광역시",
  "울산광역시",
  "세종특별자치시",
  "경기도",
  "강원도",
  "강원특별자치도",
  "충청북도",
  "충청남도",
  "전라북도",
  "전북특별자치도",
  "전라남도",
  "전남광주통합특별시",
  "경상북도",
  "경상남도",
  "제주특별자치도"
];

function compactText(value) {
  return String(value || "").replace(/\s+/g, "");
}

/** 주소 문자열에 적힌 시도 이름(가장 긴 것) — 없으면 "" */
export function sidoNameOf(text) {
  const t = compactText(text);
  if (!t) return "";
  const hits = SIDO_FULL_NAMES.filter((n) => t.includes(n));
  if (!hits.length) return "";
  return hits.sort((a, b) => b.length - a.length)[0];
}

/**
 * 두 주소가 같은 시도인지 (한쪽에 시도 표기가 없으면 판단하지 않고 true).
 */
export function sameSido(a, b) {
  const sa = sidoNameOf(a);
  const sb = sidoNameOf(b);
  if (!sa || !sb) return true;
  return sa.slice(0, 2) === sb.slice(0, 2);
}

/**
 * KB부동산 단지 주소가 그 시군구(region)의 단지인지 — 시/군/구 이름이 모두 들어 있고
 * 시도가 어긋나지 않아야 한다. 다른 지역 동명 단지를 끌어오지 않게 하는 1차 관문.
 */
export function regionMatchesAddress(region, address) {
  if (!region || !address) return false;
  const t = compactText(address);
  if (!t) return false;
  const parts = String(region.name || "")
    .split(" ")
    .filter(Boolean)
    .map((p) => compactText(p));
  if (!parts.length || !parts.every((p) => t.includes(p))) return false;
  const sido = sidoNameOf(address);
  if (sido && region.sido && sido.slice(0, 2) !== compactText(region.sido).slice(0, 2)) return false;
  return true;
}

/**
 * 주소로 시군구 지역을 찾는다.
 * @returns {{code:string,sido:string,name:string,lat:number,lng:number}|null}
 */
export function findRegion(address) {
  if (!address) return null;
  const text = String(address);
  const codes = sidoCodesOf(text);
  const tokens = sggTokens(text);
  if (!tokens.length) return null;

  const pool = codes ? regions.filter((r) => codes.includes(r.code.slice(0, 2))) : regions;

  // 뒤에 오는 토큰이 더 구체적이다("성남시 분당구" → 분당구 먼저).
  const ordered = tokens.slice().reverse();

  for (const token of ordered) {
    const exact = pool.find((r) => tokenMatches(r, token));
    if (exact) return exact;
  }
  // "성남시" → "성남시 분당구" 같은 상위 시 이름으로도 한 번 더
  for (const token of ordered) {
    const base = token.replace(/\s/g, "");
    const loose = pool.find((r) => r.name.replace(/\s/g, "").startsWith(base));
    if (loose) return loose;
  }
  return null;
}

/** 두 좌표 사이 거리(km) */
export function distanceKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/**
 * 기준 지역에서 반경 km 안의 시군구를 가까운 순으로 돌려준다.
 * @param {{code:string,lat:number,lng:number}} base
 */
export function nearbyRegions(base, km = 50, maxCount = 6) {
  if (!base) return [];
  return regions
    .filter((r) => r.code !== base.code)
    .map((r) => ({ ...r, distanceKm: Number(distanceKm(base, r).toFixed(1)) }))
    .filter((r) => r.distanceKm <= km)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, maxCount);
}

export function regionByCode(code) {
  return regions.find((r) => r.code === String(code)) || null;
}

export function allRegions() {
  return regions;
}
