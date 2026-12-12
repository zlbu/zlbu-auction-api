/* 즐부 물건분석 API — GET /api/probe : 외부 연동 상태 진단 (공공데이터 · 대법원)
 *
 * Vercel Hobby 플랜의 함수 12개 제한 때문에 api/trades.js 가 ?probe=1 로 넘겨받아 실행한다.
 * 공개 주소(/api/probe)는 vercel.json 의 rewrite 가 유지한다.
 */

import { handlePreflight, sendJson } from "./http.js";
import { fetchMonth, serviceKey } from "./rtms.js";
import { datasetStatus } from "./rtms-types.js";
import { searchCase } from "./court.js";
import { todaySeoul, recentMonths } from "./format.js";

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  const caseNo = String(req.query?.caseNo || "2025타경6271");
  const court = String(req.query?.court || "부산지법 동부지원");
  const lawdCd = String(req.query?.lawdCd || "26350"); // 부산 해운대구
  const ym = String(req.query?.ym || recentMonths(2)[1]);

  const report = {
    ok: true,
    at: new Date().toISOString(),
    todaySeoul: todaySeoul(),
    region: process.env.VERCEL_REGION || process.env.AWS_REGION || "unknown",
    key: serviceKey() ? `set(${serviceKey().length} chars)` : "missing",
    dataGoKr: null,
    court: null
  };

  if (serviceKey()) {
    const r = await fetchMonth(lawdCd, ym, { endpoint: "dev" });
    report.dataGoKr = {
      ok: r.ok,
      code: r.code,
      message: r.message || "",
      count: (r.items || []).length,
      sample: (r.items || [])[0] || null
    };
    if (!r.ok) {
      const classic = await fetchMonth(lawdCd, ym, { endpoint: "classic" });
      report.dataGoKr.classic = { ok: classic.ok, code: classic.code, message: classic.message || "", count: (classic.items || []).length };
    }
    /* 물건 종류별 실거래 데이터셋(연립·다세대·오피스텔·단독·상업업무용·토지) 활용신청 상태 */
    if (req.query?.datasets !== "0") {
      report.datasets = await datasetStatus(lawdCd, ym);
    }
  }

  const c = await searchCase({ courtName: court, caseNo });
  report.court = c.ok
    ? {
        ok: true,
        topKeys: Object.keys(c.raw || {}).slice(0, 20),
        preview: JSON.stringify(c.raw).slice(0, 1200)
      }
    : { ok: false, code: c.code, message: c.message || "", attempts: (c.attempts || []).slice(0, 3) };

  report.ok = Boolean(report.dataGoKr?.ok || report.court?.ok);
  return sendJson(req, res, 200, report, 0);
}
