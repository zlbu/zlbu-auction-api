/* 즐부 허브 로그인 — 카카오·구글 간편 로그인 + 기기 동기화
 * ------------------------------------------------------------------
 *  Vercel Hobby 플랜의 배포당 함수 12개 한도 때문에 새 함수 파일을 만들지 않고,
 *  vercel.json 의 rewrite 로 아래 주소를 이 파일(authHandler)로 보낸다.
 *
 *    GET  /api/auth/status            → 어떤 로그인이 켜져 있는지 (공개)
 *    GET  /api/auth/google            → 구글 로그인 시작 (302)
 *    GET  /api/auth/google/callback   → 구글 콜백 (302 → 허브)
 *    GET  /api/auth/kakao             → 카카오 로그인 시작 (302)
 *    GET  /api/auth/kakao/callback    → 카카오 콜백 (302 → 허브)
 *    GET  /api/auth/me                → 지금 세션의 프로필
 *    GET  /api/auth/sync              → 이 사람의 동기화 문서
 *    POST /api/auth/sync              → 동기화 문서 합치기(키별 최신 시각 승리)
 *    POST /api/auth/logout            → (토큰은 브라우저가 지운다) 확인 응답
 *
 *  세션은 서버에 저장하지 않는다. AUTH_SECRET 으로 서명한 토큰을 허브로 넘기고
 *  (주소 조각 #t=…), 허브가 localStorage 에 두고 Authorization: Bearer 로 보낸다.
 *  저장소는 기존 응원 댓글과 같은 Vercel Blob 비공개 스토어다.
 *    auth/users/<uid>.json   회원 1명의 프로필·마지막 로그인
 *    auth/sync/<uid>.json    찜·메모 등 동기화 문서
 *
 *  필요한 환경변수(Vercel → Settings → Environment Variables)
 *    GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 *    KAKAO_CLIENT_ID(REST API 키) / KAKAO_CLIENT_SECRET(선택)
 *    AUTH_SECRET (32바이트 이상 난수)
 *    HUB_URL(선택, 기본 https://zlbu.github.io/zlbu/)
 *    API_BASE(선택, 기본 https://zlbu-auction-api.vercel.app)
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { handlePreflight, sendJson } from "./http.js";

const DEFAULT_API_BASE = "https://zlbu-auction-api.vercel.app";
const DEFAULT_HUB_URL = "https://zlbu.github.io/zlbu/";
const COOKIE = "zlbu_oauth";
const SESSION_DAYS = 30;
const SYNC_MAX_BYTES = 512 * 1024;
const SYNC_MAX_KEYS = 60;
const SYNC_KEY_RE = /^[a-z0-9_]{1,40}$/;

/* ---------- 환경값 ---------- */

function apiBase() {
  return String(process.env.API_BASE || DEFAULT_API_BASE).replace(/\/+$/, "");
}

function hubUrl() {
  return String(process.env.HUB_URL || DEFAULT_HUB_URL);
}

function secret() {
  return String(process.env.AUTH_SECRET || "").trim();
}

function providerConfig(name) {
  if (name === "google") {
    return {
      id: String(process.env.GOOGLE_CLIENT_ID || "").trim(),
      secret: String(process.env.GOOGLE_CLIENT_SECRET || "").trim(),
      redirectUri: apiBase() + "/api/auth/google/callback"
    };
  }
  if (name === "kakao") {
    return {
      id: String(process.env.KAKAO_CLIENT_ID || process.env.KAKAO_REST_API_KEY || "").trim(),
      secret: String(process.env.KAKAO_CLIENT_SECRET || "").trim(),
      redirectUri: apiBase() + "/api/auth/kakao/callback"
    };
  }
  return { id: "", secret: "", redirectUri: "" };
}

function enabled(name) {
  const cfg = providerConfig(name);
  if (!cfg.id || !secret()) return false;
  /* 구글은 토큰 교환에 클라이언트 보안 비밀번호가 반드시 필요하고,
     카카오는 앱 설정에서 '사용 안 함' 일 수 있어 없어도 열어 둔다. */
  return name === "google" ? !!cfg.secret : true;
}

/* ---------- 작은 도구 ---------- */

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text) {
  return Buffer.from(String(text).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function hmac(text, key = secret()) {
  return b64url(createHmac("sha256", key).update(text).digest());
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

function uidOf(provider, providerUid) {
  return createHash("sha256").update(provider + ":" + String(providerUid)).digest("hex").slice(0, 24);
}

function nowMs() {
  return Date.now();
}

function jsonBody(req) {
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

function requestUrl(req) {
  return new URL(req.url || "/", apiBase());
}

function param(req, name) {
  return requestUrl(req).searchParams.get(name) || "";
}

function readCookie(req, name) {
  const raw = String(req.headers.cookie || "");
  for (const part of raw.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return "";
}

function setCookie(res, value, maxAge) {
  const secure = apiBase().startsWith("https://") ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${value}; Path=/api/auth; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`
  );
}

function redirect(res, location, cookie) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  if (cookie) setCookie(res, cookie.value, cookie.maxAge);
  res.end();
}

function hubWith(params, fragment) {
  const url = new URL(hubUrl());
  for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, v);
  return url.toString() + (fragment ? "#" + fragment : "");
}

/* ---------- 세션 토큰 ---------- */

function makeToken(user) {
  const iat = nowMs();
  const payload = {
    u: user.uid,
    p: user.provider,
    n: user.name || "",
    a: user.picture || "",
    e: user.email || "",
    iat,
    exp: iat + SESSION_DAYS * 24 * 60 * 60 * 1000
  };
  const body = b64url(JSON.stringify(payload));
  return body + "." + hmac(body);
}

function readToken(token) {
  const text = String(token || "").trim();
  const dot = text.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = text.slice(0, dot);
  const sig = text.slice(dot + 1);
  if (!secret() || !safeEqual(sig, hmac(body))) return null;
  let payload = null;
  try {
    payload = JSON.parse(fromB64url(body).toString("utf8"));
  } catch (e) {
    return null;
  }
  if (!payload || !payload.u || !payload.exp) return null;
  if (Number(payload.exp) < nowMs()) return null;
  return payload;
}

function tokenFrom(req) {
  const auth = String(req.headers.authorization || "");
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (m) return m[1].trim();
  const q = param(req, "t");
  if (q) return q;
  const c = readCookie(req, "zlbu_sess");
  return c || "";
}

/* ---------- 저장소(Vercel Blob) ---------- */

let blobPromise = null;
async function blob() {
  if (!blobPromise) blobPromise = import("@vercel/blob").catch(() => null);
  const m = await blobPromise;
  return m && typeof m.put === "function" ? m : null;
}

function storeReady() {
  return !!String(process.env.BLOB_READ_WRITE_TOKEN || "").trim();
}

async function readJson(path) {
  if (!storeReady()) return null;
  const m = await blob();
  if (!m || typeof m.get !== "function") return null;
  try {
    const r = await m.get(path, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return null;
    const text = await new Response(r.stream).text();
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

async function writeJson(path, data) {
  if (!storeReady()) return false;
  const m = await blob();
  if (!m) return false;
  try {
    await m.put(path, JSON.stringify(data), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json"
    });
    return true;
  } catch (e) {
    console.error("[auth] save failed", path, String(e && e.message));
    return false;
  }
}

async function saveMember(user) {
  const path = "auth/users/" + user.uid + ".json";
  const prev = await readJson(path);
  const rec = {
    v: 1,
    uid: user.uid,
    provider: user.provider,
    name: user.name || "",
    email: user.email || "",
    picture: user.picture || "",
    createdAt: (prev && prev.createdAt) || new Date(nowMs()).toISOString(),
    lastLoginAt: new Date(nowMs()).toISOString(),
    logins: ((prev && prev.logins) || 0) + 1
  };
  await writeJson(path, rec);
  return rec;
}

/* ---------- 구글 ---------- */

function googleStart(req, res) {
  const cfg = providerConfig("google");
  if (!enabled("google")) {
    return redirect(res, hubWith({ login: "error", reason: "google_off" }));
  }
  const state = randomBytes(16).toString("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", cfg.id);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("include_granted_scopes", "true");
  return redirect(res, url.toString(), { value: state + ".google", maxAge: 900 });
}

async function googleCallback(req, res) {
  const cfg = providerConfig("google");
  const state = param(req, "state");
  const code = param(req, "code");
  const cookie = readCookie(req, COOKIE);
  const expect = cookie.split(".")[0] || "";

  if (param(req, "error")) {
    return redirect(res, hubWith({ login: "error", reason: "google_denied" }), { value: "", maxAge: 0 });
  }
  if (!enabled("google") || !code || !state || !expect || !safeEqual(state, expect)) {
    return redirect(res, hubWith({ login: "error", reason: "google_state" }), { value: "", maxAge: 0 });
  }

  const form = new URLSearchParams({
    code,
    client_id: cfg.id,
    client_secret: cfg.secret,
    redirect_uri: cfg.redirectUri,
    grant_type: "authorization_code"
  });

  let tokenJson = null;
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString()
    });
    tokenJson = await r.json().catch(() => null);
  } catch (e) {
    tokenJson = null;
  }

  const idToken = (tokenJson && tokenJson.id_token) || "";
  let claims = null;
  try {
    claims = JSON.parse(fromB64url(idToken.split(".")[1]).toString("utf8"));
  } catch (e) {
    claims = null;
  }
  if (!claims || !claims.sub) {
    console.error("[auth] google token exchange failed", JSON.stringify(tokenJson || {}).slice(0, 300));
    return redirect(res, hubWith({ login: "error", reason: "google_token" }), { value: "", maxAge: 0 });
  }

  const user = {
    uid: uidOf("google", claims.sub),
    provider: "google",
    name: String(claims.name || claims.email || "").slice(0, 60),
    email: String(claims.email || "").slice(0, 120),
    picture: String(claims.picture || "").slice(0, 400)
  };
  await saveMember(user);
  const token = makeToken(user);
  return redirect(res, hubWith({ login: "ok" }, "t=" + token), { value: "", maxAge: 0 });
}

/* ---------- 카카오 ---------- */

function kakaoStart(req, res) {
  const cfg = providerConfig("kakao");
  if (!enabled("kakao")) {
    return redirect(res, hubWith({ login: "error", reason: "kakao_off" }));
  }
  const state = randomBytes(16).toString("base64url");
  const url = new URL("https://kauth.kakao.com/oauth/authorize");
  url.searchParams.set("client_id", cfg.id);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  return redirect(res, url.toString(), { value: state + ".kakao", maxAge: 900 });
}

async function kakaoCallback(req, res) {
  const cfg = providerConfig("kakao");
  const state = param(req, "state");
  const code = param(req, "code");
  const cookie = readCookie(req, COOKIE);
  const expect = cookie.split(".")[0] || "";

  if (param(req, "error")) {
    return redirect(res, hubWith({ login: "error", reason: "kakao_denied" }), { value: "", maxAge: 0 });
  }
  if (!enabled("kakao") || !code || !state || !expect || !safeEqual(state, expect)) {
    return redirect(res, hubWith({ login: "error", reason: "kakao_state" }), { value: "", maxAge: 0 });
  }

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.id,
    redirect_uri: cfg.redirectUri,
    code
  });
  if (cfg.secret) form.set("client_secret", cfg.secret);

  let tokenJson = null;
  try {
    const r = await fetch("https://kauth.kakao.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
      body: form.toString()
    });
    tokenJson = await r.json().catch(() => null);
  } catch (e) {
    tokenJson = null;
  }
  const accessToken = (tokenJson && tokenJson.access_token) || "";
  if (!accessToken) {
    console.error("[auth] kakao token exchange failed", JSON.stringify(tokenJson || {}).slice(0, 300));
    return redirect(res, hubWith({ login: "error", reason: "kakao_token" }), { value: "", maxAge: 0 });
  }

  let me = null;
  try {
    const r = await fetch("https://kapi.kakao.com/v2/user/me", {
      headers: { Authorization: "Bearer " + accessToken }
    });
    me = await r.json().catch(() => null);
  } catch (e) {
    me = null;
  }
  if (!me || !me.id) {
    return redirect(res, hubWith({ login: "error", reason: "kakao_profile" }), { value: "", maxAge: 0 });
  }

  const account = me.kakao_account || {};
  const profile = account.profile || {};
  const user = {
    uid: uidOf("kakao", me.id),
    provider: "kakao",
    name: String(profile.nickname || account.email || "카카오 회원").slice(0, 60),
    email: String(account.email || "").slice(0, 120),
    picture: String(profile.profile_image_url || profile.thumbnail_image_url || "").slice(0, 400)
  };
  await saveMember(user);
  const token = makeToken(user);
  return redirect(res, hubWith({ login: "ok" }, "t=" + token), { value: "", maxAge: 0 });
}

/* ---------- 세션·동기화 ---------- */

function publicUser(payload) {
  return {
    uid: payload.u,
    provider: payload.p,
    name: payload.n || "",
    email: payload.e || "",
    picture: payload.a || ""
  };
}

function me(req, res) {
  const payload = readToken(tokenFrom(req));
  if (!payload) return sendJson(req, res, 401, { ok: false, code: "NO_SESSION", message: "로그인이 필요합니다." });
  return sendJson(req, res, 200, { ok: true, user: publicUser(payload) });
}

function cleanDoc(value) {
  const t = Math.max(0, Math.min(nowMs() + 86400000, Number(value && value.t) || 0));
  if (value && value.v === null) return { v: null, t };
  return { v: value ? value.v : null, t };
}

async function sync(req, res) {
  const payload = readToken(tokenFrom(req));
  if (!payload) return sendJson(req, res, 401, { ok: false, code: "NO_SESSION", message: "로그인이 필요합니다." });
  if (!storeReady()) {
    return sendJson(req, res, 503, { ok: false, code: "STORE_OFF", message: "동기화 저장소가 연결되지 않았습니다." });
  }

  const path = "auth/sync/" + payload.u + ".json";
  const server = (await readJson(path)) || { v: 1, uid: payload.u, updatedAt: null, docs: {} };
  const docs = server.docs && typeof server.docs === "object" ? server.docs : {};

  if (req.method === "GET") {
    return sendJson(req, res, 200, { ok: true, docs, updatedAt: server.updatedAt || null, serverTime: nowMs() });
  }
  if (req.method !== "POST") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 또는 POST만 지원합니다." });
  }

  const body = jsonBody(req);
  const incoming = body && body.docs && typeof body.docs === "object" ? body.docs : {};
  const raw = JSON.stringify(incoming);
  if (raw.length > SYNC_MAX_BYTES) {
    return sendJson(req, res, 413, { ok: false, code: "TOO_LARGE", message: "동기화 자료가 너무 큽니다." });
  }
  const keys = Object.keys(incoming).filter((k) => SYNC_KEY_RE.test(k)).slice(0, SYNC_MAX_KEYS);
  let changed = false;
  for (const key of keys) {
    const next = cleanDoc(incoming[key]);
    if (!next.t) continue;
    const prev = docs[key];
    const prevT = Number(prev && prev.t) || 0;
    if (next.t > prevT) {
      if (next.v === null) delete docs[key];
      else docs[key] = next;
      changed = true;
    }
  }

  const updatedAt = changed ? new Date(nowMs()).toISOString() : server.updatedAt || null;
  if (changed) await writeJson(path, { v: 1, uid: payload.u, updatedAt, docs });
  return sendJson(req, res, 200, { ok: true, docs, updatedAt, serverTime: nowMs(), changed });
}

/* ---------- 관리자: 회원 수 ---------- */

async function stats(req, res) {
  const token = String(req.headers["x-admin-token"] || param(req, "token") || "");
  const expected = String(process.env.ADMIN_TOKEN || "").trim();
  if (!expected || !safeEqual(token, expected)) {
    return sendJson(req, res, 403, { ok: false, code: "FORBIDDEN", message: "관리자 열쇠가 필요합니다." });
  }
  if (!storeReady()) {
    return sendJson(req, res, 503, { ok: false, code: "STORE_OFF", message: "저장소가 연결되지 않았습니다." });
  }
  const m = await blob();
  if (!m || typeof m.list !== "function") {
    return sendJson(req, res, 503, { ok: false, code: "STORE_OFF", message: "저장소 목록을 읽을 수 없습니다." });
  }
  const out = { google: 0, kakao: 0, total: 0, recent: [] };
  let cursor = undefined;
  try {
    do {
      const page = await m.list({ prefix: "auth/users/", cursor, limit: 500 });
      for (const b of page.blobs || []) {
        const rec = await readJson(b.pathname);
        if (!rec) continue;
        out.total += 1;
        if (rec.provider === "kakao") out.kakao += 1;
        else out.google += 1;
        out.recent.push({ name: rec.name, provider: rec.provider, lastLoginAt: rec.lastLoginAt });
      }
      cursor = page.cursor;
    } while (cursor && out.total < 5000);
  } catch (e) {
    return sendJson(req, res, 500, { ok: false, code: "LIST_FAILED", message: String(e && e.message) });
  }
  out.recent.sort((a, b) => String(b.lastLoginAt).localeCompare(String(a.lastLoginAt)));
  out.recent = out.recent.slice(0, 20);

  /* 동기화 문서가 실제로 쌓이는지 — Blob 목록의 uploadedAt 만 본다(파일 안 읽음) */
  out.sync = { docs: 0, latest: null };
  try {
    const page = await m.list({ prefix: "auth/sync/", limit: 1000 });
    const blobs = page.blobs || [];
    out.sync.docs = blobs.length;
    out.sync.latest = blobs.reduce((acc, b) => (!acc || String(b.uploadedAt) > acc ? String(b.uploadedAt) : acc), null);
  } catch (e) {
    out.sync.error = String(e && e.message);
  }
  return sendJson(req, res, 200, { ok: true, stats: out });
}

/* ---------- 진입점 ---------- */

export async function authHandler(req, res) {
  const route = param(req, "p") || "status";

  if (req.method === "OPTIONS") {
    /* CORS 사전요청 — 허브(zlbu.github.io)가 Authorization 헤더를 붙여 부르므로
       여기서 허용 헤더까지 내려야 실제 GET/POST 가 통과한다. */
    if (handlePreflight(req, res)) return;
    res.statusCode = 204;
    return res.end();
  }

  try {
    switch (route) {
      case "status":
        return sendJson(req, res, 200, {
          ok: true,
          providers: { google: enabled("google"), kakao: enabled("kakao") },
          store: storeReady()
        });
      case "google":
        return googleStart(req, res);
      case "google-cb":
        return await googleCallback(req, res);
      case "kakao":
        return kakaoStart(req, res);
      case "kakao-cb":
        return await kakaoCallback(req, res);
      case "me":
        return me(req, res);
      case "sync":
        return await sync(req, res);
      case "logout":
        return sendJson(req, res, 200, { ok: true });
      case "stats":
        return await stats(req, res);
      default:
        return sendJson(req, res, 404, { ok: false, code: "NOT_FOUND", message: "없는 경로입니다." });
    }
  } catch (e) {
    console.error("[auth] handler error", route, String(e && e.stack ? e.stack : e).slice(0, 600));
    return sendJson(req, res, 500, { ok: false, code: "SERVER_ERROR", message: "로그인 처리 중 오류가 났습니다." });
  }
}
