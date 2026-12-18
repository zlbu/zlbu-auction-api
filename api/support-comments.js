/* 즐부 허브 · Healu Sleep — 응원 댓글(방명록) API
 *
 *   GET    /api/support-comments?site=healu&limit=30
 *          → { ok:true, site, count, comments:[{ id, name, amount, message, at }], updatedAt }
 *
 *   POST   /api/support-comments
 *          { site?: "healu", name?: "닉네임", amount?: 10000, message: "응원 한 마디", hp?: "" (허니팟) }
 *          → { ok:true, comment:{...}, editToken, count }
 *          editToken 은 이 브라우저만 보관(localStorage) — 나중에 이 댓글을 고칠 열쇠.
 *          서버에는 그 해시(editHash)만 남기고 공개 조회에는 내보내지 않는다.
 *          → { ok:false, code, message }
 *
 *   PATCH  /api/support-comments
 *          { id, site?, editToken?, name?, message? }   (또는 헤더 x-edit-token / x-admin-token)
 *          → { ok:true, comment:{...}, count }
 *          금액(amount)은 작성자도 고칠 수 없다 — 결제 표식으로만 붙는다.
 *          관리자(x-admin-token)만 { amount } 로 보정할 수 있다(결제했는데 배지가 빠진
 *          댓글을 바로잡는 용도). 보정하면 amountBy:"admin" 이 남는다.
 *
 *   DELETE /api/support-comments?id=...&site=healu   (헤더 x-admin-token 또는 ?token=)
 *          → { ok:true, id, count }
 *
 * 저장소: Vercel Blob(비공개 스토어). 사이트별로 파일을 나눠 쓴다(site=healu 는 Healu Sleep
 *   전용 후원 페이지의 영어 댓글) — 즐부 허브의 부동산 댓글과 섞이지 않는다.
 *     (기본) support/comments.json        즐부 허브 후원 페이지
 *     healu  support/healu-comments.json  Healu Sleep 영문 후원 페이지
 *   매번 읽어 고쳐 쓰되, ifMatch(ETag) 로 동시에 들어온 두 댓글이 서로를 덮어쓰지 않게 하고
 *   실패하면 한 번 다시 읽어 합쳐 쓴다. 댓글은 최근 300개만 남긴다.
 *
 * 관리자 삭제 비밀값: 환경변수 SUPPORT_ADMIN_TOKEN 이 있으면 그 값, 없으면 "zlbu"
 *   (support.html 의 ?admin=zlbu 화면과 짝을 이룬다).
 */

import { createHash, randomBytes } from "node:crypto";
import { put, get } from "@vercel/blob";
import { handlePreflight, sendJson } from "./_lib/http.js";
import { loadOrder } from "./_lib/orders.js";
import { verifyPay } from "./_lib/payclaim.js";
import { challengeHandler } from "./_lib/challenge.js";
import { authHandler } from "./_lib/auth.js";

const STORE_VERSION = 1;
const MAX_KEEP = 300;
const MAX_NAME = 20;
const MAX_MESSAGE = 300;
const MIN_AMOUNT = 1000;
const MAX_AMOUNT = 1000000;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const POST_COOLDOWN_MS = 15000;
const PAID_STATE = "4";              // 페이앱 pay_state 4 = 결제완료(응원 금액 확인용)

/* 사이트별 저장 위치와 기본 익명 이름.
   site 파라미터가 없으면 예전과 같은 즐부 허브 댓글을 읽고 쓴다(기존 페이지 그대로 동작). */
const SITES = new Map([
  ["zlbu", { path: "support/comments.json", defaultName: "익명의 응원자" }],
  ["", { path: "support/comments.json", defaultName: "익명의 응원자" }],
  ["healu", { path: "support/healu-comments.json", defaultName: "A quiet supporter" }]
]);

function siteOf(value) {
  const key = String(value == null ? "" : value).trim().toLowerCase();
  if (!SITES.has(key)) return null;
  return key === "" ? "zlbu" : key;
}

/* 서버 인스턴스마다 하나 — 같은 사람이 연달아 도배하는 것만 막는 정도로 쓴다. */
const lastPostByIp = new Map();

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "");
  return (fwd.split(",")[0] || req.headers["x-real-ip"] || "unknown").trim();
}

function isNotFound(err) {
  const s = String((err && (err.name || "") + " " + (err && err.message)) || "");
  return /not.?found|404/i.test(s);
}

/* 글자를 저장 가능한 한 줄 텍스트로 정리한다. 꺾쇠괄호는 저장 전에 지우고,
   화면에는 항상 textContent 로 넣어 XSS 가 생길 자리를 없앤다. */
function cleanText(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function newId() {
  return (
    "c" +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 6)
  );
}

/* 작성자 본인 확인용 열쇠 — 24자리 난수. 저장소에는 해시만 남긴다. */
function newEditToken() {
  return randomBytes(18).toString("base64url");
}

function hashToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

function initBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") {
    try {
      return JSON.parse(b);
    } catch (e) {
      return Object.fromEntries(new URLSearchParams(b));
    }
  }
  return b;
}

async function readStore(site) {
  const path = SITES.get(site).path;
  try {
    const result = await get(path, { access: "private", useCache: false });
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
    const items = Array.isArray(data && data.items) ? data.items.filter(isComment) : [];
    return {
      ok: true,
      items,
      etag: (result.blob && result.blob.etag) || null,
      updatedAt: (data && data.updatedAt) || null
    };
  } catch (err) {
    if (isNotFound(err)) return { ok: true, items: [], etag: null, updatedAt: null };
    console.error("[support-comments] read failed:", err && (err.name + ": " + err.message));
    return { ok: false, items: [], etag: null, updatedAt: null, error: err };
  }
}

function isComment(c) {
  return c && typeof c === "object" && typeof c.id === "string" && typeof c.message === "string";
}

async function writeStore(site, items, etag) {
  const path = SITES.get(site).path;
  const body = JSON.stringify({
    v: STORE_VERSION,
    updatedAt: new Date().toISOString(),
    items: items.slice(0, MAX_KEEP)
  });
  return put(path, body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
    ...(etag ? { ifMatch: etag } : {})
  });
}

function publicView(c) {
  return {
    id: c.id,
    name: c.name || SITES.get("zlbu").defaultName,
    amount: Number(c.amount) || 0,
    message: c.message,
    at: c.at,
    editedAt: c.editedAt || null
  };
}

function adminToken() {
  return String(process.env.SUPPORT_ADMIN_TOKEN || "zlbu").trim();
}

function tokenOk(req, body) {
  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");
  const given = String(
    req.headers["x-admin-token"] || url.searchParams.get("token") || body.token || ""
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
    origin === "https://zlbu.kr" ||
    origin === "https://www.zlbu.kr" ||
    /^https:\/\/(?:www\.)?zlbu\.kr$/i.test(origin) ||
    origin === "https://zlbu.github.io" ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https:\/\/appassets\.androidplatform\.net$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin)
  );
}

export default async function handler(req, res) {
  /* 챌린지 신청 API — vercel.json 의 rewrite(/api/challenge → 여기?api=challenge)로 들어온다.
     Hobby 플랜 함수 12개 한도 때문에 새 함수 파일을 만들지 않고 이 함수가 넘겨받는다.
     (내용은 api/_lib/challenge.js) */
  if (new URL(req.url, "https://zlbu-auction-api.vercel.app").searchParams.get("api") === "challenge") {
    return challengeHandler(req, res);
  }

  /* 카카오·구글 간편 로그인 — rewrite(/api/auth/* → 여기?api=auth&p=…) 로 들어온다.
     내용은 api/_lib/auth.js */
  if (new URL(req.url, "https://zlbu-auction-api.vercel.app").searchParams.get("api") === "auth") {
    return authHandler(req, res);
  }

  if (handlePreflight(req, res)) return;

  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");

  /* ---------- 조회 ---------- */
  if (req.method === "GET") {
    const site = siteOf(url.searchParams.get("site"));
    if (!site) {
      return sendJson(req, res, 400, { ok: false, code: "SITE_INVALID", message: "알 수 없는 site 입니다." });
    }
    const raw = Number(url.searchParams.get("limit"));
    const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_LIMIT) : DEFAULT_LIMIT;

    const store = await readStore(site);
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "응원 댓글 저장소에 잠시 연결하지 못했습니다. 잠시 뒤 새로 고쳐 주세요."
      });
    }
    const comments = store.items.slice(0, limit).map(publicView);
    return sendJson(req, res, 200, {
      ok: true,
      site,
      count: store.items.length,
      updatedAt: store.updatedAt,
      comments
    });
  }

  /* ---------- 작성 ---------- */
  if (req.method === "POST") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ORIGIN_NOT_ALLOWED",
        message: "허용되지 않은 곳에서 온 요청입니다."
      });
    }

    const body = initBody(req);
    const site = siteOf(body.site);
    if (!site) {
      return sendJson(req, res, 400, { ok: false, code: "SITE_INVALID", message: "알 수 없는 site 입니다." });
    }
    const defaultName = SITES.get(site).defaultName;

    /* 허니팟 — 사람에게는 보이지 않는 칸. 채워졌으면 저장하지 않고 성공한 척한다. */
    if (String(body.hp || "").trim()) {
      return sendJson(req, res, 200, { ok: true, spam: true, count: 0, comment: null });
    }

    const message = cleanText(body.message, MAX_MESSAGE);
    if (!message) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "MESSAGE_REQUIRED",
        message: "응원 한 마디를 적어 주세요."
      });
    }

    const name = cleanText(body.name, MAX_NAME) || defaultName;

    /* 후원 금액은 서버가 확인한 것만 붙인다.
       claim = "<주문번호>.<금액>.<서명>" — /api/payapp 이 돌아올 주소에 서명해 붙인 표식이거나,
       /api/payapp?check=주문번호 가 결제 기록을 확인해 준 값이다. 서명이 없거나 맞지 않으면 주문
       기록에서 결제완료·같은 금액인지 한 번 더 본다. 브라우저가 그냥 보낸 amount 만으로는
       배지를 붙이지 않는다(예전에는 누구나 금액을 적어 배지를 달 수 있었다). */
    let amount = 0;
    const claim = String(body.claim || body.pay || "").trim();
    if (claim) {
      const [oid, amtRaw, sig] = claim.split(".");
      const amt = Math.floor(Number(String(amtRaw || "").replace(/[^\d]/g, "")) || 0);
      if (oid && verifyPay(oid, amt, sig)) {
        amount = amt;
      } else {
        const rec = oid ? await loadOrder(oid, "support") : null;
        const recAmount = Math.floor(Number(rec && rec.price) || 0);
        if (rec && String(rec.state || "") === PAID_STATE && (!amt || amt === recAmount)) {
          amount = recAmount;
        }
      }
    }
    if (amount && (amount < MIN_AMOUNT || amount > MAX_AMOUNT)) amount = 0;
    amount = Math.floor(amount);

    const ip = clientIp(req);
    const now = Date.now();
    const last = lastPostByIp.get(ip) || 0;
    if (now - last < POST_COOLDOWN_MS) {
      return sendJson(req, res, 429, {
        ok: false,
        code: "TOO_FAST",
        message: "방금 등록하셨어요. 15초 뒤에 다시 남겨 주세요."
      });
    }

    const store = await readStore(site);
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "응원 댓글 저장소에 잠시 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."
      });
    }

    const editToken = newEditToken();
    const comment = {
      id: newId(),
      name,
      amount,
      message,
      at: new Date().toISOString(),
      editHash: hashToken(editToken)
    };

    let items = [comment, ...store.items].slice(0, MAX_KEEP);
    try {
      await writeStore(site, items, store.etag);
    } catch (err) {
      /* 그사이 누가 먼저 썼다(ETag 불일치) — 한 번만 다시 읽어 합쳐 쓴다. */
      console.error("[support-comments] write retry:", err && (err.name + ": " + err.message));
      const again = await readStore(site);
      if (!again.ok) {
        return sendJson(req, res, 503, {
          ok: false,
          code: "STORE_UNAVAILABLE",
          message: "저장이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        });
      }
      items = [comment, ...again.items].slice(0, MAX_KEEP);
      try {
        await writeStore(site, items, null);
      } catch (err2) {
        console.error("[support-comments] write failed:", err2 && (err2.name + ": " + err2.message));
        return sendJson(req, res, 502, {
          ok: false,
          code: "SAVE_FAILED",
          message: "저장이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        });
      }
    }

    lastPostByIp.set(ip, now);
    if (lastPostByIp.size > 500) {
      for (const [k, t] of lastPostByIp) if (now - t > 3600000) lastPostByIp.delete(k);
    }

    return sendJson(req, res, 201, {
      ok: true,
      site,
      comment: publicView(comment),
      editToken,
      count: items.length
    });
  }

  /* ---------- 수정(댓글을 남긴 그 브라우저, 또는 관리자) ---------- */
  if (req.method === "PATCH" || req.method === "PUT") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ORIGIN_NOT_ALLOWED",
        message: "허용되지 않은 곳에서 온 요청입니다."
      });
    }

    const body = initBody(req);
    const site = siteOf(body.site || url.searchParams.get("site"));
    if (!site) {
      return sendJson(req, res, 400, { ok: false, code: "SITE_INVALID", message: "알 수 없는 site 입니다." });
    }
    const defaultName = SITES.get(site).defaultName;

    const id = String(body.id || url.searchParams.get("id") || "").trim();
    if (!id) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "ID_REQUIRED",
        message: "고칠 댓글 id 가 없습니다."
      });
    }

    const store = await readStore(site);
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "응원 댓글 저장소에 잠시 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."
      });
    }

    const target = store.items.find((c) => c.id === id);
    if (!target) {
      return sendJson(req, res, 404, {
        ok: false,
        code: "NOT_FOUND",
        message: "이미 지워졌거나 없는 댓글입니다."
      });
    }

    const admin = tokenOk(req, body);
    if (!admin) {
      const given = String(
        body.editToken || req.headers["x-edit-token"] || ""
      ).trim();
      if (!target.editHash) {
        return sendJson(req, res, 403, {
          ok: false,
          code: "EDIT_NOT_AVAILABLE",
          message: "이 댓글은 수정 기능이 생기기 전에 남긴 글이라 고칠 수 없습니다."
        });
      }
      if (!given || hashToken(given) !== target.editHash) {
        return sendJson(req, res, 403, {
          ok: false,
          code: "NOT_OWNER",
          message: "이 브라우저에서 남긴 댓글만 고칠 수 있습니다."
        });
      }
    }

    const fields = {};
    if (Object.prototype.hasOwnProperty.call(body, "message")) {
      const message = cleanText(body.message, MAX_MESSAGE);
      if (!message) {
        return sendJson(req, res, 400, {
          ok: false,
          code: "MESSAGE_REQUIRED",
          message: "응원 한 마디를 적어 주세요."
        });
      }
      fields.message = message;
    }
    if (Object.prototype.hasOwnProperty.call(body, "name")) {
      fields.name = cleanText(body.name, MAX_NAME) || defaultName;
    }
    /* 관리자만 금액 보정 — 결제는 됐는데 배지가 빠진 댓글을 바로잡을 때만 쓴다.
       작성자 본인도 금액은 고칠 수 없다(금액은 결제 표식으로만 붙는다). */
    if (admin && Object.prototype.hasOwnProperty.call(body, "amount")) {
      const next = Math.floor(Number(String(body.amount == null ? "" : body.amount).replace(/[^\d]/g, "")));
      if (!Number.isFinite(next) || next < 0 || next > MAX_AMOUNT || (next > 0 && next < MIN_AMOUNT)) {
        return sendJson(req, res, 400, {
          ok: false,
          code: "AMOUNT_INVALID",
          message: `금액은 0원이거나 ${MIN_AMOUNT.toLocaleString("ko-KR")}원부터 ${MAX_AMOUNT.toLocaleString("ko-KR")}원 사이여야 합니다.`
        });
      }
      fields.amount = next;
      fields.amountBy = "admin";
    }
    if (!Object.keys(fields).length) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "NOTHING_TO_UPDATE",
        message: "고칠 내용이 없습니다."
      });
    }
    /* 금액은 결제 표식으로만 붙고, 고칠 때는 관리자 보정만 허용한다(id·at·editHash 는 그대로). */
    const editedAt = new Date().toISOString();
    const patched = { ...target, ...fields, editedAt };

    const applyTo = (list) => list.map((c) => (c.id === id ? { ...c, ...fields, editedAt } : c));
    let items = applyTo(store.items);
    try {
      await writeStore(site, items, store.etag);
    } catch (err) {
      /* 그사이 누가 먼저 썼다(ETag 불일치) — 한 번만 다시 읽어 고쳐 쓴다. */
      console.error("[support-comments] patch retry:", err && (err.name + ": " + err.message));
      const again = await readStore(site);
      if (!again.ok || !again.items.some((c) => c.id === id)) {
        return sendJson(req, res, 503, {
          ok: false,
          code: "STORE_UNAVAILABLE",
          message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        });
      }
      items = applyTo(again.items);
      try {
        await writeStore(site, items, null);
      } catch (err2) {
        console.error("[support-comments] patch failed:", err2 && (err2.name + ": " + err2.message));
        return sendJson(req, res, 502, {
          ok: false,
          code: "SAVE_FAILED",
          message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        });
      }
    }

    return sendJson(req, res, 200, {
      ok: true,
      site,
      comment: publicView(patched),
      count: items.length
    });
  }

  /* ---------- 삭제(관리자) ---------- */
  if (req.method === "DELETE") {
    const body = initBody(req);
    if (!tokenOk(req, body)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ADMIN_ONLY",
        message: "관리자만 삭제할 수 있습니다."
      });
    }

    const site = siteOf(body.site || url.searchParams.get("site"));
    if (!site) {
      return sendJson(req, res, 400, { ok: false, code: "SITE_INVALID", message: "알 수 없는 site 입니다." });
    }

    const id = String(url.searchParams.get("id") || body.id || "").trim();
    if (!id) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "ID_REQUIRED",
        message: "삭제할 댓글 id 가 없습니다."
      });
    }

    const store = await readStore(site);
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "응원 댓글 저장소에 잠시 연결하지 못했습니다."
      });
    }

    const items = store.items.filter((c) => c.id !== id);
    if (items.length === store.items.length) {
      return sendJson(req, res, 404, {
        ok: false,
        code: "NOT_FOUND",
        message: "이미 지워졌거나 없는 댓글입니다."
      });
    }

    try {
      await writeStore(site, items, store.etag);
    } catch (err) {
      const again = await readStore(site);
      if (!again.ok) {
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "삭제가 끝나지 않았습니다." });
      }
      try {
        await writeStore(site, again.items.filter((c) => c.id !== id), null);
      } catch (err2) {
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "삭제가 끝나지 않았습니다." });
      }
    }

    return sendJson(req, res, 200, { ok: true, site, id, count: items.length });
  }

  return sendJson(req, res, 405, {
    ok: false,
    code: "METHOD_NOT_ALLOWED",
    message: "GET·POST·PATCH·DELETE 로만 부를 수 있습니다."
  });
}
