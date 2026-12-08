/* 즐부 허브 — 인테리어 업체DB 한 번 올리기(임시 관리자 엔드포인트)
 *
 *   POST /api/interior-vendor-seed
 *        헤더 x-admin-token: <SUPPORT_ADMIN_TOKEN 또는 zlbu>
 *        본문 { "b64": "<gzip 압축 JSON 을 base64 로>" }
 *        → Vercel Blob 비공개 스토어 `interior/vendors.json` 에 저장
 *
 *   GET  /api/interior-vendor-seed      → 올라가 있는지만 확인(내용은 안 준다)
 *
 * 데이터(전화번호 포함)는 저장소에 두지 않는다. 이 엔드포인트는 최초 적재용이며,
 * 적재가 끝나면 파일을 지워 배포에서 뺀다.
 */

import { put, head } from "@vercel/blob";
import { handlePreflight, sendJson } from "./_lib/http.js";
import { BLOB_PATH } from "./_lib/interior-data.js";

const MAX_BYTES = 3 * 1024 * 1024;

function adminToken() {
  return String(process.env.SUPPORT_ADMIN_TOKEN || "zlbu");
}

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  const token = String(req.headers["x-admin-token"] || "");
  if (token !== adminToken()) {
    return sendJson(req, res, 403, { ok: false, code: "FORBIDDEN", message: "관리자 값이 맞지 않습니다." });
  }

  if (req.method === "GET") {
    try {
      const info = await head(BLOB_PATH);
      return sendJson(req, res, 200, {
        ok: true,
        path: BLOB_PATH,
        exists: true,
        size: info && info.size,
        uploadedAt: info && info.uploadedAt
      });
    } catch (err) {
      return sendJson(req, res, 200, { ok: true, path: BLOB_PATH, exists: false });
    }
  }

  if (req.method !== "POST") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "POST 로 올려 주세요." });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const b64 = String((body && body.b64) || "").trim();
  if (!b64) {
    return sendJson(req, res, 400, { ok: false, code: "NO_PAYLOAD", message: "b64 값이 필요합니다." });
  }

  let buf;
  try {
    buf = Buffer.from(b64, "base64");
  } catch (e) {
    return sendJson(req, res, 400, { ok: false, code: "BAD_PAYLOAD", message: "base64 를 읽지 못했습니다." });
  }
  if (!buf.length || buf.length > MAX_BYTES) {
    return sendJson(req, res, 413, { ok: false, code: "TOO_LARGE", message: "본문 크기를 확인해 주세요." });
  }

  try {
    const blob = await put(BLOB_PATH, buf, {
      access: "private",
      contentType: "application/gzip",
      addRandomSuffix: false,
      allowOverwrite: true
    });
    return sendJson(req, res, 200, {
      ok: true,
      path: blob.pathname,
      bytes: buf.length,
      uploadedAt: blob.uploadedAt || new Date().toISOString()
    });
  } catch (err) {
    console.error("[interior-seed] put failed:", err && (err.name + ": " + err.message));
    return sendJson(req, res, 500, { ok: false, code: "PUT_FAILED", message: "저장에 실패했습니다." });
  }
}
