/* 앱 인앱결제 확인(/api/book-grant) 로컬 검증 — 진짜 구글 대신 응답을 가짜로 바꿔 흐름만 본다.
 *   node scripts/test-grant.mjs
 */
import crypto from "node:crypto";

const { privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" }
});
const sa = { client_email: "test@test.iam.gserviceaccount.com", private_key: privateKey };
process.env.GOOGLE_PLAY_SA_B64 = Buffer.from(JSON.stringify(sa)).toString("base64");

let jwtOk = false;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes("oauth2.googleapis.com")) {
    const body = new URLSearchParams(String(opts.body));
    const [h, c, s] = body.get("assertion").split(".");
    jwtOk = crypto
      .createVerify("RSA-SHA256")
      .update(h + "." + c)
      .verify(privateKey, Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
    return { ok: true, json: async () => ({ access_token: "ya29.test" }) };
  }
  return { ok: true, json: async () => ({ purchaseState: 0, orderId: "GPA.3311-2222", purchaseTimeMillis: "1765200000000" }) };
};

const grant = (await import("../api/book-grant.js")).default;
const { readToken } = await import("../api/_lib/books.js");
function res() {
  return { statusCode: 200, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b || ""; } };
}
let pass = 0, fail = 0;
const check = (n, c, x) => { c ? (pass++, console.log("  ✓ " + n)) : (fail++, console.log("  ✗ " + n + (x ? " — " + x : ""))); };

let r = res();
await grant({ method: "POST", headers: {}, url: "/api/book-grant", body: { sku: "zlbu_pdf_set", token: "abcdefghijklmnopqrstuvwxyz123456" } }, r);
const j = JSON.parse(String(r.body));
check("세트 구매 → 두 권", j.ok && j.books.join(",") === "gyeongmae,imdae", String(r.body).slice(0, 120));
check("서비스 계정 JWT 서명이 맞다", jwtOk);
const t = readToken(j.t);
check("다운로드 토큰이 발급된다", !!t && t.b.length === 2 && t.t === "play");

r = res();
await grant({ method: "POST", headers: {}, url: "/api/book-grant", body: { sku: "zlbu_pdf_am", token: "short" } }, r);
check("너무 짧은 구매 토큰 거절", r.statusCode === 400, String(r.statusCode));

r = res();
await grant({ method: "POST", headers: {}, url: "/api/book-grant", body: { sku: "zzz", token: "abcdefghijklmnopqrstuvwxyz123" } }, r);
check("모르는 상품 거절", r.statusCode === 400);

delete process.env.GOOGLE_PLAY_SA_B64;
r = res();
await grant({ method: "POST", headers: {}, url: "/api/book-grant", body: { sku: "zlbu_pdf_am", token: "abcdefghijklmnopqrstuvwxyz123" } }, r);
check("서비스 계정 없으면 501 로 안내", r.statusCode === 501, String(r.statusCode));

console.log(`\n결과: ${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
