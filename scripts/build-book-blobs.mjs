/* 즐부 전자책 PDF 잠금 스크립트
 *
 *   node scripts/build-book-blobs.mjs <pdf 폴더>
 *
 * 폴더에 있는 gyeongmae.pdf / imdae.pdf / am.pdf / 1eok.pdf 를 읽어
 * private/books/<id>.pdf.enc 로 암호화해 넣는다(AES-256-GCM).
 * 열쇠는 api/_lib/books.js 의 fileKey() — 런타임과 같은 규칙이다.
 *
 *   BOOK_KEY=<비밀값> node scripts/build-book-blobs.mjs ./files
 *
 * BOOK_KEY 를 나중에 새로 넣으면 이 스크립트를 같은 값으로 다시 돌려야 한다.
 * (열쇠가 바뀌면 예전에 잠근 파일을 풀 수 없다)
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { BOOKS, encryptBuffer, keyIsCustom } from "../api/_lib/books.js";

const srcDir = process.argv[2] || "./files";
const outDir = path.join(process.cwd(), "private", "books");
fs.mkdirSync(outDir, { recursive: true });

const manifest = {};
for (const [id, book] of Object.entries(BOOKS)) {
  const kind = book.kind === "zip" ? "zip" : "pdf";
  const src = path.join(srcDir, id + "." + kind);
  if (!fs.existsSync(src)) {
    console.warn("skip (없음):", src);
    continue;
  }
  const pdf = fs.readFileSync(src);
  if (kind === "pdf" && pdf.subarray(0, 5).toString() !== "%PDF-") throw new Error("PDF 가 아닙니다: " + src);
  if (kind === "zip" && pdf.subarray(0, 2).toString() !== "PK") throw new Error("ZIP 이 아닙니다: " + src);
  const enc = encryptBuffer(pdf);
  const out = path.join(outDir, book.file);
  fs.writeFileSync(out, enc);
  manifest[id] = {
    title: book.title,
    pages: book.pages,
    bytes: pdf.length,
    blob: book.file,
    blobBytes: enc.length,
    sha256: crypto.createHash("sha256").update(pdf).digest("hex")
  };
  console.log(`ok ${id} ${(pdf.length / 1048576).toFixed(1)}MB → ${(enc.length / 1048576).toFixed(1)}MB`);
}

fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log("BOOK_KEY:", keyIsCustom() ? "환경변수 값 사용" : "기본값(저장소에 공개된 값) — 운영에서는 BOOK_KEY 를 넣으세요");
