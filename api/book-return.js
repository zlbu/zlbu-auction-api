/* 즐부 전자책 — 페이앱 결제 후 돌아오는 자리 (returnurl)
 *
 *   페이앱 payrequest 에 returnurl 로 넣는 주소. skip_cstpage=y 로 요청하므로
 *   결제가 승인되면 페이앱이 결제 정보를 POST 로 이리로 보낸다.
 *
 *   POST /api/book-return?o=<주문번호>&b=<책id,책id>&e=<만료>&s=<서명>
 *     → userid·linkval·linkkey·금액·pay_state 를 확인하고,
 *       결제완료(4)면 다운로드 토큰을 만들어 books.html 로 302 한다.
 *
 *   GET  /api/book-return?...   결제 정보가 없는 도착(매출전표에서 '확인' 등)
 *     → 토큰 없이 books.html?paid=1&check=1 로 보내 화면이 안내한다.
 */

import { BOOKS, priceFor, signToken, readReturn, SITE } from "./_lib/books.js";
import { saveOrder, loadOrder } from "./_lib/orders.js";

function parseBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") return Object.fromEntries(new URLSearchParams(b));
  return b;
}

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

function digits(s) {
  return String(s || "").replace(/[^0-9]/g, "");
}

function doneRedirect(res, orderId, ids, rec) {
  const token = signToken({
    o: orderId,
    b: ids,
    m: String(rec.mul_no || ""),
    p: Number(rec.price) || priceFor(ids).total,
    d: String(rec.payDate || rec.pay_date || ""),
    t: String(rec.payType || rec.pay_type || "")
  });
  return redirect(res, `${SITE}/books.html?paid=1&t=${token}&b=${ids.join(",")}`);
}

export default async function handler(req, res) {
  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");
  const orderId = String(url.searchParams.get("o") || "").trim();
  const ids = String(url.searchParams.get("b") || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const exp = url.searchParams.get("e");
  const sig = url.searchParams.get("s");

  /* 주문·책 목록이 우리가 만든 그대로인지 먼저 확인한다. */
  if (!orderId || !ids.length || !ids.every((id) => BOOKS[id]) || !readReturn(orderId, ids, exp, sig)) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end("BAD_REQUEST");
    return;
  }

  if (req.method !== "POST") {
    /* 결제 정보가 실리지 않은 도착 — 웹훅이 남긴 주문 기록으로 확인해 본다. */
    const rec = await loadOrder(orderId);
    if (rec && String(rec.state) === "4" && priceFor(ids).total === Number(rec.price)) {
      return doneRedirect(res, orderId, ids, rec);
    }
    return redirect(
      res,
      `${SITE}/books.html?paid=1&check=1&o=${encodeURIComponent(orderId)}` +
        `&b=${ids.join(",")}&e=${exp}&s=${encodeURIComponent(String(sig))}`
    );
  }

  const body = parseBody(req);
  const expectedUser = String(process.env.PAYAPP_USERID || "").trim();
  const expectedVal = String(process.env.PAYAPP_LINKVAL || "").trim();
  const expectedKey = String(process.env.PAYAPP_LINKKEY || "").trim();

  const userOk = !expectedUser || String(body.userid || "") === expectedUser;
  const valOk = !expectedVal || String(body.linkval || "") === expectedVal;
  const keyOk = !expectedKey || String(body.linkkey || "") === expectedKey;
  const state = String(body.pay_state || "");

  if (!userOk || !valOk || !keyOk) {
    console.warn("[book-return] 검증 실패", { orderId, userOk, valOk, keyOk, mul_no: body.mul_no || null });
    return redirect(res, `${SITE}/books.html?paid=1&payfail=verify&o=${encodeURIComponent(orderId)}`);
  }

  if (state === "10") {
    /* 가상계좌 입금 대기 — 입금이 확인되면 페이앱이 다시 알려 준다. */
    return redirect(res, `${SITE}/books.html?paid=1&vbank=1&o=${encodeURIComponent(orderId)}`);
  }

  if (state !== "4") {
    console.log("[book-return] 결제완료 아님", { orderId, state, mul_no: body.mul_no || null });
    return redirect(res, `${SITE}/books.html?paid=1&payfail=${encodeURIComponent(state || "unknown")}&o=${encodeURIComponent(orderId)}`);
  }

  const paid = Number(digits(body.price));
  const expect = priceFor(ids).total;
  if (!Number.isFinite(paid) || paid !== expect) {
    console.error("[book-return] 금액 불일치", { orderId, paid: body.price, expect, mul_no: body.mul_no || null });
    return redirect(res, `${SITE}/books.html?paid=1&payfail=price&o=${encodeURIComponent(orderId)}`);
  }

  const token = signToken({
    o: orderId,
    b: ids,
    m: String(body.mul_no || ""),
    p: paid,
    d: String(body.pay_date || ""),
    t: String(body.pay_type || "")
  });

  /* 같은 주문을 웹훅에서도 남긴다 — 다운로드 토큰을 다시 만들 수 있고 판매 기록이 된다. */
  await saveOrder({
    source: "book-return",
    orderId,
    mul_no: String(body.mul_no || ""),
    books: ids,
    price: paid,
    state,
    payType: String(body.pay_type || ""),
    payDate: String(body.pay_date || ""),
    goodname: String(body.goodname || "")
  });

  console.log(
    "[book-return] 결제완료",
    JSON.stringify({
      orderId,
      books: ids,
      price: paid,
      mul_no: body.mul_no || null,
      pay_type: body.pay_type || null,
      pay_date: body.pay_date || null,
      goodname: body.goodname || null
    })
  );

  return redirect(res, `${SITE}/books.html?paid=1&t=${token}&b=${ids.join(",")}`);
}

