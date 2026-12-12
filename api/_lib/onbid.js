/* 즐부 물건분석 API — 온비드(Onbid) 공매 물건 검색·상세
   ------------------------------------------------------------------
   공공데이터포털 · 한국자산관리공사 「차세대 온비드」
     · 부동산 물건목록 : /B010003/OnbidRlstListSrvc2/getRlstCltrList2
     · 부동산 물건상세 : /B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2
   검색은 목록 API(물건명·소재지·감정가·최저입찰가·입찰기간·처분방식·재산유형·
   배분요구종기·인도인수책임·유찰횟수)로, 카드는 상세 API로 만든다.
   값이 없으면 지어내지 않고 비워 두고 meta.warnings 에 이유를 남긴다.
*/

import { fetchText } from "./http.js";
import { formatWon, formatArea, wonToManwon, todaySeoul } from "./format.js";
import { priceContext } from "./pricing.js";

const BASE = "https://apis.data.go.kr/B010003";
const LIST_URL = `${BASE}/OnbidRlstListSrvc2/getRlstCltrList2`;
const DETAIL_URL = `${BASE}/OnbidRlstDtlSrvc2/getRlstDtlInf2`;

/* 재산유형 — 압류재산(0007)과 기타일반재산(0005)이 전체의 99%입니다. */
export const PROPERTY_TYPES = [
  { code: "0007", name: "압류재산" },
  { code: "0005", name: "기타일반재산" },
  { code: "0010", name: "국유재산" },
  { code: "0002", name: "공유재산" },
  { code: "0003", name: "금융기관담보재산" },
  { code: "0008", name: "수탁재산" },
  { code: "0006", name: "유입재산" },
  { code: "0004", name: "불용품" }
];
const DEFAULT_PRPT = "0007,0005,0010,0002,0003,0008";

export const ONBID_HOME = "https://www.onbid.co.kr/";
const DETAIL_PAGE =
  "https://www.onbid.co.kr/op/cltrpbancinf/cltrdtl/CltrDtlController/mvmnCltrDtl.do";

/* 오류 코드 → 화면이 그대로 보여 줄 안내 (활용가이드 「응답 메시지 결과코드」) */
const ERROR_TEXT = {
  "01": { code: "APPLICATION_ERROR", message: "온비드 오픈API 쪽 처리 오류입니다. 잠시 뒤 다시 시도해 주세요." },
  "02": { code: "DB_ERROR", message: "온비드 쪽 데이터 오류입니다. 잠시 뒤 다시 시도해 주세요." },
  "03": { code: "NO_DATA", message: "조건에 맞는 공매 물건이 없습니다." },
  "04": { code: "HTTP_ERROR", message: "요청 방식·호출 주소가 올바르지 않습니다." },
  "05": { code: "TIMEOUT", message: "온비드 응답이 지연되고 있습니다. 잠시 뒤 다시 시도해 주세요." },
  "10": { code: "BAD_PARAM", message: "검색 조건 값이 올바르지 않습니다." },
  "11": { code: "BAD_PARAM", message: "필수 검색 조건이 빠졌습니다." },
  "12": {
    code: "SERVICE_NOT_FOUND",
    message: "온비드 오픈API 서비스를 찾지 못했습니다(서비스명·오퍼레이션 확인 필요)."
  },
  "20": { code: "ACCESS_DENIED", message: "이 서비스에 접근할 수 없습니다(활용신청·권한을 확인해 주세요)." },
  "21": { code: "KEY_DISABLED", message: "인증키가 일시적으로 사용할 수 없는 상태입니다." },
  "22": {
    code: "QUOTA_EXCEEDED",
    message: "오늘 호출 한도(1,000회)를 넘었습니다. 내일 다시 시도해 주세요."
  },
  "23": { code: "RATE_LIMITED", message: "짧은 시간에 호출이 몰렸습니다. 잠시 뒤 다시 시도해 주세요." },
  "29": { code: "IP_BLOCKED", message: "차단된 IP에서 호출했습니다." },
  "30": {
    code: "KEY_NOT_REGISTERED",
    message:
      "이 인증키는 온비드 오픈API에 활용신청되어 있지 않습니다. 공공데이터포털에서 " +
      "「차세대 온비드 부동산 물건목록 조회서비스」와 「물건상세 조회서비스」를 활용신청하면 같은 키로 바로 됩니다."
  },
  "31": { code: "KEY_EXPIRED", message: "인증키 기한이 만료되었습니다." },
  "32": { code: "IP_BLOCKED", message: "등록되지 않은 IP에서 호출했습니다." },
  "33": { code: "UNSIGNED_CALL", message: "서명되지 않은 호출입니다." },
  "99": { code: "UNKNOWN", message: "온비드 오픈API 알 수 없는 오류입니다." }
};

function serviceKey() {
  const raw = process.env.ONBID_SERVICE_KEY || process.env.DATA_GO_KR_SERVICE_KEY || "";
  if (!raw) return "";
  /* Encoding 키가 들어와도 한 번 풀어서 다시 인코딩한다(이중 인코딩 방지) */
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function keyReady() {
  return Boolean(serviceKey());
}

function buildUrl(base, params) {
  const key = serviceKey();
  if (!key) return "";
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
  /* 인증키는 라이브러리가 아니라 이 문자열에서 직접 인코딩한다(가이드 실측 사항) */
  return `${base}?serviceKey=${encodeURIComponent(key)}&${qs}`;
}

/** 서비스 레벨(header/body)과 게이트웨이 레벨(OpenAPI_ServiceResponse) 봉투를 모두 읽는다. */
function readEnvelope(json, status) {
  if (json && json.OpenAPI_ServiceResponse) {
    const head = json.OpenAPI_ServiceResponse.cmmMsgHeader || {};
    return {
      ok: false,
      code: String(head.returnReasonCode || ""),
      errMsg: head.errMsg || "",
      message: head.returnAuthMsg || head.errMsg || "공공데이터포털이 요청을 거절했습니다.",
      items: [],
      total: 0
    };
  }
  if (!json) {
    return {
      ok: false,
      code: String(status || ""),
      errMsg: "BAD_RESPONSE",
      message: "공공데이터포털 응답을 해석하지 못했습니다.",
      items: [],
      total: 0
    };
  }
  const header = json.header || {};
  const body = json.body || {};
  const code = header.resultCode == null ? "" : String(header.resultCode);
  let items = body.items;
  if (items && typeof items === "object" && !Array.isArray(items)) items = items.item;
  if (!Array.isArray(items)) items = items ? [items] : [];
  const clean = items.filter((it) => it && typeof it === "object");
  if (code && code !== "00") {
    return {
      ok: false,
      code,
      errMsg: header.resultMsg || "",
      message: header.resultMsg || "",
      items: clean,
      total: 0
    };
  }
  return {
    ok: true,
    code: "00",
    errMsg: header.resultMsg || "",
    message: "",
    items: clean,
    total: Number(body.totalCount || clean.length)
  };
}

function failure(envelope) {
  const mapped = ERROR_TEXT[envelope.code];
  return {
    ok: false,
    code: mapped ? mapped.code : `ONBID_${envelope.code || "ERROR"}`,
    message: mapped
      ? mapped.message
      : envelope.message || envelope.errMsg || "온비드 조회에 실패했습니다.",
    gateway: envelope.code
  };
}

async function callOnbid(url) {
  if (!url) return { ok: false, code: "KEY_MISSING", message: "공공데이터포털 인증키가 서버에 없습니다." };
  let res;
  try {
    res = await fetchText(url, { headers: { Accept: "application/json" } }, 15000);
  } catch (err) {
    return { ok: false, code: "NETWORK", message: String((err && err.message) || err) };
  }
  let json = null;
  try {
    json = JSON.parse(res.text);
  } catch {
    return { ok: false, code: "BAD_RESPONSE", message: "공공데이터포털 응답을 해석하지 못했습니다." };
  }
  return readEnvelope(json, res.status);
}

/* ---------------------------------------------------------------- 값 다듬기 */

function num(v) {
  const n = Number(String(v == null ? "" : v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function text(v) {
  const s = String(v == null ? "" : v).trim();
  return s === "-" ? "" : s;
}

/** 202611021400 → { iso, time, label:"2026.11.02 14:00", tbd } */
function onbidDateTime(v) {
  const s = String(v == null ? "" : v).replace(/[^0-9]/g, "");
  if (s.length < 8 || s.startsWith("2999")) return { iso: "", time: "", label: "", tbd: true };
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const time = s.length >= 12 ? `${s.slice(8, 10)}:${s.slice(10, 12)}` : "";
  return { iso, time, label: `${iso.replace(/-/g, ".")}${time ? " " + time : ""}`, tbd: false };
}

/** 2026/08/18 · 20260818 → 2026.08.18 */
function onbidDate(v) {
  const s = String(v == null ? "" : v).replace(/[^0-9]/g, "");
  if (s.length !== 8) return "";
  return `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}`;
}

function rateOf(appraisalWon, minWon) {
  if (!appraisalWon || !minWon) return "";
  return `${Math.round((minWon / appraisalWon) * 100)}%`;
}

export function looksLikeCltrMngNo(q) {
  return /^\d{4}-\d{3,5}-\d{3,8}$/.test(String(q || "").trim());
}

function regionOf(item) {
  return [text(item.lctnSdnm), text(item.lctnSggnm), text(item.lctnEmdNm)].filter(Boolean).join(" ");
}

/* 물건명에서 소재지 앞부분을 떼고 건물·호수만 남긴다. 실패하면 용도명을 쓴다. */
function buildingOf(item) {
  const name = text(item.onbidCltrNm) || text(item.cltrNm) || text(item.cltrAdr);
  const region = regionOf(item);
  let rest = name;
  if (region && name.startsWith(region)) rest = name.slice(region.length).trim();
  if (rest) {
    const tail = rest.replace(/^[\d-]+\s*/, "").trim();
    if (tail && tail.length <= 40) return tail;
    return rest.slice(0, 40);
  }
  return [text(item.cltrUsgMclsCtgrNm), text(item.cltrUsgSclsCtgrNm)].filter(Boolean).join(" ");
}

function detailUrlOf(item) {
  const a = text(item.onbidCltrno);
  const b = text(item.onbidPbancNo);
  const c = text(item.pbctNo);
  const d = text(item.pbctCdtnNo);
  if (!a || !b || !c || !d) return "";
  return `${DETAIL_PAGE}?onbidCltrno=${encodeURIComponent(a)}&onbidPbancNo=${encodeURIComponent(
    b
  )}&pbctNo=${encodeURIComponent(c)}&pbctCdtnNo=${encodeURIComponent(d)}`;
}

/* 목록 응답에서 화면·카드가 다시 쓸 원본 값만 골라 둔다(상세가 비어도 카드를 채우기 위해) */
const RAW_KEYS = [
  "cltrMngNo",
  "pbctCdtnNo",
  "onbidCltrno",
  "onbidPbancNo",
  "pbctNo",
  "pbctNsq",
  "prptDivCd",
  "prptDivNm",
  "dspsMthodCd",
  "dspsMthodNm",
  "bidDivNm",
  "bidMethodNm",
  "cptnMthodNm",
  "cltrUsgMclsCtgrNm",
  "cltrUsgSclsCtgrNm",
  "onbidCltrNm",
  "usbdNft",
  "cltrBidBgngDt",
  "cltrBidEndDt",
  "apslEvlAmt",
  "lowstBidPrcIndctCont",
  "lctnSdnm",
  "lctnSggnm",
  "lctnEmdNm",
  "rqstOrgNm",
  "orgNm",
  "evcRsbyTrgtCont",
  "landSqms",
  "bldSqms",
  "alcYn",
  "dtbtRqrEdtmCont",
  "thnlImgUrlAdr",
  "mdfcnDt",
  "crtnYn",
  "batcBidYn",
  "pbctStatCd",
  "pbctStatNm",
  "rdnmSdNm",
  "rdnmSggNm",
  "rdnm",
  "rdnmBldNo"
];

/** 목록 응답 한 건 → 화면 목록용 요약 (+ 상세가 비었을 때 카드에 쓸 raw) */
export function summarize(item) {
  const appraisalWon = num(item.apslEvlAmt);
  const minWon = num(item.lowstBidPrcIndctCont);
  const begin = onbidDateTime(item.cltrBidBgngDt);
  const end = onbidDateTime(item.cltrBidEndDt);
  const raw = {};
  for (const k of RAW_KEYS) {
    if (item[k] !== undefined && item[k] !== null) raw[k] = item[k];
  }
  return {
    cltrMngNo: text(item.cltrMngNo),
    pbctCdtnNo: text(item.pbctCdtnNo),
    name: buildingOf(item),
    fullName: text(item.onbidCltrNm),
    lot: regionOf(item),
    region: regionOf(item),
    propertyType: text(item.prptDivNm),
    usage: [text(item.cltrUsgMclsCtgrNm), text(item.cltrUsgSclsCtgrNm)].filter(Boolean).join(" "),
    disposal: text(item.dspsMthodNm),
    status: text(item.pbctStatNm),
    round: num(item.pbctNsq),
    failedCount: num(item.usbdNft),
    appraisal: appraisalWon ? formatWon(wonToManwon(appraisalWon)) : "",
    minPrice: minWon ? formatWon(wonToManwon(minWon)) : text(item.lowstBidPrcIndctCont),
    rate: rateOf(appraisalWon, minWon),
    bidStart: begin.label,
    bidEnd: end.label,
    bidTbd: begin.tbd && end.tbd,
    area:
      num(item.bldSqms) > 0
        ? formatArea(num(item.bldSqms))
        : num(item.landSqms) > 0
        ? formatArea(num(item.landSqms))
        : "",
    thumbnail: text(item.thnlImgUrlAdr),
    onbidUrl: detailUrlOf(item),
    raw
  };
}

/* ---------------------------------------------------------------- 검색 */

/**
 * 키워드(물건명·주소)로 공매 물건 목록을 찾는다.
 * @param {{q?:string, pageNo?:number, numOfRows?:number, prptDivCd?:string,
 *          pvctTrgtYn?:string, dspsMthodCd?:string, sdm?:string, sggnm?:string, emd?:string}} input
 */
export async function searchOnbid(input = {}) {
  if (!keyReady()) {
    return { ok: false, code: "KEY_MISSING", message: "공공데이터포털 인증키가 서버에 없습니다." };
  }
  const q = text(input.q);
  const prpt = text(input.prptDivCd) || DEFAULT_PRPT;
  const base = {
    pageNo: input.pageNo || 1,
    numOfRows: Math.min(Math.max(Number(input.numOfRows) || 20, 1), 50),
    resultType: "json",
    prptDivCd: prpt,
    dspsMthodCd: text(input.dspsMthodCd) || "0001",
    lctnSdnm: text(input.sdm),
    lctnEmdNm: text(input.emd)
  };

  /* 1차: 물건명에 검색어가 들어간 것. 2차: 검색어가 ‘~구/시/군/동’이면 소재지 조건으로. */
  const tries = [{ onbidCltrNm: q, lctnSggnm: text(input.sggnm) }];
  if (q && !input.sggnm) {
    if (/(구|군)$/.test(q) || /시$/.test(q)) tries.push({ onbidCltrNm: "", lctnSggnm: q });
    else if (/(동|읍|면)$/.test(q)) tries.push({ onbidCltrNm: "", lctnEmdNm: q });
  }

  const attempts = [];
  for (const attempt of tries) {
    const params = { ...base, ...attempt };
    for (const pvct of input.pvctTrgtYn ? [text(input.pvctTrgtYn)] : ["N", "Y"]) {
      const env = await callOnbid(buildUrl(LIST_URL, { ...params, pvctTrgtYn: pvct }));
      if (!env.ok) {
        if (String(env.code) === "03") {
          attempts.push({ by: attempt.onbidCltrNm ? "물건명" : "소재지", pvctTrgtYn: pvct, total: 0 });
          continue;
        }
        return failure(env);
      }
      attempts.push({
        by: attempt.onbidCltrNm ? "물건명" : "소재지",
        pvctTrgtYn: pvct,
        total: env.total,
        got: env.items.length
      });
      if (env.items.length) {
        return {
          ok: true,
          mode: "search",
          query: q,
          total: env.total,
          pvctTrgtYn: pvct,
          prptDivCd: prpt,
          matchedBy: attempt.onbidCltrNm ? "물건명" : "소재지",
          items: env.items.map(summarize),
          attempts
        };
      }
      if (input.pvctTrgtYn) break;
    }
  }
  return {
    ok: true,
    mode: "search",
    query: q,
    total: 0,
    prptDivCd: prpt,
    items: [],
    attempts,
    message: q
      ? `‘${q}’로 지금 입찰 중이거나 입찰 예정인 부동산 공매 물건을 찾지 못했습니다.`
      : "조건에 맞는 공매 물건이 없습니다."
  };
}

/* ---------------------------------------------------------------- 상세 */

function asArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v.filter(Boolean) : [v].filter(Boolean);
}

function wonText(won) {
  const n = num(won);
  return n > 0 ? `${formatWon(wonToManwon(n))}원` : "";
}

/**
 * 상세 응답 → 카드에 필요한 값 (가이드 「응답 메시지 명세」 기준)
 *  · 점유관계 ocpyRelList · 임대차 leasInfList · 등기주요 rgstPrmrInfList
 *  · 배분요구 dtbtRqrMtrsList · 공매재산명세서 papsInf(Object/Array 0..1)
 */
function readDetail(json) {
  const out = {
    bidDeposit: "",
    bidDepositWon: 0,
    appraisalOrg: "",
    appraiser: "",
    appraisedAt: "",
    appraisalWon: 0,
    occupation: [],
    leases: [],
    registryRows: [],
    allocation: [],
    notes: [],
    photos: [],
    landText: "",
    bldText: "",
    minPriceText: "",
    rateText: "",
    firstAnnounce: "",
    investigation: "",
    disposalOffice: ""
  };
  if (!json) return out;

  const paps = asArray(json.papsInf)[0] || {};
  out.bidDepositWon = num(paps.pbctTdps);
  if (out.bidDepositWon) out.bidDeposit = formatWon(wonToManwon(out.bidDepositWon));
  out.disposalOffice = text(paps.dlgtOrgNm);
  out.investigation = onbidDate(paps.prcvYmd);

  const evList = asArray(json.apslEvlClgList);
  const ev = evList[0] || {};
  out.appraisalOrg = text(ev.apslEvlOrgNm);
  out.appraiser = text(ev.apslApprNm);
  out.appraisedAt = onbidDate(ev.apslEvlYmd);
  /* 신탁사·기타일반재산 공매는 최상위 apslEvlAmt가 비고 감정평가정보목록에만 금액이 있다 — 최대값을 감정가로 */
  for (const a of evList) {
    const w = num(a && a.apslEvlAmt);
    if (w > out.appraisalWon) out.appraisalWon = w;
  }

  /* 점유관계 — 누가 점유하는지, 보증금·전입·확정일자 (인수 여부의 핵심) */
  out.occupation = asArray(json.ocpyRelList)
    .map((o) => {
      const bits = [];
      const who = [text(o.ocpyRelCdNm), text(o.acpmPrptOcpyIrpsFlnm)].filter(Boolean).join(" ");
      if (who) bits.push(who);
      const dep = wonText(o.acpmGrteeAmt);
      if (dep) bits.push("보증금 " + dep);
      const rnt = wonText(o.rntAmt);
      if (rnt) bits.push("차임 " + rnt);
      const mvin = onbidDate(o.mvinYmd);
      if (mvin) bits.push("전입 " + mvin);
      const cfm = onbidDate(o.cfmtnYmd);
      if (cfm) bits.push("확정 " + cfm);
      return bits.join(" · ");
    })
    .filter(Boolean);

  /* 감정평가서·배분요구서 기준 임대차 내역 */
  out.leases = asArray(json.leasInfList)
    .map((l) => {
      const bits = [];
      const who = [text(l.irstDivNm), text(l.cltrInprNm)].filter(Boolean).join(" ");
      if (who) bits.push(who);
      const dep = wonText(l.bidGrteeAmt);
      if (dep) bits.push("보증금 " + dep);
      const cfm = onbidDate(l.cfmtnYmd);
      if (cfm) bits.push("확정 " + cfm);
      return bits.join(" · ");
    })
    .filter(Boolean);

  /* 배분요구사항목록 */
  out.allocation = asArray(json.dtbtRqrMtrsList)
    .map((d) => {
      const bits = [];
      if (text(d.rgtRelCdNm)) bits.push(text(d.rgtRelCdNm));
      if (text(d.acpmPrptBondDclFlnm)) bits.push(text(d.acpmPrptBondDclFlnm));
      const amt = wonText(d.dtbtRqrAmt) || wonText(d.bondDclrStngAmt);
      if (amt) bits.push(amt);
      if (text(d.dtbtRqrYn) === "Y") bits.push("배분요구함");
      else if (text(d.dtbtRqrYn) === "N") bits.push("배분요구 없음");
      return bits.join(" · ");
    })
    .filter(Boolean);

  /* 등기사항증명서 주요정보 */
  out.registryRows = asArray(json.rgstPrmrInfList)
    .map((r) => {
      const bits = [];
      if (text(r.irstDivNm)) bits.push(text(r.irstDivNm));
      if (text(r.cltrInprNm)) bits.push(text(r.cltrInprNm));
      const amt = wonText(r.inprStngAmt);
      if (amt) bits.push(amt);
      const day = onbidDate(r.rgstYmd);
      if (day) bits.push(day);
      return bits.join(" · ");
    })
    .filter(Boolean);

  out.notes = [
    text(json.dsplVldCont),
    text(json.purrQlfcCont),
    text(json.pytnMtrsCont),
    text(paps.pytnMtrsCont),
    text(paps.ersrExclRgtCont),
    text(paps.sttyEbrVldCont),
    text(json.icdlCdtnCont),
    text(json.utlzPscdCont),
    text(json.cltrEtcCont),
    text(paps.etcSmryCont)
  ].filter((s) => s && s !== "-");

  out.photos = asArray(json.potoUrlList)
    .map((p) => text(p && p.urlAdr))
    .filter(Boolean);

  /* 면적 상세 — 토지/건물을 종별로 */
  const sq = asArray(json.sqmsList).map((s) => {
    const kind = text(s.clandCont);
    const val = text(s.sqmsCont);
    return kind && val ? `${kind} ${val}㎡` : "";
  }).filter(Boolean);
  out.landText = sq.join(" / ");

  out.minPriceText = text(json.lowstBidPrcIndctCont);
  out.rateText = num(json.apslPrcCtrsLowstBidRto) ? `${Math.round(num(json.apslPrcCtrsLowstBidRto))}%` : "";
  out.firstAnnounce = onbidDate(json.frstPbancYmd);

  /* 가장 큰 점유자 보증금 — 인수 부담을 한눈에 */
  let best = null;
  for (const o of asArray(json.ocpyRelList)) {
    const w = num(o.acpmGrteeAmt);
    if (w > 0 && (!best || w > best.won)) {
      best = { won: w, kind: text(o.ocpyRelCdNm), name: text(o.acpmPrptOcpyIrpsFlnm) };
    }
  }
  for (const l of asArray(json.leasInfList)) {
    const w = num(l.bidGrteeAmt);
    if (w > 0 && (!best || w > best.won)) {
      best = { won: w, kind: text(l.irstDivNm), name: text(l.cltrInprNm) };
    }
  }
  out.occupantDeposit = best
    ? { won: best.won, text: formatWon(wonToManwon(best.won)), who: [best.kind, best.name].filter(Boolean).join(" ") }
    : null;

  return out;
}

async function fetchDetail(cltrMngNo, pbctCdtnNo) {
  return callOnbid(
    buildUrl(DETAIL_URL, {
      pageNo: 1,
      numOfRows: 10,
      resultType: "json",
      cltrMngNo,
      pbctCdtnNo
    })
  );
}

/* 공매조건번호 없이 조회하면 상세가 그 물건의 회차를 여러 건 돌려준다.
   → 지정한 조건번호, 없으면 오늘 이후 가장 가까운 입찰 예정 회차를 고른다. */
function pickCondition(items, wanted) {
  const list = items.filter((it) => it && typeof it === "object");
  if (!list.length) return null;
  if (wanted) {
    const exact = list.find((it) => text(it.pbctCdtnNo) === wanted);
    if (exact) return exact;
  }
  const today = todaySeoul().replace(/-/g, "");
  const withDate = list
    .map((it) => ({ it, begin: String(it.cltrBidBgngDt || "").replace(/[^0-9]/g, "") }))
    .filter((x) => x.begin.length >= 8 && !x.begin.startsWith("2999"));
  const upcoming = withDate.filter((x) => x.begin.slice(0, 8) >= today).sort((a, b) => a.begin.localeCompare(b.begin));
  if (upcoming.length) return upcoming[0].it;
  if (withDate.length) return withDate.sort((a, b) => b.begin.localeCompare(a.begin))[0].it;
  return list[0];
}

/** 상세 응답이 목록과 다른 이름을 써도 되도록 1단계만 편다(중첩 배열은 건드리지 않음) */
function flatten(obj) {
  const out = {};
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (typeof v !== "object") out[k] = v;
    else if (Array.isArray(v) && v.length === 1 && v[0] && typeof v[0] === "object") {
      for (const [k2, v2] of Object.entries(v[0])) {
        if (v2 !== null && v2 !== undefined && typeof v2 !== "object") out[k2] = v2;
      }
    }
  }
  return out;
}

/* 물건명에서 단지명을 대충 집는다 — 실거래·KB시세 매칭용(없으면 빈 값) */
function complexNameOf(name, region) {
  let s = String(name || "");
  if (region && s.startsWith(region)) s = s.slice(region.length).trim();
  s = s.replace(/^[\d-]+\s*/, "").replace(/^\d+동.*$/, "").trim();
  const m = s.match(
    /^([가-힣A-Za-z0-9]{2,20}?(?:아파트|파크|타워|빌|맨션|캐슬|자이|힐스|더샵|래미안|푸르지오|e편한세상))/
  );
  return m ? m[1] : "";
}

/**
 * 공매 물건 1건 → 물건분석 카드(경매 리포트와 같은 모양 + gongmae 블록).
 * @param {{cltrMngNo:string, pbctCdtnNo?:string, area?:string|number,
 *          skipNearby?:boolean, debug?:boolean, hint?:object}} input
 */
export async function gongmaeReport(input = {}) {
  const cltrMngNo = text(input.cltrMngNo);
  if (!cltrMngNo) {
    return {
      ok: false,
      code: "CLTR_NO_REQUIRED",
      message: "물건관리번호가 필요합니다. 예: 2024-0100-008372"
    };
  }

  const warnings = [];

  /* 1) 상세 — 점유관계·배분요구·공매보증금·감정평가기관 + 목록과 같은 필드도 함께 온다 */
  const env = await fetchDetail(cltrMngNo, text(input.pbctCdtnNo));
  let detailJson = null;
  if (env.ok && env.items && env.items.length) {
    if (env.items.length === 1) {
      detailJson = env.items[0];
    } else {
      /* 회차가 여러 건 — 지정한 조건번호나 가장 가까운 입찰 예정 회차 */
      const picked = pickCondition(env.items, text(input.pbctCdtnNo));
      detailJson = picked;
      if (picked && !text(input.pbctCdtnNo)) {
        const b = onbidDateTime(picked.cltrBidBgngDt);
        warnings.push(
          `이 물건은 회차(공매조건번호)가 ${env.items.length}개입니다 — 가장 가까운 입찰 예정 회차` +
            `${num(picked.pbctNsq) ? `(${num(picked.pbctNsq)}회차` : "("}${b.label ? ` · 입찰 ${b.label}` : ""})로 분석했습니다. ` +
            "다른 회차는 물건을 검색해 목록에서 골라 주세요."
        );
      }
    }
  } else if (!env.ok) {
    if (env.code === "KEY_MISSING" || env.code === "KEY_NOT_REGISTERED" || env.code === "NETWORK") {
      return failure(env);
    }
    warnings.push(
      "이 물건의 온비드 상세를 조회하지 못했습니다(입찰 마감·취소된 물건일 수 있습니다). 아래 값은 목록 정보 기준입니다."
    );
  }

  const detail = readDetail(detailJson);
  /* 화면이 함께 보낸 목록 항목(hint.raw)은 상세에 없는 값만 메운다 — 상세가 우선.
     단 상세가 빈 값("" "-")이나 코드값(pbctStatNm="0001")을 주면 목록값을 지우지 않는다. */
  const hintRaw = input.hint && input.hint.raw && typeof input.hint.raw === "object" ? input.hint.raw : {};
  const src = { ...hintRaw };
  const detailFlat = detailJson ? flatten(detailJson) : {};
  for (const [k, v] of Object.entries(detailFlat)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string" && (v.trim() === "" || v.trim() === "-")) continue;
    if (/Nm$/.test(k) && /^\d{2,4}$/.test(String(v).trim())) continue;
    src[k] = v;
  }

  const name = text(src.onbidCltrNm) || text(src.cltrNm);
  const lotRegion = regionOf(src);
  const road = text(src.cltrRadr) || [text(src.rdnmSdNm), text(src.rdnmSggNm), text(src.rdnm), text(src.rdnmBldNo)]
    .filter(Boolean)
    .join(" ");
  const appraisalWon = num(src.apslEvlAmt) || detail.appraisalWon;
  const minWon = num(src.lowstBidPrcIndctCont);
  const begin = onbidDateTime(src.cltrBidBgngDt);
  const end = onbidDateTime(src.cltrBidEndDt);
  const rate = detail.rateText || rateOf(appraisalWon, minWon);
  const failed = num(src.usbdNft);
  const status = [text(src.pbctStatNm), failed > 0 ? `유찰 ${failed}회` : ""].filter(Boolean).join(" · ");
  const propType = text(src.prptDivNm);
  const delivery = text(src.evcRsbyTrgtCont);

  const building = buildingOf(src);
  /* 상세는 zadrNm(지번주소 전체)·cltrRadr(도로명주소 전체)를 바로 준다 */
  const lot = text(src.zadrNm) ||
    [lotRegion, name && !name.startsWith(lotRegion) ? name : ""].filter(Boolean).join(" ");
  const address = lot || name || lotRegion;

  const areaSqm =
    Number(String(input.area || "").replace(/[^0-9.]/g, "")) || num(src.bldSqms) || num(src.landSqms) || 0;

  /* 2) 실거래·거래량·주변 시세 (경매 카드와 같은 4~7번) */
  const price = await priceContext({
    address,
    aptName: complexNameOf(name, lotRegion),
    area: areaSqm || "",
    skipNearby: !!input.skipNearby
  });
  warnings.push(...(price.warnings || []));

  /* 온비드에 건물면적이 없으면 실거래로 추정한 면적을 쓴다(같은 단지·같은 동 기준) */
  const shownArea = areaSqm || Number(price.area) || 0;
  const areaSourceShown = areaSqm ? "입력" : price.areaSource || "";
  /* KB시세는 단지명 매칭이 틀리면 엉뚱한 단지 숫자가 붙는다 — 면적이 크게 다르면 버린다 */
  let kbPrice = price.kbPrice;
  let kbNote = price.kbNote || "";
  if (kbPrice) {
    const kbArea = Number(kbPrice.areaM2) || 0;
    if (areaSqm && kbArea && Math.abs(kbArea - areaSqm) / areaSqm > 0.35) {
      kbPrice = null;
      kbNote = "KB시세 후보 단지의 면적이 이 물건과 달라 표시하지 않았습니다(단지명을 직접 확인해 주세요).";
    }
  }

  const registry = [];
  registry.push(
    `온비드 물건관리번호 ${text(src.cltrMngNo) || cltrMngNo}` +
      (text(src.pbctCdtnNo) ? ` · 공매조건번호 ${text(src.pbctCdtnNo)}` : "") +
      (num(src.pbctNsq) ? ` · ${num(src.pbctNsq)}회차` : "")
  );
  if (propType) {
    registry.push(
      `${propType}${text(src.dspsMthodNm) ? ` · ${text(src.dspsMthodNm)}` : ""}` +
        (text(src.cptnMthodNm) ? ` · ${text(src.cptnMthodNm)}` : "")
    );
  }
  const allocDate = onbidDate(src.dtbtRqrEdtmCont);
  if (allocDate) registry.push(`배분요구종기 ${allocDate} — 이 날짜까지 배분요구해야 배당 대상에 들어갑니다`);
  if (delivery) registry.push(`낙찰 후 인도·인수 책임: ${delivery}`);
  if (text(src.alcYn) === "Y") registry.push("지분 물건 — 다른 지분권자와 공유라 단독 처분이 어렵습니다");
  if (text(src.batcBidYn) === "Y") registry.push("일괄입찰 물건 — 여러 물건을 함께 입찰합니다");
  if (text(src.crtnYn) === "Y") registry.push("정정 내역이 있는 물건 — 공고 원문을 다시 확인하세요");
  if (text(src.rqstOrgNm)) registry.push(`의뢰기관 ${text(src.rqstOrgNm)}`);
  if (text(src.orgNm)) registry.push(`공고기관 ${text(src.orgNm)}`);
  if (detail.appraisalOrg) {
    registry.push(
      `감정평가기관 ${detail.appraisalOrg}` +
        (detail.appraiser ? ` · ${detail.appraiser}` : "") +
        (detail.appraisedAt ? ` · ${detail.appraisedAt} 평가` : "")
    );
  }
  /* 점유관계 — 공매 권리분석의 핵심(인수 여부·보증금) */
  (detail.occupation.length ? detail.occupation : detail.leases).slice(0, 6).forEach((line) => {
    registry.push(`점유 ${line}`);
  });
  /* 배분요구사항 — 이 종기까지 배분요구한 채권자만 배당을 받습니다 */
  detail.allocation.slice(0, 5).forEach((line) => registry.push(`배분요구 ${line}`));
  detail.registryRows.slice(0, 5).forEach((line) => registry.push(`등기 주요정보 ${line}`));
  if (detail.landText) registry.push(`면적 상세 ${detail.landText}`);
  if (detail.disposalOffice) registry.push(`처분청 ${detail.disposalOffice}`);
  if (detail.firstAnnounce) registry.push(`최초공고 ${detail.firstAnnounce}`);
  if (detail.investigation) registry.push(`점유현황 조사 ${detail.investigation}`);
  detail.notes.slice(0, 4).forEach((line) => {
    registry.push(line.length > 160 ? `${line.slice(0, 158)}…` : line);
  });

  const item = {
    kind: "gongmae",
    source: "api",
    caseNo: cltrMngNo,
    objNo: 0,
    itemCount: 0,
    court: `온비드 공매${propType ? ` · ${propType}` : ""}`,
    name: building || name || "공매 물건",
    status,
    address: {
      road,
      lot: lot || address,
      building,
      area: shownArea
        ? `${formatArea(shownArea)}${String(areaSourceShown || "").includes("실거래") ? ` (${areaSourceShown})` : ""}`
        : ""
    },
    rights: {
      base: [propType, text(src.cltrUsgMclsCtgrNm), text(src.cltrUsgSclsCtgrNm)]
        .filter(Boolean)
        .join(" · "),
      baseNote: detail.occupation.length || detail.registryRows.length
        ? "점유관계·등기 주요정보는 온비드 상세(공매재산명세서·등기사항증명서 주요정보) 기준입니다"
        : "공매는 등기부보다 온비드 공매재산명세서(권리관계·점유관계)가 기준입니다",
      deposit: detail.occupantDeposit ? detail.occupantDeposit.text : "",
      depositNote: detail.occupantDeposit
        ? `${detail.occupantDeposit.who || "점유자"} 보증금 — 대항력·인수 여부는 공매재산명세서와 등기부로 대조하세요`
        : "점유자·임차인 보증금은 온비드 상세의 점유관계를 확인하세요",
      assume: delivery ? `인도·인수 책임 ${delivery}` : "",
      assumeNote: detail.occupation.length
        ? `점유 ${detail.occupation.slice(0, 3).join(" / ")}`
        : "점유관계·인수되는 권리는 공매재산명세서 기준으로 확인하세요",
      bidDeposit: detail.bidDeposit ? `${detail.bidDeposit}원` : "",
      bidDepositNote: detail.bidDeposit
        ? "공매보증금 — 입찰할 때 내는 돈이고 임차인 보증금이 아닙니다"
        : "공매보증금은 온비드 입찰 안내에서 확인하세요"
    },
    appraisal: {
      value: appraisalWon ? formatWon(wonToManwon(appraisalWon)) : "",
      minPrice: minWon ? formatWon(wonToManwon(minWon)) : text(src.lowstBidPrcIndctCont),
      rate
    },
    trades: price.trades,
    trades3m: price.trades3m,
    kbPrice,
    kbNote,
    volume12m: price.volume12m,
    volume: {
      total: price.volume12m == null ? 0 : price.volume12m,
      series: [],
      from: 0,
      to: 0,
      months: 0,
      avg: price.volume12m ? Number((price.volume12m / 12).toFixed(1)) : 0,
      api: true,
      range12m: true
    },
    nearby: price.nearby,
    nearbyVolume: price.nearbyVolume,
    registry,
    gongmae: {
      cltrMngNo,
      pbctCdtnNo: text(src.pbctCdtnNo),
      onbidCltrno: text(src.onbidCltrno),
      pbctNo: text(src.pbctNo),
      onbidPbancNo: text(src.onbidPbancNo),
      round: num(src.pbctNsq),
      propertyType: propType,
      disposal: text(src.dspsMthodNm),
      bidType: text(src.bidDivNm),
      bidMethod: text(src.bidMthodNm),
      competition: text(src.cptnMthodNm),
      usage: [text(src.cltrUsgMclsCtgrNm), text(src.cltrUsgSclsCtgrNm)].filter(Boolean).join(" "),
      status: text(src.pbctStatNm),
      failedCount: failed,
      bidStart: begin.label,
      bidEnd: end.label,
      bidTbd: begin.tbd && end.tbd,
      appraisalWon,
      minBidWon: minWon,
      landSqms: num(src.landSqms) || null,
      bldSqms: num(src.bldSqms) || null,
      share: text(src.alcYn),
      allocationDeadline: allocDate,
      delivery,
      requestOrg: text(src.rqstOrgNm),
      announceOrg: text(src.orgNm),
      thumbnail: text(src.thnlImgUrlAdr),
      corrected: text(src.crtnYn) === "Y",
      bidDeposit: detail.bidDeposit,
      occupantDeposit: detail.occupantDeposit ? detail.occupantDeposit.text : "",
      occupation: detail.occupation.join(" / "),
      allocation: detail.allocation.join(" / "),
      notes: detail.notes.slice(0, 6),
      photos: detail.photos.slice(0, 6),
      appraisalOrg: detail.appraisalOrg,
      appraiser: detail.appraiser,
      firstAnnounce: detail.firstAnnounce,
      onbidUrl: detailUrlOf(src),
      updatedLabel: onbidDateTime(String(src.mdfcnDt || "").slice(0, 12)).label
    },
    updatedAt: todaySeoul()
  };

  return {
    ok: true,
    mode: "detail",
    item,
    meta: {
      source: "한국자산관리공사 온비드 공매정보(공공데이터포털) + 국토교통부 아파트 매매 실거래가",
      kind: "gongmae",
      regionName: price.region ? `${price.region.sido} ${price.region.name}` : null,
      tradeScope: price.tradeScope,
      tradeErrors: price.errors,
      tradeRequested: price.requested,
      warnings,
      detailError: env.ok ? null : env.code,
      debug: input.debug ? { detail: detailJson, note: detail.note } : undefined
    }
  };
}

/* ---------------------------------------------------------------- 진단 */

/** 배포 후 키·서비스 상태를 확인하는 점검용(비밀값은 내보내지 않는다) */
export async function onbidProbe() {
  const key = serviceKey();
  const probe = {
    ok: true,
    key: key ? `set(${key.length} chars)` : "missing",
    keyEnv: process.env.ONBID_SERVICE_KEY
      ? "ONBID_SERVICE_KEY"
      : process.env.DATA_GO_KR_SERVICE_KEY
      ? "DATA_GO_KR_SERVICE_KEY"
      : "",
    list: null,
    detail: null,
    at: new Date().toISOString()
  };
  if (!key) {
    probe.ok = false;
    probe.list = { ok: false, code: "KEY_MISSING" };
    return probe;
  }
  const listEnv = await callOnbid(
    buildUrl(LIST_URL, {
      pageNo: 1,
      numOfRows: 1,
      resultType: "json",
      prptDivCd: "0007",
      pvctTrgtYn: "N",
      dspsMthodCd: "0001"
    })
  );
  probe.list = listEnv.ok
    ? {
        ok: true,
        total: listEnv.total,
        sample: listEnv.items[0] ? summarize(listEnv.items[0]) : null,
        rawKeys: listEnv.items[0] ? Object.keys(listEnv.items[0]).slice(0, 70) : []
      }
    : failure(listEnv);
  if (listEnv.ok && listEnv.items[0]) {
    const no = text(listEnv.items[0].cltrMngNo);
    const d = await fetchDetail(no, text(listEnv.items[0].pbctCdtnNo));
    probe.detail = d.ok
      ? {
          ok: true,
          count: d.items.length,
          keys: d.items[0] ? Object.keys(d.items[0]).slice(0, 70) : [],
          sample: d.items[0] || null
        }
      : failure(d);
  }
  return probe;
}
