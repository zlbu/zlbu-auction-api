/* 로컬 검증 — 실제 Vercel 없이 authHandler 의 라우팅·토큰·리디렉트를 확인한다. */
import { authHandler } from "../api/_lib/auth.js";

process.env.AUTH_SECRET = "test-secret-value-0123456789abcdef";
process.env.GOOGLE_CLIENT_ID = "test-google-id.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
process.env.KAKAO_CLIENT_ID = "testkakaorestkey";
process.env.KAKAO_CLIENT_SECRET = "";
process.env.HUB_URL = "https://zlbu.github.io/zlbu/";
process.env.API_BASE = "https://zlbu-auction-api.vercel.app";

function call({ url = "/api/support-comments?api=auth", method = "GET", headers = {}, body = null }) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      headers: {},
      body: "",
      setHeader(k, v) {
        this.headers[String(k).toLowerCase()] = v;
      },
      end(chunk) {
        if (chunk) this.body += String(chunk);
        resolve({ status: this.statusCode, headers: this.headers, body: this.body });
      }
    };
    authHandler({ url, method, headers, body, query: {} }, res).catch((e) => {
      resolve({ status: 500, headers: {}, body: "THROW " + e.message });
    });
  });
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
}

const status = await call({ url: "/api/support-comments?api=auth&p=status" });
const sjson = JSON.parse(status.body);
check("status 200", status.status === 200, status.status);
check("providers google+kakao on", sjson.providers?.google === true && sjson.providers?.kakao === true, JSON.stringify(sjson));
check("cors header", !!status.headers["access-control-allow-origin"], status.headers["access-control-allow-origin"]);

const g = await call({ url: "/api/support-comments?api=auth&p=google" });
const gloc = new URL(g.headers.location || "https://x/");
check("google start 302", g.status === 302, g.status);
check("google authorize host", gloc.host === "accounts.google.com", gloc.host);
check("google redirect_uri", gloc.searchParams.get("redirect_uri") === "https://zlbu-auction-api.vercel.app/api/auth/google/callback", gloc.searchParams.get("redirect_uri"));
check("google scope", gloc.searchParams.get("scope") === "openid email profile", gloc.searchParams.get("scope"));
check("google state set + cookie", !!gloc.searchParams.get("state") && /zlbu_oauth=/.test(g.headers["set-cookie"] || ""), g.headers["set-cookie"]);

const k = await call({ url: "/api/support-comments?api=auth&p=kakao" });
const kloc = new URL(k.headers.location || "https://x/");
check("kakao start 302", k.status === 302, k.status);
check("kakao authorize host", kloc.host === "kauth.kakao.com", kloc.host);
check("kakao redirect_uri", kloc.searchParams.get("redirect_uri") === "https://zlbu-auction-api.vercel.app/api/auth/kakao/callback", kloc.searchParams.get("redirect_uri"));

const noSess = await call({ url: "/api/support-comments?api=auth&p=me" });
check("me without token 401", noSess.status === 401, noSess.status);

const badSess = await call({ url: "/api/support-comments?api=auth&p=me", headers: { authorization: "Bearer abc.def" } });
check("me forged token 401", badSess.status === 401, badSess.status);

const syncNo = await call({ url: "/api/support-comments?api=auth&p=sync" });
check("sync without token 401", syncNo.status === 401, syncNo.status);

/* 콜백: state 불일치 → 허브로 오류 복귀 */
const cb = await call({
  url: "/api/support-comments?api=auth&p=google-cb&code=abc&state=zzz",
  headers: { cookie: "zlbu_oauth=aaa.google" }
});
check("google callback state mismatch → 302", cb.status === 302, cb.status);
check("callback error reason", /login=error/.test(cb.headers.location || ""), cb.headers.location);

/* 알 수 없는 경로 */
const nf = await call({ url: "/api/support-comments?api=auth&p=nope" });
check("unknown route 404", nf.status === 404, nf.status);

/* CORS 사전요청 — 허브가 Authorization 헤더를 붙여 부르므로 preflight 에도 허용 헤더가 있어야 한다 */
const pre = await call({ url: "/api/support-comments?api=auth&p=me", method: "OPTIONS", headers: { origin: "https://zlbu.github.io" } });
check("preflight 204", pre.status === 204, pre.status);
check("preflight allows origin", pre.headers["access-control-allow-origin"] === "https://zlbu.github.io", pre.headers["access-control-allow-origin"]);
check("preflight allows Authorization", /authorization/i.test(pre.headers["access-control-allow-headers"] || ""), pre.headers["access-control-allow-headers"]);

const fails = results.filter((r) => !r.ok);
console.log(results.map((r) => (r.ok ? "✓ " : "✗ ") + r.name + (r.ok ? "" : " → " + r.detail)).join("\n"));
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASS");
process.exit(fails.length ? 1 : 0);
