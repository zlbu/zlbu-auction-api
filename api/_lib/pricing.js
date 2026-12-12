/* 즐부 물건분석 API — 주소 하나로 국토부 실거래·거래량·주변 시세를 모으는 공통 계산
   ------------------------------------------------------------------
   물건분석(경매)과 공매(온비드)가 같은 4~7번 항목을 쓰도록 따로 뺐습니다.
     · 같은 단지(단지명 → 지번 → 법정동+유사면적) 최근 계약 5건
     · 최근 12개월 같은 단지 매매 건수
     · 최근 3개월 실거래(건수·최저·평균·최고·목록) — 대출상담 서식이 함께 씁니다
     · 반경 50km 최근접 6개 시군구 · 최근 6개월 유사면적 평균가·월평균 거래량
   값이 없으면 비워 두고 meta.warnings 로 이유를 남깁니다(지어내지 않습니다).
*/

import { fetchTrades } from "./rtms.js";
import { findRegion, nearbyRegions } from "./regions.js";
import { formatWon, formatArea, recentMonths } from "./format.js";
import { lookupKbPrice } from "./kb.js";
import { kbText } from "./property.js";

const NEARBY_MONTHS = 6;
const NEARBY_REGIONS = 6;

export function normalizeName(value) {
  return String(value || "")
    .replace(/\s+/g, "")
    .replace(/아파트|APT|apt/g, "")
    .toLowerCase();
}

export function similarArea(a, b, tolerance = 0.2, minDiff = 6) {
  if (!a || !b) return false;
  return Math.abs(a - b) <= Math.max(minDiff, b * tolerance);
}

export function dedupeTrades(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    if (item.canceled) continue;
    if (!item.price || !item.year || !item.month) continue;
    const key = `${item.aptNm}|${item.jibun}|${item.year}-${item.month}-${item.day}|${item.price}|${item.area}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function sortDesc(items) {
  return items.slice().sort((a, b) => {
    const ka = (a.year || 0) * 10000 + (a.month || 0) * 100 + (a.day || 0);
    const kb = (b.year || 0) * 10000 + (b.month || 0) * 100 + (b.day || 0);
    return kb - ka;
  });
}

export function dealDate(item) {
  return `${item.year}-${String(item.month).padStart(2, "0")}-${String(item.day || 1).padStart(2, "0")}`;
}

/** 주소·건물 표기에서 동을 뽑는다. 예: "… 인정멜로디아파트 103동 16층1607호" → "103" */
export function dongOf(text) {
  const m = String(text || "").match(/([0-9]{1,4})\s*동(?![가-힣])/);
  return m ? m[1].replace(/^0+(?=.)/, "") : "";
}

/** 실거래 항목을 면적(소수 2자리)별로 세어 많은 순으로 돌려준다. */
function areaTally(items) {
  const counts = new Map();
  for (const it of items || []) {
    if (!it.area) continue;
    const key = Math.round(it.area * 100) / 100;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([area, count]) => ({ area, count }))
    .sort((a, b) => b.count - a.count || a.area - b.area);
}

/**
 * 법원·온비드 자료에 전용면적이 없을 때 같은 단지 실거래로 물건 면적을 추정한다.
 *  · 동을 알 수 있으면 그 동의 거래를 먼저 본다 — 한 동이 한 평형인 단지가 대부분이다.
 *  · 동 거래가 여러 평형으로 갈리면(대표 면적이 80% 미만) 단지 전체 대표 면적으로 되돌린다.
 *  · 거래 3건 미만인 동은 우연히 한 평형만 잡힐 수 있어 동 기준을 쓰지 않는다.
 *  · source 는 화면에 그대로 붙는 문구다("{동}동 실거래 기준" / "실거래 기준").
 */
export function inferAreaFromTrades(matched = [], { dong = "" } = {}) {
  const items = (matched || []).filter((it) => it && it.area);
  if (!items.length) return null;

  const dongKey = String(dong || "").replace(/[^0-9]/g, "");
  if (dongKey) {
    const dongItems = items.filter(
      (it) => String(it.aptDong || "").replace(/[^0-9]/g, "") === dongKey
    );
    const dongTally = areaTally(dongItems);
    const dongTotal = dongTally.reduce((sum, row) => sum + row.count, 0);
    if (dongTotal >= 3 && dongTally[0].count / dongTotal >= 0.8) {
      return {
        area: dongTally[0].area,
        source: `${dongKey}동 실거래 기준`,
        dong: dongKey,
        count: dongTally[0].count,
        total: dongTotal
      };
    }
  }

  const all = areaTally(items);
  return all.length ? { area: all[0].area, source: "실거래 기준", dong: "", count: all[0].count, total: items.length } : null;
}

/** 단지명/지번/법정동 순으로 대상 물건의 실거래를 골라낸다. */
export function matchSubjectTrades(items, { aptName, umdNm, jibun, area }) {
  const aptKey = normalizeName(aptName);
  let matched = [];
  let how = "";

  if (aptKey) {
    matched = items.filter((it) => normalizeName(it.aptNm) === aptKey);
    if (matched.length) how = "단지명";
  }
  if (!matched.length && jibun) {
    matched = items.filter((it) => it.jibun === jibun && (!umdNm || it.umdNm === umdNm));
    if (matched.length) how = "지번";
  }
  if (!matched.length && aptKey && aptKey.length >= 3) {
    matched = items.filter((it) => {
      const n = normalizeName(it.aptNm);
      return n && (n.includes(aptKey) || aptKey.includes(n));
    });
    if (matched.length) how = "단지명(부분일치)";
  }
  if (!matched.length && umdNm) {
    matched = items.filter((it) => it.umdNm === umdNm && similarArea(it.area, area));
    if (matched.length) how = "법정동+유사면적";
  }
  return { matched, how };
}

function average(nums) {
  const valid = nums.filter((n) => Number.isFinite(n) && n > 0);
  if (!valid.length) return 0;
  return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
}

/**
 * 주소 → 4~7번 항목(실거래·거래량·주변 시세) 계산.
 * @param {{address:string, aptName?:string, area?:number|string, skipNearby?:boolean}} input
 */
export async function priceContext(input = {}) {
  const address = String(input.address || "").trim();
  const aptName = String(input.aptName || "").trim();
  let area = Number(String(input.area || "").replace(/[^0-9.]/g, "")) || null;
  let areaSource = area ? "입력" : "";
  const warnings = [];

  const region = address ? findRegion(address) : null;
  if (address && !region) warnings.push("주소에서 시군구를 확인하지 못해 실거래가를 조회하지 못했습니다.");
  if (!address) warnings.push("주소가 없어 실거래가를 조회하지 못했습니다.");

  const result = {
    region,
    area,
    areaSource,
    trades: [],
    trades3m: null,
    volume12m: null,
    tradeScope: "",
    nearby: null,
    nearbyVolume: null,
    kbPrice: null,
    kbNote: "",
    matched: [],
    errors: [],
    requested: 0,
    warnings
  };
  if (!region) return result;

  const months12 = recentMonths(12);
  const months6 = recentMonths(NEARBY_MONTHS);
  const nearbyList = input.skipNearby ? [] : nearbyRegions(region, 50, NEARBY_REGIONS);

  const [subjectRes, nearbyRes] = await Promise.all([
    fetchTrades([region.code], months12, 4),
    nearbyList.length
      ? fetchTrades(nearbyList.map((r) => r.code), months6, 4)
      : Promise.resolve({ items: [], errors: [] })
  ]);

  result.errors = subjectRes.errors || [];
  result.requested = subjectRes.requested || 0;

  const umdNm = (address.match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
  const jibun =
    (address.match(/(\d+-\d+)(?=\s|$)/) || address.match(/(?<=\s)(\d+)(?=\s|$)/) || [])[1] || "";
  const subject = matchSubjectTrades(dedupeTrades(subjectRes.items), { aptName, umdNm, jibun, area });
  result.matched = subject.matched;

  /* 전용면적을 모를 때는 같은 단지(가능하면 같은 동) 실제 거래의 대표 면적을 기준으로 삼는다. */
  if (!area && subject.matched.length) {
    const inferred = inferAreaFromTrades(subject.matched, { dong: dongOf(address) });
    if (inferred) {
      area = inferred.area;
      areaSource = inferred.source;
      result.area = area;
      result.areaSource = areaSource;
    }
  }

  /* 최근 계약 5건 — 물건 평형(면적)과 같은 계약을 먼저 보여 준다(다른 평형으로 물건값을 오해하지 않게). */
  const sameAreaTrades = area
    ? subject.matched.filter((it) => it.area && similarArea(it.area, area, 0.1, 4))
    : [];
  result.trades = sortDesc(sameAreaTrades.length >= 2 ? sameAreaTrades : subject.matched)
    .slice(0, 5)
    .map((it) => ({
      date: dealDate(it),
      price: formatWon(it.price),
      area: formatArea(it.area),
      floor: it.floor || null,
      apt: it.aptNm || ""
    }));

  const cutoffKey = months12[months12.length - 1];
  result.volume12m = subject.matched.filter((it) => {
    const key = `${it.year}${String(it.month).padStart(2, "0")}`;
    return key >= cutoffKey;
  }).length;

  result.tradeScope = subject.how
    ? `${region.sido} ${region.name} · ${subject.how} 기준`
    : `${region.sido} ${region.name} · 일치하는 단지를 찾지 못함`;

  if (!input.skipNearby) {
    const nearbyItems = dedupeTrades(nearbyRes.items || []);
    const similar = nearbyItems.filter((it) => (area ? similarArea(it.area, area) : true));
    const pool = similar.length ? similar : nearbyItems;
    const avgManwon = average(pool.map((it) => it.price));

    result.nearby = {
      avg: avgManwon ? formatWon(avgManwon) : "",
      count: pool.length,
      scope: nearbyList.length
        ? `반경 50km 내 최근접 ${nearbyList.length}개 시군구(${nearbyList
            .map((r) => r.name)
            .join("·")}) · 최근 ${NEARBY_MONTHS}개월 · ${
            area ? `유사면적 ${Math.round(area * 0.8)}~${Math.round(area * 1.2)}㎡` : "면적 전체"
          }`
        : "주변 시군구를 찾지 못했습니다."
    };
    result.nearbyVolume = {
      avg: pool.length ? Number((pool.length / NEARBY_MONTHS).toFixed(1)) : 0,
      months: NEARBY_MONTHS,
      total: pool.length
    };
  }

  /* 최근 3개월 실거래 — 물건분석 카드와 대출상담 서식이 함께 씁니다 */
  const months3 = recentMonths(3);
  const cutoff3 = months3[months3.length - 1];
  const matched3 = subject.matched.filter(
    (it) =>
      `${it.year}${String(it.month).padStart(2, "0")}` >= cutoff3 &&
      (!area || !it.area || similarArea(it.area, area, 0.1, 4))
  );
  const prices3 = matched3.map((it) => it.price).filter((n) => Number(n) > 0);
  const avg3 = prices3.length ? Math.round(prices3.reduce((a, b) => a + b, 0) / prices3.length) : 0;
  result.trades3m = {
    from: `${months3[2].slice(0, 4)}.${months3[2].slice(4)}`,
    to: `${months3[0].slice(0, 4)}.${months3[0].slice(4)}`,
    count: prices3.length,
    avg: avg3 ? formatWon(avg3) : "",
    min: prices3.length ? formatWon(Math.min(...prices3)) : "",
    max: prices3.length ? formatWon(Math.max(...prices3)) : "",
    items: sortDesc(matched3)
      .slice(0, 6)
      .map((it) => ({
        date: dealDate(it),
        price: formatWon(it.price),
        area: it.area ? Number(it.area.toFixed(2)) : null,
        floor: it.floor || null
      }))
  };

  /* KB부동산 KB시세 */
  if (aptName || address) {
    const kbRes = await lookupKbPrice({ aptName, address, umdNm, area });
    if (kbRes.ok) result.kbPrice = { ...kbRes.price, text: kbText(kbRes.price) };
    else result.kbNote = kbRes.message || "KB시세를 가져오지 못했습니다.";
  }

  return result;
}
