/* 즐부 물건분석 API — GET /api/analyze?caseNo=2025타경6271&court=부산지법 동부지원 */

import { handlePreflight, sendJson } from "./_lib/http.js";
import { analyze } from "./_lib/analyze.js";
import { normalizeCaseNo } from "./_lib/case.js";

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

  const caseNoRaw = String(params.caseNo || params.case || "").trim();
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

  try {
    const result = await analyze({
      caseNo,
      court: String(params.court || "").trim(),
      itemNo: params.itemNo || params.objNo || params.item || "",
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

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
