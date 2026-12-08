/* 즐부 허브 — 인테리어 업체 데이터 읽기/조회 (서버 전용)
 *
 * 원본: 전국인테리어 공종별 업체DB(2026년 1월) 2,772곳.
 *   [시/도, 시/군/구, 공종, 업체명, 주소, 전화번호]
 *
 * 저장 위치 — 저장소에는 절대 두지 않는다(전화번호 포함).
 *   1순위: Vercel Blob 비공개 스토어의 `interior/vendors.json` (gzip)
 *   2순위: 환경변수 INTERIOR_VENDORS_B64 (gzip+base64, 비상용)
 *
 * 이 모듈은 한 번에 업체 1곳만 고르는 데 필요한 만큼만 쓴다.
 */

import { gunzipSync } from "node:zlib";
import { get } from "@vercel/blob";

export const BLOB_PATH = "interior/vendors.json";
const CACHE_MS = 10 * 60 * 1000;

/* 시/도 표기 통일 — 주소에 흔히 붙는 '특별시·광역시·도'를 떼고 DB 표기로 */
const SIDO_ALIAS = {
  서울: "서울", 서울특별시: "서울", 서울시: "서울",
  경기: "경기", 경기도: "경기",
  인천: "인천", 인천광역시: "인천",
  부산: "부산", 부산광역시: "부산",
  대구: "대구", 대구광역시: "대구",
  대전: "대전", 대전광역시: "대전",
  광주: "광주", 광주광역시: "광주",
  울산: "울산", 울산광역시: "울산",
  세종: "세종", 세종시: "세종", 세종특별자치시: "세종",
  강원: "강원", 강원도: "강원", 강원특별자치도: "강원",
  충북: "충북", 충청북도: "충북",
  충남: "충남", 충청남도: "충남",
  전북: "전북", 전라북도: "전북", 전북특별자치도: "전북",
  전남: "전남", 전라남도: "전남",
  경북: "경북", 경상북도: "경북",
  경남: "경남", 경상남도: "경남",
  제주: "제주", 제주도: "제주", 제주특별자치도: "제주"
};

/* 공종 별칭 — 화면에서 쓰는 말을 DB 공종으로 옮긴다. 값이 배열이면 여러 공종을 함께 본다. */
const TRADE_ALIAS = {
  철거: ["철거"], 해체: ["철거"], 철거공사: ["철거"],
  샷시: ["샷시(창호)"], 샤시: ["샷시(창호)"], 창호: ["샷시(창호)"], 유리: ["샷시(창호)"],
  중문: ["샷시(창호)"], 방충망: ["샷시(창호)"], "샷시(창호)": ["샷시(창호)"],
  난방: ["난방(배관)"], 배관: ["난방(배관)"], 보일러: ["난방(배관)"], "난방(배관)": ["난방(배관)"],
  목공: ["목공(문 문틀)"], 문: ["목공(문 문틀)"], 문틀: ["목공(문 문틀)"], 도어: ["목공(문 문틀)"],
  "목공(문 문틀)": ["목공(문 문틀)"], "목공(문문틀)": ["목공(문 문틀)"],
  싱크대: ["싱크대"], 주방: ["싱크대"], "주방(싱크대)": ["싱크대"],
  욕실: ["욕실"], 화장실: ["욕실"], 욕조: ["욕실"],
  타일: ["타일"],
  조명: ["조명(전기)"], 전기: ["조명(전기)"], "조명(전기)": ["조명(전기)"],
  필름: ["필름"], 인테리어필름: ["필름"], 시트지: ["필름"], 썬팅: ["필름"],
  도배: ["도배"], 벽지: ["도배"], "도배/장판": ["도배", "장판"], 도배장판: ["도배", "장판"],
  장판: ["장판"], 마루: ["장판"],
  청소: ["청소"], 입주청소: ["청소"], 이사청소: ["청소"]
};

let cache = null; // { at, rows, trades, sidos }
let loading = null;

function parsePayload(text) {
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = null;
  }
  const rows = Array.isArray(data && data.vendors) ? data.vendors : Array.isArray(data) ? data : [];
  const out = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 6) continue;
    const name = String(r[3] || "").trim();
    const phone = String(r[5] || "").replace(/\s+/g, "");
    if (!name || !phone) continue;
    out.push({
      key: name + "|" + phone,
      sido: String(r[0] || "").trim(),
      sigungu: String(r[1] || "").trim() || "-",
      trade: String(r[2] || "").trim(),
      name,
      address: String(r[4] || "").trim(),
      phone
    });
  }
  const trades = [];
  const sidos = [];
  for (const v of out) {
    if (trades.indexOf(v.trade) === -1) trades.push(v.trade);
    if (sidos.indexOf(v.sido) === -1) sidos.push(v.sido);
  }
  return { rows: out, trades: trades.sort(), sidos: sidos.sort(), version: (data && data.version) || "" };
}

async function readBlobText() {
  const result = await get(BLOB_PATH, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) {
    const err = new Error("blob 없음");
    err.code = "NO_BLOB";
    throw err;
  }
  const buf = Buffer.from(await new Response(result.stream).arrayBuffer());
  try {
    return gunzipSync(buf).toString("utf-8");
  } catch (e) {
    return buf.toString("utf-8"); // 압축하지 않은 JSON 을 올린 경우
  }
}

export async function loadInteriorData() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  if (loading) return loading;

  loading = (async () => {
    let text = "";
    try {
      text = await readBlobText();
    } catch (err) {
      const b64 = String(process.env.INTERIOR_VENDORS_B64 || "").trim();
      if (!b64) throw Object.assign(new Error("업체 데이터 없음"), { code: "NO_DATA", cause: err });
      const buf = Buffer.from(b64, "base64");
      try {
        text = gunzipSync(buf).toString("utf-8");
      } catch (e) {
        text = buf.toString("utf-8");
      }
    }
    const parsed = parsePayload(text);
    if (!parsed.rows.length) throw Object.assign(new Error("업체 데이터 비어 있음"), { code: "NO_DATA" });
    cache = { at: Date.now(), ...parsed };
    return cache;
  })();

  try {
    return await loading;
  } finally {
    loading = null;
  }
}

export function normalizeSido(value) {
  const s = String(value || "").replace(/\s+/g, "").trim();
  if (!s) return "";
  return SIDO_ALIAS[s] || "";
}

export function normalizeSigungu(value) {
  const s = String(value || "").replace(/\s+/g, "").trim();
  return s === "-" || s === "" ? "" : s;
}

/** 주소 한 줄에서 시/도·시/군/구를 뽑는다. '서울 송파구 석촌동 12-3' → { sido:'서울', sigungu:'송파구' } */
export function parseAddress(address) {
  const text = String(address || "").replace(/[,\u00b7]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return { sido: "", sigungu: "" };
  const tokens = text.split(" ");

  let sido = "";
  let sidoAt = -1;
  for (let i = 0; i < tokens.length && i < 4; i++) {
    const s = normalizeSido(tokens[i]);
    if (s) {
      sido = s;
      sidoAt = i;
      break;
    }
  }

  let sigungu = "";
  for (let i = Math.max(0, sidoAt) + 1; i < tokens.length && i < Math.max(0, sidoAt) + 3; i++) {
    const t = tokens[i].replace(/[()]/g, "");
    if (!t || t === sido) continue;
    if (/(시|군|구)$/.test(t) && t.length >= 2) {
      if (normalizeSido(t)) continue; /* '세종특별자치시' 처럼 시/도 이름이면 건너뛴다 */
      sigungu = t;
      break;
    }
  }

  /* 시/도를 못 찾았어도 '강남구' 처럼 구가 있으면 살린다 */
  if (!sido && !sigungu) {
    for (const t of tokens.slice(0, 3)) {
      const clean = t.replace(/[()]/g, "");
      if (/(구|시|군)$/.test(clean) && !normalizeSido(clean)) {
        sigungu = clean;
        break;
      }
    }
  }

  return { sido, sigungu };
}

/** 공종 요청을 DB 공종 목록으로 옮긴다. '전체'/빈 값 → null (모든 공종) */
export function resolveTrades(query, allTrades) {
  const raw = String(query || "").trim();
  if (!raw || raw === "전체" || raw.toLowerCase() === "all") return null;
  const parts = raw.split(/[/,+]/).map((s) => s.replace(/\s+/g, "").trim()).filter(Boolean);
  const picked = [];
  for (const p of parts) {
    if (TRADE_ALIAS[p]) {
      for (const t of TRADE_ALIAS[p]) if (picked.indexOf(t) === -1) picked.push(t);
      continue;
    }
    /* 괄호를 뗀 이름으로도 한 번 더 본다: '샷시' ↔ '샷시(창호)' */
    const bare = p.replace(/\(.*$/, "");
    if (TRADE_ALIAS[bare]) {
      for (const t of TRADE_ALIAS[bare]) if (picked.indexOf(t) === -1) picked.push(t);
      continue;
    }
    const hit = allTrades.find((t) => t.replace(/\s+/g, "") === p || t.replace(/\(.*$/, "") === bare);
    if (hit && picked.indexOf(hit) === -1) picked.push(hit);
  }
  return picked.length ? picked : null;
}

/** 조건에 맞는 후보 목록과 매칭 단계 — ① 시·군·구 ② 시/도 ③ 전국 */
export function pickPool(data, { sido, sigungu, trade }) {
  const trades = resolveTrades(trade, data.trades);
  const byTrade = (v) => !trades || trades.indexOf(v.trade) !== -1;

  let pool = [];
  let matchLevel = 0;

  if (sido && sigungu) {
    pool = data.rows.filter((v) => v.sido === sido && v.sigungu === sigungu && byTrade(v));
    if (pool.length) matchLevel = 1;
  }
  if (!pool.length && sigungu && !sido) {
    /* '송파구'처럼 구만 적어도 찾는다 */
    pool = data.rows.filter((v) => v.sigungu === sigungu && byTrade(v));
    if (pool.length) matchLevel = 1;
  }
  if (!pool.length && sido) {
    pool = data.rows.filter((v) => v.sido === sido && byTrade(v));
    if (pool.length) matchLevel = 2;
  }
  if (!pool.length) {
    pool = data.rows.filter(byTrade);
    if (pool.length) matchLevel = 3;
  }
  if (!pool.length) {
    /* 공종 자체가 DB 에 없으면 지역만으로라도 후보를 만든다 */
    if (sido) pool = data.rows.filter((v) => v.sido === sido);
    if (!pool.length) pool = data.rows;
    matchLevel = 4;
  }

  /* 같은 조건 안에서 순서가 매번 달라지지 않게 안정 정렬: 업체명 → 전화번호 */
  pool = pool.slice().sort((a, b) => (a.name === b.name ? a.phone.localeCompare(b.phone) : a.name.localeCompare(b.name, "ko")));

  return { pool, matchLevel, trades };
}
