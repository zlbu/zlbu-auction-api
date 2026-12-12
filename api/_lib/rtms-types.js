/* 국토교통부 실거래가 — 물건 종류별 데이터셋 (같은 공공데이터포털 인증키로 부르는 별도 오픈API)
   아파트만 있던 것에 연립·다세대, 오피스텔, 단독·다가구, 상업·업무용, 토지를 더했다.
   각 데이터셋은 포털에서 활용신청이 따로 승인되어야 하며, 안 된 키는
   SERVICE_KEY_IS_NOT_REGISTERED 로 거절된다 — 그때는 아파트 데이터셋으로 대신 계산한다. */
import { fetchText, mapLimit } from "./http.js";
import { parseWon } from "./format.js";
import { fetchMonth, serviceKey } from "./rtms.js";

const memo = new Map();
const MEMO_TTL_MS = 1000 * 60 * 30;

/* 서비스키는 인코딩키/디코딩키 둘 다 올 수 있다(rtms.js 와 같은 규칙). */
function keyParam(raw) {
  if (raw.includes("%")) return raw;
  return encodeURIComponent(raw);
}

export const DATASETS = {
  apt: {
    label: "아파트 매매",
    unit: "단지",
    url: "https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev",
    altUrl: "https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade",
    nameKeys: ["aptNm"],
    areaKeys: ["excluUseAr"],
    named: true,
    lookup: "아실에서 단지명으로 확인"
  },
  rh: {
    label: "연립·다세대 매매",
    unit: "단지",
    url: "https://apis.data.go.kr/1613000/RTMSDataSvcRHTrade/getRTMSDataSvcRHTrade",
    applyUrl: "https://www.data.go.kr/data/15126467/openapi.do",
    nameKeys: ["mhouseNm", "aptNm"],
    areaKeys: ["excluUseAr", "totalFloorAr"],
    named: true,
    lookup: "아실·네이버부동산에서 단지명으로 확인"
  },
  offi: {
    label: "오피스텔 매매",
    unit: "단지",
    url: "https://apis.data.go.kr/1613000/RTMSDataSvcOffiTrade/getRTMSDataSvcOffiTrade",
    applyUrl: "https://www.data.go.kr/data/15126464/openapi.do",
    nameKeys: ["offiNm", "aptNm"],
    areaKeys: ["excluUseAr", "totalFloorAr"],
    named: true,
    lookup: "아실에서 단지명으로 확인"
  },
  sh: {
    label: "단독·다가구 매매",
    unit: "지번",
    url: "https://apis.data.go.kr/1613000/RTMSDataSvcSHTrade/getRTMSDataSvcSHTrade",
    applyUrl: "https://www.data.go.kr/data/15126465/openapi.do",
    nameKeys: [],
    areaKeys: ["totalFloorAr", "plottageAr", "excluUseAr"],
    named: false,
    lookup: "네이버부동산에서 지번으로 확인"
  },
  nrg: {
    label: "상업·업무용 매매",
    unit: "건물",
    url: "https://apis.data.go.kr/1613000/RTMSDataSvcNrgTrade/getRTMSDataSvcNrgTrade",
    applyUrl: "https://www.data.go.kr/data/15126463/openapi.do",
    nameKeys: ["bldNm"],
    areaKeys: ["buildingAr", "plottageAr", "excluUseAr"],
    named: true,
    lookup: "네이버부동산·상가정보에서 지번으로 확인"
  },
  land: {
    label: "토지 매매",
    unit: "지번",
    url: "https://apis.data.go.kr/1613000/RTMSDataSvcLandTrade/getRTMSDataSvcLandTrade",
    applyUrl: "https://www.data.go.kr/data/15126466/openapi.do",
    nameKeys: [],
    areaKeys: ["landArea", "area", "totalFloorAr"],
    named: false,
    lookup: "이응(공공데이터 토지 실거래)·네이버부동산에서 지번으로 확인"
  }
};

export function datasetOf(kind) {
  return DATASETS[kind] || DATASETS.apt;
}

/* 한 서버 인스턴스에서 활용신청이 거절된 데이터셋은 다시 부르지 않는다(호출 한도 보호). */
const rejected = new Map();

function pickStr(item, keys) {
  for (const key of keys) {
    const v = item?.[key];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function pickNum(item, keys) {
  for (const key of keys) {
    const v = item?.[key];
    if (v === undefined || v === null) continue;
    const n = Number(String(v).replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/* 데이터셋마다 항목 이름이 달라서(aptNm·mhouseNm·offiNm·bldNm, excluUseAr·buildingAr·landArea)
   이름 후보를 훑어 같은 모양으로 맞춘다. */
function normalizeTyped(item, kind, lawdCd, ym) {
  const ds = datasetOf(kind);
  const bonbun = String(item?.bonbun ?? "").replace(/^0+/, "");
  const bubun = String(item?.bubun ?? "").replace(/^0+/, "");
  const jibun = bonbun
    ? `${bonbun}${bubun ? `-${bubun}` : ""}`
    : String(item?.jibun || "").trim();
  return {
    lawdCd,
    ym,
    kind,
    aptNm: pickStr(item, ds.nameKeys),
    umdNm: pickStr(item, ["umdNm"]),
    jibun,
    area: pickNum(item, ds.areaKeys),
    floor: Number(item?.floor) || null,
    price: parseWon(pickStr(item, ["dealAmount", "dealAmt"])),
    year: Number(item?.dealYear) || null,
    month: Number(item?.dealMonth) || null,
    day: Number(item?.dealDay) || null,
    jimok: pickStr(item, ["jimok"]),
    buildingType: pickStr(item, ["buildingType", "buildingUse", "mainPurpsCdNm"]),
    dealingGbn: pickStr(item, ["dealingGbn"]),
    canceled: Boolean(String(item?.cdealType || "").trim()),
    rgstDate: pickStr(item, ["rgstDate"])
  };
}

/** 물건 종류별 한 달치 실거래 */
export async function fetchTypeMonth(kind, lawdCd, ym) {
  const ds = datasetOf(kind);
  const key = serviceKey();
  if (!key) return { ok: false, code: "NO_KEY", items: [], message: "DATA_GO_KR_SERVICE_KEY 미설정" };
  if (rejected.has(kind)) {
    return { ok: false, code: "KEY_REJECTED", items: [], message: rejected.get(kind) };
  }

  const memoKey = `type:${kind}:${lawdCd}:${ym}`;
  const hit = memo.get(memoKey);
  if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit.value;

  const url = `${ds.url}?serviceKey=${keyParam(key)}&LAWD_CD=${lawdCd}&DEAL_YMD=${ym}&numOfRows=1000&pageNo=1&_type=json`;
  let result;
  try {
    const res = await fetchText(url, { headers: { Accept: "application/json" } }, 15000);
    if (res.status === 403 || res.text.includes("SERVICE_KEY_IS_NOT_REGISTERED")) {
      const message = `${ds.label} 실거래 활용신청이 승인되지 않은 키입니다`;
      rejected.set(kind, message);
      result = { ok: false, code: "KEY_REJECTED", items: [], message };
    } else {
      let doc = null;
      try {
        doc = JSON.parse(res.text);
      } catch {
        doc = null;
      }
      if (!doc) {
        const msg = (res.text.match(/<returnAuthMsg>([^<]*)</) || [])[1] || res.text.slice(0, 200);
        result = { ok: false, code: "XML_RESPONSE", items: [], message: msg };
      } else {
        const code = doc?.response?.header?.resultCode;
        if (code && !["00", "000", "0000"].includes(String(code))) {
          const msg = doc?.response?.header?.resultMsg || `resultCode ${code}`;
          if (/NOT_REGISTERED|NO_OPENAPI|FORBIDDEN/i.test(String(code) + msg)) {
            rejected.set(kind, `${ds.label} 실거래 활용신청이 승인되지 않은 키입니다`);
          }
          result = { ok: false, code: "API_ERROR", items: [], message: msg };
        } else {
          const raw = doc?.response?.body?.items?.item;
          const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
          result = { ok: true, code: "OK", items: list.map((it) => normalizeTyped(it, kind, lawdCd, ym)) };
        }
      }
    }
  } catch (err) {
    result = { ok: false, code: "NETWORK", items: [], message: String(err && err.message ? err.message : err) };
  }

  if (result.ok) memo.set(memoKey, { at: Date.now(), value: result });
  return result;
}

/** 물건 종류별 여러 달치·여러 시군구 실거래를 한 배열로 */
export async function fetchTypeTrades(kind, lawdCds, months, concurrency = 4) {
  const jobs = [];
  for (const lawdCd of lawdCds) {
    for (const ym of months) jobs.push({ lawdCd, ym });
  }
  const run = async ({ lawdCd, ym }, index) => {
    if (index) await new Promise((res) => setTimeout(res, Math.min(index * 80, 1200)));
    let r = await fetchTypeMonth(kind, lawdCd, ym);
    if (!r.ok && ["NETWORK", "XML_RESPONSE", "API_ERROR"].includes(r.code)) {
      await new Promise((res) => setTimeout(res, 600));
      memo.delete(`type:${kind}:${lawdCd}:${ym}`);
      r = await fetchTypeMonth(kind, lawdCd, ym);
    }
    return { ...r, lawdCd, ym };
  };
  const results = await mapLimit(jobs, concurrency, run);
  const items = [];
  const errors = [];
  let keyRejected = false;
  for (const r of results) {
    if (!r) continue;
    if (r.error) {
      errors.push({ code: "JOB_ERROR", message: r.error });
      continue;
    }
    if (r.ok) items.push(...r.items);
    else if (r.code && r.code !== "NO_KEY") {
      if (r.code === "KEY_REJECTED") keyRejected = true;
      errors.push({ code: r.code, message: r.message, lawdCd: r.lawdCd, ym: r.ym });
    }
  }
  return { ok: !keyRejected, items, errors, requested: jobs.length, keyRejected };
}

/** 데이터셋별 활용신청 상태 점검 — 점검용(/api/probe)이 부릅니다. */
export async function datasetStatus(lawdCd, ym) {
  const out = {};
  for (const kind of Object.keys(DATASETS)) {
    const r = kind === "apt" ? await fetchMonth(lawdCd, ym, { endpoint: "dev" }) : await fetchTypeMonth(kind, lawdCd, ym);
    out[kind] = {
      label: datasetOf(kind).label,
      ok: Boolean(r.ok),
      code: r.code || "",
      message: r.message || "",
      count: (r.items || []).length,
      sample: (r.items || [])[0] || null
    };
  }
  return out;
}
