/* 즐부 물건분석 API — 주소/타경번호 → 기본 부동산 표시(면적·준공·세대수) + 최근 3개월 실거래 + KB시세
   ------------------------------------------------------------------
   대출상담 서식이 필요로 하는 값만 모읍니다.
     · 면적(전용·공급) · 층 · 준공년도 · 단지/건물명 · 세대수
     · 최근 3개월 국토부 실거래(건수·범위·평균·목록)
     · KB부동산 KB시세(하한·일반·상한·전세, 기준년월)
   값이 없는 항목은 비워 두고 meta.warnings 로 이유를 남깁니다(지어내지 않습니다).
*/

import { fetchTrades } from "./rtms.js";
import { findRegion } from "./regions.js";
import { formatWon, recentMonths } from "./format.js";
import { lookupKbPrice, guessComplexName } from "./kb.js";

function normalizeName(value) {
  return String(value || "")
    .replace(/\s+/g, "")
    .replace(/아파트|APT|apt/g, "")
    .toLowerCase();
}

function similarArea(a, b, tolerance = 0.2, minDiff = 6) {
  if (!a || !b) return false;
  return Math.abs(a - b) <= Math.max(minDiff, b * tolerance);
}

function dealKey(item) {
  return `${item.year}${String(item.month).padStart(2, "0")}`;
}

function dealDate(item) {
  return `${item.year}-${String(item.month).padStart(2, "0")}-${String(item.day || 1).padStart(2, "0")}`;
}

function dedupeTrades(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (item.canceled) continue;
    if (!item.price || !item.year || !item.month) continue;
    const key = `${item.aptNm}|${item.jibun}|${item.year}-${item.month}-${item.day}|${item.price}|${item.area}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function sortDesc(items) {
  return items.slice().sort((a, b) => {
    const ka = (a.year || 0) * 10000 + (a.month || 0) * 100 + (a.day || 0);
    const kb = (b.year || 0) * 10000 + (b.month || 0) * 100 + (b.day || 0);
    return kb - ka;
  });
}

function umdOf(address) {
  return (String(address || "").match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
}

function jibunOf(address) {
  const s = String(address || "");
  const dash = s.match(/(\d+-\d+)(?=\s|$)/);
  if (dash) return dash[1];
  const plain = s.match(/(?<=\s)(\d+)(?=\s|$)/);
  return plain ? plain[1] : "";
}

/** 단지명/지번/법정동 순으로 대상 물건의 실거래를 고른다. */
function matchSubject(items, { aptName, umdNm, jibun, area }) {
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
    matched = items.filter((it) => it.umdNm === umdNm && (area ? similarArea(it.area, area) : true));
    if (matched.length) how = "법정동" + (area ? "+유사면적" : "");
  }
  return { matched, how };
}

function mostCommonArea(items) {
  const counts = new Map();
  for (const it of items) {
    if (!it.area) continue;
    const key = Math.round(it.area * 100) / 100;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}

function summarizeTrades(items, months) {
  const prices = items.map((it) => it.price).filter((n) => Number(n) > 0);
  const avg = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : 0;
  return {
    months: months.slice().reverse(),
    from: `${months[months.length - 1].slice(0, 4)}.${months[months.length - 1].slice(4)}`,
    to: `${months[0].slice(0, 4)}.${months[0].slice(4)}`,
    count: prices.length,
    avg,
    avgText: avg ? formatWon(avg) : "",
    min: prices.length ? Math.min(...prices) : 0,
    minText: prices.length ? formatWon(Math.min(...prices)) : "",
    max: prices.length ? Math.max(...prices) : 0,
    maxText: prices.length ? formatWon(Math.max(...prices)) : "",
    items: sortDesc(items).slice(0, 6).map((it) => ({
      date: dealDate(it),
      price: formatWon(it.price),
      area: it.area ? Number(it.area.toFixed(2)) : null,
      floor: it.floor || null,
      apt: it.aptNm || ""
    }))
  };
}

function pyeongOf(m2) {
  const n = Number(m2);
  if (!Number.isFinite(n) || n <= 0) return "";
  return (n / 3.305785).toFixed(2);
}

function areaText(m2, supplyM2) {
  const n = Number(m2);
  if (!Number.isFinite(n) || n <= 0) return "";
  let s = `전용 ${n.toFixed(2)}㎡ (${pyeongOf(n)}평)`;
  const sup = Number(supplyM2);
  if (Number.isFinite(sup) && sup > 0) s += ` · 공급 ${sup.toFixed(2)}㎡ (${pyeongOf(sup)}평)`;
  return s;
}

function kbText(kb) {
  if (!kb) return "";
  const parts = [];
  if (kb.general) parts.push(`일반 ${formatWon(kb.general)}`);
  if (kb.low) parts.push(`하한 ${formatWon(kb.low)}`);
  if (kb.high) parts.push(`상한 ${formatWon(kb.high)}`);
  if (kb.jeonse) parts.push(`전세 ${formatWon(kb.jeonse)}`);
  let s = parts.join(" · ");
  const tail = [];
  if (kb.baseMonth) tail.push(`${kb.baseMonth.replace("-", ".")} 기준`);
  if (kb.areaM2) tail.push(`전용 ${Number(kb.areaM2).toFixed(2)}㎡`);
  if (kb.ai) tail.push("AI 추정");
  if (tail.length) s += ` (${tail.join(" · ")})`;
  return s;
}

export { areaText, kbText, pyeongOf, formatWon };

/**
 * 주소(또는 단지명) 하나로 기본 부동산 표시·최근 3개월 실거래·KB시세를 모은다.
 * @param {{address?:string, aptName?:string, area?:number|string, months?:number}} input
 */
export async function profileProperty({ address, aptName, area, floor, months = 3 } = {}) {
  const warnings = [];
  const region = address ? findRegion(address) : null;
  if (address && !region) warnings.push("주소에서 시군구를 확인하지 못해 실거래가를 조회하지 못했습니다.");

  let areaNum = Number(String(area == null ? "" : area).replace(/[^0-9.]/g, "")) || null;
  let areaSource = areaNum ? "입력" : "";

  /* 평형을 고르는 기준은 1년치로 넉넉히 보고(3개월치만 보면 다른 평형이 대표가 됨),
     화면·서식에 싣는 실거래는 요청한 최근 n개월만 잘라 쓴다. */
  const yearWindow = recentMonths(12);
  const window = yearWindow.slice(0, months);
  let rawItems = [];
  let tradeErrors = [];
  if (region) {
    const res = await fetchTrades([region.code], yearWindow, 4);
    rawItems = res.items || [];
    tradeErrors = res.errors || [];
  }

  const umdNm = umdOf(address);
  const jibun = jibunOf(address);
  const guessName = String(aptName || "").trim() || guessComplexName(address);
  const subject = matchSubject(dedupeTrades(rawItems), { aptName: guessName, umdNm, jibun, area: areaNum });

  // 대상 단지가 실거래에서 확인되면 그 이름을 우선 쓴다
  const subjectApt = subject.matched.length ? subject.matched[0].aptNm : "";
  const name = subjectApt || guessName || "";

  if (!areaNum && subject.matched.length) {
    areaNum = mostCommonArea(subject.matched);
    if (areaNum) areaSource = "실거래 최다 평형";
  }

  // 평형을 알면 그 평형대(±10%) 거래만 모은다 — 59㎡와 210㎡를 섞어 평균 내지 않도록
  const sameArea = areaNum
    ? subject.matched.filter((it) => !it.area || similarArea(it.area, areaNum, 0.1, 4))
    : subject.matched;
  const pool = sameArea.length ? sameArea : subject.matched;
  const pool3 = pool.filter((it) => `${it.year}${String(it.month).padStart(2, "0")}` >= window[window.length - 1]);

  const trades3m = summarizeTrades(pool3, window);
  const latest = sortDesc(pool)[0] || null;
  const buildYear =
    (latest && latest.buildYear) ||
    (subject.matched.find((it) => it.buildYear) || {}).buildYear ||
    null;

  // KB부동산 시세
  const kbRes = await lookupKbPrice({ aptName: name, address, umdNm, area: areaNum });
  const kb = kbRes.ok ? kbRes.price : null;
  if (!kbRes.ok) warnings.push(kbRes.message || "KB시세를 가져오지 못했습니다.");

  // KB가 알려 준 전용/공급면적이 있으면 면적 표시에 함께 쓴다
  let supplyM2 = kb && kb.supplyM2 ? kb.supplyM2 : null;
  if (!areaNum && kb && kb.areaM2) {
    areaNum = kb.areaM2;
    areaSource = "KB시세 기준";
  }

  const lot = address || (kb ? kb.address : "");
  const road = kb ? kb.roadAddress : "";
  const households = (kb && (kb.totalHouseholds || kb.households)) || null;

  const property = {
    name,
    address: { lot, road, dong: umdNm, jibun },
    area: {
      m2: areaNum ? Number(areaNum.toFixed(2)) : null,
      pyeong: areaNum ? pyeongOf(areaNum) : "",
      supplyM2: supplyM2 ? Number(supplyM2.toFixed(2)) : null,
      supplyPyeong: supplyM2 ? pyeongOf(supplyM2) : "",
      source: areaSource
    },
    floor: Number(floor) || null,
    /* 준공년도는 KB가 확인해 준 단지 값이 가장 정확하다(실거래의 건축년도는 동명 다른 단지일 수 있다) */
    buildYear: (kb && kb.buildYear) || buildYear || null,
    households,
    trades3m,
    latestTrade: latest
      ? { date: dealDate(latest), price: formatWon(latest.price), area: latest.area, floor: latest.floor }
      : null,
    kb,
    kbNote: kb ? "" : kbRes.message || "KB시세 미제공"
  };

  return {
    property,
    display: {
      title: [name, property.floor ? `${property.floor}층` : ""].filter(Boolean).join(" "),
      area:
        areaText(property.area.m2, property.area.supplyM2) +
        (["실거래 최다 평형", "KB시세 기준"].includes(areaSource) && property.area.m2
          ? ` (${areaSource} · 확인 필요)`
          : ""),
      areaNote:
        property.area.source === "실거래 최다 평형"
          ? "실거래가 가장 많은 평형 기준입니다 — 실제 평형으로 고쳐 주세요"
          : property.area.source === "KB시세 기준"
          ? "KB 대표 평형 기준입니다 — 실제 평형으로 고쳐 주세요"
          : "",
      basic: basicText(property),
      trades3m: tradesText(property.trades3m),
      kb: kbText(kb)
    },
    meta: {
      regionCode: region ? region.code : null,
      regionName: region ? `${region.sido} ${region.name}` : null,
      matchMethods: subject.how || "",
      tradeErrors,
      warnings
    }
  };
}

function basicText(p) {
  const parts = [];
  if (p.address.lot) parts.push(p.address.lot);
  const lot = String(p.address.lot || "").replace(/\s+/g, "");
  if (p.name && !lot.includes(String(p.name).replace(/\s+/g, ""))) parts.push(p.name);
  if (p.floor) parts.push(`${p.floor}층`);
  if (p.buildYear) parts.push(`${p.buildYear}년 준공`);
  if (p.households) parts.push(`${Number(p.households).toLocaleString("ko-KR")}세대`);
  return parts.join(" · ");
}

function tradesText(t) {
  if (!t || !t.count) {
    return t ? `최근 3개월(${t.from}~${t.to}) 국토부 아파트 매매 실거래 없음` : "";
  }
  return `${t.count}건 · ${t.minText} ~ ${t.maxText} (평균 ${t.avgText}) · ${t.from}~${t.to}`;
}
