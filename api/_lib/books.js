/* 즐부 전자책 — 상품 목록·가격 계산·다운로드 토큰·암호화 유틸
 *
 * 이 파일 하나가 "무엇을 얼마에 파는가"의 원본입니다. 화면(books.html)과
 * 서버(/api/payapp, /api/book-return, /api/book-download)가 같은 값을 봅니다.
 *   - 가격은 절대 브라우저가 보낸 값을 믿지 않고 여기서 다시 계산합니다.
 *   - PDF 는 private/books/*.enc 로 암호화해 두고, 결제가 확인된 토큰에만 풀어 줍니다.
 */

import crypto from "node:crypto";
import path from "node:path";

export const SITE = "https://zlbu.github.io/zlbu";
export const API_BASE = "https://zlbu-auction-api.vercel.app";
export const TOKEN_DAYS = 30;

/* 판매 상품 — id 는 books.html 의 PRODUCTS[].id 와 같아야 합니다. */
export const BOOKS = {
  gyeongmae: { title: "경매근육", price: 7000, file: "gyeongmae.pdf.enc", pages: 261 },
  imdae: { title: "임대근육", price: 7000, file: "imdae.pdf.enc", pages: 244 },
  /* 2026-12-11 교보 eBook E000013942406 등록완료(판매중, 12,000원) — 서울 25개 구 도보 답사기.
     허브 판매본은 교보에 올린 것과 같은 PDF(표지 포함 229쪽, 17.56MB)다. */
  seoul: { title: "서울 서울 서울", price: 7000, file: "seoul.pdf.enc", pages: 229 },
  am: { title: "아무것도 아닌 암(앎)", price: 7000, file: "am.pdf.enc", pages: 361 },
  "1eok": { title: "1억 근육", price: 7000, file: "1eok.pdf.enc", pages: 296 },
  /* 2026-12-08 만든 30쪽 실전 핸드북 — 단권 3,000원(표지 포함 30쪽) */
  auction30: { title: "경매 전과정 실전 30쪽 템플릿", price: 3000, file: "auction30.pdf.enc", pages: 30 },
  /* 2026-12-09 만든 계약서 10종 + 작성법 — 단권 3,000원(표지 포함 83쪽) */
  contracts10: { title: "계약서 템플릿 10종 + 작성법", price: 3000, file: "contracts10.pdf.enc", pages: 92 },
  /* 2026-12-09 셀프등기 자동완성 3종 세트 — 엑셀 3개 + 수정내역서를 ZIP 한 파일로(10,000원).
     kind: "zip" 이면 내려받을 때 application/zip 으로, 파일 이름도 .zip 으로 나간다. */
  selfreg3: { title: "셀프등기 자동완성 3종 세트", price: 10000, file: "selfreg3.zip.enc", pages: 0, kind: "zip" },
  /* 2026-12-09 도구 3종 — 셀프등기 체크리스트 20항목(PDF) · 경매 임장표(XLSX) ·
     2부작 워크북·90일 달력(PDF) 세 개를 ZIP 한 파일로.
     2026-12-09부터 단독 5,000원 판매. 세트(경매근육+임대근육)·실행팩에는 값 없이 따라온다. */
  bonus3: { title: "체크리스트·임장표·90일 달력 3종", price: 5000, file: "bonus3.zip.enc", pages: 0, kind: "zip" }
};

/* 세트 — 두 권을 함께 담으면 자동 할인, 세트 상품으로 사도 같은 가격. */
const SET_PRICE = 11000;
const SET_MEMBERS = ["gyeongmae", "imdae"];

/* 실행팩 — 세트(2부작 + 보너스 3종) + 계약서 10종 + 셀프등기 3종.
   따로 담으면 11,000(세트) + 5,000(도구 3종) + 3,000(계약서) + 10,000(등기 3종) = 29,000원인데
   실행팩은 19,000원.
   세트와 같이 id 하나("pack")로 받아 구성품 5개로 펼친다 — 결제 뒤 다운로드 목록에
   경매근육 PDF·임대근육 PDF·보너스 ZIP·계약서 PDF·등기 ZIP 다섯 개가 그대로 뜬다. */
export const PACK_PRICE = 19000;
export const PACK_MEMBERS = ["gyeongmae", "imdae", "bonus3", "contracts10", "selfreg3"];

export function isBook(id) {
  return Object.prototype.hasOwnProperty.call(BOOKS, id) && id !== "set";
}

/* 단독으로 팔지 않는 상품(세트 보너스)인지 */
export function isBundleOnly(id) {
  return !!(BOOKS[id] && BOOKS[id].bundleOnly);
}

/** books.html 이 보낸 items 를 검증한다. 모르는 id 가 하나라도 있으면 null.
 *  "set" · "pack" 은 하나의 id 로 받아 구성품으로 펼친다. */
export function normalizeItems(raw) {
  let list = raw;
  if (typeof list === "string") list = list.split(/[,+\s]+/);
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const v of list) {
    const id = String(v || "").trim().toLowerCase();
    if (!id) continue;
    if (id === "set") {
      for (const m of SET_MEMBERS) if (!out.includes(m)) out.push(m);
      continue;
    }
    if (id === "pack") {
      for (const m of PACK_MEMBERS) if (!out.includes(m)) out.push(m);
      continue;
    }
    /* 단독으로 팔지 않는 상품(지금은 없다 — bonus3 은 2026-12-09부터 단독 5,000원)은 건너뛴다. */
    if (BOOKS[id] && BOOKS[id].bundleOnly) continue;
    if (!isBook(id)) return null;
    if (!out.includes(id)) out.push(id);
  }
  /* 두 권을 함께(세트 할인과 같은 조건) 사면 도구 3종도 같이 받는다. */
  if (out.includes("gyeongmae") && out.includes("imdae") && !out.includes("bonus3")) out.push("bonus3");
  return out.length ? out : null;
}

/** 실행팩 구성(경매근육·임대근육·보너스·계약서 10종·셀프등기 3종)이 모두 담겼는지.
 *  pack 으로 사도, 구성품을 하나씩 담아도 같은 구성이면 실행팩 값이 된다. */
export function isPackSet(ids) {
  const list = ids || [];
  return PACK_MEMBERS.every((id) => list.includes(id));
}

/** 금액 계산 — 세트(경매+임대)를 함께 담으면 11,000원, 실행팩 구성이면 19,000원.
 *  도구 3종(bonus3)은 세트·실행팩에 넣으면 값이 붙지 않고, 따로 사면 5,000원이다. */
export function priceFor(ids) {
  const list = (ids || []).filter(isBook);
  const titles = list.map((id) => BOOKS[id].title);

  /* 실행팩 — 정가 29,000원(세트 11,000 + 도구 3종 5,000 + 계약서 3,000 + 등기 3종 10,000)에서 19,000원. */
  if (isPackSet(list)) {
    const packSum = SET_PRICE + BOOKS.bonus3.price + BOOKS.contracts10.price + BOOKS.selfreg3.price;
    return { total: PACK_PRICE, sum: packSum, discount: PACK_PRICE - packSum, titles };
  }

  /* 세트(경매+임대)를 함께 담으면 두 권은 세트 값 — 도구 3종은 값 없이 따라온다. */
  const hasSet = list.includes("gyeongmae") && list.includes("imdae");
  let sum = 0;
  for (const id of list) {
    if (hasSet && id === "bonus3") continue;   // 세트에 딸려 오는 도구 3종은 값이 없다
    sum += BOOKS[id].price;
  }
  let discount = 0;
  if (hasSet) discount = SET_PRICE - (BOOKS.gyeongmae.price + BOOKS.imdae.price);
  return { total: sum + discount, sum, discount, titles };
}

/* ---------------------------------------------------------------
 * 비밀값 — Vercel 환경변수에만 둔다.
 *   BOOK_KEY  : 다운로드 토큰 서명 + PDF 복호화 열쇠(권장)
 *   PAYAPP_LINKVAL : 페이앱 웹훅 검증값(이미 설정돼 있음)
 * BOOK_KEY 가 없으면 아래 기본값으로 동작한다. 기본값은 저장소에 그대로 보이므로
 * "토큰 없이는 못 받는다"까지는 지켜지지만, 저장소를 뜯어보는 사람은 우회할 수 있다.
 * BOOK_KEY 를 넣은 뒤에는 scripts/build-book-blobs.mjs 를 다시 돌려 PDF 를 다시 잠근다.
 * ------------------------------------------------------------- */
const DEFAULT_KEY = "zlbu-books-2026-12-fallback";

function masterSecret() {
  return String(process.env.BOOK_KEY || "").trim() || DEFAULT_KEY;
}

export function keyIsCustom() {
  return !!String(process.env.BOOK_KEY || "").trim();
}

function hmac(data, key) {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s) {
  const t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(t, "base64");
}

/* PDF 암호화 열쇠는 토큰 서명 열쇠와 분리한다(하나가 새도 다른 하나는 그대로). */
export function fileKey() {
  return hmac("zlbu-books-file-v1", masterSecret());
}

/* ---------------------------------------------------------------
 * 다운로드 토큰 — { o: 주문번호, b: [책 id], m: 페이앱 결제번호, p: 금액,
 *                   d: 승인일시, x: 만료(epoch초) }
 * ------------------------------------------------------------- */
export function signToken(payload, days = TOKEN_DAYS) {
  const body = { v: 1, ...payload };
  if (!body.x) body.x = Math.floor(Date.now() / 1000) + days * 86400;
  const data = b64url(JSON.stringify(body));
  const sig = b64url(hmac(data, masterSecret()));
  return data + "." + sig;
}

export function readToken(token) {
  const [data, sig] = String(token || "").split(".");
  if (!data || !sig) return null;
  const expect = b64url(hmac(data, masterSecret()));
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let body = null;
  try {
    body = JSON.parse(unb64url(data).toString("utf8"));
  } catch {
    return null;
  }
  if (!body || body.v !== 1) return null;
  if (!Array.isArray(body.b) || !body.b.length) return null;
  if (!Number.isFinite(body.x) || body.x < Math.floor(Date.now() / 1000)) return null;
  return body;
}

/* ---------------------------------------------------------------
 * 돌아올 주소 서명 — 페이앱 returnurl 에 실어 보내는 주문·책 목록을
 * 사용자가 고치지 못하게 한다.
 * ------------------------------------------------------------- */
export function signReturn(orderId, ids, ttlSec = 3 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const data = [orderId, ids.join(","), String(exp)].join("|");
  return { exp, sig: b64url(hmac("ret|" + data, masterSecret())) };
}

export function readReturn(orderId, ids, exp, sig) {
  if (!orderId || !ids || !exp || !sig) return false;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return false;
  const data = [orderId, ids.join(","), String(exp)].join("|");
  const expect = b64url(hmac("ret|" + data, masterSecret()));
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expect);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------------------------------------------------------------
 * 암호화된 PDF — AES-256-GCM. 파일 머리에 IV(12) + 인증태그(16) 를 붙인다.
 * ------------------------------------------------------------- */
export function encryptBuffer(buf, key = fileKey()) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decryptBuffer(buf, key = fileKey()) {
  if (!buf || buf.length < 30) throw new Error("blob too small");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const body = buf.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export function blobPath(file) {
  return path.join(process.cwd(), "private", "books", file);
}

/** 내려받기 파일 이름 — 한글은 RFC 5987 로 보낸다. kind: "pdf" | "zip" */
export function contentDisposition(title, kind = "pdf") {
  const ext = kind === "zip" ? "zip" : "pdf";
  const ascii = `zlbu-book.${ext}`;
  const utf8 = encodeURIComponent(`즐부_${title}.${ext}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** 상품별 MIME — 전자책은 PDF, 도구 세트는 ZIP. */
export function mimeFor(id) {
  const kind = (BOOKS[id] && BOOKS[id].kind) || "pdf";
  return kind === "zip" ? "application/zip" : "application/pdf";
}

export function kindOf(id) {
  return (BOOKS[id] && BOOKS[id].kind) || "pdf";
}
