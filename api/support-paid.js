/* 즐부 허브 — 응원 결제 확인 (주문번호로 서버가 확인)
 *
 *   GET /api/support-paid?o=<주문번호>
 *   → { ok:true, paid:true,  amount:1000, claim:"<주문번호>.1000.<서명>", at, payDate }
 *   → { ok:true, paid:false, code:"NOT_PAID" | "PENDING" | "NOT_FOUND" }
 *
 * 왜 필요한가: 카드결제를 마치고 돌아올 때 매출전표의 [확인]을 누르지 않고
 *   브라우저를 닫거나 뒤로 가면 returnurl 의 ?paid=1&amount=… 가 사라진다.
 *   그때 support.html 이 결제 시작 전에 적어 둔 주문번호(localStorage)로 이 API 에 물으면,
 *   페이앱 웹훅이 남긴 주문 기록에서 결제완료 여부와 금액을 확인해 준다.
 *
 * 응답의 claim 은 /api/support-comments 가 그대로 검증하는 표식이다(금액 위조 방지).
 * 결제 기록은 /api/payapp-feedback 이 남긴다. 기록이 없으면 paid:false 로만 답한다.
 */

import { handlePreflight, sendJson } from "./_lib/http.js";
import { loadOrder } from "./_lib/orders.js";
import { orderTime, signPay } from "./_lib/payclaim.js";

const MIN_AMOUNT = 1000;
const MAX_AMOUNT = 1000000;
const PAID_STATE = "4";                 // 페이앱 pay_state 4 = 결제완료
const CLAIM_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;   // 결제 후 한 달 안에만 확인해 준다

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  if (req.method !== "GET") {
    return sendJson(req, res, 405, {
      ok: false,
      code: "METHOD_NOT_ALLOWED",
      message: "GET 으로만 부를 수 있습니다."
    });
  }

  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");
  const orderId = String(url.searchParams.get("o") || "").trim();
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(orderId)) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "ORDER_REQUIRED",
      message: "주문번호(o)가 없습니다."
    });
  }

  /* 이 서버가 만든 주문번호만 받는다 — 엉뚱한 파일 이름을 여는 데 쓰이지 않게. */
  const issued = orderTime(orderId);
  if (!issued || Date.now() - issued > CLAIM_WINDOW_MS) {
    return sendJson(req, res, 200, { ok: true, paid: false, code: "NOT_FOUND" });
  }

  const rec = await loadOrder(orderId, "support");
  if (!rec) {
    return sendJson(req, res, 200, { ok: true, paid: false, code: "NOT_FOUND" });
  }

  const state = String(rec.state || "");
  const amount = Math.floor(Number(rec.price) || 0);
  if (state !== PAID_STATE) {
    return sendJson(req, res, 200, { ok: true, paid: false, code: "PENDING", state });
  }
  if (amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    return sendJson(req, res, 200, { ok: true, paid: false, code: "AMOUNT_INVALID" });
  }

  return sendJson(req, res, 200, {
    ok: true,
    paid: true,
    amount,
    o: orderId,
    claim: `${orderId}.${amount}.${signPay(orderId, amount)}`,
    at: rec.savedAt || null,
    payDate: rec.payDate || null
  });
}
