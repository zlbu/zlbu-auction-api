/* 즐부 물건분석 API
   GET|POST /api/analyze?caseNo=2025타경6271&court=부산지법 동부지원      → 법원 경매 물건분석
   GET|POST /api/analyze?kind=gongmae&q=송파구 아파트                    → 온비드 공매 검색(목록)
   GET|POST /api/analyze?kind=gongmae&no=2024-0100-008372                → 온비드 공매 물건분석
   GET       /api/analyze?kind=gongmae&probe=1                           → 온비드 연동 점검(비밀값 없음)
*/

import { handlePreflight, sendJson } from "./_lib/http.js";
import { analyze } from "./_lib/analyze.js";
import { track } from "./_lib/track.js";
import { normalizeCaseNo, splitItemSuffix } from "./_lib/case.js";
import { findCaseCourt } from "./_lib/court.js";
import { searchOnbid, gongmaeReport, onbidProbe, looksLikeCltrMngNo } from "./_lib/onbid.js";

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  if (req.method !== "GET" && req.method !== "POST") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 또는 POST만 지원합니다." });
  }

  let params = { ...(req.query || {}) };
  if (req.method === "POST" && req.body) {
    const body = typeof req.body === "string" ? safeJson(req.body) : req.body;
    params = { ...params, ...(body || {}) };
  }

  /* ---------------- 온비드 공매 ---------------- */
  const kind = String(params.kind || params.mode || "").trim().toLowerCase();
  if (kind === "gongmae" || kind === "onbid" || params.onbid === "1") {
    return handleGongmae(req, res, params);
  }

  /* 물건번호 — "2026타경219-2"처럼 사건번호에 붙은 접미사가 먼저, 없으면 itemNo 파라미터 */
  const caseInput = String(params.caseNo || params.case || "").trim();
  const caseSplit = splitItemSuffix(caseInput);
  const paramItemNo =
    parseInt(
      String(
        params.itemNo != null ? params.itemNo : params.objNo != null ? params.objNo : params.item || ""
      ).replace(/[^0-9]/g, ""),
      10
    ) || 0;
  const wantItemNo = caseSplit.itemNo || paramItemNo || 1;

  /* ---------------- 낙찰 후 물건 추적 (국토부 매매·전월세) ----------------
     검산도표가 낙찰/매각 뒤 같은 단지·평형·층의 매매와 전월세 계약을 다시 받아 갑니다.
     kind=track&caseNo=2025타경57285&court=…&itemNo=1&after=2026-11-03&price=3200
     물건번호는 "2025타경57285-2" · "물건 2" · itemNo=2 어느 쪽으로 넣어도 같게 봅니다. */
  if (kind === "track") {
    const cn = caseSplit.caseNo ? normalizeCaseNo(caseSplit.caseNo) : "";
    if (!cn) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "CASE_NO_INVALID",
        message: "타경번호 형식을 확인해 주세요. 예: 2025타경57285"
      });
    }
    try {
      /* 법원을 모를 때(court 비움·auto) — 전국 법원에서 사건을 찾아 그 법원으로 추적합니다 */
      let trackCourt = String(params.court || "").trim();
      let autoCourt = null;
      if (!trackCourt || /^(auto|자동|자동검색|전체|all)$/i.test(trackCourt)) {
        const found = await findCaseCourt({ caseNo: cn, itemNo: wantItemNo });
        if (!found.ok || !found.matches.length) {
          return sendJson(req, res, 200, {
            ok: false,
            kind: "track",
            code: found.code || "CASE_NOT_FOUND",
            caseNo: cn,
            itemNo: wantItemNo,
            message: found.message || "전국 법원에서 이 사건을 찾지 못했습니다."
          }, 60);
        }
        autoCourt = {
          court: found.matches[0].court,
          courtShort: found.matches[0].courtShort || "",
          others: found.matches.slice(1).map((m) => ({ court: m.court, address: m.address || m.road || "" })),
          tried: found.tried
        };
        trackCourt = found.matches[0].court;
      }
      const result = await track({
        caseNo: cn,
        court: trackCourt,
        itemNo: wantItemNo,
        after: params.after || params.from || "",
        months: params.months || "",
        price: params.price || params.actual || ""
      });
      if (autoCourt && result && typeof result === "object") {
        result.meta = { ...(result.meta || {}), autoCourt };
      }
      const solid = result?.item && (result.sales?.length || result.recent?.length);
      return sendJson(req, res, 200, result, solid ? 60 * 60 * 3 : 60 * 10);
    } catch (err) {
      return sendJson(req, res, 500, {
        ok: false,
        code: "INTERNAL",
        message: String(err && err.message ? err.message : err)
      });
    }
  }

  const caseNoRaw = caseSplit.caseNo;
  if (!caseNoRaw) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "CASE_NO_REQUIRED",
      message: "타경번호(caseNo)를 넣어 주세요. 예: 2025타경6271"
    });
  }

  const caseNo = normalizeCaseNo(caseNoRaw);
  if (!caseNo) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "CASE_NO_INVALID",
      message: "타경번호 형식을 확인해 주세요. 예: 2025타경6271"
    });
  }

  /* ---------------- 법원 자동 검색 ----------------
     kind=court  → 사건번호만으로 전국 법원을 훑어 법원 후보만 돌려준다(물건분석 없이, 빠르게).
     court=auto  → 찾은 법원으로 바로 물건분석까지. 후보가 여럿이면 고르게 목록을 돌려준다. */
  if (kind === "court" || kind === "courtsearch" || params.findCourt === "1") {
    try {
      const found = await findCaseCourt({ caseNo, itemNo: wantItemNo });
      return sendJson(req, res, 200, found, found.ok ? 60 * 10 : 60);
    } catch (err) {
      return sendJson(req, res, 500, {
        ok: false,
        code: "INTERNAL",
        message: String(err && err.message ? err.message : err)
      });
    }
  }

  const courtRaw = String(params.court || "").trim();
  const wantsAutoCourt = !courtRaw || /^(auto|자동|자동검색|자동\s*검색|전체|all)$/.test(courtRaw.replace(/\s*\(전체\)$/, ""));
  let autoCourt = null;
  if (wantsAutoCourt && (params.auto === "1" || params.auto === "true" || /auto|자동|전체/i.test(courtRaw))) {
    try {
      const found = await findCaseCourt({ caseNo, itemNo: wantItemNo });
      if (!found.ok) return sendJson(req, res, 200, found, 60);
      if (found.matches.length > 1) {
        return sendJson(req, res, 200, {
          ok: false,
          code: "AMBIGUOUS",
          message: `같은 사건번호가 법원 ${found.matches.length}곳에 있습니다 — 물건 주소를 보고 법원을 골라 주세요.`,
          caseNo,
          itemNo: wantItemNo,
          matches: found.matches,
          tried: found.tried
        }, 60);
      }
      autoCourt = { court: found.matches[0].court, tried: found.tried, ms: found.ms };
    } catch (err) {
      return sendJson(req, res, 500, {
        ok: false,
        code: "INTERNAL",
        message: String(err && err.message ? err.message : err)
      });
    }
  }

  try {
    const result = await analyze({
      caseNo,
      court: autoCourt ? autoCourt.court : courtRaw,
      itemNo: wantItemNo,
      address: String(params.address || "").trim(),
      aptName: String(params.aptName || params.name || "").trim(),
      area: params.area || params.size || "",
      skipNearby: params.nearby === "0" || params.nearby === "false",
      debug: params.debug === "1" || params.debug === "true"
    });
    /* 물건번호가 없는 사건 — 화면이 물건 목록에서 다시 고를 수 있게 목록과 함께 돌려 준다 */
    if (result && result.ok === false && result.code === "ITEM_NOT_FOUND") {
      return sendJson(req, res, 404, result, 60);
    }
    /* 법원을 자동으로 찾아 조회했으면 어느 법원이었는지 화면에 알린다 */
    if (autoCourt && result && result.meta) {
      result.meta.autoCourt = autoCourt;
    }
    // 실거래/경매를 제대로 못 채운 응답은 오래 캐시하지 않는다(일시 장애가 6시간 굳지 않도록).
    const solid =
      result?.item && (result.item.trades?.length > 0 || result.item.nearby || result.meta?.courtError === null);
    return sendJson(req, res, 200, result, solid ? 60 * 60 * 6 : 60);
  } catch (err) {
    return sendJson(req, res, 500, {
      ok: false,
      code: "INTERNAL",
      message: String(err && err.message ? err.message : err)
    });
  }
}

/* ---------------------------------------------------------------- 공매 */

async function handleGongmae(req, res, params) {
  const probe = params.probe === "1" || params.probe === "true";
  if (probe) {
    try {
      const result = await onbidProbe();
      return sendJson(req, res, 200, result, 0);
    } catch (err) {
      return sendJson(req, res, 500, {
        ok: false,
        code: "INTERNAL",
        message: String(err && err.message ? err.message : err)
      });
    }
  }

  const no = String(params.no || params.cltrMngNo || params.cltrNo || "").trim();
  const q = String(params.q || params.query || params.keyword || "").trim();
  const debug = params.debug === "1" || params.debug === "true";
  const skipNearby = params.nearby === "0" || params.nearby === "false";

  try {
    /* 물건관리번호(2024-0100-008372)이거나 no 가 있으면 바로 물건분석 */
    if (no || looksLikeCltrMngNo(q)) {
      const result = await gongmaeReport({
        cltrMngNo: no || q,
        pbctCdtnNo: String(params.pbctCdtnNo || params.cdtnNo || "").trim(),
        area: params.area || params.size || "",
        skipNearby,
        debug,
        hint: params.hint && typeof params.hint === "object" ? params.hint : undefined
      });
      if (!result.ok) {
        /* 미등록 물건·키 문제는 화면이 안내를 그대로 보여 줄 수 있게 200 으로 돌려준다 */
        return sendJson(req, res, 200, result, 0);
      }
      const solid = result.item && (result.item.trades?.length > 0 || result.item.nearby);
      return sendJson(req, res, 200, result, solid ? 60 * 30 : 60);
    }

    /* 검색어 없는 호출은 전국 목록을 긁어 오는 셈이라 호출 한도만 축낸다 — 막는다 */
    if (!q && !params.sdm && !params.sggnm && !params.emd) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "QUERY_REQUIRED",
        message: "공매 물건관리번호나 주소·물건명을 넣어 주세요. 예: 송파구 · 2024-0100-008372"
      });
    }

    const search = await searchOnbid({
      q,
      pageNo: params.pageNo || 1,
      numOfRows: params.numOfRows || 20,
      prptDivCd: params.prptDivCd,
      pvctTrgtYn: params.pvctTrgtYn,
      dspsMthodCd: params.dspsMthodCd,
      sdm: params.sdm,
      sggnm: params.sggnm,
      emd: params.emd
    });
    return sendJson(req, res, search.ok ? 200 : 200, search, search.ok ? 60 * 10 : 0);
  } catch (err) {
    return sendJson(req, res, 500, {
      ok: false,
      code: "INTERNAL",
      message: String(err && err.message ? err.message : err)
    });
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
