/* 즐부 물건분석 API — 분석 오케스트레이션 (경매사건 + 실거래가 + 주변시세) */

import { searchCase, extractCaseInfo, COURT_DEEP_LINK } from "./court.js";
import { fetchTrades } from "./rtms.js";
import { fetchTypeMonth, fetchTypeTrades, datasetOf } from "./rtms-types.js";
import { findRegion, nearbyRegions } from "./regions.js";
import { formatWon, formatArea, wonToManwon, recentMonths, todaySeoul, dotDate } from "./format.js";
import { lookupKbPrice } from "./kb.js";
import { kbText, areaText } from "./property.js";
import { inferAreaFromTrades, dongOf } from "./pricing.js";

const NEARBY_MONTHS = 6;
const NEARBY_REGIONS = 6;

/** 건물명이 없는 물건(토지·나대지)의 제목 — "동외동 59-16 토지" 처럼 주소+종류로 */
function subjectTitle(courtInfo, address) {
  const type = String(courtInfo?.listType || "");
  if (!/토지|건물/.test(type)) return type;
  const src = String(address || "");
  const umd = (src.match(/([가-힣0-9]+[동리읍면])(?=\s|$|[0-9])/) || [])[1] || "";
  const jibun = (src.match(/(\d+(?:-\d+)?)(?=\s|$)/) || [])[1] || "";
  const head = [umd, jibun].filter(Boolean).join(" ");
  return head ? `${head} ${type}` : type;
}

/** 물건 종류(법원 물건용도·이름) → 국토부 실거래 데이터셋 키 */
function detectMarketKind(courtInfo, address, aptName) {
  const use = String(courtInfo?.useName || "");
  const listType = String(courtInfo?.listType || "");
  const name = String(aptName || courtInfo?.buildingName || courtInfo?.building || "");
  if (/오피스텔/.test(use) || /오피스텔/.test(name)) return "offi";
  if (/아파트/.test(use) || /아파트/.test(name)) return "apt";
  if (/연립|다세대|빌라/.test(use) || /빌라|연립|다세대/.test(name)) return "rh";
  if (/단독|다가구/.test(use)) return "sh";
  if (/토지|임야/.test(use) || /^토지$/.test(listType)) return "land";
  if (/상가|업무|공장/.test(use)) return "nrg";
  if (listType === "건물" || listType === "기타") return "nrg";
  if (/근린|상가|지식산업|공장|창고/.test(name)) return "nrg";
  return "apt";
}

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

/** 단지명/지번/법정동 순으로 대상 물건의 실거래를 골라낸다. */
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

/** 이해관계인 구분(법원 자료)으로 권리관계 단서를 만든다. */
function rightsNotes(intrpsTypes = []) {
  const notes = [];
  const map = {
    가압류권자: "가압류권자",
    가처분권자: "가처분권자",
    근저당권자: "근저당권자",
    저당권자: "저당권자",
    배당요구권자: "배당요구권자",
    임차인: "임차인",
    교부권자: "교부권자(조세·국민건강보험 등)"
  };
  for (const [key, label] of Object.entries(map)) {
    if (intrpsTypes.includes(key)) notes.push(`${label} 있음`);
  }
  return notes;
}

/**
 * 물건분석 메인.
 * @param {{caseNo:string, court?:string, address?:string, aptName?:string, area?:number|string,
 *          itemNo?:number|string, skipNearby?:boolean, debug?:boolean}} input
 */
export async function analyze(input) {
  const caseNo = String(input.caseNo || "").trim();
  const itemNo = Number(String(input.itemNo == null ? "" : input.itemNo).replace(/[^0-9]/g, "")) || 0;
  const warnings = [];
  let courtInfo = null;
  let courtItems = [];
  let courtError = null;
  let courtRaw;

  if (input.court) {
    const courtResult = await searchCase({ courtName: input.court, caseNo });
    if (courtResult.ok) {
      const extracted = extractCaseInfo(courtResult.raw, itemNo || 1);
      courtItems = extracted.items || [];
      if (!extracted.itemFound && extracted.itemCount > 0) {
        /* 물건번호가 틀림 — 화면이 물건 선택지를 보여 줄 수 있게 목록을 같이 돌려 준다 */
        return {
          ok: false,
          code: "ITEM_NOT_FOUND",
          message: `이 사건은 물건 ${
            extracted.itemCount
          }개입니다. 물건번호 ${itemNo}번은 없습니다 — 1~${extracted.itemCount}번 중에서 골라 주세요.`,
          caseNo,
          court: extracted.info?.court || input.court || "",
          itemNo,
          items: courtItems
        };
      }
      courtInfo = extracted.info;
      if (input.debug) courtRaw = courtResult.raw;
    } else {
      courtError = { code: courtResult.code, message: courtResult.message || "" };
    }
  } else {
    warnings.push("법원명이 없어 대법원 경매정보는 조회하지 않았습니다.");
  }

  const address = input.address || courtInfo?.address || courtInfo?.road || "";
  const aptName = input.aptName || courtInfo?.buildingName || "";
  const umdNmOfAddress = (String(address).match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
  let area = Number(String(input.area || "").replace(/[^0-9.]/g, "")) || null;
  let areaSource = area ? "입력" : "";

  const region = address ? findRegion(address) : null;
  if (address && !region) warnings.push("주소에서 시군구를 확인하지 못해 실거래가를 조회하지 못했습니다.");
  if (!address) warnings.push("주소가 없어 실거래가를 조회하지 못했습니다.");

  /* ---- 4~7번: 물건 종류를 보고 국토부 실거래 데이터셋을 고른다 ----
     아파트·연립다세대·오피스텔·단독다가구·상업업무용·토지가 각각 다른 오픈API라
     물건 종류에 맞는 데이터셋으로 조회한다. 그 유형의 활용신청이 없는 키면
     같은 유형 거래는 비워 두고(0건으로 단정하지 않고 이유를 남김) 주변 시세만 아파트로 계산한다. */
  const marketKind = detectMarketKind(courtInfo, address, aptName);
  const marketInfo = datasetOf(marketKind);

  let subjectTrades = [];
  let subjectMatched = [];
  let volume12m = null;
  let tradeScope = "";
  let nearby = null;
  let nearbyVolume = null;
  let tradeErrors = [];
  let tradeRequested = 0;
  let marketUsed = marketKind;      /* 실제 거래를 집계한 데이터셋 */
  let nearbyUsed = marketKind;      /* 주변 시세를 집계한 데이터셋 */
  let marketKeyRejected = false;    /* 이 물건 유형의 활용신청이 안 된 키 */
  let typeQueryOk = marketKind === "apt";

  if (region) {
    const months12 = recentMonths(12);
    const months6 = recentMonths(NEARBY_MONTHS);
    const nearbyList = input.skipNearby ? [] : nearbyRegions(region, 50, NEARBY_REGIONS);

    /* 유형 데이터셋이 이 키로 열리는지 한 달치로 먼저 확인한다 —
       안 열리면 12개월·6개월 호출을 36번씩 헛되이 보내지 않는다. */
    if (marketKind !== "apt") {
      const probe = await fetchTypeMonth(marketKind, region.code, months12[0]);
      typeQueryOk = Boolean(probe.ok);
      if (!probe.ok && probe.code === "KEY_REJECTED") marketKeyRejected = true;
      if (!probe.ok) {
        warnings.push(
          `${marketInfo.label} 실거래를 조회하지 못했습니다${probe.code === "KEY_REJECTED"
            ? " — 공공데이터포털에서 이 물건 유형 실거래 API 활용신청이 필요합니다"
            : ` (${probe.message || probe.code})`}`
        );
      }
    }

    if (typeQueryOk) {
      const subjectRes = marketKind === "apt"
        ? await fetchTrades([region.code], months12, 4)
        : await fetchTypeTrades(marketKind, [region.code], months12, 4);
      tradeErrors = subjectRes.errors || [];
      tradeRequested = subjectRes.requested || 0;
      if (marketKind !== "apt" && subjectRes.keyRejected) {
        marketKeyRejected = true;
        typeQueryOk = false;
      } else {
        const umdNm = (address.match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
        const jibun = (address.match(/(\d+-\d+)(?=\s|$)/) || address.match(/(?<=\s)(\d+)(?=\s|$)/) || [])[1] || "";
        const subject = matchSubjectTrades(dedupeTrades(subjectRes.items), { aptName, umdNm, jibun, area });
        subjectMatched = subject.matched;

        // 전용면적을 모를 때는 같은 단지 — 호수에서 동을 알 수 있으면 그 동 — 실제 거래의 대표 면적을 기준으로 삼는다.
        if (!area && subject.matched.length) {
          const inferred = inferAreaFromTrades(subject.matched, {
            dong: dongOf(courtInfo?.building) || dongOf(address)
          });
          if (inferred) {
            area = inferred.area;
            areaSource = inferred.source;
          }
        }

        /* 최근 계약 5건 — 물건 평형(면적)과 같은 계약을 먼저 보여 준다.
           같은 단지라도 평형이 다르면 가격이 딴판이라, 다른 평형 계약으로 카드를 채우면 물건값을 오해한다. */
        const sameAreaTrades = area
          ? subject.matched.filter((it) => it.area && similarArea(it.area, area, 0.1, 4))
          : [];
        subjectTrades = sortDesc(sameAreaTrades.length >= 2 ? sameAreaTrades : subject.matched)
          .slice(0, 5)
          .map((it) => ({
            date: dealDate(it),
            price: formatWon(it.price),
            area: formatArea(it.area),
            floor: it.floor || null,
            apt: it.aptNm || "",
            memo: [it.jimok, it.buildingType].filter(Boolean).join(" ") || ""
          }));

        const cutoffKey = months12[months12.length - 1];
        volume12m = subject.matched.filter((it) => {
          const key = `${it.year}${String(it.month).padStart(2, "0")}`;
          return key >= cutoffKey;
        }).length;

        tradeScope = subject.how
          ? `${region.sido} ${region.name} · ${subject.how} 기준`
          : `${region.sido} ${region.name} · 일치하는 단지를 찾지 못함`;
      }
    }

    if (!typeQueryOk) {
      marketUsed = "apt";
      tradeScope = `${region.sido} ${region.name} · ${marketInfo.label} 실거래 데이터 없음(활용신청 필요)`;
      volume12m = null; /* 0건으로 단정하지 않는다 — 조회 자체를 못 했으므로 */
    }

    /* 주변 50km 평균가·거래량 — 유형 데이터셋이 열리면 같은 유형으로, 아니면 아파트로 */
    nearbyUsed = marketUsed;
    if (!input.skipNearby) {
      const nearbyCodes = nearbyList.map((r) => r.code);
      let nearbyRes;
      if (nearbyUsed === "apt") {
        nearbyRes = nearbyCodes.length ? await fetchTrades(nearbyCodes, months6, 4) : { items: [], errors: [] };
      } else {
        nearbyRes = nearbyCodes.length
          ? await fetchTypeTrades(nearbyUsed, nearbyCodes, months6, 4)
          : { items: [], errors: [] };
      }

      const nearbyItems = dedupeTrades(nearbyRes.items || []);
      const similar = nearbyItems.filter((it) => (area && nearbyUsed !== "land" && nearbyUsed !== "sh"
        ? similarArea(it.area, area)
        : true));
      const pool = similar.length ? similar : nearbyItems;
      const avgManwon = average(pool.map((it) => it.price));

      nearby = {
        avg: avgManwon ? formatWon(avgManwon) : "",
        count: pool.length,
        scope: nearbyList.length
          ? `반경 50km 내 최근접 ${nearbyList.length}개 시군구(${nearbyList
              .map((r) => r.name)
              .join("·")}) · 최근 ${NEARBY_MONTHS}개월 · ${
              area && nearbyUsed !== "land" && nearbyUsed !== "sh"
                ? `유사면적 ${Math.round(area * 0.8)}~${Math.round(area * 1.2)}㎡`
                : "면적 전체"
            } · ${datasetOf(nearbyUsed).label} 기준`
          : "주변 시군구를 찾지 못했습니다.",
        dataset: nearbyUsed
      };
      nearbyVolume = {
        avg: pool.length ? Number((pool.length / NEARBY_MONTHS).toFixed(1)) : 0,
        months: NEARBY_MONTHS,
        total: pool.length,
        dataset: nearbyUsed
      };
    }
  }

  const appraisalValue = wonToManwon(courtInfo?.appraisal);

  /* 최근 3개월 실거래(국토부) — 물건분석 카드와 대출상담 서식이 함께 씁니다 */
  const months3 = recentMonths(3);
  const cutoff3 = months3[months3.length - 1];
  const matched3 = subjectMatched.filter(
    (it) =>
      `${it.year}${String(it.month).padStart(2, "0")}` >= cutoff3 &&
      (!area || !it.area || similarArea(it.area, area, 0.1, 4))
  );
  const prices3 = matched3.map((it) => it.price).filter((n) => Number(n) > 0);
  const avg3 = prices3.length ? Math.round(prices3.reduce((a, b) => a + b, 0) / prices3.length) : 0;
  const trades3m = {
    from: `${months3[2].slice(0, 4)}.${months3[2].slice(4)}`,
    to: `${months3[0].slice(0, 4)}.${months3[0].slice(4)}`,
    count: prices3.length,
    avg: avg3 ? formatWon(avg3) : "",
    min: prices3.length ? formatWon(Math.min(...prices3)) : "",
    max: prices3.length ? formatWon(Math.max(...prices3)) : "",
    items: sortDesc(matched3).slice(0, 6).map((it) => ({
      date: dealDate(it),
      price: formatWon(it.price),
      area: it.area ? Number(it.area.toFixed(2)) : null,
      floor: it.floor || null
    }))
  };

  /* KB부동산 KB시세 */
  let kb = null;
  let kbNote = "";
  if (aptName || address) {
    const kbRes = await lookupKbPrice({ aptName, address, umdNm: umdNmOfAddress, area });
    if (kbRes.ok) kb = { ...kbRes.price, text: kbText(kbRes.price) };
    else kbNote = kbRes.message || "KB시세를 가져오지 못했습니다.";
  }

  const minPriceValue = wonToManwon(courtInfo?.minPrice);
  const rate =
    appraisalValue && minPriceValue ? Math.round((minPriceValue / appraisalValue) * 100) : null;

  const saleLine = courtInfo?.saleDate
    ? `매각기일 ${dotDate(courtInfo.saleDate)}${courtInfo.saleTime ? ` ${courtInfo.saleTime}` : ""}`
    : "";
  const statusText = [courtInfo?.status, saleLine].filter(Boolean).join(" · ");

  const rights = rightsNotes(courtInfo?.intrpsTypes);
  const depositWon = courtInfo?.minPrice && courtInfo?.depositRate
    ? Math.round((courtInfo.minPrice * courtInfo.depositRate) / 100)
    : 0;

  const item = {
    caseNo: courtInfo?.caseNo || caseNo,
    objNo: courtInfo?.objNo || 0,
    itemCount: courtInfo?.itemCount || 0,
    floor: courtInfo?.floor ?? null,
    dong: courtInfo?.dong || "",
    court: courtInfo?.court || input.court || "",
    name: aptName || courtInfo?.building || subjectTitle(courtInfo, address) || "",
    status: statusText,
    address: {
      road: courtInfo?.road || "",
      lot: courtInfo?.address || address || "",
      building: courtInfo?.building || "",
      area: area ? `${formatArea(area)}${areaSource && areaSource !== "입력" ? ` (${areaSource})` : ""}` : courtInfo?.listType || ""
    },
    rights: {
      base: rights.length ? rights.join(", ") : "",
      baseNote: rights.length
        ? "법원 이해관계인 목록 기준 · 최선순위(말소기준) 권리는 매각물건명세서로 확인"
        : "매각물건명세서·등기부로 최선순위(말소기준) 권리를 확인하세요.",
      deposit: depositWon ? formatWon(wonToManwon(depositWon)) : "",
      depositNote: depositWon
        ? `매수신청보증금(최저가의 ${courtInfo.depositRate}%) · 임차인 보증금은 매각물건명세서 확인`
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
    trades3m,
    kbPrice: kb,
    kbNote,
    volume12m,
    nearby,
    nearbyVolume,
    /* 4~7번이 어느 실거래 데이터셋으로 계산됐는지 — 화면이 그대로 적어 보여 줍니다 */
    market: {
      kind: marketKind,
      label: marketInfo.label,
      unit: marketInfo.unit,
      dataset: marketUsed,
      datasetLabel: datasetOf(marketUsed).label,
      typeMatched: marketUsed === marketKind,
      nearbyDataset: nearbyUsed,
      nearbyLabel: datasetOf(nearbyUsed).label,
      lookup: marketInfo.lookup,
      note: marketKind === "apt"
        ? "같은 단지 최근 계약(면적 함께 표시)"
        : marketInfo.named
        ? `같은 ${marketInfo.unit}명·지번의 최근 계약`
        : "같은 법정동·지번의 최근 계약",
      fallback: nearbyUsed !== marketKind,
      fallbackNote: nearbyUsed !== marketKind
        ? `주변 시세·거래량은 아파트 매매 실거래로 계산했습니다 — ${marketInfo.label} 실거래 활용신청이 승인되면 같은 유형으로 바뀝니다`
        : "",
      /* 이 물건 유형 실거래를 아예 조회하지 못한 경우(활용신청 전) */
      typeUnavailable: marketKind !== "apt" && marketKeyRejected,
      needApply: marketKind !== "apt" && marketKeyRejected
        ? { label: marketInfo.label, url: marketInfo.applyUrl || "https://www.data.go.kr" }
        : null
    },
    registry: [
      ...(courtInfo?.claimAmount
        ? [`청구금액 ${formatWon(wonToManwon(courtInfo.claimAmount))} (법원 자료)`]
        : []),
      ...rights.map((r) => `법원 이해관계인 목록에 '${r.replace(/\s*있음$/, "")}'이(가) 있습니다.`),
      courtInfo ? "등기상 특이사항은 인터넷등기소(IROS) 등기사항전부증명서에서 확인하세요." : ""
    ].filter(Boolean),
    updatedAt: todaySeoul()
  };

  return {
    ok: true,
    item,
    items: courtItems,
    meta: {
      source: `대법원 법원경매정보 + 국토교통부 ${datasetOf(marketUsed).label} 실거래가`,
      market: {
        requested: marketKind,
        requestedLabel: marketInfo.label,
        used: marketUsed,
        usedLabel: datasetOf(marketUsed).label,
        nearby: nearbyUsed,
        keyRejected: marketKeyRejected
      },
      regionCode: region?.code || null,
      regionName: region ? `${region.sido} ${region.name}` : null,
      tradeScope,
      tradeErrors,
      tradeRequested: tradeRequested,
      courtError,
      courtLink: COURT_DEEP_LINK,
      warnings,
      caseRaw: courtRaw
    }
  };
}
