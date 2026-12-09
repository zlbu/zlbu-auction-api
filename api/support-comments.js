/* 즐부 허브 — 응원 댓글(방명록) API
 *
 *   GET    /api/support-comments?limit=30
 *          → { ok:true, count, comments:[{ id, name, amount, message, at }], updatedAt }
 *
 *   POST   /api/support-comments
 *          { name?: "닉네임", amount?: 10000, message: "응원 한 마디", hp?: "" (허니팟) }
 *          → { ok:true, comment:{...}, editToken, count }
 *          editToken 은 이 브라우저만 보관(localStorage) — 나중에 이 댓글을 고칠 열쇠.
 *          서버에는 그 해시(editHash)만 남기고 공개 조회에는 내보내지 않는다.
 *          → { ok:false, code, message }
 *
 *   PATCH  /api/support-comments
 *          { id, editToken?, name?, message? }   (또는 헤더 x-edit-token / x-admin-token)
 *          → { ok:true, comment:{...}, count }
 *          금액(amount)은 위조를 막기 위해 고칠 수 없다.
 *
 *   DELETE /api/support-comments?id=...   (헤더 x-admin-token 또는 ?token=)
 *          → { ok:true, id, count }
 *
 * 저장소: Vercel Blob(비공개 스토어) 안의 support/comments.json 한 파일.
 *   매번 읽어 고쳐 쓰되, ifMatch(ETag) 로 동시에 들어온 두 댓글이 서로를 덮어쓰지 않게 하고
 *   실패하면 한 번 다시 읽어 합쳐 쓴다. 댓글은 최근 300개만 남긴다.
 *
 * 관리자 삭제 비밀값: 환경변수 SUPPORT_ADMIN_TOKEN 이 있으면 그 값, 없으면 "zlbu"
 *   (support.html 의 ?admin=zlbu 화면과 짝을 이룬다).
 */

import { createHash, randomBytes } from "node:crypto";
import { put, get } from "@vercel/blob";
import { handlePreflight, sendJson } from "./_lib/http.js";

const BLOB_PATH = "support/comments.json";
const STORE_VERSION = 1;
const MAX_KEEP = 300;
const MAX_NAME = 20;
const MAX_MESSAGE = 300;
const MIN_AMOUNT = 1000;
const MAX_AMOUNT = 1000000;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const POST_COOLDOWN_MS = 15000;
const DEFAULT_NAME = "익명의 응원자";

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

async function readStore() {
  try {
    const result = await get(BLOB_PATH, { access: "private", useCache: false });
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

async function writeStore(items, etag) {
  const body = JSON.stringify({
    v: STORE_VERSION,
    updatedAt: new Date().toISOString(),
    items: items.slice(0, MAX_KEEP)
  });
  return put(BLOB_PATH, body, {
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
    name: c.name || DEFAULT_NAME,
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

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");

  /* ---------- 조회 ---------- */
  if (req.method === "GET") {
    const raw = Number(url.searchParams.get("limit"));
    const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_LIMIT) : DEFAULT_LIMIT;

    const store = await readStore();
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
      count: store.items.length,
      updatedAt: store.updatedAt,
      comments
    });
  }

  /* ---------- 작성 ---------- */
  if (req.method === "POST") {
    const origin = String(req.headers.origin || "");
    const originOk =
      !origin ||
      origin === "https://zlbu.github.io" ||
      /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
      /^https:\/\/appassets\.androidplatform\.net$/i.test(origin) ||
      /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
      /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin);
    if (!originOk) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ORIGIN_NOT_ALLOWED",
        message: "허용되지 않은 곳에서 온 요청입니다."
      });
    }

    const body = initBody(req);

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

    const name = cleanText(body.name, MAX_NAME) || DEFAULT_NAME;

    let amount = Number(String(body.amount == null ? 0 : body.amount).replace(/[^\d]/g, ""));
    if (!Number.isFinite(amount) || amount < 0) amount = 0;
    if (amount > 0 && amount < MIN_AMOUNT) amount = MIN_AMOUNT;
    if (amount > MAX_AMOUNT) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "AMOUNT_TOO_LARGE",
        message: "후원 금액은 100만 원까지 적을 수 있습니다."
      });
    }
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

    const store = await readStore();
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
      await writeStore(items, store.etag);
    } catch (err) {
      /* 그사이 누가 먼저 썼다(ETag 불일치) — 한 번만 다시 읽어 합쳐 쓴다. */
      console.error("[support-comments] write retry:", err && (err.name + ": " + err.message));
      const again = await readStore();
      if (!again.ok) {
        return sendJson(req, res, 503, {
          ok: false,
          code: "STORE_UNAVAILABLE",
          message: "저장이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        });
      }
      items = [comment, ...again.items].slice(0, MAX_KEEP);
      try {
        await writeStore(items, null);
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
      comment: publicView(comment),
      editToken,
      count: items.length
    });
  }

  /* ---------- 수정(댓글을 남긴 그 브라우저, 또는 관리자) ---------- */
  if (req.method === "PATCH" || req.method === "PUT") {
    const origin = String(req.headers.origin || "");
    const originOk =
      !origin ||
      origin === "https://zlbu.github.io" ||
      /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
      /^https:\/\/appassets\.androidplatform\.net$/i.test(origin) ||
      /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
      /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin);
    if (!originOk) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ORIGIN_NOT_ALLOWED",
        message: "허용되지 않은 곳에서 온 요청입니다."
      });
    }

    const body = initBody(req);
    const id = String(body.id || url.searchParams.get("id") || "").trim();
    if (!id) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "ID_REQUIRED",
        message: "고칠 댓글 id 가 없습니다."
      });
    }

    const store = await readStore();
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
      fields.name = cleanText(body.name, MAX_NAME) || DEFAULT_NAME;
    }
    if (!Object.keys(fields).length) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "NOTHING_TO_UPDATE",
        message: "고칠 내용이 없습니다."
      });
    }
    /* 금액은 결제 기록과 짝이라 손대지 않는다. id·at·editHash 도 그대로 둔다. */
    const editedAt = new Date().toISOString();
    const patched = { ...target, ...fields, editedAt };

    const applyTo = (list) => list.map((c) => (c.id === id ? { ...c, ...fields, editedAt } : c));
    let items = applyTo(store.items);
    try {
      await writeStore(items, store.etag);
    } catch (err) {
      /* 그사이 누가 먼저 썼다(ETag 불일치) — 한 번만 다시 읽어 고쳐 쓴다. */
      console.error("[support-comments] patch retry:", err && (err.name + ": " + err.message));
      const again = await readStore();
      if (!again.ok || !again.items.some((c) => c.id === id)) {
        return sendJson(req, res, 503, {
          ok: false,
          code: "STORE_UNAVAILABLE",
          message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요."
        });
      }
      items = applyTo(again.items);
      try {
        await writeStore(items, null);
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

    const id = String(url.searchParams.get("id") || body.id || "").trim();
    if (!id) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "ID_REQUIRED",
        message: "삭제할 댓글 id 가 없습니다."
      });
    }

    const store = await readStore();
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

    return sendJson(req, res, 200, { ok: true, id, count: items.length });
  }

  return sendJson(req, res, 405, {
    ok: false,
    code: "METHOD_NOT_ALLOWED",
    message: "GET·POST·PATCH·DELETE 로만 부를 수 있습니다."
  });
}
