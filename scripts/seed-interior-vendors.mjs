/* 인테리어 업체DB를 Vercel Blob 에 올리는 1회성 스크립트.
 *
 *   node scripts/seed-interior-vendors.mjs ../interior-data/vendors.json.gz
 *
 * - 파일이 .gz 면 그대로, 아니면 gzip 으로 압축해 base64 로 감싸 POST 한다.
 * - 서버 주소·관리자 값은 환경변수로 바꿀 수 있다.
 *     INTERIOR_SEED_URL (기본 https://zlbu-auction-api.vercel.app/api/interior-vendor-seed)
 *     INTERIOR_SEED_TOKEN (기본 zlbu — Vercel 의 SUPPORT_ADMIN_TOKEN 과 같아야 한다)
 */

import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const file = process.argv[2];
if (!file) {
  console.error("사용법: node scripts/seed-interior-vendors.mjs <vendors.json 또는 vendors.json.gz>");
  process.exit(1);
}

const url = process.env.INTERIOR_SEED_URL || "https://zlbu-auction-api.vercel.app/api/interior-vendor-seed";
const token = process.env.INTERIOR_SEED_TOKEN || "zlbu";

const raw = fs.readFileSync(path.resolve(file));
const gz = file.endsWith(".gz") ? raw : gzipSync(raw, { level: 9 });
const body = JSON.stringify({ b64: gz.toString("base64") });

const res = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-admin-token": token },
  body
});
const text = await res.text();
console.log(res.status, text.slice(0, 400));
if (!res.ok) process.exit(1);
