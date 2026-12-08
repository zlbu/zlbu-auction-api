/* 즐부 물건분석 API — GET /api/trades?lawdCd=26350&ym=202611 : 원본 실거래가 조회(디버그/확인용) */

import { handlePreflight, sendJson } from "./_lib/http.js";
import { fetchMonth, serviceKey } from "./_lib/rtms.js";
import { regionByCode } from "./_lib/regions.js";
import { recentMonths } from "./_lib/format.js";
import probe from "./_lib/probe.js";

export default async function handler(req, res) {
  /* /api/probe → vercel.json rewrite 로 ?probe=1 이 붙어 들어온다(Hobby 함수 12개 제한) */
  if (req.query && (req.query.probe === "1" || req.query.probe === "true")) {
    return probe(req, res);
  }

  if (handlePreflight(req, res)) return;

  const lawdCd = String(req.query?.lawdCd || "").trim();
  const ym = String(req.query?.ym || recentMonths(1)[0]);
  if (!/^\d{5}$/.test(lawdCd)) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "LAWD_CD_REQUIRED",
      message: "lawdCd(법정동코드 앞 5자리)를 넣어 주세요. 예: 26350(부산 해운대구)"
    });
  }
  if (!/^\d{6}$/.test(ym)) {
    return sendJson(req, res, 400, { ok: false, code: "YM_INVALID", message: "ym은 YYYYMM 형식입니다." });
  }

  if (!serviceKey()) {
    return sendJson(req, res, 503, {
      ok: false,
      code: "NO_KEY",
      message: "DATA_GO_KR_SERVICE_KEY 환경변수가 설정되지 않았습니다."
    });
  }

  const result = await fetchMonth(lawdCd, ym);
  const items = (result.items || []).slice(0, Number(req.query?.limit || 50));
  return sendJson(req, res, 200, {
    ok: result.ok,
    code: result.code,
    message: result.message || "",
    region: regionByCode(lawdCd),
    ym,
    count: result.items ? result.items.length : 0,
    items
  }, 60 * 60);
}
