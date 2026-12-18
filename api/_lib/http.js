/* 즐부 물건분석 API — 공통 HTTP 유틸 (CORS · JSON 응답 · 외부 호출) */

export const ALLOWED_ORIGINS = [
  "https://zlbu.kr",
  "https://www.zlbu.kr",
  "https://zlbu.github.io",
  "https://zlbu.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:8080"
];

export function applyCors(req, res) {
  const origin = req.headers.origin || "";
  const allow =
    ALLOWED_ORIGINS.includes(origin) ||
    /^https:\/\/(?:www\.)?zlbu\.kr$/i.test(origin) ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin);

  res.setHeader("Access-Control-Allow-Origin", allow ? origin : "*");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, X-Admin-Token, X-Edit-Token, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
}

export function sendJson(req, res, status, body, cacheSeconds = 0) {
  applyCors(req, res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (cacheSeconds > 0) {
    res.setHeader(
      "Cache-Control",
      `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 2}`
    );
    // Vercel CDN 이 실제로 존중하는 헤더(같은 결과를 다른 방문자에게 재사용)
    res.setHeader(
      "Vercel-CDN-Cache-Control",
      `s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 2}`
    );
  } else {
    res.setHeader("Cache-Control", "no-store");
  }
  res.end(JSON.stringify(body));
}

export function handlePreflight(req, res) {
  if (req.method === "OPTIONS") {
    applyCors(req, res);
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

/** 타임아웃이 있는 fetch — 응답 텍스트까지 읽어 돌려준다. */
export async function fetchText(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, options = {}, timeoutMs = 12000) {
  const r = await fetchText(url, options, timeoutMs);
  let json = null;
  try {
    json = JSON.parse(r.text);
  } catch {
    json = null;
  }
  return { ...r, json };
}

/** 동시 실행 개수를 제한하며 비동기 작업을 돌린다. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch (err) {
        results[index] = { error: String(err && err.message ? err.message : err) };
      }
    }
  });
  await Promise.all(runners);
  return results;
}
