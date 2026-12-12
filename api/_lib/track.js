/* 즐부 물건분석 API — 낙찰 후 물건 추적 (국토부 매매·전월세 실거래)

   경매로 잡은 물건이 그 뒤 어떻게 됐는지 검산도표에서 바로 보려고 만든 조회입니다.
   · 대상 물건: 법원 경매정보의 단지명·법정동·지번·층·매각기일
   · 매매: 같은 단지(없으면 같은 지번) · 비슷한 면적 · 같은 층, 매각기일 이후 계약
   · 전월세: 같은 조건의 전세/월세 계약 (보증금·월세, 환산보증금은 월세×100 추정)
   국토부 공개 자료에는 동·호수가 없어 '같은 단지·평형·층'까지만 맞출 수 있습니다.
   그 구분을 meta.floorKnown·exactFloor 로 함께 내려 화면이 사실과 추정을 나눠 씁니다. */

import { searchCase, extractCaseInfo } from "./court.js";
import { fetchTrades, fetchRents } from "./rtms.js";
import { findRegion } from "./regions.js";
import { wonToManwon, recentMonths, todaySeoul } from "./format.js";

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

function floorOf(text) {
  const m = String(text || "").match(/(\d{1,3})\s*층/);
  return m ? Number(m[1]) : null;
}

function dongNo(text) {
  const m = String(text || "").match(/(\d{1,4})\s*동(?![가-힣])/);
  return m ? m[1].replace(/^0+(?=.)/, "") : "";
}

function dealDate(it) {
  if (!it.year || !it.month) return "";
  return `${it.year}-${String(it.month).padStart(2, "0")}-${String(it.day || 1).padStart(2, "0")}`;
}

function sortDesc(items) {
  return items.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

/* 가장 많이 나온 면적 — 그 단지·그 동의 주력 평형 */
function mainArea(items) {
  const counts = new Map();
  for (const it of items) {
    if (!it.area) continue;
    const key = Math.round(it.area * 100) / 100;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!counts.size) return null;
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}

/* months 개월 창 — after 가 창 밖이면 그 달까지 넓힌다(최대 24개월) */
function monthsFor(after, months) {
  const want = Math.max(3, Math.min(24, Number(months) || 12));
  if (!after) return recentMonths(want);
  const [y, m] = String(after).split("-").map(Number);
  if (!y || !m) return recentMonths(want);
  const back = (new Date(Date.now() + 9 * 3600 * 1000).getUTCFullYear() - y) * 12 +
    (new Date(Date.now() + 9 * 3600 * 1000).getUTCMonth() + 1 - m);
  return recentMonths(Math.max(want, Math.min(24, back + 2)));
}

export async function track({ caseNo, court, itemNo, after, months, price }) {
  const warnings = [];
  const afterDate = /^\d{4}-\d{2}-\d{2}$/.test(String(after || "")) ? String(after) : "";

  let info = null;
  let courtError = null;
  if (!court) {
    warnings.push("법원명이 없어 법원 경매정보를 조회하지 않았습니다 — 단지명·지번을 못 찾으면 실거래도 맞출 수 없습니다.");
  } else {
    const found = await searchCase({ courtName: court, caseNo });
    if (found.ok) {
      const extracted = extractCaseInfo(found.raw, itemNo || 1);
      /* 없는 물건번호 — 화면이 안내하고 1번으로 슬쩍 바꿔 부르지 않는다 */
      if (!extracted.itemFound && extracted.itemCount > 0) {
        return {
          ok: false,
          kind: "track",
          code: "ITEM_NOT_FOUND",
          message: `이 사건은 물건 ${extracted.itemCount}개입니다. 물건번호 ${itemNo}번은 없습니다 — 1~${extracted.itemCount}번 중에서 골라 주세요.`,
          caseNo,
          court: extracted.info?.court || court,
          itemNo,
          items: extracted.items
        };
      }
      info = extracted.info;
    } else {
      courtError = { code: found.code, message: found.message || "" };
      warnings.push(found.message || "법원 경매정보를 조회하지 못했습니다.");
    }
  }

  const address = info?.road || info?.address || "";
  const aptName = info?.buildingName || "";
  const building = info?.building || "";
  const floor = floorOf(building) ?? floorOf(info?.road || "");
  const dong = dongNo(building);
  const saleDate = info?.saleDate || "";
  /* 매각기일이 아직 앞이면 그 뒤 계약은 있을 수 없다 — 기준일을 비워 최근 계약을 그대로 보여 준다 */
  const afterISO = afterDate || (saleDate && saleDate <= todaySeoul() ? saleDate : "");

  const base = {
    kind: "track",
    item: {
      caseNo: info?.caseNo || caseNo,
      objNo: info?.objNo || 0,
      itemCount: info?.itemCount || 0,
      court: info?.court || court || "",
      name: aptName,
      address,
      building,
      floor,
      dong,
      saleDate,
      status: info?.status || "",
      appraisalManwon: wonToManwon(info?.appraisal),
      minManwon: wonToManwon(info?.minPrice)
    },
    sales: [],
    rents: [],
    recent: []
  };

  const region = address ? findRegion(address) : null;
  if (!region) {
    warnings.push(address ? "주소에서 시군구를 확인하지 못해 실거래를 조회하지 못했습니다." : "주소가 없어 실거래를 조회하지 못했습니다.");
    return { ok: true, ...base, meta: { after: afterISO, months: 0, warnings, courtError, rentError: null, floorKnown: floor != null } };
  }

  const list = monthsFor(afterISO, months);
  /* 전월세는 한 달치로 먼저 확인한다 — 활용신청이 안 된 키면 나머지 11번을 부르지 않는다 */
  const [tradeRes, rentProbe] = await Promise.all([
    fetchTrades([region.code], list, 6),
    fetchRents([region.code], [list[0]], 1)
  ]);
  let rentRes = rentProbe;
  if (rentProbe.ok && !rentProbe.errors?.length && list.length > 1) {
    const rest = await fetchRents([region.code], list.slice(1), 6);
    rentRes = { ok: true, items: [...rentProbe.items, ...rest.items], errors: rest.errors || [] };
  }

  const dedupe = (items, keyOf) => {
    const seen = new Set();
    const out = [];
    for (const it of items) {
      if (it.canceled) continue;
      const key = keyOf(it);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
    }
    return out;
  };

  const tradeAll = dedupe(tradeRes.items || [], (it) => `${it.aptNm}|${it.jibun}|${dealDate(it)}|${it.price}|${it.area}|${it.floor}`);
  const rentAll = dedupe(rentRes.items || [], (it) => `${it.aptNm}|${it.jibun}|${dealDate(it)}|${it.deposit}|${it.monthly}|${it.area}|${it.floor}`);

  /* 단지 맞추기 — 단지명 → 지번 → (법정동 + 유사면적) */
  const targetApt = normalizeName(aptName);
  let scope = "";
  let tradePool = [];
  let rentPool = [];
  if (targetApt) {
    tradePool = tradeAll.filter((it) => normalizeName(it.aptNm) === targetApt);
    rentPool = rentAll.filter((it) => normalizeName(it.aptNm) === targetApt);
    if (tradePool.length || rentPool.length) scope = "같은 단지";
  }
  if (!tradePool.length && !rentPool.length && info?.address) {
    const jibun = (String(info.address).match(/(\d+-\d+|\d+)(?=\s|$)/) || [])[1] || "";
    const umd = (String(info.address).match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
    if (jibun) {
      tradePool = tradeAll.filter((it) => it.jibun === jibun && (!umd || it.umdNm === umd));
      rentPool = rentAll.filter((it) => it.jibun === jibun && (!umd || it.umdNm === umd));
      if (tradePool.length || rentPool.length) scope = "같은 지번";
    }
  }
  if (!tradePool.length && !rentPool.length && address) {
    const umd = (String(address).match(/([가-힣0-9]+동)(?=\s|$|[0-9])/) || [])[1] || "";
    if (umd) {
      tradePool = tradeAll.filter((it) => it.umdNm === umd);
      rentPool = rentAll.filter((it) => it.umdNm === umd);
      if (tradePool.length || rentPool.length) scope = "법정동";
    }
  }

  const area = mainArea(tradePool.length ? tradePool : rentPool);
  const byArea = (items) => (area ? items.filter((it) => similarArea(it.area, area, 0.1, 4)) : items);

  /* 같은 층 우선, 같은 층 계약이 없으면 층까지는 못 맞춘 것으로 표시하고 평형만 맞춘다 */
  const pickFloor = (items) => {
    if (floor == null) return { list: items, exactFloor: false };
    const same = items.filter((it) => Number(it.floor) === Number(floor));
    if (same.length) return { list: same, exactFloor: true };
    return { list: items, exactFloor: false };
  };

  const tradeArea = byArea(tradePool);
  const rentArea = byArea(rentPool);
  const tradePick = pickFloor(tradeArea);
  const rentPick = pickFloor(rentArea);

  const toSale = (it) => ({
    date: dealDate(it),
    manwon: it.price,
    area: it.area,
    floor: it.floor || null,
    dong: it.aptDong || "",
    exactFloor: floor != null && Number(it.floor) === Number(floor),
    diffManwon: Number(price) > 0 && Number(price) ? Number(it.price) - Number(price) : null
  });

  const toRent = (it) => ({
    date: dealDate(it),
    kind: it.contractType || (it.monthly ? "월세" : "전세"),
    depositManwon: it.deposit,
    monthlyManwon: it.monthly,
    convertManwon: it.deposit + (it.monthly || 0) * 100,
    area: it.area,
    floor: it.floor || null,
    dong: it.aptDong || "",
    exactFloor: floor != null && Number(it.floor) === Number(floor),
    ratio: Number(price) > 0 ? Math.round(((it.deposit + (it.monthly || 0) * 100) / Number(price)) * 100) : null
  });

  const afterKey = afterISO || "";
  const sales = sortDesc(tradePick.list.filter((it) => dealDate(it) && (!afterKey || dealDate(it) >= afterKey)).map(toSale)).slice(0, 8);
  const rents = sortDesc(rentPick.list.filter((it) => dealDate(it) && (!afterKey || dealDate(it) >= afterKey)).map(toRent)).slice(0, 8);
  const recent = sortDesc(tradeArea.map(toSale)).slice(0, 3);

  if (tradeRes.errors?.length) warnings.push("매매 실거래 조회 일부가 지연됐습니다.");
  const rentKeyRejected = (rentRes.errors || []).some((e) => e.code === "KEY_REJECTED");
  if (rentKeyRejected) {
    warnings.push("전월세 실거래는 공공데이터포털 '아파트 전월세 실거래가' 활용신청이 승인된 뒤에 채워집니다.");
  } else if (rentRes.errors?.length) {
    warnings.push("전월세 실거래 조회 일부가 지연됐습니다.");
  }

  return {
    ok: true,
    ...base,
    sales,
    rents,
    recent,
    meta: {
      after: afterDate || afterISO,
      months: list.length,
      scope: `${region.sido} ${region.name} · ${scope || "일치하는 단지 없음"}`,
      area,
      floorKnown: floor != null,
      exactFloor: tradePick.exactFloor || rentPick.exactFloor,
      tradeError: tradeRes.errors?.length ? tradeRes.errors[0] : null,
      rentError: rentRes.errors?.length ? rentRes.errors[0] : null,
      rentOk: !rentKeyRejected && rentRes.ok !== false && !rentRes.errors?.length,
      rentKeyRejected,
      warnings,
      courtError,
      updatedAt: todaySeoul()
    }
  };
}
