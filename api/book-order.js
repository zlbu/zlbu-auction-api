/* 즐부 전자책 — 주문 상태 확인 (화면이 몇 초 간격으로 물어본다)
 *
 *   GET /api/book-order?o=<주문번호>&b=<책,책>&e=<만료>&s=<서명>
 *     → { ok:true, t, books:[…] }   결제가 확인된 주문 — 토큰이 바로 나온다
 *     → { ok:false, code:"PENDING" } 아직 결제 기록이 없다(조금 뒤 다시)
 *     → { ok:false, code:"BAD_SIGN" } 우리가 만든 주소가 아니다
 *
 * 페이앱 웹훅이 남긴 주문 기록(Vercel Blob)을 읽는다. 결제창이 결제 정보 없이
 * 돌아왔을 때 화면이 스스로 회복하는 길이다.
 */

import { BOOKS, priceFor, signToken, readReturn } from "./_lib/books.js";
import { loadOrder } from "./_lib/orders.js";
import { handlePreflight, sendJson } from "./_lib/http.js";

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;
  if (req.method !== "GET") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED" });
  }

  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");
  const orderId = String(url.searchParams.get("o") || "").trim();
  const ids = String(url.searchParams.get("b") || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const exp = url.searchParams.get("e");
  const sig = url.searchParams.get("s");

  if (!orderId || !ids.length || !ids.every((id) => BOOKS[id]) || !readReturn(orderId, ids, exp, sig)) {
    return sendJson(req, res, 400, { ok: false, code: "BAD_SIGN", message: "주소가 올바르지 않습니다." });
  }

  const rec = await loadOrder(orderId);
  if (!rec) return sendJson(req, res, 200, { ok: false, code: "PENDING" });
  if (String(rec.state) !== "4") {
    return sendJson(req, res, 200, { ok: false, code: "NOT_PAID", state: String(rec.state || "") });
  }
  if (Number(rec.price) !== priceFor(ids).total) {
    return sendJson(req, res, 200, { ok: false, code: "PRICE_MISMATCH" });
  }

  const t = signToken({
    o: orderId,
    b: ids,
    m: String(rec.mul_no || ""),
    p: Number(rec.price),
    d: String(rec.payDate || ""),
    t: String(rec.payType || "")
  });
  return sendJson(req, res, 200, { ok: true, t, books: ids });
}
