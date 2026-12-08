/* 즐부 허브 — 인테리어 업체DB 적재(관리자 전용, 배포에서는 빠져 있다)
 *
 * 전화번호가 든 자료라 저장소에는 두지 않고 Vercel Blob(interior/vendors.json)에만 둔다.
 * 데이터를 새로 올릴 때만 api/interior-vendor.js 에서 잠깐 물려서 쓴다.
 *
 *   1) api/interior-vendor.js 상단에  import { seed } from "./_lib/interior-seed.js";  를 넣고
 *      핸들러 첫머리에  if (req.method === "POST") return seed(req, res);  를 넣어 배포
 *   2) node scripts/seed-interior-vendors.mjs ../interior-data/vendors.json.gz
 *      (헤더 x-admin-token = SUPPORT_ADMIN_TOKEN, 없으면 zlbu)
 *   3) 다시 1)을 지워 배포 — 공개 쓰기 경로를 남기지 않는다.
 */

import { put, head } from "@vercel/blob";
import { sendJson } from "./http.js";
import { BLOB_PATH } from "./interior-data.js";

const MAX_SEED_BYTES = 3 * 1024 * 1024;

function adminToken() {
  return String(process.env.SUPPORT_ADMIN_TOKEN || "zlbu");
}

export async function seedStatus(req, res) {
  const token = String(req.headers["x-admin-token"] || "");
  if (token !== adminToken()) {
    return sendJson(req, res, 403, { ok: false, code: "FORBIDDEN", message: "관리자 값이 맞지 않습니다." });
  }
  try {
    const info = await head(BLOB_PATH);
    return sendJson(req, res, 200, { ok: true, path: BLOB_PATH, exists: true, size: info && info.size, uploadedAt: info && info.uploadedAt });
  } catch (err) {
    return sendJson(req, res, 200, { ok: true, path: BLOB_PATH, exists: false });
  }
}

export async function seed(req, res) {
  const token = String(req.headers["x-admin-token"] || "");
  if (token !== adminToken()) {
    return sendJson(req, res, 403, { ok: false, code: "FORBIDDEN", message: "관리자 값이 맞지 않습니다." });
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
  if (!buf.length || buf.length > MAX_SEED_BYTES) {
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
