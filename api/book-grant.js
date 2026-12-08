/* 즐부 전자책 — 구글 플레이 인앱결제 확인 → 다운로드 토큰
 *
 *   POST /api/book-grant   { sku: "zlbu_pdf_gyeongmae", token: "<구매 토큰>" }
 *     → { ok:true, t:<다운로드 토큰>, books:["gyeongmae","imdae"] }
 *
 * 앱(billing.js)이 결제 완료 콜백에서 구매 토큰을 함께 넘겨줄 때만 동작한다.
 * 구글 플레이 Developer API 로 그 구매가 진짜인지 확인한 뒤에만 토큰을 만든다.
 *   필요 환경변수: GOOGLE_PLAY_SA_B64 = 서비스 계정 JSON 을 base64 로 인코딩한 값
 *                  (플레이 콘솔 → 설정 → API 액세스에서 서비스 계정에 권한 부여)
 * 없으면 501 PLAY_NOT_CONFIGURED — 화면은 메일 발송 안내로 넘어간다.
 */

import crypto from "node:crypto";
import { signToken } from "./_lib/books.js";
import { handlePreflight, sendJson } from "./_lib/http.js";

const PACKAGE = "kr.co.zlbu.hub";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";

/* 플레이 상품 ID → 함께 열리는 책 */
const SKU_BOOKS = {
  zlbu_pdf_gyeongmae: ["gyeongmae"],
  zlbu_pdf_imdae: ["imdae"],
  zlbu_pdf_set: ["gyeongmae", "imdae"],
  zlbu_pdf_am: ["am"],
  zlbu_pdf_1eok: ["1eok"]
};

function parseBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") {
    try {
      return JSON.parse(b);
    } catch {
      return Object.fromEntries(new URLSearchParams(b));
    }
  }
  return b;
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function serviceAccount() {
  const raw = String(process.env.GOOGLE_PLAY_SA_B64 || "").trim();
  if (!raw) return null;
  try {
    const json = Buffer.from(raw, "base64").toString("utf8");
    const sa = JSON.parse(json);
    if (!sa.client_email || !sa.private_key) return null;
    return sa;
  } catch {
    return null;
  }
}

/** 서비스 계정으로 액세스 토큰을 받는다(RS256 JWT → OAuth). */
async function accessToken(sa) {
  const iat = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPE,
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600
    })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(header + "." + claim);
  const sig = b64url(signer.sign(sa.private_key));
  const jwt = header + "." + claim + "." + sig;

  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    }).toString()
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.access_token) throw new Error("oauth failed: " + (j && j.error_description));
  return j.access_token;
}

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  if (req.method === "GET") {
    return sendJson(req, res, 200, {
      ok: true,
      service: "zlbu-book-grant",
      ready: !!serviceAccount(),
      package: PACKAGE,
      skus: Object.keys(SKU_BOOKS)
    });
  }
  if (req.method !== "POST") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED" });
  }

  const body = parseBody(req);
  const sku = String(body.sku || "").trim();
  const token = String(body.token || "").trim();
  const books = SKU_BOOKS[sku];

  if (!books) {
    return sendJson(req, res, 400, { ok: false, code: "SKU_UNKNOWN", message: "알 수 없는 상품입니다." });
  }
  if (!token || token.length < 20) {
    return sendJson(req, res, 400, { ok: false, code: "TOKEN_MISSING", message: "구매 토큰이 없습니다." });
  }

  const sa = serviceAccount();
  if (!sa) {
    return sendJson(req, res, 501, {
      ok: false,
      code: "PLAY_NOT_CONFIGURED",
      message: "구글 플레이 구매 확인이 아직 설정되지 않았습니다. 결제하신 계정 메일로 PDF를 보내 드립니다."
    });
  }

  try {
    const at = await accessToken(sa);
    const url =
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}` +
      `/purchases/products/${encodeURIComponent(sku)}/tokens/${encodeURIComponent(token)}`;
    const r = await fetch(url, { headers: { Authorization: "Bearer " + at } });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error("purchase lookup failed: " + r.status);
    /* purchaseState 0 = 구매 완료, 1 = 취소, 2 = 대기 */
    if (Number(j.purchaseState) !== 0) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "PURCHASE_STATE_" + j.purchaseState,
        message: "아직 결제가 확정되지 않은 구매입니다."
      });
    }
    /* orderId 가 없으면 구매 토큰이 위조된 것으로 본다. */
    if (!j.orderId) {
      return sendJson(req, res, 403, { ok: false, code: "NO_ORDER", message: "구매 내역을 찾지 못했습니다." });
    }
    const t = signToken({
      o: "play_" + j.orderId,
      b: books,
      m: String(j.orderId),
      p: null,
      d: String(j.purchaseTimeMillis ? new Date(Number(j.purchaseTimeMillis)).toISOString() : ""),
      t: "play"
    });
    console.log("[book-grant] 플레이 구매 확인", sku, j.orderId);
    return sendJson(req, res, 200, { ok: true, t, books, orderId: j.orderId });
  } catch (e) {
    console.error("[book-grant] 실패", String(e && e.message));
    return sendJson(req, res, 502, {
      ok: false,
      code: "VERIFY_FAILED",
      message: "구글 플레이 구매 확인에 실패했습니다. 잠시 뒤 다시 시도해 주세요."
    });
  }
}
