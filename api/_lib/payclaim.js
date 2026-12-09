/* 즐부 허브 — 응원 결제 표식(금액 위조 방지)
 *
 * 카드결제를 마치고 돌아온 브라우저가 "N원 결제했다"고 주장할 때, 서버가 그 금액을
 * 믿을 수 있게 두 가지 증거를 쓴다.
 *
 *   1) 돌아올 주소에 서버가 서명해 붙인 값 — /api/payapp 이 returnurl 에
 *      ?paid=1&o=<주문번호>&amount=<금액>&sig=<서명> 을 붙인다.
 *      서명 = HMAC-SHA256(SUPPORT_PAY_SECRET|PAYAPP_LINKVAL, "pay|<주문번호>|<금액>")
 *      (앱 전환·새 창으로 돌아와도 주소에 남아 있어 localStorage 처럼 사라지지 않는다)
 *   2) 페이앱 웹훅(/api/payapp-feedback)이 남긴 주문 기록 — 돌아올 때 주소가
 *      깨져도 "그 주문번호가 결제완료였는지"를 서버가 확인한다.
 *
 * 금액은 언제나 이 두 증거 중 하나로만 확정한다. 브라우저가 보낸 amount 만으로는
 * 배지를 붙이지 않는다.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export function paySecret() {
  return String(process.env.SUPPORT_PAY_SECRET || process.env.PAYAPP_LINKVAL || "").trim();
}

export function signPay(orderId, amount) {
  const secret = paySecret();
  const oid = String(orderId || "").trim();
  const amt = Number(amount) || 0;
  if (!secret || !oid || amt <= 0) return "";
  return createHmac("sha256", secret).update(`pay|${oid}|${amt}`).digest("base64url").slice(0, 24);
}

/* 주문번호(zlbu + UTC yyMMddHHmmss + 난수 4자리)에서 결제 요청 시각을 꺼낸다. */
export function orderTime(orderId) {
  const m = /^zlbu(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})[a-z0-9]{4}$/i.exec(String(orderId || "").trim());
  if (!m) return 0;
  const [yy, mo, dd, hh, mi, ss] = m.slice(1).map(Number);
  return Date.UTC(2000 + yy, mo - 1, dd, hh, mi, ss);
}

/* 서명 확인 — 주문번호가 7일 안에 만들어진 것일 때만 통과한다. */
export function verifyPay(orderId, amount, sig) {
  const oid = String(orderId || "").trim();
  const amt = Math.floor(Number(amount) || 0);
  const given = String(sig || "").trim();
  if (!oid || !given || amt <= 0) return false;
  const issued = orderTime(oid);
  if (!issued || Date.now() - issued > 7 * 24 * 60 * 60 * 1000) return false;
  const want = signPay(oid, amt);
  if (!want || want.length !== given.length) return false;
  try {
    return timingSafeEqual(Buffer.from(want), Buffer.from(given));
  } catch (e) {
    return false;
  }
}

/* 돌아올 주소에 붙일 결제 표식 — 서명을 만들 수 없으면 붙이지 않는다. */
export function withPayMark(url, orderId, amount) {
  const sig = signPay(orderId, amount);
  if (!sig) return url;
  const u = new URL(url);
  u.searchParams.set("paid", "1");
  u.searchParams.set("o", String(orderId));
  u.searchParams.set("amount", String(Math.floor(Number(amount) || 0)));
  u.searchParams.set("sig", sig);
  return u.toString();
}
