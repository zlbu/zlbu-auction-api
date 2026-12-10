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

/* 결제 기록(Vercel Blob)으로 확인한다 — 페이앱 웹훅(/api/payapp-feedback)이 결제완료를
   남겨 두었다면, 돌아온 POST 본문의 linkval/linkkey 가 우리 값과 달라도(페이앱이 returnurl
   POST 에는 그 값을 싣지 않는 경우가 있다) 결제는 이미 확인된 것이다. 그 기록으로 토큰을 만든다. */
async function paidRecord(orderId, ids, body) {
  const rec = await loadOrder(orderId);
  if (!rec) return null;
  if (String(rec.state) !== "4") return null;
  if (Number(rec.price) !== priceFor(ids).total) return null;
  /* 주문번호가 같아도 책 목록이 다르면 다른 주문이다. */
  const recBooks = Array.isArray(rec.books) ? rec.books.slice().sort().join(",") : "";
  if (recBooks && recBooks !== ids.slice().sort().join(",")) return null;
  const mul = String(body.mul_no || "").trim();
  if (mul && rec.mul_no && String(rec.mul_no) !== mul) return null;
  return rec;
}

/* 검증이 어긋났을 때 화면이 스스로 회복하도록 '확인 중'으로 보낸다(주소의 서명은 그대로 넘긴다). */
function checkingRedirect(res, orderId, ids, exp, sig) {
  return redirect(
    res,
    `${SITE}/books.html?paid=1&check=1&o=${encodeURIComponent(orderId)}` +
      `&b=${ids.join(",")}&e=${encodeURIComponent(String(exp))}&s=${encodeURIComponent(String(sig))}`
  );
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
    const rec = await paidRecord(orderId, ids, {});
    if (rec) return doneRedirect(res, orderId, ids, rec);
    return checkingRedirect(res, orderId, ids, exp, sig);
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
    /* 본문 값이 우리 설정과 달라도, 웹훅이 남긴 결제완료 기록이 있으면 그걸로 연다.
       단, 본문이 '취소·대기'를 분명히 말한 경우는 그대로 받아들인다(환불된 주문을 열지 않는다). */
    const notPaid = ["8", "9", "10", "32", "64", "70", "71"].indexOf(state) >= 0;
    const rec = notPaid ? null : await paidRecord(orderId, ids, body);
    console.warn(
      rec ? "[book-return] 링크 값 불일치 — 결제 기록으로 내려받기 발급" : "[book-return] 검증 실패 — 결제 기록 확인 필요",
      {
        orderId,
        userOk,
        valOk,
        keyOk,
        mul_no: body.mul_no || null,
        state,
        fields: Object.keys(body).join(",")
      }
    );
    if (rec) return doneRedirect(res, orderId, ids, rec);
    if (notPaid) {
      return redirect(res, `${SITE}/books.html?paid=1&payfail=${encodeURIComponent(state)}&o=${encodeURIComponent(orderId)}`);
    }
    return checkingRedirect(res, orderId, ids, exp, sig);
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
    const rec = await paidRecord(orderId, ids, body);
    console.error("[book-return] 금액 불일치", { orderId, paid: body.price, expect, recOk: !!rec, mul_no: body.mul_no || null });
    if (rec) return doneRedirect(res, orderId, ids, rec);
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

  /* 같은 주문을 웹훅에서도 남긴다 — 다운로드 토큰을 다시 만들 수 있고 판매 기록이 된다.
     이름·이메일은 결제요청 때 적어 둔 값이 남는다(saveOrder 가 합쳐 쓴다). 페이앱이
     recvemail 을 되돌려 주면 그것도 반영한다. */
  const buyerEmail = String(body.recvemail || "").trim().slice(0, 80);
  await saveOrder({
    source: "book-return",
    orderId,
    mul_no: String(body.mul_no || ""),
    books: ids,
    price: paid,
    state,
    payType: String(body.pay_type || ""),
    payDate: String(body.pay_date || ""),
    goodname: String(body.goodname || ""),
    ...(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmail) ? { email: buyerEmail } : {})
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

