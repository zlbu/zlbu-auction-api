/* 즐부 허브 — 페이앱 결제 결과 웹훅 (feedbackurl)
 *
 *   POST /api/payapp-feedback   (application/x-www-form-urlencoded)
 *   페이앱이 결제 상태가 바뀔 때마다 호출한다. 응답 본문이 정확히 SUCCESS 여야 재전송을 멈춘다.
 *
 *   검증: 넘어온 linkval 이 서버 환경변수 PAYAPP_LINKVAL 과 같을 때만 정상 처리한다.
 *   남기는 것: Vercel 함수 로그 한 줄(주문번호 var1, 결제요청번호 mul_no, 상태 pay_state, 금액).
 *              별도 DB 는 두지 않는다 — 매출·정산은 페이앱 판매자 관리 사이트의 거래내역이 원본이다.
 */

import crypto from "node:crypto";
import { handlePreflight } from "./_lib/http.js";

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch (e) {
    return false;
  }
}

function parseBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") return Object.fromEntries(new URLSearchParams(b));
  return b;
}

const STATE_LABEL = {
  "1": "결제요청",
  "4": "결제완료",
  "8": "요청취소",
  "9": "승인취소",
  "10": "가상계좌 입금대기",
  "32": "요청취소",
  "64": "승인취소",
  "70": "부분취소",
  "71": "부분취소"
};

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("METHOD_NOT_ALLOWED");
    return;
  }

  const expected = String(process.env.PAYAPP_LINKVAL || "").trim();
  const expectedUser = String(process.env.PAYAPP_USERID || "").trim();
  const body = parseBody(req);

  if (!expected) {
    console.error("[payapp-feedback] PAYAPP_LINKVAL 미설정 — 웹훅을 검증할 수 없습니다.");
    res.statusCode = 503;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("NOT_CONFIGURED");
    return;
  }

  const linkvalOk = timingSafeEqual(body.linkval, expected);
  const userOk = !expectedUser || String(body.userid || "") === expectedUser;

  if (!linkvalOk || !userOk) {
    console.warn("[payapp-feedback] 검증 실패", {
      userid: body.userid || null,
      linkvalOk,
      userOk,
      mul_no: body.mul_no || null
    });
    res.statusCode = 403;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("FORBIDDEN");
    return;
  }

  const state = String(body.pay_state || "");
  console.log("[payapp-feedback]", JSON.stringify({
    pay_state: state,
    state: STATE_LABEL[state] || "알수없음",
    mul_no: body.mul_no || null,
    orderId: body.var1 || null,
    price: body.price || null,
    pay_type: body.pay_type || null,
    pay_date: body.pay_date || null,
    canceldate: body.canceldate || null,
    goodname: body.goodname || null
  }));

  res.statusCode = 200;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end("SUCCESS");
}
