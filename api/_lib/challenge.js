/* 즐부 챌린지 — 신청 접수·집계·관리자 API
 *
 *   POST   /api/challenge
 *     { kind, round?, name, phone, teatime?, finisher?, memo?, month?, hp? }
 *     → 201 { ok:true, id, month, application:{…}, counts }
 *     서버가 id · month(한국 시간 기준 이번 달) · createdAt · fee(금액) · depositChecked:false
 *     · chartChecked:false 를 붙인다. hp(허니팟)가 채워졌거나 같은 IP 가 연달아 보내면 저장하지 않는다.
 *
 *   GET    /api/challenge            (공개)
 *     → { ok:true, month, counts:{ total, continue, newRetry, pause, teatime, deposit, chart }, updatedAt }
 *     이름·연락처·메모 같은 개인정보는 절대 내보내지 않는다. 익명 집계 수치만.
 *
 *   GET    /api/challenge?admin=1    (관리자: 헤더 x-admin-token 또는 ?token=)
 *     → { ok:true, month?, counts, sums:{ overall:{count,fee,feePaid}, byMonth:{…} }, months:[…], items:[…] }
 *     ?month=2026-12 · ?kind=continue · ?q=이름/전화 끝자리 로 거른다.
 *     sums = 신청 건마다 서버가 계산해 붙여 둔 fee(입금 예정 금액)의 월별·전체 합계.
 *
 *   PATCH  /api/challenge            (관리자)
 *     { id, depositChecked?, chartChecked?, adminNote? }
 *     → { ok:true, application:{…}, counts }
 *
 *   DELETE /api/challenge?id=…       (관리자)
 *     → { ok:true, id, counts }
 *
 * 저장소: Vercel Blob 비공개 스토어의 challenge/applications.json 한 파일.
 *   support/comments.json 과 같은 방식 — 매번 읽어 고쳐 쓰고, ifMatch(ETag) 로 동시 저장을 막고,
 *   부딪히면 한 번 다시 읽어 합쳐 쓴다. 지우지 않는 한 계속 쌓인다(최근 20,000건까지 보관).
 *
 * 관리자 비밀값: 환경변수 SUPPORT_ADMIN_TOKEN 이 있으면 그 값, 없으면 "zlbu"
 *   (support.html·challenge.html 의 ?admin=zlbu 화면과 같은 열쇠).
 *
 * 배포 메모: Vercel Hobby 플랜은 배포당 서버리스 함수가 12개까지라 새 함수 파일을 만들지 않고
 *   vercel.json 의 rewrite 로 /api/challenge → /api/support-comments?api=challenge 에 연결한다.
 *   (api/support-comments.js 가 맨 앞에서 이 파일의 challengeHandler 로 넘긴다.)
 */

import { put, get } from "@vercel/blob";
import { handlePreflight, sendJson } from "./http.js";

const STORE_PATH = "challenge/applications.json";
const STORE_VERSION = 1;
const MAX_KEEP = 20000;   /* 사실상 영구 보관 — 넘어가면 오래된 것부터 정리(100건/월이면 16년분) */

const MAX_NAME = 20;
const MAX_MEMO = 200;
const COOLDOWN_MS = 20000;          // 같은 IP 연속 제출 간격
const MAX_PER_IP_HOUR = 12;

/* 신청 구분 — 화면(challenge.html)과 같은 키를 쓴다. */
const KINDS = new Map([
  ["continue", "지속 완주자"],
  ["new", "신규·재도전"],
  ["pause", "중단·휴식"],
  ["teatime", "티타임만 참석"]
]);

/* 완주 회차 구간 — 24회 이상은 지속 신청이 무료다. */
const ROUNDS = new Map([
  ["24", { label: "24회 이상 (무료)", fee: 0 }],
  ["20", { label: "20회 이상", fee: 30000 }],
  ["12", { label: "12회 이상", fee: 30000 }],
  ["6", { label: "6회 이상", fee: 30000 }],
  ["3", { label: "3~5회", fee: 30000 }],
  ["1", { label: "1~2회", fee: 30000 }]
]);

const FEE_NEW = 100000;
const FEE_TEATIME = 25000;

/* 서버 인스턴스마다 하나 — 같은 사람이 연달아 넣는 것만 막는 정도로 쓴다. */
const lastByIp = new Map();

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "");
  return (fwd.split(",")[0] || req.headers["x-real-ip"] || "unknown").trim();
}

function isNotFound(err) {
  const s = String((err && (err.name || "") + " " + (err && err.message)) || "");
  return /not.?found|404/i.test(s);
}

function initBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") {
    if (b.length > 8000) return null;
    try {
      return JSON.parse(b);
    } catch (e) {
      return Object.fromEntries(new URLSearchParams(b));
    }
  }
  if (typeof b === "object") return b;
  return {};
}

/* 저장 가능한 한 줄 텍스트로 — 꺾쇠괄호를 지우고 화면에는 textContent 로만 넣는다. */
function cleanText(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/* 연락처는 숫자만 남겨 010-0000-0000 으로 맞춘다. 휴대폰 번호만 받는다. */
function normalizePhone(value) {
  const digits = String(value == null ? "" : value).replace(/[^\d]/g, "");
  const local = digits.startsWith("82") ? "0" + digits.slice(2) : digits;
  if (!/^01[016789]\d{7,8}$/.test(local)) return "";
  const m = local.match(/^(01[016789])(\d{3,4})(\d{4})$/);
  if (!m) return "";
  return m[1] + "-" + m[2] + "-" + m[3];
}

/* 이번 달 — 한국 시간(UTC+9) 기준. */
function kstMonth(date) {
  const d = date || new Date();
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 7);
}

function newId() {
  return "ch" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function feeOf(kind, round, finisher) {
  if (kind === "new") return FEE_NEW;
  if (kind === "pause") return 0;
  if (kind === "teatime") return finisher ? 0 : FEE_TEATIME;
  const r = ROUNDS.get(String(round || ""));
  return r ? r.fee : 30000;
}

async function readStore() {
  try {
    const result = await get(STORE_PATH, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return { ok: true, items: [], etag: null, updatedAt: null };
    }
    const text = await new Response(result.stream).text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = null;
    }
    const items = Array.isArray(data && data.items) ? data.items.filter(isItem) : [];
    return {
      ok: true,
      items,
      etag: (result.blob && result.blob.etag) || null,
      updatedAt: (data && data.updatedAt) || null
    };
  } catch (err) {
    if (isNotFound(err)) return { ok: true, items: [], etag: null, updatedAt: null };
    console.error("[challenge] read failed:", err && err.name + ": " + err.message);
    return { ok: false, items: [], etag: null, updatedAt: null, error: err };
  }
}

function isItem(c) {
  return c && typeof c === "object" && typeof c.id === "string" && typeof c.name === "string";
}

async function writeStore(items, etag) {
  const body = JSON.stringify({
    v: STORE_VERSION,
    updatedAt: new Date().toISOString(),
    items: items.slice(0, MAX_KEEP)
  });
  return put(STORE_PATH, body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
    ...(etag ? { ifMatch: etag } : {})
  });
}

function adminToken() {
  return String(process.env.SUPPORT_ADMIN_TOKEN || "zlbu").trim();
}

function tokenOk(req, body) {
  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");
  const given = String(
    req.headers["x-admin-token"] || url.searchParams.get("token") || (body && body.token) || ""
  ).trim();
  const expected = adminToken();
  if (!given || !expected) return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function originOk(req) {
  const origin = String(req.headers.origin || "");
  return (
    !origin ||
    origin === "https://zlbu.github.io" ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https:\/\/appassets\.androidplatform\.net$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin)
  );
}

/* 공개 집계 — 이름·연락처·메모는 절대 담지 않는다. */
function countsOf(items, month) {
  const list = month ? items.filter((c) => c.month === month) : items;
  const counts = {
    total: list.length,
    continue: 0,
    newRetry: 0,
    pause: 0,
    teatime: 0,
    teatimeYes: 0,
    deposit: 0,
    chart: 0
  };
  for (const c of list) {
    if (c.kind === "continue") counts.continue += 1;
    else if (c.kind === "new") counts.newRetry += 1;
    else if (c.kind === "pause") counts.pause += 1;
    else if (c.kind === "teatime") counts.teatime += 1;
    if (c.teatime) counts.teatimeYes += 1;
    if (c.depositChecked) counts.deposit += 1;
    if (c.chartChecked) counts.chart += 1;
  }
  return counts;
}

/* 관리자용 돈 합계 — 입금 예정 금액과 입금 확인된 금액. 공개 응답에는 넣지 않는다. */
function moneyOf(list) {
  let fee = 0;
  let feePaid = 0;
  for (const c of list) {
    const f = Number(c.fee) || 0;
    fee += f;
    if (c.depositChecked) feePaid += f;
  }
  return { count: list.length, fee, feePaid };
}

/* 관리자 목록 — 최신순. */
function adminView(c) {
  return {
    id: c.id,
    month: c.month,
    kind: c.kind,
    kindLabel: KINDS.get(c.kind) || c.kind,
    round: c.round || "",
    roundLabel: c.round && ROUNDS.has(c.round) ? ROUNDS.get(c.round).label : "",
    name: c.name,
    phone: c.phone || "",
    teatime: !!c.teatime,
    finisher: c.finisher === true ? true : c.finisher === false ? false : null,
    fee: Number(c.fee) || 0,
    memo: c.memo || "",
    depositChecked: !!c.depositChecked,
    depositCheckedAt: c.depositCheckedAt || null,
    chartChecked: !!c.chartChecked,
    chartCheckedAt: c.chartCheckedAt || null,
    adminNote: c.adminNote || "",
    createdAt: c.createdAt
  };
}

export async function challengeHandler(req, res) {
  if (handlePreflight(req, res)) return;

  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");

  /* ---------- 신청 접수 ---------- */
  if (req.method === "POST") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ORIGIN_NOT_ALLOWED",
        message: "허용되지 않은 곳에서 온 요청입니다."
      });
    }

    const body = initBody(req);
    if (!body) {
      return sendJson(req, res, 413, { ok: false, code: "BODY_TOO_LARGE", message: "보낸 내용이 너무 큽니다." });
    }

    /* 허니팟 — 사람에게는 보이지 않는 칸. 채워졌으면 저장하지 않고 성공한 척한다. */
    if (String(body.hp || "").trim()) {
      return sendJson(req, res, 200, { ok: true, spam: true, id: null, counts: null });
    }

    const kind = String(body.kind || "").trim();
    if (!KINDS.has(kind)) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "KIND_REQUIRED",
        message: "신청 구분을 골라 주세요."
      });
    }

    let round = "";
    if (kind === "continue" || kind === "pause") {
      round = String(body.round || "").trim();
      if (!ROUNDS.has(round)) {
        return sendJson(req, res, 400, {
          ok: false,
          code: "ROUND_REQUIRED",
          message: "완주 회차 구간을 골라 주세요."
        });
      }
    }

    const name = cleanText(body.name, MAX_NAME);
    if (!name) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "NAME_REQUIRED",
        message: "이름(닉네임)을 적어 주세요."
      });
    }

    const phone = normalizePhone(body.phone);
    if (!phone) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "PHONE_INVALID",
        message: "연락처를 010-0000-0000 형식으로 적어 주세요."
      });
    }

    const memo = cleanText(body.memo, MAX_MEMO);

    let teatime = body.teatime === true || String(body.teatime) === "true" || String(body.teatime) === "1";
    let finisher = null;
    if (kind === "teatime") {
      teatime = true;
      const f = body.finisher;
      if (f === true || String(f) === "true" || String(f) === "yes" || String(f) === "1") finisher = true;
      else if (f === false || String(f) === "false" || String(f) === "no" || String(f) === "0") finisher = false;
      else {
        return sendJson(req, res, 400, {
          ok: false,
          code: "FINISHER_REQUIRED",
          message: "완주자이신지 골라 주세요. 완주자는 티타임이 무료입니다."
        });
      }
    }

    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.month || ""))
      ? String(body.month)
      : kstMonth();

    const ip = clientIp(req);
    const now = Date.now();
    const state = lastByIp.get(ip) || { at: 0, hourStart: now, hourCount: 0 };
    if (now - state.at < COOLDOWN_MS) {
      return sendJson(req, res, 429, {
        ok: false,
        code: "TOO_FAST",
        message: "방금 신청서가 접수됐습니다. 잠시 뒤 다시 보내 주세요."
      });
    }
    if (now - state.hourStart > 3600000) {
      state.hourStart = now;
      state.hourCount = 0;
    }
    if (state.hourCount >= MAX_PER_IP_HOUR) {
      return sendJson(req, res, 429, {
        ok: false,
        code: "TOO_MANY",
        message: "잠시 뒤 다시 시도해 주세요."
      });
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "신청서 저장소에 잠시 연결하지 못했습니다. 1분 뒤 다시 보내 주세요."
      });
    }

    const item = {
      id: newId(),
      month,
      kind,
      round,
      name,
      phone,
      teatime,
      finisher,
      fee: feeOf(kind, round, finisher),
      memo,
      depositChecked: false,
      depositCheckedAt: null,
      chartChecked: false,
      chartCheckedAt: null,
      adminNote: "",
      createdAt: new Date().toISOString()
    };

    let items = [item, ...store.items].slice(0, MAX_KEEP);
    try {
      await writeStore(items, store.etag);
    } catch (err) {
      console.error("[challenge] write retry:", err && err.name + ": " + err.message);
      const again = await readStore();
      if (!again.ok) {
        return sendJson(req, res, 503, {
          ok: false,
          code: "STORE_UNAVAILABLE",
          message: "신청서 저장이 끝나지 않았습니다. 1분 뒤 다시 보내 주세요."
        });
      }
      items = [item, ...again.items].slice(0, MAX_KEEP);
      try {
        await writeStore(items, null);
      } catch (err2) {
        console.error("[challenge] write failed:", err2 && err2.name + ": " + err2.message);
        return sendJson(req, res, 502, {
          ok: false,
          code: "SAVE_FAILED",
          message: "신청서 저장이 끝나지 않았습니다. 1분 뒤 다시 보내 주세요."
        });
      }
    }

    lastByIp.set(ip, { at: now, hourStart: state.hourStart, hourCount: state.hourCount + 1 });
    if (lastByIp.size > 800) {
      for (const [k, v] of lastByIp) if (now - v.at > 86400000) lastByIp.delete(k);
    }

    return sendJson(req, res, 201, {
      ok: true,
      id: item.id,
      month,
      application: adminView(item),
      counts: countsOf(items, month)
    });
  }

  /* ---------- 조회 (공개 집계 / 관리자 목록) ---------- */
  if (req.method === "GET") {
    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "신청 현황을 잠시 읽지 못했습니다. 잠시 뒤 새로 고쳐 주세요."
      });
    }

    const monthParam = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(url.searchParams.get("month") || ""))
      ? String(url.searchParams.get("month"))
      : "";

    const adminWanted =
      tokenOk(req, null) ||
      url.searchParams.get("admin") === "1" ||
      url.searchParams.get("admin") === "true";

    if (!adminWanted) {
      const month = monthParam || kstMonth();
      return sendJson(req, res, 200, {
        ok: true,
        month,
        counts: countsOf(store.items, month),
        updatedAt: store.updatedAt
      });
    }

    if (!tokenOk(req, null)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ADMIN_ONLY",
        message: "관리자만 신청 목록을 볼 수 있습니다."
      });
    }

    const kindParam = String(url.searchParams.get("kind") || "").trim();
    const q = cleanText(url.searchParams.get("q") || "", 20).toLowerCase();
    const digits = String(url.searchParams.get("q") || "").replace(/[^\d]/g, "");

    let list = store.items;
    if (monthParam) list = list.filter((c) => c.month === monthParam);
    if (KINDS.has(kindParam)) list = list.filter((c) => c.kind === kindParam);
    if (q) {
      list = list.filter((c) => {
        const nameHit = c.name.toLowerCase().includes(q);
        const phoneHit = digits ? String(c.phone || "").replace(/[^\d]/g, "").includes(digits) : false;
        const memoHit = String(c.memo || "").toLowerCase().includes(q);
        return nameHit || phoneHit || memoHit;
      });
    }

    const months = Array.from(new Set(store.items.map((c) => c.month))).sort().reverse();

    const byMonth = {};
    for (const c of store.items) {
      byMonth[c.month] = byMonth[c.month] || [];
      byMonth[c.month].push(c);
    }
    const sums = { overall: moneyOf(store.items), byMonth: {} };
    Object.keys(byMonth).forEach(function (m) { sums.byMonth[m] = moneyOf(byMonth[m]); });

    return sendJson(req, res, 200, {
      ok: true,
      month: monthParam || kstMonth(),
      months: months.length ? months : [kstMonth()],
      counts: countsOf(store.items, monthParam || kstMonth()),
      sums,
      total: list.length,
      updatedAt: store.updatedAt,
      items: list.slice(0, MAX_KEEP).map(adminView)
    });
  }

  /* ---------- 관리자 수정 (입금확인 · 검산도표 · 메모) ---------- */
  if (req.method === "PATCH" || req.method === "PUT") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, { ok: false, code: "ORIGIN_NOT_ALLOWED", message: "허용되지 않은 곳에서 온 요청입니다." });
    }
    const body = initBody(req);
    if (!body) {
      return sendJson(req, res, 413, { ok: false, code: "BODY_TOO_LARGE", message: "보낸 내용이 너무 큽니다." });
    }
    if (!tokenOk(req, body)) {
      return sendJson(req, res, 403, { ok: false, code: "ADMIN_ONLY", message: "관리자만 고칠 수 있습니다." });
    }

    const id = String(body.id || url.searchParams.get("id") || "").trim();
    if (!id) {
      return sendJson(req, res, 400, { ok: false, code: "ID_REQUIRED", message: "고칠 신청 id 가 없습니다." });
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "신청서 저장소에 잠시 연결하지 못했습니다." });
    }
    const target = store.items.find((c) => c.id === id);
    if (!target) {
      return sendJson(req, res, 404, { ok: false, code: "NOT_FOUND", message: "이미 지워졌거나 없는 신청입니다." });
    }

    const now = new Date().toISOString();
    const fields = {};
    const boolish = (v) => v === true || String(v) === "true" || String(v) === "1";

    if (Object.prototype.hasOwnProperty.call(body, "depositChecked")) {
      fields.depositChecked = boolish(body.depositChecked);
      fields.depositCheckedAt = fields.depositChecked ? now : null;
    }
    if (Object.prototype.hasOwnProperty.call(body, "chartChecked")) {
      fields.chartChecked = boolish(body.chartChecked);
      fields.chartCheckedAt = fields.chartChecked ? now : null;
    }
    if (Object.prototype.hasOwnProperty.call(body, "adminNote")) {
      fields.adminNote = cleanText(body.adminNote, MAX_MEMO);
    }
    if (!Object.keys(fields).length) {
      return sendJson(req, res, 400, { ok: false, code: "NOTHING_TO_UPDATE", message: "고칠 내용이 없습니다." });
    }

    const applyTo = (list) => list.map((c) => (c.id === id ? { ...c, ...fields } : c));
    let items = applyTo(store.items);
    try {
      await writeStore(items, store.etag);
    } catch (err) {
      console.error("[challenge] patch retry:", err && err.name + ": " + err.message);
      const again = await readStore();
      if (!again.ok || !again.items.some((c) => c.id === id)) {
        return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요." });
      }
      items = applyTo(again.items);
      try {
        await writeStore(items, null);
      } catch (err2) {
        console.error("[challenge] patch failed:", err2 && err2.name + ": " + err2.message);
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요." });
      }
    }

    const updated = items.find((c) => c.id === id);
    return sendJson(req, res, 200, {
      ok: true,
      application: adminView(updated),
      counts: countsOf(items, updated && updated.month)
    });
  }

  /* ---------- 관리자 삭제 ---------- */
  if (req.method === "DELETE") {
    const body = initBody(req) || {};
    if (!tokenOk(req, body)) {
      return sendJson(req, res, 403, { ok: false, code: "ADMIN_ONLY", message: "관리자만 삭제할 수 있습니다." });
    }
    const id = String(url.searchParams.get("id") || body.id || "").trim();
    if (!id) {
      return sendJson(req, res, 400, { ok: false, code: "ID_REQUIRED", message: "삭제할 신청 id 가 없습니다." });
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "신청서 저장소에 잠시 연결하지 못했습니다." });
    }
    const items = store.items.filter((c) => c.id !== id);
    if (items.length === store.items.length) {
      return sendJson(req, res, 404, { ok: false, code: "NOT_FOUND", message: "이미 지워졌거나 없는 신청입니다." });
    }

    try {
      await writeStore(items, store.etag);
    } catch (err) {
      const again = await readStore();
      if (!again.ok) {
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "삭제가 끝나지 않았습니다." });
      }
      try {
        await writeStore(again.items.filter((c) => c.id !== id), null);
      } catch (err2) {
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "삭제가 끝나지 않았습니다." });
      }
    }

    return sendJson(req, res, 200, { ok: true, id, counts: countsOf(items, kstMonth()) });
  }

  return sendJson(req, res, 405, {
    ok: false,
    code: "METHOD_NOT_ALLOWED",
    message: "GET·POST·PATCH·DELETE 로만 부를 수 있습니다."
  });
}
