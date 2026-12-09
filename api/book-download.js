/* 즐부 전자책·도구 — 결제 확인된 다운로드 토큰으로만 파일을 내려 준다
 *
 *   GET /api/book-download?t=<토큰>&i=<상품id>       → 파일(전자책 PDF / 도구 세트 ZIP)
 *   GET /api/book-download?t=<토큰>&info=1         → { ok, orderId, books:[{id,title}], exp }
 *   GET /api/book-download                         → { ok:false, code:"TOKEN_REQUIRED" } (403)
 *
 * 토큰은 /api/book-return 이 페이앱 결제를 확인한 뒤 발급한다(HMAC 서명, 기본 30일).
 * 파일은 저장소에 암호문(private/books/*.enc)으로만 두고 여기서 풀어서 보낸다.
 */

import fs from "node:fs";
import {
  BOOKS,
  readToken,
  decryptBuffer,
  blobPath,
  contentDisposition,
  mimeFor,
  kindOf,
  API_BASE
} from "./_lib/books.js";
import { handlePreflight, sendJson } from "./_lib/http.js";

function publicBooks(body) {
  return body.b.map((id) => ({ id, title: (BOOKS[id] && BOOKS[id].title) || id }));
}

async function loadBlob(file) {
  try {
    return fs.readFileSync(blobPath(file));
  } catch (e) {
    /* 번들에 파일이 빠졌을 때를 위한 안전망 — 같은 배포의 정적 경로에서 가져온다. */
    const r = await fetch(`${API_BASE}/private/books/${file}`, { cache: "no-store" });
    if (!r.ok) throw new Error("blob not found: " + file);
    return Buffer.from(await r.arrayBuffer());
  }
}

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 으로 받아 주세요." });
  }

  const url = new URL(req.url, API_BASE);
  const token = url.searchParams.get("t");
  const body = readToken(token);

  if (!body) {
    res.setHeader("Cache-Control", "no-store");
    return sendJson(req, res, 403, {
      ok: false,
      code: "TOKEN_INVALID",
      message: "다운로드 주소가 만료되었거나 올바르지 않습니다. 결제하신 화면에서 다시 받아 주세요."
    });
  }

  if (url.searchParams.get("info")) {
    return sendJson(req, res, 200, {
      ok: true,
      orderId: body.o || "",
      mul_no: body.m || "",
      price: body.p || null,
      paidAt: body.d || "",
      expiresAt: new Date(body.x * 1000).toISOString(),
      books: publicBooks(body)
    });
  }

  const id = String(url.searchParams.get("i") || "").trim().toLowerCase();
  if (!id || !body.b.includes(id) || !BOOKS[id]) {
    return sendJson(req, res, 403, {
      ok: false,
      code: "BOOK_NOT_IN_ORDER",
      message: "이 주문에 포함되지 않은 책입니다."
    });
  }

  let pdf;
  try {
    const blob = await loadBlob(BOOKS[id].file);
    pdf = decryptBuffer(blob);
  } catch (e) {
    console.error("[book-download] 복호화 실패", id, String(e && e.message));
    return sendJson(req, res, 500, {
      ok: false,
      code: "FILE_ERROR",
      message: "파일을 준비하지 못했습니다. 카카오톡 채널로 알려 주시면 바로 보내 드립니다."
    });
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", mimeFor(id));
  res.setHeader("Content-Length", String(pdf.length));
  res.setHeader("Content-Disposition", contentDisposition(BOOKS[id].title, kindOf(id)));
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Book-Id", id);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(pdf);
}
