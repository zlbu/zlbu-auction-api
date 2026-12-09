/* 즐부 물건분석 API — GET /api/property
   ------------------------------------------------------------------
   대출상담 서식용 '기본 부동산 표시' 조회.
     · q 가 타경번호면  → 대법원 경매정보로 주소·건물명·감정가를 먼저 받고
     · q 가 주소/단지명이면 → 그대로 국토부 실거래가 + KB부동산 시세를 조회
   응답에는 면적(전용·공급)·준공년도·세대수·최근 3개월 실거래·KB시세가 들어갑니다.

   한 사건에 물건이 여러 개면 itemNo(물건번호, 기본 1)로 그 물건의 주소·감정가·최저가를 뽑습니다.
   q 끝에 "-2"·"물건2"를 붙여도 같은 뜻입니다.

   예)
     /api/property?q=2025타경6271&court=부산지법 동부지원
     /api/property?q=2024타경6934&court=수원지법 여주지원&itemNo=2
     /api/property?q=2024타경6934-2&court=수원지법 여주지원
     /api/property?q=남양주시 호평동 호평파라곤
     /api/property?q=경기도 남양주시 천마산로 65
*/

import { handlePreflight, sendJson } from "./_lib/http.js";
import { normalizeCaseNo, looksLikeCaseNo, splitItemSuffix } from "./_lib/case.js";
import { searchCase, extractCaseInfo } from "./_lib/court.js";
import { profileProperty, formatWon } from "./_lib/property.js";
import { wonToManwon } from "./_lib/format.js";

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;
  if (req.method !== "GET" && req.method !== "POST") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 또는 POST만 지원합니다." });
  }

  const params = { ...(req.query || {}) };
  if (req.method === "POST" && req.body) {
    const body = typeof req.body === "string" ? safeJson(req.body) : req.body;
    Object.assign(params, body || {});
  }

  /* "2024타경6934-2" 처럼 뒤에 붙은 물건번호는 사건번호에서 떼어 물건번호로 씁니다 */
  const qSplit = splitItemSuffix(String(params.q || params.address || params.caseNo || "").trim());
  const q = qSplit.caseNo;
  const court = String(params.court || "").trim();
  const areaInput = String(params.area || params.size || "").trim();
  const paramItemNo =
    parseInt(
      String(
        params.itemNo != null ? params.itemNo : params.objNo != null ? params.objNo : params.item || ""
      ).replace(/[^0-9]/g, ""),
      10
    ) || 0;

  if (!q) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "QUERY_REQUIRED",
      message: "타경번호 또는 주소를 넣어 주세요. 예: 2025타경6271 / 남양주시 호평동 호평파라곤"
    });
  }

  const isCase = looksLikeCaseNo(q);
  /* 물건번호: 입력한 "-2" 접미사 > 넘겨받은 itemNo > 기본 1번 */
  const itemNo = (isCase ? qSplit.itemNo : 0) || paramItemNo || 1;
  let caseInfo = null;
  let caseItems = [];
  let caseItemCount = 0;
  let caseError = null;
  let caseNo = "";

  if (isCase) {
    caseNo = normalizeCaseNo(q);
    if (!caseNo) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "CASE_NO_INVALID",
        message: "타경번호 형식을 확인해 주세요. 예: 2025타경6271"
      });
    }
    if (!court) {
      return sendJson(req, res, 200, {
        ok: false,
        code: "COURT_REQUIRED",
        message: "타경번호로 조회하려면 법원을 함께 골라 주세요. (물건분석 탭의 법원 선택이 그대로 쓰입니다)",
        caseNo
      });
    }
    try {
      const r = await searchCase({ courtName: court, caseNo });
      if (r.ok) {
        const extracted = extractCaseInfo(r.raw, itemNo);
        caseItems = extracted.items || [];
        caseItemCount = extracted.itemCount || 0;
        if (!extracted.itemFound && caseItemCount > 0) {
          /* 없는 물건번호 — 화면이 물건 선택지를 보여 줄 수 있게 목록을 같이 돌려 준다 */
          return sendJson(
            req,
            res,
            200,
            {
              ok: false,
              code: "ITEM_NOT_FOUND",
              message: `이 사건은 물건 ${caseItemCount}개입니다. 물건번호 ${itemNo}번은 없습니다 — 1~${caseItemCount}번 중에서 골라 주세요.`,
              caseNo,
              court: extracted.info?.court || court,
              itemNo,
              items: caseItems
            },
            60
          );
        }
        caseInfo = extracted.info;
      } else caseError = { code: r.code, message: r.message || "" };
    } catch (err) {
      caseError = { code: "INTERNAL", message: String(err && err.message ? err.message : err) };
    }
    if (!caseInfo) {
      return sendJson(
        req,
        res,
        200,
        {
          ok: false,
          code: caseError?.code || "NOT_FOUND",
          message: courtErrorMessage(caseError),
          caseNo,
          meta: { courtError: caseError, courtLink: "https://www.courtauction.go.kr/" }
        },
        60
      );
    }
  }

  const address =
    (caseInfo && (caseInfo.address || caseInfo.road)) || (isCase ? "" : q);
  const aptName = (caseInfo && caseInfo.buildingName) || "";
  // 경매 물건 표시에 "105동 18층1801호" 처럼 층이 있으면 그 층을 서식에 남긴다
  const floorMatch = String((caseInfo && (caseInfo.building || caseInfo.listType)) || "").match(/(\d{1,3})층/);
  const floor = floorMatch ? floorMatch[1] : "";

  let prof;
  try {
    prof = await profileProperty({ address, aptName, area: areaInput, floor });
  } catch (err) {
    return sendJson(req, res, 500, {
      ok: false,
      code: "INTERNAL",
      message: String(err && err.message ? err.message : err)
    });
  }

  const p = prof.property;
  if (caseInfo) {
    if (caseInfo.address) p.address.lot = caseInfo.address;
    if (caseInfo.road) p.address.road = caseInfo.road;
    if (caseInfo.building) p.address.building = caseInfo.building;
    if (!p.name && caseInfo.buildingName) p.name = caseInfo.buildingName;
  }

  const display = { ...prof.display };
  if (caseInfo) {
    display.title = [caseInfo.buildingName, p.floor ? `${p.floor}층` : ""].filter(Boolean).join(" ") || p.name;
    display.basic = caseBasic(caseInfo, p);
  }

  const solid = Boolean(p.name || p.trades3m.count || p.kb || caseInfo);
  return sendJson(
    req,
    res,
    200,
    {
      ok: true,
      query: q,
      source: caseInfo ? "case" : "address",
      case: caseInfo
        ? {
            caseNo: caseInfo.caseNo || caseNo,
            court: caseInfo.court || court,
            objNo: caseInfo.objNo || itemNo,
            itemCount: caseItemCount || 1,
            items: caseItems,
            name: caseInfo.buildingName || "",
            address: { lot: caseInfo.address || "", road: caseInfo.road || "", building: caseInfo.building || "" },
            appraisal: {
              value: caseInfo.appraisal ? formatWon(wonToManwon(caseInfo.appraisal)) : "",
              minPrice: caseInfo.minPrice ? formatWon(wonToManwon(caseInfo.minPrice)) : "",
              rate:
                caseInfo.appraisal && caseInfo.minPrice
                  ? `${Math.round((caseInfo.minPrice / caseInfo.appraisal) * 100)}%`
                  : "",
              depositRate: caseInfo.depositRate || 0
            },
            status: caseInfo.status || "",
            saleDate: caseInfo.saleDate || ""
          }
        : null,
      property: p,
      display,
      meta: { ...prof.meta, caseError }
    },
    solid ? 60 * 30 : 60
  );
}

function caseBasic(info, p) {
  const parts = [];
  const push = (v) => {
    const s = String(v || "").replace(/\s+/g, "");
    if (!s) return;
    if (parts.some((x) => x.replace(/\s+/g, "").includes(s) || s.includes(x.replace(/\s+/g, "")))) return;
    parts.push(v);
  };
  push(info.address);
  push(info.building);
  if (p.floor) push(`${p.floor}층`);
  if (p.buildYear) push(`${p.buildYear}년 준공`);
  if (p.households) push(`${Number(p.households).toLocaleString("ko-KR")}세대`);
  if (info.appraisal) push(`감정가 ${formatWon(wonToManwon(info.appraisal))}`);
  if (info.minPrice) push(`최저가 ${formatWon(wonToManwon(info.minPrice))}`);
  return parts.join(" · ");
}

function courtErrorMessage(err) {
  const map = {
    NOT_FOUND: "대법원 경매정보에서 이 사건을 찾지 못했습니다.",
    COURT_NOT_FOUND: "법원명을 확인하지 못해 대법원 경매정보를 조회하지 못했습니다.",
    IP_BLOCKED: "대법원 서버가 잠시 조회를 막고 있습니다. 몇 분 뒤 다시 시도해 주세요.",
    COURT_ERROR: "대법원 경매정보가 오류를 돌려주었습니다.",
    NETWORK: "대법원 경매정보 응답이 지연되고 있습니다.",
    BAD_RESPONSE: "대법원 응답을 해석하지 못했습니다."
  };
  return (err && map[err.code]) || (err && err.message) || "사건을 조회하지 못했습니다.";
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
