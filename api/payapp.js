/* 즐부 허브 — 페이앱 결제 링크 생성 API
 *
 *   POST /api/payapp
 *   { goodname?: "즐부 콘텐츠·도구 응원 패스", price: 10000, phone: "01012345678",
 *     email?: "a@b.c", method?: "card" | "naverpay" | "kakaopay" | ..., memo?: "...",
 *     ret?: "https://zlbu.kr/support.html?paid=1" }
 *
 *   전자책(items)은 금액을 서버가 계산하고, 결제 뒤 바로 PDF 를 받을 수 있도록
 *   서명된 returnurl(/api/book-return)을 붙여 결제창을 만든다.
 *   { items: ["gyeongmae", "imdae"], name: "홍길동", email: "reader@example.com" }
 *   또는  { items: "gyeongmae,imdae" }
 *
 *   전자책·도구 주문은 구매자 이름(name)과 이메일(email)을 함께 받는다(전화번호는 받지 않는다).
 *   두 값은 결제창을 열기 전에 주문 기록(books/orders/<주문번호>.json)에 먼저 남기고,
 *   웹훅·복귀 처리가 결제완료로 덮어쓸 때도 지워지지 않는다. 없거나 형식이 틀리면 400.
 *   응원 결제(금액 직접 지정)는 이름 없이도 그대로 열린다.
 *
 *   응답: { ok:true, payurl, qrurl, mul_no, orderId }
 *         { ok:false, code, message }  (페이앱이 거절한 사유를 그대로 message 에 담는다)
 *
 *   GET /api/payapp                  → 설정 점검(키가 서버에 있는지만 알려 준다. 값은 절대 내보내지 않는다)
 *   GET /api/payapp?check=<주문번호>  → 응원 결제 확인 — 페이앱 웹훅이 남긴 주문 기록으로 결제완료 여부와
 *        { ok:true, paid:true, amount, o, claim } / { ok:true, paid:false, code }
 *        금액을 알려 준다. 브라우저가 매출전표 [확인]을 누르지 않고 돌아와 주소에 금액이 없을 때
 *        support.html 이 결제 전에 적어 둔 주문번호로 부른다. claim 은 댓글 등록 때 쓸 표식.
 *        (서버리스 함수 수 제한 때문에 따로 만들지 않고 이 함수의 GET 에 붙였다)
 *
 * 페이앱 규칙: payrequest 는 userid·goodname·price·recvphone 만 있으면 결제창이 만들어진다.
 * linkkey/linkval 은 웹훅(/api/payapp-feedback) 검증에만 쓴다. 키는 Vercel 환경변수에만 둔다.
 */

import { handlePreflight, sendJson, fetchText } from "./_lib/http.js";
import { API_BASE, normalizeItems, priceFor, signReturn, kindOf, isBundleOnly, isPackSet } from "./_lib/books.js";
import { withPayMark, orderTime, signPay } from "./_lib/payclaim.js";
import { loadOrder, saveOrder } from "./_lib/orders.js";

const PAYAPP_ENDPOINT = "https://api.payapp.kr/oapi/v2";
const FEEDBACK_URL = "https://zlbu-auction-api.vercel.app/api/payapp-feedback";
const DEFAULT_RETURN = "https://zlbu.kr/support.html?paid=1";
const DEFAULT_GOODNAME = "즐부 콘텐츠·도구 응원 패스";

const MIN_PRICE = 1000;      // 페이앱 최소 결제금액(원)
const MAX_PRICE = 1000000;   // 실수로 큰 금액이 나가지 않도록 서버에서 막는다

/* 해외결제(달러) — 페이앱에 해외결제 서비스를 신청한 가맹점만 쓸 수 있다.
   신청 전 가맹점이 currency=usd 로 요청하면 페이앱이 errno 70020
   ("해외결제 서비스를 지원하지 않습니다")으로 거절한다. 그때는 원화 결제만 열린다. */
const MIN_USD = 1;
const MAX_USD = 1000;

/* 페이앱은 recvphone 이 필수다(비우면 errno 70020).
   후원은 번호를 적지 않고도 결제되도록, 비어 있으면 자리표시 번호로 요청한다.
   smsuse=n 이라 이 번호로 문자가 나가지는 않는다. */
const RECVPHONE_FALLBACK = "01000000000";

/* openpaytype 허용값 — 페이앱 판매자 설정에 없는 수단은 페이앱이 state=0 으로 거절한다. */
const METHODS = new Map([
  ["", ""],
  ["card", "card"],
  ["kakaopay", "kakaopay"],
  ["naverpay", "naverpay"],
  ["tosspay", "tosspay"],
  ["phone", "phone"],
  ["rbank", "rbank"],
  ["smilepay", "smilepay"],
  ["payco", "payco"]
]);

function digits(s) {
  return String(s || "").replace(/[^\d]/g, "");
}

function cleanText(s, max) {
  return String(s || "")
    .replace(/[<>]/g, "")
    .replace(/https?:\/\//gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function parseBody(req) {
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

function orderId() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  const stamp =
    d.getUTCFullYear() +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds());
  return "zlbu" + stamp + p(Math.floor(Math.random() * 10000), 4);
}

/* 페이앱이 돌려주는 URL-encoded 응답(state=1&payurl=...)을 객체로 바꾼다. */
function parsePayapp(text) {
  const out = {};
  for (const [k, va] of new URLSearchParams(text)) {
    if (!(k in out)) out[k] = va;
  }
  return out;
}

function koreanError(parsed) {
  const msg = (parsed.errorMessage || "").trim();
  const code = parsed.errno || parsed.errorCode || "";
  if (msg) return msg;
  switch (String(code)) {
    case "70020":
      return "결제수단이 판매자 설정에 없습니다.";
    case "70010":
      return "요청 값이 올바르지 않습니다.";
    default:
      return "페이앱이 결제 요청을 거절했습니다.";
  }
}

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  const userid = String(process.env.PAYAPP_USERID || "").trim();
  const hasLinkval = !!String(process.env.PAYAPP_LINKVAL || "").trim();

  /* 설정 점검용 — 비밀값은 내보내지 않는다. */
  if (req.method === "GET") {
    const check = String(new URL(req.url, "https://zlbu-auction-api.vercel.app").searchParams.get("check") || "").trim();
    if (check) {
      /* 응원 결제 확인 — 이 서버가 만든 주문번호만, 결제 후 한 달 안에만 답한다. */
      const issued = orderTime(check);
      if (!/^[a-zA-Z0-9_-]{6,64}$/.test(check) || !issued || Date.now() - issued > 30 * 24 * 60 * 60 * 1000) {
        return sendJson(req, res, 200, { ok: true, paid: false, code: "NOT_FOUND" });
      }
      const rec = await loadOrder(check, "support");
      if (!rec) return sendJson(req, res, 200, { ok: true, paid: false, code: "NOT_FOUND" });
      const state = String(rec.state || "");
      const paidAmount = Math.floor(Number(rec.price) || 0);
      if (state !== "4") return sendJson(req, res, 200, { ok: true, paid: false, code: "PENDING", state });
      if (paidAmount < MIN_PRICE || paidAmount > MAX_PRICE) {
        return sendJson(req, res, 200, { ok: true, paid: false, code: "AMOUNT_INVALID" });
      }
      return sendJson(req, res, 200, {
        ok: true,
        paid: true,
        amount: paidAmount,
        o: check,
        claim: `${check}.${paidAmount}.${signPay(check, paidAmount)}`,
        at: rec.savedAt || null,
        payDate: rec.payDate || null
      });
    }

    return sendJson(req, res, 200, {
      ok: true,
      service: "zlbu-payapp",
      ready: !!userid,
      webhookVerify: hasLinkval,
      feedbackurl: FEEDBACK_URL,
      methods: ["card", "naverpay", "kakaopay", "tosspay", "phone", "rbank"],
      minPrice: MIN_PRICE,
      maxPrice: MAX_PRICE,
      overseas: "requested from PayApp — runs only when the merchant is enrolled"

    });
  }

  if (req.method !== "POST") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "POST 로 보내 주세요." });
  }

  if (!userid) {
    return sendJson(req, res, 503, {
      ok: false,
      code: "NO_KEY",
      message: "PAYAPP_USERID 환경변수가 설정되지 않았습니다."
    });
  }

  /* 다른 사이트에 끼워 넣은 결제 링크 요청을 막는다(즐부 페이지·로컬에서만).
     브라우저가 보내는 Origin 이 있고 허용 목록에 없으면 거절한다. */
  const origin = String(req.headers.origin || "");
  const originOk =
    !origin ||
    origin === "https://zlbu.kr" ||
    origin === "https://www.zlbu.kr" ||
    /^https:\/\/(?:www\.)?zlbu\.kr$/i.test(origin) ||
    origin === "https://zlbu.github.io" ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin);
  if (!originOk) {
    return sendJson(req, res, 403, {
      ok: false,
      code: "ORIGIN_NOT_ALLOWED",
      message: "허용되지 않은 곳에서 온 결제 요청입니다."
    });
  }

  const body = parseBody(req);

  /* 전자책 주문 — 금액·상품명·돌아올 주소를 서버가 정한다. */
  const items = normalizeItems(body.items || body.item);
  if ((body.items || body.item) && !items) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "ITEM_UNKNOWN",
      message: "판매하지 않는 상품이 섞여 있습니다."
    });
  }

  /* 통화 — 기본은 원화. currency=usd 는 해외결제용(달러 단위 금액 + vccode 국가번호). */
  const currencyRaw = String(body.currency || "").trim().toLowerCase();
  const isUsd = currencyRaw === "usd" && !items;
  if (currencyRaw && !isUsd && currencyRaw !== "krw") {
    return sendJson(req, res, 400, {
      ok: false,
      code: "CURRENCY_INVALID",
      message: "통화는 krw 또는 usd 만 쓸 수 있습니다."
    });
  }
  const vccode = digits(body.vccode).slice(0, 4) || "1";   // 국제전화 국가번호(해외결제 필수)

  const price = items
    ? priceFor(items).total
    : Number(digits(body.price));
  const min = isUsd ? MIN_USD : MIN_PRICE;
  const max = isUsd ? MAX_USD : MAX_PRICE;
  if (!Number.isFinite(price) || price < min || price > max) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "PRICE_INVALID",
      message: isUsd
        ? `금액은 $${MIN_USD}부터 $${MAX_USD}까지 보낼 수 있습니다.`
        : `금액은 ${MIN_PRICE.toLocaleString("ko-KR")}원부터 ${MAX_PRICE.toLocaleString("ko-KR")}원까지 보낼 수 있습니다.`
    });
  }

  /* 휴대폰 번호는 선택 — 비었으면 자리표시 번호로 보낸다. 형식이 틀리게 적힌 경우만 알려 준다. */
  const phoneRaw = digits(body.phone);
  const phone = /^01[016789]\d{7,8}$/.test(phoneRaw) ? phoneRaw : "";
  if (phoneRaw && !phone) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "PHONE_INVALID",
      message: "휴대폰 번호 형식이 올바르지 않습니다. 01012345678 처럼 적거나 비워 두세요."
    });
  }
  const recvphone = phone || RECVPHONE_FALLBACK;

  /* 구매자 이름·이메일 — 전자책·도구(items)를 살 때 반드시 받는다(전화번호는 받지 않는다).
     응원 결제는 이름 없이도 그대로 열리므로 요구하지 않고, 적혀 있으면 형식만 본다. */
  const buyerName = cleanText(body.name || body.buyerName, 30);
  const buyerEmailRaw = cleanText(body.email || body.buyerEmail, 80).toLowerCase();
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmailRaw);
  if (items) {
    if (!buyerName) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "BUYER_NAME_REQUIRED",
        message: "이름을 적어 주세요. 화면을 새로 고친 뒤 다시 시도해 주세요."
      });
    }
    if (!buyerEmailRaw || !emailOk) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "BUYER_EMAIL_REQUIRED",
        message: "이메일을 reader@example.com 처럼 적어 주세요. 화면을 새로 고친 뒤 다시 시도해 주세요."
      });
    }
  }

  /* 상품명 — 페이앱 결제창·영수증에 그대로 보인다. 실행팩은 다섯 개 이름을 다 이어 붙이면
     잘리므로 구성이 보이는 짧은 이름을 쓴다. */
  const goodname = items
    ? (isPackSet(items)
        ? "즐부 실행팩 — 2부작+계약서10+등기3"
        : ((items.every((id) => !isBundleOnly(id) && kindOf(id) === "zip") ? "즐부 도구 " : "즐부 전자책 ") +
           priceFor(items).titles.join("·"))).slice(0, 60)
    : cleanText(body.goodname, 60) || DEFAULT_GOODNAME;

  const methodRaw = String(body.method || "").trim().toLowerCase();
  if (!METHODS.has(methodRaw)) {
    return sendJson(req, res, 400, {
      ok: false,
      code: "METHOD_INVALID",
      message: "지원하지 않는 결제수단입니다."
    });
  }
  const openpaytype = METHODS.get(methodRaw);

  /* 돌아올 주소는 즐부 페이지로만 제한한다(열린 리다이렉트 방지).
     전자책은 /api/book-return 으로 돌려보내야 결제 확인 + 다운로드 토큰 발급이 된다. */
  const oid = orderId();
  let returnurl = DEFAULT_RETURN;
  if (items) {
    const signed = signReturn(oid, items);
    returnurl =
      `${API_BASE}/api/book-return?o=${encodeURIComponent(oid)}` +
      `&b=${items.join(",")}&e=${signed.exp}&s=${signed.sig}`;
  } else {
    const ret = String(body.ret || "").trim();
    /* 즐부 허브와 Healu Sleep 후원 페이지에서만 돌아오게 한다. */
    if (ret && (/^https:\/\/(?:www\.)?zlbu\.kr\/[\w\-./?=&%]*$/.test(ret) || /^https:\/\/zlbu\.github\.io\/(?:zlbu|healu-sleep)\/[\w\-./?=&%]*$/.test(ret))) returnurl = ret;
    /* 응원 결제는 금액을 돌아올 주소에 서버가 서명해 붙인다 — 모바일에서 카드사 앱으로
       나갔다가 새 창/새 탭으로 돌아오면 localStorage 초안이 없어 금액이 사라지던 문제.
       주소에 남은 값은 어느 탭에서 열려도 살아 있고, 서명이 맞아야 배지가 붙는다. */
    returnurl = withPayMark(returnurl, oid, price);
  }

  const params = new URLSearchParams();
  params.set("cmd", "payrequest");
  params.set("userid", userid);
  params.set("goodname", goodname);
  params.set("price", String(price));
  params.set("recvphone", recvphone);
  params.set("var1", oid);
  params.set("var2", items ? "books:" + items.join(",").slice(0, 40) : cleanText(body.source, 20) || "hub");
  if (isUsd) {
    params.set("currency", "usd");          // 해외결제 — 달러 금액 그대로 청구
    params.set("vccode", vccode);
  }
  params.set("smsuse", "n");               // 결제 요청 문자는 보내지 않는다
  params.set("feedbackurl", FEEDBACK_URL);
  params.set("returnurl", returnurl);
  if (items) {
    /* 결제가 끝나면 매출전표 없이 바로 returnurl 로 결제 정보를 POST 한다 —
       그 정보를 /api/book-return 이 검증해 그 자리에서 PDF 다운로드를 연다. */
    params.set("skip_cstpage", "y");
    params.set("checkretry", "y");
  } else {
    params.set("skip_cstpage", "n");        // 결제 후 매출전표를 보여 준다(영수증 확인용)
  }
  if (openpaytype) params.set("openpaytype", openpaytype);

  if (emailOk) params.set("recvemail", buyerEmailRaw);

  const memo = cleanText(body.memo, 80);
  if (memo) params.set("memo", memo);

  let upstream;
  try {
    upstream = await fetchText(
      PAYAPP_ENDPOINT,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: params.toString()
      },
      25000
    );
  } catch (e) {
    return sendJson(req, res, 502, {
      ok: false,
      code: "PAYAPP_UNREACHABLE",
      message: "페이앱 서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요."
    });
  }

  const parsed = parsePayapp(upstream.text || "");

  if (String(parsed.state) !== "1" || !parsed.payurl) {
    return sendJson(req, res, 502, {
      ok: false,
      code: "PAYAPP_" + (parsed.errno || parsed.errorCode || "ERROR"),
      message: koreanError(parsed)
    });
  }

  /* 전자책·도구 주문 — 결제창을 열기 전에 누가 무엇을 샀는지 먼저 남긴다.
     페이앱 웹훅·복귀 처리가 같은 주문번호로 결제 상태를 덮어써도 saveOrder 가
     이름·이메일은 합쳐서 지킨다. 웹훅이 오지 않아도(브라우저를 닫는 등) 기록이 남는다.
     남기지 못해도 결제 흐름은 멈추지 않는다(saveOrder 가 스스로 실패를 삼킨다). */
  if (items) {
    await saveOrder({
      kind: "books",
      source: "payapp-request",
      orderId: oid,
      mul_no: String(parsed.mul_no || ""),
      books: items,
      price,
      name: buyerName,
      email: buyerEmailRaw,
      state: "1",
      goodname
    });
  }

  return sendJson(req, res, 200, {
    ok: true,
    payurl: parsed.payurl,
    qrurl: parsed.qrurl || "",
    mul_no: parsed.mul_no || "",
    orderId: oid,
    goodname,
    price,
    items: items || undefined,
    method: openpaytype || "all"
  });
}
