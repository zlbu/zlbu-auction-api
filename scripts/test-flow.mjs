/* 로컬 검증 — 서버 없이 핸들러를 직접 호출해 흐름을 확인한다.
 *   node scripts/test-flow.mjs <pdf폴더>
 * 확인하는 것:
 *   1) 토큰 없이 /api/book-download → 403
 *   2) 서명이 틀린 토큰 / 남의 책 id → 403
 *   3) 정상 토큰 → 원본 PDF 와 바이트 단위로 같은 파일
 *   4) /api/book-return: 서명 확인, 금액 불일치·미결제 상태 처리, 결제완료 → 토큰 발급
 *   5) /api/payapp: 전자책 주문이면 금액·상품명·returnurl 을 서버가 정한다 (페이앱 호출은 가짜로)
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BOOKS, signToken, signReturn, priceFor } from "../api/_lib/books.js";

const srcDir = process.argv[2] || "./files";
let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("  ✓ " + name);
  } else {
    fail++;
    console.log("  ✗ " + name + (extra ? " — " + extra : ""));
  }
}

function mockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      this.body = chunk || Buffer.alloc(0);
    }
  };
  return res;
}

function req(url, method = "GET", body) {
  return { method, url, headers: { origin: "https://zlbu.github.io" }, body };
}

const download = (await import("../api/book-download.js")).default;
const bookReturn = (await import("../api/book-return.js")).default;

console.log("\n[1] 다운로드 토큰 검사");
{
  const res = mockRes();
  await download(req("/api/book-download"), res);
  check("토큰 없음 → 403", res.statusCode === 403, String(res.statusCode));
  check("JSON 으로 이유를 알려 준다", /TOKEN_INVALID/.test(String(res.body)));
}
{
  const token = signToken({ o: "zlbuTEST", b: ["gyeongmae"], m: "1", p: 10000 });
  const bad = token.slice(0, -3) + "aaa";
  const res = mockRes();
  await download(req("/api/book-download?t=" + encodeURIComponent(bad) + "&i=gyeongmae"), res);
  check("서명이 틀린 토큰 → 403", res.statusCode === 403);

  const res2 = mockRes();
  await download(req("/api/book-download?t=" + encodeURIComponent(token) + "&i=am"), res2);
  check("주문에 없는 책 → 403", res2.statusCode === 403);

  const res3 = mockRes();
  await download(req("/api/book-download?t=" + encodeURIComponent(token) + "&info=1"), res3);
  const info = JSON.parse(String(res3.body));
  check("info=1 이 주문 내용을 돌려준다", info.ok === true && info.books[0].id === "gyeongmae");

  const expired = signToken({ o: "zlbuTEST", b: ["gyeongmae"], p: 10000, x: Math.floor(Date.now() / 1000) - 10 });
  const res4 = mockRes();
  await download(req("/api/book-download?t=" + encodeURIComponent(expired) + "&i=gyeongmae"), res4);
  check("만료된 토큰 → 403", res4.statusCode === 403);
}
{
  let ok = 0;
  let total = 0;
  for (const id of Object.keys(BOOKS)) {
    const token = signToken({ o: "zlbuTEST", b: [id], m: "1", p: BOOKS[id].price });
    const res = mockRes();
    await download(req("/api/book-download?t=" + encodeURIComponent(token) + "&i=" + id), res);
    total++;
    const src = path.join(srcDir, id + ".pdf");
    if (res.statusCode !== 200) {
      check(id + " 내려받기", false, "status " + res.statusCode + " " + String(res.body).slice(0, 80));
      continue;
    }
    const same = Buffer.compare(res.body, fs.readFileSync(src)) === 0;
    if (same) ok++;
    check(id + " 내려받기 — 원본과 같음 (" + (res.body.length / 1048576).toFixed(1) + "MB)", same);
    check(id + " PDF 헤더", res.body.subarray(0, 5).toString() === "%PDF-");
    check(id + " 파일 이름 헤더", /attachment;.*filename\*=UTF-8''/.test(String(res.headers["content-disposition"])));
  }
  check("네 권 모두 정상", ok === total, ok + "/" + total);
}

console.log("\n[2] 페이앱 복귀(book-return)");
const ids = ["gyeongmae", "imdae"];
const s = signReturn("zlbu20261208120000001", ids);
const retUrl = `/api/book-return?o=zlbu20261208120000001&b=${ids.join(",")}&e=${s.exp}&s=${s.sig}`;
{
  const res = mockRes();
  await bookReturn(req("/api/book-return?o=x&b=gyeongmae&e=1&s=bad"), res);
  check("서명이 틀린 복귀 주소 → 400", res.statusCode === 400);
}
{
  const res = mockRes();
  await bookReturn(req(retUrl), res);
  check("결제정보 없는 도착(GET) → 확인 안내로 이동", res.statusCode === 302 && /checked|check=1/.test(res.headers.location || ""), res.headers.location);
}
{
  const saved = process.env.PAYAPP_LINKVAL;
  process.env.PAYAPP_LINKVAL = "test-linkval";

  const res = mockRes();
  await bookReturn(
    req(retUrl, "POST", { userid: "zlbuzlbu", linkval: "wrong", pay_state: "4", price: "11000", mul_no: "1" }),
    res
  );
  /* 링크 값이 어긋나면 토큰 없이 '확인 중' 화면으로 보낸다 — 화면이 주문 기록을 몇 번 더 물어본다. */
  check(
    "linkval 이 다르면 토큰을 주지 않는다",
    /check=1/.test(res.headers.location || "") && !/[?&]t=/.test(res.headers.location || ""),
    res.headers.location
  );

  const resNoEnv = mockRes();
  await bookReturn(
    req(retUrl, "POST", { userid: "zlbuzlbu", linkval: "test-linkval", pay_state: "4", price: "8000", mul_no: "1" }),
    resNoEnv
  );
  check("금액이 다르면 토큰을 주지 않는다", /payfail=price/.test(resNoEnv.headers.location || ""), resNoEnv.headers.location);

  const resCancel = mockRes();
  await bookReturn(
    req(retUrl, "POST", { userid: "zlbuzlbu", linkval: "test-linkval", pay_state: "9", price: "11000", mul_no: "1" }),
    resCancel
  );
  check("취소된 결제 → 다운로드 없음", /payfail=9/.test(resCancel.headers.location || ""), resCancel.headers.location);

  const resOk = mockRes();
  await bookReturn(
    req(retUrl, "POST", {
      userid: "zlbuzlbu",
      linkval: "test-linkval",
      pay_state: "4",
      price: "11000",
      mul_no: "20261208123",
      pay_date: "20261208120500",
      pay_type: "1"
    }),
    resOk
  );
  const loc = resOk.headers.location || "";
  check("결제완료 → books.html?paid=1&t=… 로 이동", resOk.statusCode === 302 && /books\.html\?paid=1&t=/.test(loc));
  const t = (loc.match(/[?&]t=([^&]+)/) || [])[1];
  check("책 목록도 함께 넘긴다", /[?&]b=gyeongmae,imdae/.test(loc));

  const resDl = mockRes();
  await download(req("/api/book-download?t=" + t + "&i=imdae"), resDl);
  check("그 토큰으로 바로 내려받힌다", resDl.statusCode === 200 && resDl.body.subarray(0, 5).toString() === "%PDF-");
  process.env.PAYAPP_LINKVAL = saved;
}

console.log("\n[3] /api/payapp 전자책 주문");
process.env.PAYAPP_USERID = "zlbuzlbu";
const calls = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url, body: opts && opts.body ? String(opts.body) : "" });
  return {
    ok: true,
    async text() {
      return "state=1&errorMessage=&mul_no=999&payurl=https%3A%2F%2Fpayapp.kr%2Fpay%2Fabc";
    }
  };
};
const payapp = (await import("../api/payapp.js")).default;
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { items: ["gyeongmae", "imdae"], phone: "01012345678" }), res);
  const j = JSON.parse(String(res.body));
  const sent = new URLSearchParams(calls[0].body);
  check("브라우저가 보낸 금액이 아니라 서버가 계산한 11,000원", j.price === 11000, String(j.price));
  check("페이앱에 보낸 price 도 11,000", sent.get("price") === "11000", sent.get("price"));
  check("상품명", /즐부 전자책 경매근육·임대근육/.test(sent.get("goodname")), sent.get("goodname"));
  check("skip_cstpage=y (결제 후 바로 복귀)", sent.get("skip_cstpage") === "y");
  check("returnurl 이 /api/book-return", /\/api\/book-return\?o=zlbu\d+&b=gyeongmae,imdae&e=\d+&s=[\w-]+/.test(sent.get("returnurl")), sent.get("returnurl"));
  check("var1=주문번호", /^zlbu\d{18}$/.test(sent.get("var1")), sent.get("var1"));
  check("payurl 을 돌려준다", j.ok === true && /payapp/.test(j.payurl));
}
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { items: ["없는책"], phone: "01012345678" }), res);
  check("없는 상품은 거절", res.statusCode === 400);
}
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { items: ["auction30"], phone: "01012345678" }), res);
  const j = JSON.parse(String(res.body));
  const sent = new URLSearchParams(calls[calls.length - 1].body);
  check("30쪽 템플릿 단권 3,000원", j.price === 3000, JSON.stringify(j));
  check("30쪽 템플릿 상품명", /경매 전과정 실전 30쪽 템플릿/.test(sent.get("goodname")), sent.get("goodname"));
  check("30쪽 템플릿 returnurl", /b=auction30/.test(sent.get("returnurl")), sent.get("returnurl"));
}
{
  const s30 = signReturn("zlbu20261209140000030", ["auction30"]);
  const url30 = `/api/book-return?o=zlbu20261209140000030&b=auction30&e=${s30.exp}&s=${s30.sig}`;
  process.env.PAYAPP_LINKVAL = "";
  const res = mockRes();
  await bookReturn(
    req(url30, "POST", { userid: "zlbuzlbu", pay_state: "4", price: "3000", mul_no: "300", pay_date: "20261209140100", pay_type: "1" }),
    res
  );
  const loc = res.headers.location || "";
  check("30쪽 템플릿 결제완료 → 다운로드 토큰", /books\.html\?paid=1&t=/.test(loc) && /b=auction30/.test(loc), loc);
  const t30 = (loc.match(/[?&]t=([^&]+)/) || [])[1];
  const dl = mockRes();
  await download(req("/api/book-download?t=" + t30 + "&i=auction30"), dl);
  check("30쪽 템플릿 PDF 내려받기", dl.statusCode === 200 && dl.body.length === fs.readFileSync(path.join(srcDir, "auction30.pdf")).length, String(dl.statusCode));
}
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { items: ["contracts10"], phone: "01012345678" }), res);
  const j = JSON.parse(String(res.body));
  const sent = new URLSearchParams(calls[calls.length - 1].body);
  check("계약서 10종 단권 3,000원", j.price === 3000, JSON.stringify(j));
  check("계약서 10종 상품명", /계약서 템플릿 10종/.test(sent.get("goodname")), sent.get("goodname"));
  check("계약서 10종 returnurl", /b=contracts10/.test(sent.get("returnurl")), sent.get("returnurl"));
}
{
  const sc = signReturn("zlbu20261209150000010", ["contracts10"]);
  const urlc = `/api/book-return?o=zlbu20261209150000010&b=contracts10&e=${sc.exp}&s=${sc.sig}`;
  process.env.PAYAPP_LINKVAL = "";
  const res = mockRes();
  await bookReturn(
    req(urlc, "POST", { userid: "zlbuzlbu", pay_state: "4", price: "3000", mul_no: "301", pay_date: "20261209150100", pay_type: "1" }),
    res
  );
  const loc = res.headers.location || "";
  check("계약서 10종 결제완료 → 다운로드 토큰", /books\.html\?paid=1&t=/.test(loc) && /b=contracts10/.test(loc), loc);
  const tc = (loc.match(/[?&]t=([^&]+)/) || [])[1];
  const dl = mockRes();
  await download(req("/api/book-download?t=" + tc + "&i=contracts10"), dl);
  check("계약서 10종 PDF 내려받기", dl.statusCode === 200 && dl.body.length === fs.readFileSync(path.join(srcDir, "contracts10.pdf")).length, String(dl.statusCode));
}
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { items: "1eok", phone: "01012345678" }), res);
  const j = JSON.parse(String(res.body));
  const sent = new URLSearchParams(calls[calls.length - 1].body);
  check("1억 근육 단품 7,000원", j.price === 7000, JSON.stringify(j));
  check("1억 근육 returnurl", /b=1eok/.test(sent.get("returnurl")), sent.get("returnurl"));
}
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { price: 10000, phone: "01012345678", source: "support", ret: "https://zlbu.github.io/zlbu/support.html?paid=1" }), res);
  const sent = new URLSearchParams(calls[calls.length - 1].body);
  check("후원 결제는 예전 그대로 (skip_cstpage=n 유지)", sent.get("skip_cstpage") === "n");
  check("후원 returnurl 은 넘겨준 주소", sent.get("returnurl") === "https://zlbu.github.io/zlbu/support.html?paid=1");
}
{
  const res = mockRes();
  await payapp(req("/api/payapp", "POST", { price: 5000000, phone: "01012345678" }), res);
  check("범위 밖 금액 거절", res.statusCode === 400);
}

console.log(`\n결과: ${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
