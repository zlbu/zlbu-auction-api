/* 즐부 물건분석 API — /api/probe-court : 대법원 사건검색 요청 형식 실측용 (임시 진단 엔드포인트) */

import { handlePreflight, sendJson, fetchText } from "./_lib/http.js";

const BASE = "https://www.courtauction.go.kr";
const PAGE = `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ159M00.xml`;
const URL_SEARCH = `${BASE}/pgj/pgj15A/selectAuctnCsSrchRslt.on`;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function short(text, n = 400) {
  return String(text || "").replace(/\s+/g, " ").slice(0, n);
}

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  const caseNo = String(req.query?.caseNo || "2025타경6271");
  const court = String(req.query?.court || "부산지법 동부지원");

  // 1) 세션 쿠키 확보 시도
  let cookie = "";
  let pageStatus = 0;
  try {
    const page = await fetchText(PAGE, { headers: { "User-Agent": UA, Accept: "text/html" } }, 15000);
    pageStatus = page.status;
    const cookies = page.headers.getSetCookie ? page.headers.getSetCookie() : [];
    cookie = cookies.map((c) => c.split(";")[0]).join("; ");
  } catch (err) {
    pageStatus = -1;
  }

  const payloads = [
    ["A_dma", { dma_srchCsDtlInf: { cortOfcCd: court, csNo: caseNo } }],
    ["B_datamap", { dataMap: { cortOfcCd: court, csNo: caseNo } }],
    ["C_flat", { cortOfcCd: court, csNo: caseNo }],
    ["D_wrap", { data: { dma_srchCsDtlInf: { cortOfcCd: court, csNo: caseNo } } }],
    ["E_webSquare", { dma_srchCsDtlInf: { cortOfcCd: court, csNo: caseNo }, "data:json": "{}" }]
  ];

  const results = [];
  for (const withCookie of [false, true]) {
    for (const [name, body] of payloads) {
      const headers = {
        "Content-Type": "application/json;charset=UTF-8",
        Accept: "application/json, text/javascript, */*; q=0.01",
        "X-Requested-With": "XMLHttpRequest",
        Referer: PAGE,
        Origin: BASE,
        "User-Agent": UA,
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8"
      };
      if (withCookie && cookie) headers.Cookie = cookie;
      try {
        const r = await fetchText(URL_SEARCH, { method: "POST", headers, body: JSON.stringify(body) }, 15000);
        results.push({
          variant: `${name}${withCookie ? "+cookie" : ""}`,
          status: r.status,
          body: short(r.text, 600)
        });
      } catch (err) {
        results.push({ variant: `${name}${withCookie ? "+cookie" : ""}`, error: String(err && err.message) });
      }
    }
  }

  return sendJson(req, res, 200, {
    ok: true,
    pageStatus,
    cookie: cookie ? `yes(${cookie.length})` : "none",
    results
  }, 0);
}
