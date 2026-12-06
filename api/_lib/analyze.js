/* 즐부 물건분석 API — 분석 오케스트레이션 (경매사건 + 실거래가 + 주변시세) */

import { searchCase, extractCaseInfo, COURT_DEEP_LINK } from "./court.js";
import { fetchTrades } from "./rtms.js";
import { findRegion, nearbyRegions, distanceKm } from "./regions.js";
import { formatWon, formatArea, formatDate, parseWon, wonToManwon, recentMonths, todaySeoul, dotDate } from "./format.js";

const NEARBY_MONTHS = 6;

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

function dealDate(item) {
  return `${item.year}-${String(item.month).padStart(2, "0")}-${String(item.day).padStart(2, "0")}`;
}

function dedupeTrades(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (item.canceled) continue;
    if (!item.price || !item.year || !item.month) continue;
    const key = `${item.aptNm}|${item.umdNm}|${item.jibun}|${item.year}-${item.month}-${item.day}|${item.price}|${item.area}`;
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

/** 단지/지번/동 단위로 대상 물건의 실거래를 골라낸다. */
function matchSubjectTrades(items, { aptName, umdNm, jibun, area }) {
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
  if (!matched.length && aptKey) {
    matched = items.filter((it) => normalizeName(it.aptNm).includes(aptKey) || aptKey.includes(normalizeName(it.aptNm)));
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

/** 경매 응답에서 특이사항 키워드를 찾는다. */
function registryFlags(flatKeys, raw) {
  const text = JSON.stringify(raw || {});
  const flags = [];
  const map = [
    ["유치권", "유치권 신고/주장"],
    ["법정지상권", "법정지상권 성립 여지"],
    ["지상권", "지상권 설정"],
    ["가압류", "가압류"],
    ["가처분", "가처분"],
    ["근저당", "근저당권"],
    ["임차권등기", "임차권등기명령"],
    ["경매개시결정", "경매개시결정"],
    ["배당요구", "배당요구 종기"],
    ["분묘", "분묘기지권"]
  ];
  for (const [needle, label] of map) {
    if (text.includes(needle)) flags.push(label);
  }
  return { flags, keyCount: flatKeys.length };
}

/**
 * 물건분석 메인.
 * @param {{caseNo:string, court?:string, address?:string, aptName?:string, area?:number|string, skipNearby?:boolean, debug?:boolean}} input
 */
export async function analyze(input) {
  const caseNo = String(input.caseNo || "").trim();
  const warnings = [];
  let courtResult = null;
  let courtInfo = null;
  let courtError = null;

  if (input.court) {
    courtResult = await searchCase({ courtName: input.court, caseNo });
    if (courtResult.ok) {
      const extracted = extractCaseInfo(courtResult.raw);
      courtInfo = extracted.info;
      courtInfo._flatKeys = extracted.flatKeys;
    } else {
      courtError = { code: courtResult.code, message: courtResult.message || "" };
    }
  } else {
    warnings.push("법원명이 없어 대법원 경매정보는 조회하지 않았습니다.");
  }

  const address = input.address || courtInfo?.address || courtInfo?.roadAddress || "";
  const aptName = input.aptName || courtInfo?.caseName || "";
  const area = Number(String(input.area || courtInfo?.area || "").replace(/[^0-9.]/g, "")) || null;

  const region = findRegion(address);
  if (!region) warnings.push("주소에서 시군구를 확인하지 못해 실거래가를 조회하지 못했습니다.");

  let subjectTrades = [];
  let volume12m = null;
  let tradeScope = "";
  let nearby = null;
  let nearbyVolume = null;
  let tradeErrors = [];

  if (region) {
    const months12 = recentMonths(12);
    const months6 = recentMonths(NEARBY_MONTHS);
    const nearbyList = input.skipNearby ? [] : nearbyRegions(region, 50, 6);

    const [subjectRes, nearbyRes] = await Promise.all([
      fetchTrades([region.code], months12, 10),
      nearbyList.length
        ? fetchTrades(
            nearbyList.map((r) => r.code),
            months6,
            10
          )
        : Promise.resolve({ items: [], errors: [] })
    ]);

    tradeErrors = subjectRes.errors || [];

    const umdNm = (address.match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
    const jibun = (address.match(/(\d+-\d+|\d+)(?=\s|$)/) || [])[1] || "";
    const subject = matchSubjectTrades(dedupeTrades(subjectRes.items), { aptName, umdNm, jibun, area });

    subjectTrades = sortDesc(subject.matched).slice(0, 5).map((it) => ({
      date: dealDate(it),
      price: formatWon(it.price),
      area: formatArea(it.area),
      floor: it.floor || null,
      apt: it.aptNm || ""
    }));

    const cutoff = recentMonths(12).slice(-12);
    const cutoffKey = cutoff[cutoff.length - 1];
    const volumeItems = subject.matched.filter((it) => {
      const key = `${it.year}${String(it.month).padStart(2, "0")}`;
      return key >= cutoffKey;
    });
    volume12m = volumeItems.length;
    tradeScope = subject.how
      ? `${region.sido} ${region.name} · ${subject.how} 기준`
      : `${region.sido} ${region.name} · 일치하는 단지를 찾지 못함`;

    if (!input.skipNearby) {
      const nearbyItems = dedupeTrades(nearbyRes.items || []);
      const similar = nearbyItems.filter((it) => (area ? similarArea(it.area, area) : true));
      const pool = similar.length ? similar : nearbyItems;
      const avgManwon = average(pool.map((it) => it.price));
      const monthsCovered = NEARBY_MONTHS;
      const monthlyAvg = pool.length ? Number((pool.length / monthsCovered).toFixed(1)) : 0;

      nearby = {
        avg: avgManwon ? formatWon(avgManwon) : "",
        count: pool.length,
        scope: nearbyList.length
          ? `반경 50km 내 최근접 ${nearbyList.length}개 시군구(${nearbyList
              .map((r) => r.name)
              .join("·")}) · 최근 ${monthsCovered}개월 · 유사면적 ${area ? `${Math.round(area * 0.8)}~${Math.round(area * 1.2)}㎡` : "전체"}`
          : "주변 시군구를 찾지 못했습니다."
      };
      nearbyVolume = { avg: monthlyAvg, months: monthsCovered, total: pool.length };
    }
  }

  const appraisalValue = wonToManwon(courtInfo?.appraisal);
  const minPriceValue = wonToManwon(courtInfo?.minPrice);
  const rate = appraisalValue && minPriceValue ? Math.round((minPriceValue / appraisalValue) * 100) : null;
  const flags = courtInfo ? registryFlags(courtInfo._flatKeys || [], courtResult?.raw).flags : [];

  const item = {
    caseNo,
    court: input.court || courtInfo?.court || "",
    name: aptName || courtInfo?.caseName || "",
    status: courtInfo?.status || "",
    address: {
      road: courtInfo?.roadAddress || "",
      lot: address || courtInfo?.address || "",
      building: courtInfo?.buildNo || "",
      area: area ? `${formatArea(area)}${courtInfo?.useName ? ` · ${courtInfo.useName}` : ""}` : courtInfo?.useName || ""
    },
    rights: {
      base: courtInfo?.baseRight || "",
      baseNote: courtInfo?.baseRight
        ? "매각물건명세서 기준"
        : "매각물건명세서·등기부로 최선순위(말소기준) 권리를 확인하세요.",
      deposit: courtInfo?.deposit ? formatWon(wonToManwon(courtInfo.deposit)) : "",
      depositNote: courtInfo?.deposit
        ? "임차인 보증금(법원 자료 기준) · 인수 여부는 배당요구·대항력 확인 필요"
        : "임차인 보증금은 매각물건명세서·현황조사서에서 확인하세요.",
      assume: "",
      assumeNote: "인수되는 권리(대항력 임차인·유치권 등)는 매각물건명세서 기준으로 확인하세요."
    },
    appraisal: {
      value: appraisalValue ? formatWon(appraisalValue) : "",
      minPrice: minPriceValue ? formatWon(minPriceValue) : "",
      rate: rate ? `${rate}%` : ""
    },
    trades: subjectTrades,
    volume12m,
    nearby,
    nearbyVolume,
    registry: [
      ...flags.map((f) => `법원 자료에 '${f}' 관련 기재가 있습니다.`),
      courtInfo ? "등기상 특이사항은 인터넷등기소(IROS) 등기사항전부증명서에서 확인하세요." : ""
    ].filter(Boolean),
    updatedAt: todaySeoul()
  };

  return {
    ok: true,
    item,
    meta: {
      source: "대법원 법원경매정보 + 국토교통부 아파트 매매 실거래가",
      regionCode: region?.code || null,
      regionName: region ? `${region.sido} ${region.name}` : null,
      tradeScope,
      tradeErrors,
      courtError,
      courtLink: COURT_DEEP_LINK,
      warnings,
      caseRaw: input.debug && courtResult?.ok ? courtResult.raw : undefined
    }
  };
}
