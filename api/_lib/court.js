/* 즐부 물건분석 API — 대법원 법원경매정보(courtauction.go.kr) 사건 조회 클라이언트 */

import { fetchText } from "./http.js";
import COURTS from "./courts-data.js";

const SEARCH_URL = "https://www.courtauction.go.kr/pgj/pgj15A/selectAuctnCsSrchRslt.on";
const HEADERS = {
  "Content-Type": "application/json;charset=UTF-8",
  Accept: "application/json, text/javascript, */*; q=0.01",
  "X-Requested-With": "XMLHttpRequest",
  Referer: "https://www.courtauction.go.kr/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ159M00.xml",
  Origin: "https://www.courtauction.go.kr",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8"
};

/** 법원명(줄임말 포함) → 법원 사무소 코드(B000xxx). 예: "부산지법 동부지원" → "B000412" */
export function resolveCourtCode(name) {
  const raw = String(name || "").trim();
  if (!raw) return "";
  if (/^B\d{6}$/i.test(raw)) return raw.toUpperCase();

  const norm = (s) => String(s).replace(/\s+/g, "").replace(/지법/g, "지방법원");
  const target = norm(raw);

  let hit = COURTS.find((c) => norm(c.name) === target);
  if (hit) return hit.code;

  const m = target.match(/^(.+?)지방법원(.+)$/);
  if (m) {
    const [, base, rest] = m;
    hit = COURTS.find((c) => norm(c.name) === base + rest);
    if (hit) return hit.code;
    hit = COURTS.find((c) => norm(c.name) === rest);
    if (hit) return hit.code;
  }

  hit = COURTS.find((c) => norm(c.name).endsWith(target) || target.endsWith(norm(c.name)));
  return hit ? hit.code : "";
}

export function courtNameOf(code) {
  const hit = COURTS.find((c) => c.code === String(code).toUpperCase());
  return hit ? hit.name : "";
}

export const COURT_DEEP_LINK =
  "https://www.courtauction.go.kr/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ159M00.xml";

/* 사건검색 API는 사건검색 페이지를 먼저 열었을 때 받는 세션 쿠키를 요구한다.
   (쿠키 없이 바로 POST하면 서버 오류가 난다) */
let sessionCache = { cookie: "", at: 0 };
const SESSION_TTL_MS = 1000 * 60 * 10;

async function getSessionCookie() {
  if (sessionCache.cookie && Date.now() - sessionCache.at < SESSION_TTL_MS) return sessionCache.cookie;
  try {
    const res = await fetchText(
      COURT_DEEP_LINK,
      { headers: { "User-Agent": HEADERS["User-Agent"], Accept: "text/html,application/xhtml+xml" } },
      15000
    );
    const jar = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    const cookie = jar.map((c) => c.split(";")[0]).join("; ");
    if (cookie) sessionCache = { cookie, at: Date.now() };
    return cookie;
  } catch {
    return "";
  }
}

/**
 * 사건번호로 경매사건을 조회한다.
 * @param {{courtName:string, caseNo:string}} params courtName 은 법원명(예: "부산지법 동부지원") 또는 코드
 */
export async function searchCase({ courtName, caseNo }) {
  const courtCode = resolveCourtCode(courtName);
  if (!courtCode) {
    return {
      ok: false,
      code: "COURT_NOT_FOUND",
      message: `법원명을 확인하지 못했습니다: ${courtName || "(없음)"}`,
      attempts: []
    };
  }

  const cookie = await getSessionCookie();
  const headers = { ...HEADERS };
  if (cookie) headers.Cookie = cookie;

  let res;
  try {
    res = await fetchText(
      SEARCH_URL,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ dma_srchCsDtlInf: { cortOfcCd: courtCode, csNo: caseNo } })
      },
      15000
    );
  } catch (err) {
    return { ok: false, code: "NETWORK", message: String(err && err.message ? err.message : err), attempts: [] };
  }

  let json = null;
  try {
    json = JSON.parse(res.text);
  } catch {
    json = null;
  }
  if (!json) {
    return { ok: false, code: "BAD_RESPONSE", message: "대법원 응답을 해석하지 못했습니다.", attempts: [{ status: res.status }] };
  }
  if (json?.data?.ipcheck === false || String(json?.message || "").includes("차단")) {
    return {
      ok: false,
      code: "IP_BLOCKED",
      message: json.message || "대법원 서버가 이 서버의 IP를 차단했습니다.",
      attempts: []
    };
  }
  if (json?.errors) {
    return { ok: false, code: "COURT_ERROR", message: json.errors.errorMessage || "대법원 조회 오류", attempts: [] };
  }
  if (json?.status === 204) {
    return { ok: false, code: "NOT_FOUND", message: json.message || "조회되는 사건번호 정보가 없습니다.", attempts: [] };
  }
  if (!json?.data?.dma_csBasInf) {
    return { ok: false, code: "NOT_FOUND", message: json?.message || "사건 정보가 없습니다.", attempts: [] };
  }

  return { ok: true, code: "OK", raw: json, courtCode };
}

/* ------------------------------------------------------------
   법원 자동 검색 — 사건번호만으로 전국 법원을 훑어 그 사건의 법원을 찾는다.
   같은 사건번호(예: 2024타경6934)가 다른 법원에도 있을 수 있어서, 처음 만난
   한 곳에서 멈추지 않고 전국 60곳을 다 확인해 후보를 모두 모은다.
   물건번호를 함께 받으면 그 물건이 있는 법원만 후보로 남긴다.
   ------------------------------------------------------------ */
const CASE_COURT_TTL_MS = 1000 * 60 * 10;
const caseCourtCache = new Map(); /* `${caseNo}|${itemNo}` → { result, at } */

async function postCaseSearch(courtCode, caseNo, headers) {
  let res;
  try {
    res = await fetchText(
      SEARCH_URL,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ dma_srchCsDtlInf: { cortOfcCd: courtCode, csNo: caseNo } })
      },
      15000
    );
  } catch (err) {
    return { ok: false, code: "NETWORK", message: String(err && err.message ? err.message : err) };
  }
  let json = null;
  try {
    json = JSON.parse(res.text);
  } catch {
    json = null;
  }
  if (!json) return { ok: false, code: "BAD_RESPONSE", message: "대법원 응답을 해석하지 못했습니다." };
  if (json?.data?.ipcheck === false || String(json?.message || "").includes("차단")) {
    return { ok: false, code: "IP_BLOCKED", message: json.message || "대법원 서버가 이 서버의 IP를 차단했습니다." };
  }
  if (json?.errors) {
    return { ok: false, code: "COURT_ERROR", message: json.errors.errorMessage || "대법원 조회 오류" };
  }
  if (json?.status === 204) {
    return { ok: false, code: "NOT_FOUND", message: json.message || "조회되는 사건번호 정보가 없습니다." };
  }
  if (!json?.data?.dma_csBasInf) {
    return { ok: false, code: "NOT_FOUND", message: json?.message || "사건 정보가 없습니다." };
  }
  return { ok: true, code: "OK", raw: json };
}

/**
 * 사건번호로 법원 후보를 찾는다.
 * @param {{caseNo:string, itemNo?:number, concurrency?:number}} input
 * @returns {Promise<{ok:boolean, caseNo:string, itemNo:number, matches:Array, tried:number,
 *                    ms:number, code?:string, message?:string, cached?:boolean}>}
 */
export async function findCaseCourt(input = {}) {
  const caseNo = String(input.caseNo || "").trim();
  const wantItem = Number(input.itemNo) > 0 ? Math.floor(Number(input.itemNo)) : 0;
  if (!caseNo) {
    return { ok: false, code: "CASE_NO_REQUIRED", message: "타경번호가 필요합니다. 예: 2025타경6271" };
  }

  const cacheKey = `${caseNo}|${wantItem}`;
  const cached = caseCourtCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CASE_COURT_TTL_MS) {
    return { ...cached.result, cached: true };
  }

  const started = Date.now();
  const cookie = await getSessionCookie();
  const headers = { ...HEADERS };
  if (cookie) headers.Cookie = cookie;

  const matches = [];
  let tried = 0;
  let blocked = false;
  let errors = 0;
  let cursor = 0;
  const width = Math.min(Math.max(Number(input.concurrency) || 5, 1), 8);

  async function worker() {
    while (!blocked && cursor < COURTS.length) {
      const court = COURTS[cursor++];
      tried += 1;
      const found = await postCaseSearch(court.code, caseNo, headers);
      if (!found.ok) {
        if (found.code === "IP_BLOCKED") { blocked = true; return; }
        if (found.code !== "NOT_FOUND") errors += 1;
        continue;
      }
      let info;
      try {
        info = extractCaseInfo(found.raw, wantItem || 1);
      } catch {
        errors += 1;
        continue;
      }
      /* 물건번호를 지정했는데 그 법원 사건에 그 물건이 없으면 다른 사건이다 */
      if (wantItem > 1 && !info.itemFound) continue;
      matches.push({
        court: info.info.court || courtNameOf(court.code) || court.name,
        courtShort: court.name,
        courtCode: court.code,
        itemNo: info.objNo || wantItem || 1,
        itemCount: info.itemCount || 0,
        address: info.info.address || "",
        road: info.info.road || "",
        building: info.info.building || "",
        appraisal: info.info.appraisal || 0,
        minPrice: info.info.minPrice || 0,
        saleDate: info.info.saleDate || "",
        status: info.info.status || "",
        items: (info.items || []).map((it) => ({
          objNo: it.objNo,
          building: it.building || "",
          address: it.address || "",
          appraisal: it.appraisal || 0,
          minPrice: it.minPrice || 0,
          saleDate: it.saleDate || ""
        }))
      });
    }
  }

  await Promise.all(Array.from({ length: width }, () => worker()));

  const result = matches.length
    ? {
        ok: true,
        caseNo,
        itemNo: wantItem || 1,
        matches,
        tried,
        ms: Date.now() - started,
        partial: blocked || errors > 0
      }
    : {
        ok: false,
        code: blocked ? "IP_BLOCKED" : "CASE_NOT_FOUND",
        caseNo,
        itemNo: wantItem || 1,
        matches: [],
        tried,
        ms: Date.now() - started,
        partial: blocked || errors > 0,
        message: blocked
          ? "대법원 서버가 잠시 조회를 막고 있습니다. 몇 분 뒤 다시 시도해 주세요."
          : `전국 법원 ${tried}곳에서 ${caseNo} 사건을 찾지 못했습니다 — 법원을 직접 골라 다시 시도해 보세요.`
      };

  /* 차단·서버 오류로 끝난 훑기는 기억하지 않는다 */
  if (!result.partial) caseCourtCache.set(cacheKey, { result, at: Date.now() });
  return result;
}

/* 결과 코드 매핑 (법원경매정보 코드값) */
const USAGE_CODES = {
  "01": "아파트",
  "02": "연립·다세대",
  "03": "단독주택",
  "04": "상가·업무용",
  "05": "오피스텔",
  "06": "토지",
  "07": "공장",
  "08": "기타"
};
const RESULT_CODES = {
  "001": "매각",
  "002": "유찰",
  "003": "변경기일",
  "004": "취소",
  "005": "정지"
};

function ymd(value) {
  const s = String(value || "").replace(/[^0-9]/g, "");
  if (s.length !== 8) return "";
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

function hhmm(value) {
  const s = String(value || "").replace(/[^0-9]/g, "");
  if (s.length < 4) return "";
  return `${s.slice(0, 2)}:${s.slice(2, 4)}`;
}

/* 물건 하나의 최저매각가격 — 1·2·3차 중 값이 있는 것 */
function minPriceOf(gds) {
  return Number(
    gds?.fstPbancLwsDspslPrc || gds?.scndPbancLwsDspslPrc || gds?.thrdPbancLwsDspslPrc || 0
  ) || 0;
}

/* 목록 항목의 물건번호 — 물건 목록은 dspslObjctSeq, 경매물건·기일내역은 dspslGdsSeq 가 같은 번호다.
   (2024타경6934 실응답 확인: dlt_rletCsDspslObjctLst[].dspslObjctSeq=1·2·3,
    dlt_dspslGdsDspslObjctLst[].dspslGdsSeq=1·2·3, dlt_rletCsGdsDtsDxdyInf[].dspslGdsSeq=1·2·3) */
function seqOf(entry, index) {
  const raw =
    entry && entry.dspslObjctSeq != null
      ? entry.dspslObjctSeq
      : entry && entry.dspslGdsSeq != null
      ? entry.dspslGdsSeq
      : null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : index + 1;
}

/** "101동 10층1007호" 같은 물건 표기에서 동·층만 골라 낸다 (물건번호별 구분·추적에 쓴다) */
function floorOfText(text) {
  const m = String(text || "").match(/(\d{1,3})\s*층/);
  return m ? Number(m[1]) : null;
}
function dongOfText(text) {
  const m = String(text || "").match(/(\d{1,4})\s*동(?![가-힣])/);
  return m ? m[1].replace(/^0+(?=.)/, "") : "";
}

/**
 * 사건 응답의 물건 목록 — 물건번호로 경매물건(감정가·최저가·기일)과 기일내역(유찰 등)을 짝지어 돌려준다.
 * 한 사건에 물건이 여러 개면 물건마다 한 항목이다.
 */
export function caseItemList(raw) {
  const data = raw?.data || {};
  const objects = Array.isArray(data.dlt_rletCsDspslObjctLst) ? data.dlt_rletCsDspslObjctLst : [];
  const goodsList = Array.isArray(data.dlt_dspslGdsDspslObjctLst) ? data.dlt_dspslGdsDspslObjctLst : [];
  const dxdyList = Array.isArray(data.dlt_rletCsGdsDtsDxdyInf) ? data.dlt_rletCsGdsDtsDxdyInf : [];
  const anchor = objects.length ? objects : goodsList;

  const goodsBySeq = new Map();
  goodsList.forEach((g, i) => {
    const seq = seqOf(g, i);
    if (!goodsBySeq.has(seq)) goodsBySeq.set(seq, g);
  });

  return anchor.map((entry, i) => {
    const objNo = seqOf(entry, i);
    const gds = goodsBySeq.get(objNo) || goodsList[i] || {};
    let own = dxdyList.filter((d) => Number(d.dspslGdsSeq) === objNo);
    /* 기일내역에 물건번호가 없거나 어긋나면 같은 순서로 짚는다(개수까지 같을 때만) */
    if (!own.length && dxdyList.length === anchor.length && dxdyList[i]) own = [dxdyList[i]];
    return { objNo, obj: objects.length ? entry : gds, gds, dxdys: own };
  });
}

/** 응답에서 리포트에 필요한 값을 뽑아낸다. itemNo 는 물건번호(기본 1번). */
export function extractCaseInfo(raw, itemNo = 1) {
  const data = raw?.data || {};
  const base = data.dma_csBasInf || {};
  const list = caseItemList(raw);
  const want = Number(itemNo) > 0 ? Math.floor(Number(itemNo)) : 1;
  const hit = list.find((it) => it.objNo === want) || null;
  const picked = hit || list[0] || { objNo: want, obj: {}, gds: {}, dxdys: [] };
  const obj = picked.obj || {};
  const gds = picked.gds || {};
  const dxdys = picked.dxdys || [];
  const intrps = data.dlt_rletCsIntrpsLst || [];

  const roadParts = [obj.rdnmSdNm, obj.rdnmSggNm, obj.rdnm, obj.rdnmBldNo].filter(Boolean);
  const road = roadParts.join(" ") + (obj.rdnmRefcAddr ? ` ${obj.rdnmRefcAddr}` : "");
  const building = [obj.bldNm, obj.bldDtlDts].filter(Boolean).join(" ");

  const results = dxdys.map((d) => ({
    date: ymd(d.dxdyYmd),
    place: d.dxdyPlcNm || "",
    result: RESULT_CODES[String(d.auctnDxdyRsltCd || "").padStart(3, "0")] || ""
  }));
  const failedCount = results.filter((r) => r.result === "유찰").length;
  const latest = results.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;

  const minPrice = minPriceOf(gds);

  const intrpsTypes = [...new Set(intrps.map((i) => i.auctnIntrpsDvsNm).filter(Boolean))];

  const courtName = (() => {
    const spt = base.cortSptNm || "";
    const ofc = base.cortOfcNm || courtNameOf(base.cortOfcCd);
    if (spt && spt.includes("법원")) return spt;
    if (spt && ofc) return `${ofc} ${spt}`;
    return ofc || spt;
  })();

  const items = list.map((it) => {
    const o = it.obj || {};
    const g = it.gds || {};
    return {
      objNo: it.objNo,
      listType: o.auctnLstNm || "",
      useName: USAGE_CODES[String(g.auctnGdsUsgCd || "").padStart(2, "0")] || "",
      address: o.userSt || "",
      building: [o.bldNm, o.bldDtlDts].filter(Boolean).join(" "),
      floor: floorOfText(o.bldDtlDts || o.userSt),
      dong: dongOfText(o.bldDtlDts || o.userSt),
      appraisal: Number(g.aeeEvlAmt) || 0,
      minPrice: minPriceOf(g),
      saleDate: ymd(g.dspslDxdyYmd),
      saleTime: hhmm(g.fstDspslHm)
    };
  });

  return {
    objNo: picked.objNo,
    itemCount: list.length,
    itemFound: Boolean(hit) || (!list.length && want === 1),
    items,
    info: {
      objNo: picked.objNo,
      itemCount: list.length,
      court: courtName,
      courtCode: base.cortOfcCd || "",
      caseNo: base.userCsNo || String(base.csNo || ""),
      caseName: base.csNm || "",
      dept: base.cortAuctnJdbnNm || "",
      receiptDate: ymd(base.csRcptYmd),
      claimAmount: Number(base.clmAmt) || 0,
      closedDate: ymd(base.csUltmtYmd),
      status: base.csUltmtYmd
        ? "종국"
        : failedCount > 0
        ? `유찰 ${failedCount}회`
        : latest?.result || "진행중",
      address: obj.userSt || "",
      road,
      building,
      floor: floorOfText(obj.bldDtlDts || obj.userSt),
      dong: dongOfText(obj.bldDtlDts || obj.userSt),
      buildingName: obj.bldNm || "",
      useName: USAGE_CODES[String(gds.auctnGdsUsgCd || "").padStart(2, "0")] || "",
      listType: obj.auctnLstNm || "",
      appraisal: Number(gds.aeeEvlAmt) || 0,
      minPrice: Number(minPrice) || 0,
      saleDate: ymd(gds.dspslDxdyYmd),
      saleTime: hhmm(gds.fstDspslHm),
      depositRate: Number(gds.prchDposRate) || 0,
      saleResult: latest?.result || "",
      saleResultDate: latest?.date || "",
      courtRoom: latest?.place || "",
      intrpsTypes,
      markdown: gds.dspslGdsRmk || "",
      specialNote: obj.ultmtNm || ""
    }
  };
}
