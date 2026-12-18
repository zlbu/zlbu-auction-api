/* 즐부 챌린지 — 신청 접수·집계·관리자 API
 *
 *   POST   /api/challenge
 *     { kind, round?, name, phone, teatime?, finisher?, memo?, month?, hp? }
 *     → 201 { ok:true, id, month, editToken, tailText, application:{…}, counts }
 *     서버가 id · editToken(본인 확인용 비밀값) · month(한국 시간 기준 이번 달) · createdAt · fee(금액)
 *     · depositChecked:false · chartChecked:false 를 붙인다. hp(허니팟)가 채워졌거나 같은 IP 가 연달아 보내면 저장하지 않는다.
 *     같은 달에 같은 이름(「(N회)」를 뗀 기본 이름)이 이미 있으면 409 DUPLICATE_NAME 로 막는다.
 *     tailText = 방금 신청한 사람까지 넣은 이번 달 꼬리물기 글(오픈채팅방에 붙여넣는 양식 그대로).
 *       닉네임(누적회)·입완·참여/불참만 넣고 연락처·입금액은 넣지 않는다.
 *       맨 위 두 줄은 화면 맨 상단 헤더와 같은 기준(2026-12-12 지시로 한 달 앞당김):
 *         1행 「{이번달}월 {이번달회차}회 완주 검산」 / 2행 「{다음달}월 {다음달회차}회 신청 꼬리물기」
 *         예) 2026년 12월 → 「12월 31회 완주 검산」 / 「1월 32회 신청 꼬리물기」
 *
 *   GET    /api/challenge            (공개)
 *     → { ok:true, month, counts:{ total, continue, newRetry, pause, teatime, deposit, chart }, updatedAt }
 *     이름·연락처·메모 같은 개인정보는 절대 내보내지 않는다. 익명 집계 수치만.
 *
 *   GET    /api/challenge?check=1&nickname=정기철[&month=2026-12]   (공개)
 *     → { ok:true, nickname, results:[{month,posts,chart,verdict}], best, suggest:{kind,fee,label,refund,reason} }
 *     네이버 카페 「즐기는 부자들」(clubid 31033974) 의 물건검색(menu 21)·최종검산도표(menu 28)를 읽어
 *     요청한 닉네임 한 명의 글 수·검산도표 등록 여부만 계산한다 — 남의 명단은 돌려주지 않는다.
 *     월별 게시판은 5분 캐시. 판정: 15건 이상 + 검산도표 = done(지속·환급 가능),
 *     글은 있는데 모자람 = progress(재도전 10만), 글 없음 = none(신규 10만).
 *
 *   GET    /api/challenge?admin=1&people=1   (관리자)
 *     → { ok:true, month, savedAt, hall:[…], hallAlias:[[…]], teatimeCount,
 *          people:[{ key, name, nickname, total, totalFrom, lastMonth, join, months, doneMonths,
 *                    applied, app:{kind,depositChecked,chartChecked,teatime,round} }] }
 *     오픈채팅방 「꼬리물기」 명단 — 이제 장부가 아니라 허브 신청 기록만으로 만든다.
 *     누적 완주 = 신청서 이름의 「닉네임(N회)」 값을 시작점으로, 그 뒤(그 달 포함) 허브에
 *     검산도표 완료로 남은 달마다 +1. 관리자가 손으로 고친 값(manualTotal·manualJoin)이 우선.
 *     공개 응답에는 절대 넣지 않고 관리자 열쇠를 확인한 뒤에만 돌려준다.
 *     저장소: Vercel Blob 비공개 challenge/tail-people.json.
 *
 *   PUT    /api/challenge?people=1    (관리자)
 *     { people:[{ key, total?, join? }] }  → { ok:true, … }   (누적·참여여부 손수정, total/join 이 null 이면 자동으로)
 *
 *   PUT    /api/challenge?hall=1      (관리자)
 *     { hall:["행부",…], hallAlias?:[["행부","심미옥"],…] }  → { ok:true, hall:[…], hallAlias:[[…]] }
 *     명예의 전당 명단 갈아 끼우기 — 공개 코드에 굽지 않고 비공개 Blob(challenge/tail-people.json)에만 둔다.
 *     hallAlias 를 보내지 않으면 저장된 별칭은 그대로 둔다.
 *
 *   GET    /api/challenge?admin=1&roster=1   (관리자)  ← 옛 장부 명단. 지금 화면은 쓰지 않는다.
 *     → { ok:true, roster:{ … } | null }   저장소: challenge/tail-roster.json.
 *     MYBOX 장부(xlsx)를 옮긴 명단으로, 2026-12-12 사용자 정정 뒤로는 꼬리물기에 쓰지 않는다.
 *     work/tail_roster_sync.py 로 다시 채울 수 있어 지우지 않고 남겨 둔다.
 *
 *   PUT    /api/challenge?roster=1    (관리자)
 *     { roster:{…} }  → { ok:true, roster:{…} }   (옛 장부 명단 갈아 끼우기)
 *
 *   GET    /api/challenge?admin=1    (관리자: 헤더 x-admin-token 또는 ?token=)
 *     → { ok:true, month?, counts, sums:{ overall:{count,fee,feePaid}, byMonth:{…} }, months:[…], items:[…] }
 *     ?month=2026-12 · ?kind=continue · ?q=이름/전화 끝자리 로 거른다.
 *     sums = 신청 건마다 서버가 계산해 붙여 둔 fee(입금 예정 금액)의 월별·전체 합계.
 *     ledger = 월 정산(기존 완주자·신규·티타임·중단 환급·실수익금), people = 인원별 누적 신청·완주 횟수.
 *
 *   PATCH  /api/challenge            (관리자 또는 본인)
 *     { id, depositChecked?, chartChecked?, adminNote? }                       ← 관리자
 *     { id, editToken | phone, kind?, round?, name?, phone?, teatime?, finisher?, memo? }  ← 본인 수정
 *     → { ok:true, application:{…}, counts } / 본인 수정이면 id·editToken·tailText 도 함께
 *
 *   DELETE /api/challenge?id=…       (관리자 또는 본인)
 *     { id, editToken | phone }        ← 본인 취소
 *     → { ok:true, id, month, counts }
 *
 * 저장소: Vercel Blob 비공개 스토어의 challenge/applications.json 한 파일.
 *   support/comments.json 과 같은 방식 — 매번 읽어 고쳐 쓰고, ifMatch(ETag) 로 동시 저장을 막고,
 *   부딪히면 한 번 다시 읽어 합쳐 쓴다. 지우지 않는 한 계속 쌓인다(최근 20,000건까지 보관).
 *
 * 관리자 비밀값: 환경변수 SUPPORT_ADMIN_TOKEN 이 있으면 그 값, 없으면 "zlbu"
 *   (support.html·challenge.html 의 ?admin=zlbu 화면과 같은 열쇠).
 *
 * 배포 메모: Vercel Hobby 플랜은 배포당 서버리스 함수가 12개까지라 새 함수 파일을 만들지 않고
 *   vercel.json 의 rewrite 로 /api/challenge → /api/support-comments?api=challenge 에 연결한다.
 *   (api/support-comments.js 가 맨 앞에서 이 파일의 challengeHandler 로 넘긴다.)
 */

import { put, get } from "@vercel/blob";
import { handlePreflight, sendJson, fetchJson } from "./http.js";

const STORE_PATH = "challenge/applications.json";
const ROSTER_PATH = "challenge/tail-roster.json";
const PEOPLE_PATH = "challenge/tail-people.json";
const STORE_VERSION = 1;
const MAX_KEEP = 20000;   /* 사실상 영구 보관 — 넘어가면 오래된 것부터 정리(100건/월이면 16년분) */

const MAX_NAME = 20;
const MAX_MEMO = 200;
const COOLDOWN_MS = 20000;          // 같은 IP 연속 제출 간격
const MAX_PER_IP_HOUR = 12;

/* 신청 구분 — 화면(challenge.html)과 같은 키를 쓴다. */
const KINDS = new Map([
  ["continue", "지속 완주자"],
  ["new", "신규·재도전"],
  ["pause", "중단·휴식"],
  ["teatime", "티타임만 참석"]
]);

/* 완주 회차 구간 — 24회 이상은 지속 신청이 무료다. */
const ROUNDS = new Map([
  ["24", { label: "24회 이상 (무료)", fee: 0 }],
  ["20", { label: "20회 이상", fee: 30000 }],
  ["12", { label: "12회 이상", fee: 30000 }],
  ["6", { label: "6회 이상", fee: 30000 }],
  ["3", { label: "3~5회", fee: 30000 }],
  ["1", { label: "1~2회", fee: 30000 }]
]);

const FEE_NEW = 100000;
const FEE_TEATIME = 25000;
/* 중단·휴식 환급 — 장부(물건_검색_챌린지 xlsx 「챌린지결과」 시트) 기준 1인 7만 원. */
const REFUND_PER_PERSON = 70000;

/* 네이버 카페 즐기는 부자들(31033974) — 완주 점검
   21 = *물건검색 챌린지(첫시작)   28 = 최종 검산도표
   공개 목록 API 만 읽는다(로그인 없음). 월별로 5분 캐시. */
const CAFE_CLUB = "31033974";
const CAFE_MENU_POSTS = 21;
const CAFE_MENU_CHART = 28;
const CAFE_CACHE_MS = 5 * 60 * 1000;
const CAFE_MAX_PAGES = 25;
const CAFE_BUDGET_MS = 12000;
const CAFE_PER_PAGE = 50;
const PASS_POSTS = 15;
const PASS_DAY = 20;   /* 완주 기준: 매달 1~20일 안에 쓴 글 15건 이상 + 검산도표 */
const cafeCache = new Map();

/* 서버 인스턴스마다 하나 — 같은 사람이 연달아 넣는 것만 막는 정도로 쓴다. */
const lastByIp = new Map();

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "");
  return (fwd.split(",")[0] || req.headers["x-real-ip"] || "unknown").trim();
}

function isNotFound(err) {
  const s = String((err && (err.name || "") + " " + (err && err.message)) || "");
  return /not.?found|404/i.test(s);
}

function initBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") {
    if (b.length > 8000) return null;
    try {
      return JSON.parse(b);
    } catch (e) {
      return Object.fromEntries(new URLSearchParams(b));
    }
  }
  if (typeof b === "object") return b;
  return {};
}

/* 저장 가능한 한 줄 텍스트로 — 꺾쇠괄호를 지우고 화면에는 textContent 로만 넣는다. */
function cleanText(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/* 연락처는 숫자만 남겨 010-0000-0000 으로 맞춘다. 휴대폰 번호만 받는다. */
function normalizePhone(value) {
  const digits = String(value == null ? "" : value).replace(/[^\d]/g, "");
  const local = digits.startsWith("82") ? "0" + digits.slice(2) : digits;
  if (!/^01[016789]\d{7,8}$/.test(local)) return "";
  const m = local.match(/^(01[016789])(\d{3,4})(\d{4})$/);
  if (!m) return "";
  return m[1] + "-" + m[2] + "-" + m[3];
}

/* 이번 달 — 한국 시간(UTC+9) 기준. */
function kstMonth(date) {
  const d = date || new Date();
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 7);
}

function prevMonth(month) {
  const [y, m] = String(month).split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

function nextMonth(month) {
  const [y, m] = String(month).split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 7);
}

function monthRange(month) {
  const [y, m] = String(month).split("-").map(Number);
  return {
    start: Date.UTC(y, m - 1, 1) - 9 * 3600 * 1000,
    end: Date.UTC(y, m, 1) - 9 * 3600 * 1000
  };
}

/* 카페 닉네임 정규화 — 챌린저들이 「정기철(18회)」처럼 회차를 붙여 쓰므로 괄호를 떼고 끝의 공백도 지운다. */
function normNick(value) {
  return String(value == null ? "" : value)
    .replace(/[\uFF08\uFF09]/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

/* 카페 게시판 하나를 월 단위로 훒어 작성자별 글 수를 센다(닉네임만 쓰고 명단은 내보내지 않는다). */
async function scanCafeMenu(menuId, month) {
  const key = menuId + ":" + month;
  const hit = cafeCache.get(key);
  if (hit && Date.now() - hit.at < CAFE_CACHE_MS) return hit;

  const { start, end } = monthRange(month);
  const byNick = Object.create(null);
  const byNickEarly = Object.create(null);   /* 1~20일 안에 쓴 글 — 일반 완주 기준 */
  const byNickNorm = Object.create(null);
  const byNickEarlyNorm = Object.create(null);
  const deadline = Date.now() + CAFE_BUDGET_MS;
  let pages = 0, seen = 0, partial = false, failed = null;

  for (let page = 1; page <= CAFE_MAX_PAGES; page++) {
    if (Date.now() > deadline) { partial = true; break; }
    const u =
      "https://apis.naver.com/cafe-web/cafe2/ArticleListV2dot1.json" +
      "?search.clubid=" + CAFE_CLUB +
      "&search.menuid=" + menuId +
      "&search.page=" + page +
      "&search.perPage=" + CAFE_PER_PAGE;
    let list = null;
    let hasNext = false;
    try {
      const r = await fetchJson(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; zlbu-challenge/1.0)" } }, 6000);
      const res = r.json && r.json.message && r.json.message.result;
      if (!res) { failed = "네이버 카페 응답을 읽지 못했습니다."; break; }
      list = Array.isArray(res.articleList) ? res.articleList : [];
      hasNext = !!res.hasNext;
    } catch (e) {
      failed = "네이버 카페에 연결하지 못했습니다.";
      break;
    }
    pages += 1;
    if (!list.length) break;

    let older = false;
    for (const a of list) {
      seen += 1;
      const t = Number(a.writeDateTimestamp) || 0;
      if (t < start) { older = true; continue; }
      if (t >= end) continue;
      const nick = String(a.writerNickname || "").trim();
      if (!nick) continue;
      byNick[nick] = (byNick[nick] || 0) + 1;
      const nk = normNick(nick);
      if (nk) byNickNorm[nk] = (byNickNorm[nk] || 0) + 1;
      const dayOfMonth = new Date(t + 9 * 3600 * 1000).getUTCDate();
      if (dayOfMonth <= PASS_DAY) {
        byNickEarly[nick] = (byNickEarly[nick] || 0) + 1;
        if (nk) byNickEarlyNorm[nk] = (byNickEarlyNorm[nk] || 0) + 1;
      }
    }
    if (older || !hasNext) break;
  }

  const value = { at: Date.now(), month, menuId, byNick, byNickEarly, byNickNorm, byNickEarlyNorm, pages, seen, partial, failed };
  cafeCache.set(key, value);
  return value;
}

/* 점검 대상 월 — 말일 신청 기간(21일~)엔 당월, 그 전엔 전월을 먼저 본다. */
function targetMonths(now) {
  const day = Number(new Date((now || new Date()).getTime() + 9 * 3600 * 1000).toISOString().slice(8, 10));
  const cur = kstMonth(now);
  const prev = prevMonth(cur);
  return day >= 21 ? [cur, prev] : [prev, cur];
}

/* 요청한 닉네임 하나만 본다 — 남의 글 수·명단은 돌려주지 않는다. */
async function checkNickname(nickname, months) {
  const nick = String(nickname || "").trim();
  const jobs = [];
  for (const m of months) jobs.push(scanCafeMenu(CAFE_MENU_POSTS, m), scanCafeMenu(CAFE_MENU_CHART, m));
  const scanned = await Promise.all(jobs);
  const results = [];
  const key = normNick(nick);
  for (let i = 0; i < months.length; i++) {
    const m = months[i];
    const posts = scanned[i * 2] || { byNick: {}, byNickNorm: {}, byNickEarlyNorm: {} };
    const chart = scanned[i * 2 + 1] || { byNick: {}, byNickNorm: {} };

    /* 카페에 「정기철(12회)」처럼 적혀 있어도 같은 사람으로 센다. */
    let postAll = (posts.byNickNorm && posts.byNickNorm[key]) || 0;
    let postCount = (posts.byNickEarlyNorm && posts.byNickEarlyNorm[key]) || 0;
    let chartCount = (chart.byNickNorm && chart.byNickNorm[key]) || 0;
    let matched = postAll || postCount || chartCount ? "exact" : "none";

    /* 괄호를 떼도 다를 때(예: 「박채심 엘리」) — 앞부분이 똑같은 사람이 하나뿐일 때만 인정 */
    if (matched === "none" && key && posts.byNickNorm) {
      const cands = Object.keys(posts.byNickNorm).filter(function (k) {
        return k && k !== key && (k.indexOf(key) === 0 || key.indexOf(k) === 0);
      });
      if (cands.length === 1) {
        postAll = posts.byNickNorm[cands[0]] || 0;
        postCount = (posts.byNickEarlyNorm && posts.byNickEarlyNorm[cands[0]]) || 0;
        chartCount = (chart.byNickNorm && chart.byNickNorm[cands[0]]) || 0;
        matched = "partial";
      }
    }

    /* 완주: 1~20일 15건 + 검산도표. 12회 이상 완주자는 말일까지 인정되므로 월 전체 15건도 함께 본다. */
    let verdict = "none";
    if (postCount >= PASS_POSTS && chartCount > 0) verdict = "done";
    else if (postAll >= PASS_POSTS && chartCount > 0) verdict = "late";
    else if (postAll > 0 || chartCount > 0) verdict = "progress";

    results.push({
      month: m,
      posts: postCount,
      postsAll: postAll,
      chart: chartCount > 0,
      verdict,
      matched,
      partial: !!(posts.partial || chart.partial),
      error: posts.failed || chart.failed || null
    });
  }

  const done = results.filter(function (r) { return r.verdict === "done"; })[0];
  const late = results.filter(function (r) { return r.verdict === "late"; })[0];
  const best = done || late || results.slice().sort(function (a, b) { return b.postsAll - a.postsAll; })[0] || null;

  let suggest;
  if (best && best.verdict === "done") {
    suggest = {
      kind: "continue",
      fee: 30000,
      label: "지속 완주자 3만 원",
      refund: true,
      reason: best.month.slice(5) + "월 1~20일 " + best.posts + "건 · 검산도표 완료 — 24회 이상이면 평생 무료"
    };
  } else if (best && best.verdict === "late") {
    suggest = {
      kind: "continue",
      fee: 30000,
      label: "지속 완주자 3만 원",
      refund: true,
      reason: best.month.slice(5) + "월 말일까지 " + best.postsAll + "건 · 검산도표 완료 — 12회 이상 완주자만 인정되는 기한입니다"
    };
  } else if (best && best.verdict === "progress") {
    const miss = [];
    if (best.posts < PASS_POSTS) miss.push("1~20일 " + best.posts + "/" + PASS_POSTS + "건");
    if (!best.chart) miss.push("검산도표 미등록");
    suggest = {
      kind: "new",
      fee: 100000,
      label: "신규·재도전 10만 원",
      refund: false,
      reason: best.month.slice(5) + "월 " + miss.join(" · ") + " — 이번엔 재도전으로"
    };
  } else {
    suggest = {
      kind: "new",
      fee: 100000,
      label: "신규·재도전 10만 원",
      refund: false,
      reason: "해당 월에 남긴 글이 없습니다 — 신규로 시작"
    };
  }

  return { nickname: nick, matched: best ? best.matched : "none", checkedAt: new Date().toISOString(), results, best, suggest };
}

function newId() {
  return "ch" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

/* 본인 확인용 비밀값 — 신청 응답으로 한 번만 내려주고, 수정·취소 때 대조한다.
   공개 응답(adminView)에는 절대 넣지 않는다. */
function newEditToken() {
  try {
    return "e" + crypto.randomUUID().replace(/-/g, "");
  } catch (e) {
    return "e" + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
}

/* 비밀값 대조 — 길이가 다르면 바로 false, 같으면 모든 글자를 한 번씩 비교한다. */
function sameSecret(given, expected) {
  const a = String(given == null ? "" : given);
  const b = String(expected == null ? "" : expected);
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function feeOf(kind, round, finisher) {
  if (kind === "new") return FEE_NEW;
  if (kind === "pause") return 0;
  if (kind === "teatime") return finisher ? 0 : FEE_TEATIME;
  const r = ROUNDS.get(String(round || ""));
  return r ? r.fee : 30000;
}

async function readStore() {
  try {
    const result = await get(STORE_PATH, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return { ok: true, items: [], etag: null, updatedAt: null };
    }
    const text = await new Response(result.stream).text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = null;
    }
    const items = Array.isArray(data && data.items) ? data.items.filter(isItem) : [];
    return {
      ok: true,
      items,
      etag: (result.blob && result.blob.etag) || null,
      updatedAt: (data && data.updatedAt) || null
    };
  } catch (err) {
    if (isNotFound(err)) return { ok: true, items: [], etag: null, updatedAt: null };
    console.error("[challenge] read failed:", err && err.name + ": " + err.message);
    return { ok: false, items: [], etag: null, updatedAt: null, error: err };
  }
}

function isItem(c) {
  return c && typeof c === "object" && typeof c.id === "string" && typeof c.name === "string";
}

async function writeStore(items, etag) {
  const body = JSON.stringify({
    v: STORE_VERSION,
    updatedAt: new Date().toISOString(),
    items: items.slice(0, MAX_KEEP)
  });
  return put(STORE_PATH, body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
    ...(etag ? { ifMatch: etag } : {})
  });
}

/* 꼬리물기 명단 — 누적 장부에서 옮긴 등급별 명단(비공개 Blob). 없으면 null. */
async function readRoster() {
  try {
    const result = await get(ROSTER_PATH, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    const text = await new Response(result.stream).text();
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || !data.bands) return null;
    return data;
  } catch (err) {
    if (isNotFound(err)) return null;
    console.error("[challenge] roster read failed:", err && err.name + ": " + err.message);
    return null;
  }
}

async function writeRoster(roster) {
  return put(ROSTER_PATH, JSON.stringify(roster), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 0
  });
}

/* ---------- 꼬리물기 누적 장부 (challenge/tail-people.json) ----------
   사람별 { 닉네임, 누적, 마지막 신청월, 참여여부 } + 관리자가 손으로 고친 값.
   2026-12-12 사용자 정정: 장부(xlsx) 명단은 쓰지 않고, 허브 신청 기록만으로 누적을 쌓는다.
     누적 = 신청서 이름에 적힌 「닉네임(N회)」의 N 을 시작점으로,
            그 신청 달(포함)부터 허브에 검산도표 완료로 남은 달마다 +1. */

async function readPeopleStore() {
  try {
    const result = await get(PEOPLE_PATH, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    const data = JSON.parse(await new Response(result.stream).text());
    if (!data || typeof data !== "object" || !data.people || typeof data.people !== "object") return null;
    return data;
  } catch (err) {
    if (isNotFound(err)) return null;
    console.error("[challenge] people read failed:", err && err.name + ": " + err.message);
    return null;
  }
}

async function writePeopleStore(data) {
  return put(PEOPLE_PATH, JSON.stringify(data), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 0
  });
}

/* 이름에서 「(18회)」만 떼어 낸 표기 — 「하니카(정기철)」 같은 별명 괄호는 남긴다. */
function tailNickOf(name) {
  return cleanText(
    String(name == null ? "" : name)
      .replace(/[\(\uFF08]\s*\d{1,3}\s*회\s*[\)\uFF09]/g, "")
      .replace(/\s*\d{1,3}\s*회\s*$/, "")
      .replace(/\s+/g, " "),
    MAX_NAME
  );
}

/* 중복 신청을 가릴 때 쓰는 기본 이름 — 「정기철(18회)」와 「정기철」을 같은 사람으로 본다.
   회차 괄호·공백·대소문자만 털어 내고, 별명 괄호 「하니카(정혜경)」는 그대로 둔다. */
function baseNameOf(name) {
  return String(name == null ? "" : name)
    .replace(/[\(\uFF08]\s*\d{1,3}\s*회\s*[\)\uFF09]/g, "")
    .replace(/\s*\d{1,3}\s*회\s*$/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/* 신청서 이름에 적힌 누적 완주 횟수 — 「정기철(18회)」 → 18, 안 적었으면 null. */
function tailCountOf(name) {
  const s = String(name == null ? "" : name).replace(/[\uFF10-\uFF19]/g, function (d) {
    return String.fromCharCode(d.charCodeAt(0) - 0xfee0);
  });
  const m = s.match(/[\(\uFF08]\s*(\d{1,3})\s*회\s*[\)\uFF09]/) || s.match(/(\d{1,3})\s*회/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n <= 999 ? n : null;
}

/* 신청 기록만으로 사람별 누적을 계산한다. TEATIME(티타임만)은 챌린지 신청이 아니라 뺀다. */
function tailPeopleOf(items, store, month) {
  const groups = new Map();
  for (const c of items) {
    if (!c || !c.name || c.kind === "teatime") continue;
    const digits = String(c.phone || "").replace(/[^\d]/g, "");
    const key = digits || "n:" + normNick(c.name);
    if (!key || key === "n:") continue;
    const list = groups.get(key) || [];
    list.push(c);
    groups.set(key, list);
  }

  const saved = (store && store.people) || {};
  const out = [];
  for (const [key, list] of groups) {
    list.sort(function (a, b) {
      return String(a.month || "").localeCompare(String(b.month || "")) ||
        String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    });
    const doneMonths = [];
    for (const c of list) {
      if (c.chartChecked && c.month && doneMonths.indexOf(c.month) < 0) doneMonths.push(c.month);
    }
    const months = [];
    for (const c of list) if (c.month && months.indexOf(c.month) < 0) months.push(c.month);
    const last = list[list.length - 1];
    const curApp = list.filter(function (c) { return c.month === month; }).pop() || null;

    /* 신청서에 적힌 마지막 누적값 — 그 달부터의 완주를 더한다. */
    let anchor = null;
    for (const c of list) {
      const n = tailCountOf(c.name);
      if (n != null) anchor = { n: n, month: c.month || "" };
    }
    const p = saved[key] || {};
    let total = null, totalFrom = "none";
    if (p.manualTotal != null && Number.isFinite(Number(p.manualTotal))) {
      total = Number(p.manualTotal);
      const mm = String(p.manualMonth || "");
      for (const m of doneMonths) if (!mm || m > mm) total += 1;
      totalFrom = "manual";
    } else if (anchor) {
      total = anchor.n;
      for (const m of doneMonths) if (!anchor.month || m >= anchor.month) total += 1;
      totalFrom = "form";
    }

    let join = "";
    if (p.manualJoin === "참여" || p.manualJoin === "불참") join = p.manualJoin;
    else if (curApp) join = curApp.teatime ? "참여" : "불참";
    else join = last.teatime ? "참여" : "불참";

    out.push({
      key: key,
      name: cleanText(last.name, MAX_NAME),
      nickname: tailNickOf(last.name) || cleanText(last.name, MAX_NAME),
      total: total,
      totalFrom: totalFrom,
      manualTotal: p.manualTotal != null ? Number(p.manualTotal) : null,
      manualMonth: p.manualMonth || "",
      manualJoin: p.manualJoin === "참여" || p.manualJoin === "불참" ? p.manualJoin : "",
      join: join,
      months: months,
      doneMonths: doneMonths,
      lastMonth: last.month || "",
      applied: !!curApp,
      app: curApp
        ? {
            kind: curApp.kind,
            round: curApp.round || "",
            depositChecked: !!curApp.depositChecked,
            chartChecked: !!curApp.chartChecked,
            teatime: !!curApp.teatime
          }
        : null
    });
  }
  out.sort(function (a, b) {
    return (b.total == null ? -1 : b.total) - (a.total == null ? -1 : a.total) ||
      String(a.nickname).localeCompare(String(b.nickname), "ko");
  });
  return out;
}

/* 명예의 전당 이름 — 공개 코드에 굽지 않고 비공개 Blob 에서만 쓴다.
   처음 한 번은 옛 장부 파일(tail-roster.json)의 hall·hallAlias 를 옮겨 온다. */
async function hallOf(store) {
  if (store && Array.isArray(store.hall) && store.hall.length) {
    return { hall: store.hall, hallAlias: Array.isArray(store.hallAlias) ? store.hallAlias : [] };
  }
  const old = await readRoster();
  if (old && Array.isArray(old.hall) && old.hall.length) {
    return { hall: old.hall, hallAlias: Array.isArray(old.hallAlias) ? old.hallAlias : [] };
  }
  return { hall: [], hallAlias: [] };
}

/* ---------- 이번 달 꼬리물기 문구 ----------
   카톡 오픈채팅방에 그대로 붙여 넣는 글. 신청 직후(POST) 서버가 만들어 함께 내려준다.
   넣는 것: 닉네임(누적회) · 입완 · 참여/불참 · 명예의 전당 이름 — 꼬리물기 양식에 그대로 나가는 값만.
   넣지 않는 것: 연락처 · 입금액 · 메모 같은 개인 정보. 화면(challenge.html)의 buildTailText 와 같은 양식이다. */
const TAIL_ORDER = ["24", "20", "12", "6", "3", "2"];
const TAIL_LABEL = { "24": "24회 이상", "20": "20회 이상", "12": "12회 이상", "6": "6회 이상", "3": "3~5회", "2": "2~3회" };
const TAIL_SLOTS = { "24": 2, "20": 3, "12": 2, "6": 4, "3": 1, "2": 3 };   /* 그가 쓴 양식의 빈 번호 칸 수 */
const TAIL_NEW_SLOTS = 1;
const TAIL_PAUSE_SLOTS = 1;

/* 1회차 = 2024년 6월 → 2026년 12월 = 31회차 */
function tailRoundOf(month) {
  return (Number(String(month).slice(0, 4)) - 2024) * 12 + Number(String(month).slice(5, 7)) - 6 + 1;
}
function tailMonthWord(month) { return Number(String(month).slice(5, 7)) + "월"; }

/* 누적 완주 → 등급 칸. 3회는 3~5회, 2회 이하는 2~3회 칸. */
function tailBandOf(n) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const v = Number(n);
  if (v >= 24) return "24";
  if (v >= 20) return "20";
  if (v >= 12) return "12";
  if (v >= 6) return "6";
  if (v >= 3) return "3";
  return "2";
}

function tailFlatHall(hall, hallAlias) {
  const flat = [];
  for (const h of hall || []) flat.push(h);
  for (const a of hallAlias || []) for (const h of a || []) flat.push(h);
  return flat;
}

function tailIsHall(name, flat) {
  const x = String(name == null ? "" : name).replace(/\s+/g, "").toLowerCase();
  if (!x) return false;
  for (const h of flat) {
    const y = String(h == null ? "" : h).replace(/\s+/g, "").toLowerCase();
    if (y.length >= 2 && (x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) return true;
  }
  return false;
}

function tailNameOf(p) {
  return p.nickname + "(" + (p.total == null ? "신규" : p.total + "회") + ")";
}
/* 꼬리물기 상태 — 2026-12-12 사용자 지시로 신청서를 낸 사람은 모두 「입완」으로 통일한다.
   (예전에는 입금확인·검산도표 표시에 따라 입완/입금/신청으로 갈렸다. 그 구분은 관리자 화면에서만 본다.) */
function tailStatusOf(p) {
  return "입완";
}
function tailJoinOf(p) { return (p.join === "불참" || p.join === "참여") ? p.join : "참여"; }

/* 사람 목록 + 명예의 전당 → 꼬리물기 글. 이번 달 신청자(applied)만 넣는다. */
function buildTailText(people, hall, hallAlias, month) {
  const cur = month || kstMonth();
  const next = nextMonth(cur);
  const flatHall = tailFlatHall(hall, hallAlias);
  const g = { "24": [], "20": [], "12": [], "6": [], "3": [], "2": [], "new": [], "pause": [], hall: [], noCount: [], teatime: 0 };
  for (const p of people || []) {
    if (!p || !p.applied) continue;
    const kind = (p.app && p.app.kind) || "continue";
    if (kind === "pause") { g.pause.push(p); continue; }
    if (kind === "teatime") { g.teatime += 1; continue; }
    if (tailIsHall(p.nickname, flatHall) || tailIsHall(p.name, flatHall)) { g.hall.push(p); continue; }
    if (kind === "new") { g.new.push(p); continue; }
    const b = tailBandOf(p.total);
    if (!b) { g.new.push(p); g.noCount.push(p.nickname); continue; }
    g[b].push(p);
  }

  /* 맨 위 두 줄은 화면 맨 상단 헤더(이번 달 완주 검산 / 다음 달 챌린지 신청)와 같은 기준이다.
     2026-12-12 지시로 한 달 앞당겼다 — 1행 이번 달 검산, 2행 다음 달 신청 꼬리물기.
     예) 2026년 12월 → 「12월 31회 완주 검산」 / 「1월 32회 신청 꼬리물기」 */
  const out = [];
  out.push(tailMonthWord(cur) + " " + tailRoundOf(cur) + "회 완주 검산");
  out.push(tailMonthWord(next) + " " + tailRoundOf(next) + "회 신청 꼬리물기");
  out.push("");
  out.push("명예의 전당");
  out.push((hall || []).join(" "));
  out.push("");

  for (const key of TAIL_ORDER) {
    out.push(TAIL_LABEL[key]);
    let n = 1;
    for (const p of g[key]) out.push(n++ + ". " + tailNameOf(p) + " " + tailStatusOf(p) + " " + tailJoinOf(p));
    while (n <= (TAIL_SLOTS[key] || 1)) out.push(n++ + ". ");
    out.push("");
  }

  /* 신규 · 재도전 — 신규 신청과, 횟수를 안 적어 등급을 못 정한 지속 신청 */
  out.push("신규 재도전 신청");
  let nNew = 1;
  for (const p of g.new) out.push(nNew++ + ". " + tailNameOf(p) + " " + tailStatusOf(p) + " " + tailJoinOf(p));
  while (nNew <= TAIL_NEW_SLOTS) out.push(nNew++ + ". ");
  out.push("");

  /* 완주자 중단 · 환급 신청 */
  out.push("완주자 중단환급신청");
  let nPause = 1;
  for (const p of g.pause) out.push(nPause++ + ". " + tailNameOf(p) + " 완주 후 중단");
  while (nPause <= TAIL_PAUSE_SLOTS) out.push(nPause++ + ". ");

  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

/* 이번 달 꼬리물기 글 — 저장된 명단(비공개 Blob)의 손수정 값까지 반영해 만든다.
   실패해도 신청 접수는 그대로 두려고 빈 문자열로 돌려준다(화면은 오픈채팅방만 연다). */
async function tailTextFor(items, month) {
  const store = await readPeopleStore();
  const { hall, hallAlias } = await hallOf(store);
  const people = tailPeopleOf(items, store, month);
  return buildTailText(people, hall, hallAlias, month);
}

/* 화면이 읽을 응답 — 명예의 전당 이름은 공개 코드에 굽지 않고 비공개 Blob 에서만 준다. */
async function peoplePayload(store, items, month) {
  const { hall, hallAlias } = await hallOf(store);
  const people = tailPeopleOf(items, store, month);
  const snapshot = {};
  for (const p of people) {
    snapshot[p.key] = {
      nickname: p.nickname,
      total: p.total,
      lastMonth: p.lastMonth,
      join: p.join,
      months: p.months,
      doneMonths: p.doneMonths,
      manualTotal: p.manualTotal,
      manualMonth: p.manualMonth || "",
      manualJoin: p.manualJoin
    };
  }
  const next = {
    v: 1,
    savedAt: new Date().toISOString(),
    month: month,
    hall: hall,
    hallAlias: hallAlias,
    people: snapshot
  };
  const before = store ? JSON.stringify({ hall: store.hall, hallAlias: store.hallAlias, people: store.people }) : "";
  const after = JSON.stringify({ hall: next.hall, hallAlias: next.hallAlias, people: next.people });
  let saved = true;
  if (before !== after) {
    try {
      await writePeopleStore(next);
    } catch (err) {
      saved = false;
      console.error("[challenge] people write failed:", err && err.name + ": " + err.message);
    }
  }
  const teatimeCount = items.filter(function (c) {
    return c.month === month && c.kind === "teatime";
  }).length;
  return {
    ok: true,
    month: month,
    savedAt: next.savedAt,
    saved: saved,
    hall: next.hall,
    hallAlias: next.hallAlias,
    teatimeCount: teatimeCount,
    people: people
  };
}

function adminOnly(req, res) {
  return sendJson(req, res, 403, {
    ok: false,
    code: "ADMIN_ONLY",
    message: "관리자만 꼬리물기 명단을 볼 수 있습니다."
  });
}

function adminToken() {
  return String(process.env.SUPPORT_ADMIN_TOKEN || "zlbu").trim();
}

function tokenOk(req, body) {
  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");
  const given = String(
    req.headers["x-admin-token"] || url.searchParams.get("token") || (body && body.token) || ""
  ).trim();
  const expected = adminToken();
  if (!given || !expected) return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function originOk(req) {
  const origin = String(req.headers.origin || "");
  return (
    !origin ||
    origin === "https://zlbu.kr" ||
    origin === "https://www.zlbu.kr" ||
    /^https:\/\/(?:www\.)?zlbu\.kr$/i.test(origin) ||
    origin === "https://zlbu.github.io" ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https:\/\/appassets\.androidplatform\.net$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin)
  );
}

/* 공개 집계 — 이름·연락처·메모는 절대 담지 않는다. */
function countsOf(items, month) {
  const list = month ? items.filter((c) => c.month === month) : items;
  const counts = {
    total: list.length,
    continue: 0,
    newRetry: 0,
    pause: 0,
    teatime: 0,
    teatimeYes: 0,
    deposit: 0,
    chart: 0
  };
  for (const c of list) {
    if (c.kind === "continue") counts.continue += 1;
    else if (c.kind === "new") counts.newRetry += 1;
    else if (c.kind === "pause") counts.pause += 1;
    else if (c.kind === "teatime") counts.teatime += 1;
    if (c.teatime) counts.teatimeYes += 1;
    if (c.depositChecked) counts.deposit += 1;
    if (c.chartChecked) counts.chart += 1;
  }
  return counts;
}

/* 관리자용 돈 합계 — 입금 예정 금액과 입금 확인된 금액. 공개 응답에는 넣지 않는다. */
function moneyOf(list) {
  let fee = 0;
  let feePaid = 0;
  for (const c of list) {
    const f = Number(c.fee) || 0;
    fee += f;
    if (c.depositChecked) feePaid += f;
  }
  return { count: list.length, fee, feePaid };
}

/* 월 정산 — 기존 완주자 입금(3만·24회 이상 무료) · 신규·재도전 입금(10만) · 티타임만(2.5만)
   · 중단 환급(1인 7만) · 실수익금. 장부의 「챌린지결과」 시트와 같은 셈이다. */
function ledgerOf(list, month) {
  let cont = 0, contFee = 0, nw = 0, nwFee = 0, tea = 0, teaFee = 0, pause = 0;
  for (const c of list) {
    const fee = Number(c.fee) || 0;
    if (c.kind === "continue") { cont += 1; contFee += fee; }
    else if (c.kind === "new") { nw += 1; nwFee += fee; }
    else if (c.kind === "teatime") { tea += 1; teaFee += fee; }
    else if (c.kind === "pause") { pause += 1; }
  }
  const refund = pause * REFUND_PER_PERSON;
  const received = contFee + nwFee + teaFee;
  return {
    month: month || "",
    continueCount: cont, continueFee: contFee,
    newCount: nw, newFee: nwFee,
    teatimeCount: tea, teatimeFee: teaFee,
    pauseCount: pause, refund, received, income: received - refund
  };
}

/* 인원별 누적 — 이름+연락처(숫자)로 묶어 몇 번 신청했고 몇 번 완주했는지.
   완주 = 그 달 신청 건에 「검산도포 완료」가 찍힌 것. */
function peopleOf(items) {
  const map = new Map();
  for (const c of items) {
    const key = String(c.phone || "").replace(/[^\d]/g, "") || "n:" + String(c.name || "").trim();
    const p = map.get(key) || { name: c.name, phone: c.phone || "", count: 0, done: 0, fee: 0, months: [], lastAt: "", lastRound: "", lastMonth: "" };
    p.count += 1;
    if (c.chartChecked) p.done += 1;
    p.fee += Number(c.fee) || 0;
    if (c.month && p.months.indexOf(c.month) < 0) p.months.push(c.month);
    if (!p.lastAt || c.createdAt > p.lastAt) {
      p.lastAt = c.createdAt;
      p.name = c.name;
      p.phone = c.phone || p.phone;
      p.lastRound = c.round || "";
      p.lastMonth = c.month || "";
    }
    map.set(key, p);
  }
  const list = Array.from(map.values()).map(function (p) {
    return {
      name: p.name, phone: p.phone, count: p.count, done: p.done, fee: p.fee,
      monthCount: p.months.length, lastRound: p.lastRound, lastMonth: p.lastMonth, lastAt: p.lastAt
    };
  });
  list.sort(function (a, b) {
    return b.count - a.count || b.done - a.done || String(a.name).localeCompare(String(b.name), "ko");
  });
  return list;
}

/* 관리자 목록 — 최신순. */
function adminView(c) {
  return {
    id: c.id,
    month: c.month,
    kind: c.kind,
    kindLabel: KINDS.get(c.kind) || c.kind,
    round: c.round || "",
    roundLabel: c.round && ROUNDS.has(c.round) ? ROUNDS.get(c.round).label : "",
    name: c.name,
    phone: c.phone || "",
    teatime: !!c.teatime,
    finisher: c.finisher === true ? true : c.finisher === false ? false : null,
    fee: Number(c.fee) || 0,
    memo: c.memo || "",
    depositChecked: !!c.depositChecked,
    depositCheckedAt: c.depositCheckedAt || null,
    chartChecked: !!c.chartChecked,
    chartCheckedAt: c.chartCheckedAt || null,
    adminNote: c.adminNote || "",
    cafe: c.cafe || null,
    createdAt: c.createdAt
  };
}

export async function challengeHandler(req, res) {
  if (handlePreflight(req, res)) return;

  const url = new URL(req.url, "https://zlbu-auction-api.vercel.app");

  /* ---------- 신청 접수 ---------- */
  if (req.method === "POST") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ORIGIN_NOT_ALLOWED",
        message: "허용되지 않은 곳에서 온 요청입니다."
      });
    }

    const body = initBody(req);
    if (!body) {
      return sendJson(req, res, 413, { ok: false, code: "BODY_TOO_LARGE", message: "보낸 내용이 너무 큽니다." });
    }

    /* 허니팟 — 사람에게는 보이지 않는 칸. 채워졌으면 저장하지 않고 성공한 척한다. */
    if (String(body.hp || "").trim()) {
      return sendJson(req, res, 200, { ok: true, spam: true, id: null, counts: null });
    }

    const kind = String(body.kind || "").trim();
    if (!KINDS.has(kind)) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "KIND_REQUIRED",
        message: "신청 구분을 골라 주세요."
      });
    }

    let round = "";
    if (kind === "continue" || kind === "pause") {
      round = String(body.round || "").trim();
      if (!ROUNDS.has(round)) {
        return sendJson(req, res, 400, {
          ok: false,
          code: "ROUND_REQUIRED",
          message: "완주 회차 구간을 골라 주세요."
        });
      }
    }

    const name = cleanText(body.name, MAX_NAME);
    if (!name) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "NAME_REQUIRED",
        message: "이름(닉네임)을 적어 주세요."
      });
    }

    const phone = normalizePhone(body.phone);
    if (!phone) {
      return sendJson(req, res, 400, {
        ok: false,
        code: "PHONE_INVALID",
        message: "연락처를 010-0000-0000 형식으로 적어 주세요."
      });
    }

    const memo = cleanText(body.memo, MAX_MEMO);

    let teatime = body.teatime === true || String(body.teatime) === "true" || String(body.teatime) === "1";
    let finisher = null;
    if (kind === "teatime") {
      teatime = true;
      const f = body.finisher;
      if (f === true || String(f) === "true" || String(f) === "yes" || String(f) === "1") finisher = true;
      else if (f === false || String(f) === "false" || String(f) === "no" || String(f) === "0") finisher = false;
      else {
        return sendJson(req, res, 400, {
          ok: false,
          code: "FINISHER_REQUIRED",
          message: "완주자이신지 골라 주세요. 완주자는 티타임이 무료입니다."
        });
      }
    }

    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.month || ""))
      ? String(body.month)
      : kstMonth();

    /* 완주 점검 결과를 신청서에 함께 남긴다 — 숫자는 서버가 직접 센 값만 넣는다. */
    let cafe = null;
    try {
      const chk = await checkNickname(name, targetMonths());
      if (chk.best) {
        cafe = {
          nickname: chk.nickname,
          month: chk.best.month,
          posts: chk.best.posts,
          postsAll: chk.best.postsAll,
          chart: !!chk.best.chart,
          verdict: chk.best.verdict,
          partial: !!chk.best.partial,
          checkedAt: chk.checkedAt
        };
      }
    } catch (e) {
      cafe = null;
    }

    const ip = clientIp(req);
    const now = Date.now();
    const state = lastByIp.get(ip) || { at: 0, hourStart: now, hourCount: 0 };
    if (now - state.at < COOLDOWN_MS) {
      return sendJson(req, res, 429, {
        ok: false,
        code: "TOO_FAST",
        message: "방금 신청서가 접수됐습니다. 잠시 뒤 다시 보내 주세요."
      });
    }
    if (now - state.hourStart > 3600000) {
      state.hourStart = now;
      state.hourCount = 0;
    }
    if (state.hourCount >= MAX_PER_IP_HOUR) {
      return sendJson(req, res, 429, {
        ok: false,
        code: "TOO_MANY",
        message: "잠시 뒤 다시 시도해 주세요."
      });
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "신청서 저장소에 잠시 연결하지 못했습니다. 1분 뒤 다시 보내 주세요."
      });
    }

    /* 같은 달 · 같은 이름은 한 번만 — 「정기철(18회)」와 「정기철」은 같은 사람으로 본다.
       이미 낸 사람은 신청서 화면의 「수정」으로 고치거나 「취소」 후 다시 낸다. */
    const dupBase = baseNameOf(name);
    if (dupBase && store.items.some((c) => c.month === month && baseNameOf(c.name) === dupBase)) {
      return sendJson(req, res, 409, {
        ok: false,
        code: "DUPLICATE_NAME",
        message: "이번 달에 이미 신청된 이름입니다. 신청 완료 화면에서 「수정」하시거나 「취소」 후 다시 신청해 주세요."
      });
    }

    const item = {
      id: newId(),
      editToken: newEditToken(),
      month,
      kind,
      round,
      name,
      phone,
      teatime,
      finisher,
      fee: feeOf(kind, round, finisher),
      memo,
      depositChecked: false,
      depositCheckedAt: null,
      chartChecked: false,
      chartCheckedAt: null,
      adminNote: "",
      cafe,
      createdAt: new Date().toISOString()
    };

    let items = [item, ...store.items].slice(0, MAX_KEEP);
    try {
      await writeStore(items, store.etag);
    } catch (err) {
      console.error("[challenge] write retry:", err && err.name + ": " + err.message);
      const again = await readStore();
      if (!again.ok) {
        return sendJson(req, res, 503, {
          ok: false,
          code: "STORE_UNAVAILABLE",
          message: "신청서 저장이 끝나지 않았습니다. 1분 뒤 다시 보내 주세요."
        });
      }
      items = [item, ...again.items].slice(0, MAX_KEEP);
      try {
        await writeStore(items, null);
      } catch (err2) {
        console.error("[challenge] write failed:", err2 && err2.name + ": " + err2.message);
        return sendJson(req, res, 502, {
          ok: false,
          code: "SAVE_FAILED",
          message: "신청서 저장이 끝나지 않았습니다. 1분 뒤 다시 보내 주세요."
        });
      }
    }

    lastByIp.set(ip, { at: now, hourStart: state.hourStart, hourCount: state.hourCount + 1 });
    if (lastByIp.size > 800) {
      for (const [k, v] of lastByIp) if (now - v.at > 86400000) lastByIp.delete(k);
    }

    /* 방금 신청한 사람까지 넣은 이번 달 꼬리물기 글 — 화면의 「채팅방 꼬리물기」 버튼이 그대로 공유한다.
       연락처·입금액은 넣지 않는다. 만들지 못해도 접수 응답은 그대로 보낸다(빈 문자열). */
    let tailText = "";
    try {
      tailText = await tailTextFor(items, month);
    } catch (err) {
      tailText = "";
      console.error("[challenge] tail text failed:", err && err.name + ": " + err.message);
    }

    return sendJson(req, res, 201, {
      ok: true,
      id: item.id,
      month,
      editToken: item.editToken,
      tailText,
      application: adminView(item),
      counts: countsOf(items, month)
    });
  }

  /* ---------- 조회 (공개 집계 / 관리자 목록 / 꼬리물기 명단) ---------- */
  if (req.method === "GET") {
    /* 꼬리물기 누적 명단 — 관리자만. 허브 신청 기록으로 만든 사람별 누적·참여여부. */
    if (url.searchParams.get("people")) {
      if (!tokenOk(req, null)) return adminOnly(req, res);
      const monthParam = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(url.searchParams.get("month") || ""))
        ? String(url.searchParams.get("month"))
        : kstMonth(new Date());
      const store = await readStore();
      if (!store.ok) {
        return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "신청서 저장소에 잠시 연결하지 못했습니다." });
      }
      const saved = await readPeopleStore();
      const payload = await peoplePayload(saved, store.items, monthParam);
      return sendJson(req, res, 200, payload);
    }
    /* 꼬리물기 명단 — 관리자만. 이름이 들어 있어 공개 집계에는 절대 섞지 않는다. */
    if (url.searchParams.get("roster")) {
      if (!tokenOk(req, null)) {
        return sendJson(req, res, 403, {
          ok: false,
          code: "ADMIN_ONLY",
          message: "관리자만 꼬리물기 명단을 볼 수 있습니다."
        });
      }
      const roster = await readRoster();
      return sendJson(req, res, 200, { ok: true, has: !!roster, roster: roster });
    }
    /* 완주 점검 — 요청한 닉네임 하나의 글 수·검산도표 여부·판정만 돌려준다. */
    if (url.searchParams.get("check")) {
      const nickname = cleanText(url.searchParams.get("nickname") || url.searchParams.get("name") || "", MAX_NAME);
      if (!nickname) {
        return sendJson(req, res, 400, {
          ok: false,
          code: "NICKNAME_REQUIRED",
          message: "확인할 카페 닉네임을 적어 주세요."
        });
      }
      const monthParamCheck = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(url.searchParams.get("month") || ""))
        ? String(url.searchParams.get("month"))
        : "";
      try {
        const chk = await checkNickname(nickname, monthParamCheck ? [monthParamCheck] : targetMonths());
        return sendJson(req, res, 200, { ok: true, cafe: { club: "즐기는 부자들", menuPosts: CAFE_MENU_POSTS, menuChart: CAFE_MENU_CHART, passPosts: PASS_POSTS }, ...chk });
      } catch (err) {
        console.error("[challenge] cafe check failed:", err && err.name + ": " + err.message);
        return sendJson(req, res, 502, {
          ok: false,
          code: "CAFE_UNAVAILABLE",
          message: "카페 점검을 지금 하지 못했습니다. 잠시 뒤 다시 눌러 주세요."
        }, 30);
      }
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, {
        ok: false,
        code: "STORE_UNAVAILABLE",
        message: "신청 현황을 잠시 읽지 못했습니다. 잠시 뒤 새로 고쳐 주세요."
      });
    }

    const monthParam = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(url.searchParams.get("month") || ""))
      ? String(url.searchParams.get("month"))
      : "";

    const adminWanted =
      tokenOk(req, null) ||
      url.searchParams.get("admin") === "1" ||
      url.searchParams.get("admin") === "true";

    if (!adminWanted) {
      const month = monthParam || kstMonth();
      return sendJson(req, res, 200, {
        ok: true,
        month,
        counts: countsOf(store.items, month),
        updatedAt: store.updatedAt
      });
    }

    if (!tokenOk(req, null)) {
      return sendJson(req, res, 403, {
        ok: false,
        code: "ADMIN_ONLY",
        message: "관리자만 신청 목록을 볼 수 있습니다."
      });
    }

    const kindParam = String(url.searchParams.get("kind") || "").trim();
    const q = cleanText(url.searchParams.get("q") || "", 20).toLowerCase();
    const digits = String(url.searchParams.get("q") || "").replace(/[^\d]/g, "");

    let list = store.items;
    if (monthParam) list = list.filter((c) => c.month === monthParam);
    if (KINDS.has(kindParam)) list = list.filter((c) => c.kind === kindParam);
    if (q) {
      list = list.filter((c) => {
        const nameHit = c.name.toLowerCase().includes(q);
        const phoneHit = digits ? String(c.phone || "").replace(/[^\d]/g, "").includes(digits) : false;
        const memoHit = String(c.memo || "").toLowerCase().includes(q);
        return nameHit || phoneHit || memoHit;
      });
    }

    const months = Array.from(new Set(store.items.map((c) => c.month))).sort().reverse();

    const byMonth = {};
    for (const c of store.items) {
      byMonth[c.month] = byMonth[c.month] || [];
      byMonth[c.month].push(c);
    }
    const sums = { overall: moneyOf(store.items), byMonth: {} };
    Object.keys(byMonth).forEach(function (m) { sums.byMonth[m] = moneyOf(byMonth[m]); });
    const ledger = { overall: ledgerOf(store.items, ""), byMonth: {} };
    Object.keys(byMonth).forEach(function (m) { ledger.byMonth[m] = ledgerOf(byMonth[m], m); });

    return sendJson(req, res, 200, {
      ok: true,
      month: monthParam || kstMonth(),
      months: months.length ? months : [kstMonth()],
      counts: countsOf(store.items, monthParam || kstMonth()),
      sums,
      ledger,
      people: peopleOf(store.items),
      total: list.length,
      updatedAt: store.updatedAt,
      items: list.slice(0, MAX_KEEP).map(adminView)
    });
  }

  /* ---------- 관리자 수정 (입금확인 · 검산도표 · 메모) ---------- */
  if (req.method === "PATCH" || req.method === "PUT") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, { ok: false, code: "ORIGIN_NOT_ALLOWED", message: "허용되지 않은 곳에서 온 요청입니다." });
    }
    const body = initBody(req);
    if (!body) {
      return sendJson(req, res, 413, { ok: false, code: "BODY_TOO_LARGE", message: "보낸 내용이 너무 큽니다." });
    }
    const isAdmin = tokenOk(req, body);
    /* 명단·누적 손수정은 관리자만. 신청서 내용 수정은 본인이 editToken·연락처로 한다. */
    if ((url.searchParams.get("people") || url.searchParams.get("roster") || url.searchParams.get("hall")) && !isAdmin) {
      return sendJson(req, res, 403, { ok: false, code: "ADMIN_ONLY", message: "관리자만 고칠 수 있습니다." });
    }

    /* 명예의 전당 명단 — 비공개 Blob(challenge/tail-people.json)의 hall·hallAlias 만 갈아 끼운다.
       사람별 누적(people)은 건드리지 않고, 보내지 않은 hallAlias 는 저장된 값을 그대로 둔다. */
    if (url.searchParams.get("hall")) {
      const rows = Array.isArray(body.hall) ? body.hall : null;
      if (!rows) {
        return sendJson(req, res, 400, { ok: false, code: "HALL_REQUIRED", message: "명예의 전당 명단(hall)이 없습니다." });
      }
      if (rows.length > 100) {
        return sendJson(req, res, 413, { ok: false, code: "HALL_TOO_MANY", message: "명단이 너무 깁니다." });
      }
      const hall = [];
      for (const row of rows) {
        const name = cleanText(row, MAX_NAME);
        if (name && hall.indexOf(name) < 0) hall.push(name);
      }
      if (!hall.length) {
        return sendJson(req, res, 400, { ok: false, code: "HALL_REQUIRED", message: "명예의 전당 명단(hall)이 비었습니다." });
      }
      let hallAlias = null;
      if (Array.isArray(body.hallAlias)) {
        if (body.hallAlias.length > 100) {
          return sendJson(req, res, 413, { ok: false, code: "HALL_ALIAS_TOO_MANY", message: "별칭 묶음이 너무 많습니다." });
        }
        hallAlias = [];
        for (const group of body.hallAlias) {
          const list = [];
          for (const row of (Array.isArray(group) ? group : [])) {
            const name = cleanText(row, MAX_NAME);
            if (name && list.indexOf(name) < 0) list.push(name);
          }
          if (list.length) hallAlias.push(list);
        }
      }
      const saved = (await readPeopleStore()) || { v: 1, people: {} };
      if (!saved.people || typeof saved.people !== "object") saved.people = {};
      saved.v = saved.v || 1;
      saved.hall = hall;
      if (hallAlias) saved.hallAlias = hallAlias;
      else if (!Array.isArray(saved.hallAlias)) saved.hallAlias = [];
      try {
        await writePeopleStore(saved);
      } catch (err) {
        console.error("[challenge] hall write failed:", err && err.name + ": " + err.message);
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "명예의 전당 명단을 저장하지 못했습니다." });
      }
      return sendJson(req, res, 200, { ok: true, hall: saved.hall, hallAlias: saved.hallAlias });
    }

    /* 꼬리물기 누적 — 관리자가 누적·참여여부를 손으로 고친다. total·join 이 null/빈 값이면 자동으로 돌린다. */
    if (url.searchParams.get("people")) {
      const rows = Array.isArray(body.people) ? body.people : null;
      if (!rows) {
        return sendJson(req, res, 400, { ok: false, code: "PEOPLE_REQUIRED", message: "고칠 사람 목록이 없습니다." });
      }
      if (rows.length > 500) {
        return sendJson(req, res, 413, { ok: false, code: "PEOPLE_TOO_MANY", message: "한 번에 고칠 수 있는 인원을 넘었습니다." });
      }
      const store = await readStore();
      if (!store.ok) {
        return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "신청서 저장소에 잠시 연결하지 못했습니다." });
      }
      const saved = (await readPeopleStore()) || { v: 1, people: {} };
      if (!saved.people || typeof saved.people !== "object") saved.people = {};
      const nowMonth = kstMonth(new Date());
      for (const row of rows) {
        const key = String((row && row.key) || "").trim();
        if (!key) continue;
        const p = saved.people[key] || {};
        if (Object.prototype.hasOwnProperty.call(row, "total")) {
          const raw = row.total;
          const n = raw === null || raw === "" || typeof raw === "undefined" ? null : Number(raw);
          if (n == null || !Number.isFinite(n) || n < 0 || n > 999) {
            p.manualTotal = null;
            p.manualMonth = "";
          } else {
            p.manualTotal = Math.round(n);
            p.manualMonth = nowMonth;
          }
        }
        if (Object.prototype.hasOwnProperty.call(row, "join")) {
          p.manualJoin = row.join === "참여" || row.join === "불참" ? row.join : "";
        }
        saved.people[key] = p;
      }
      try {
        await writePeopleStore(saved);
      } catch (err) {
        console.error("[challenge] people write failed:", err && err.name + ": " + err.message);
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "누적을 저장하지 못했습니다." });
      }
      const payload = await peoplePayload(saved, store.items, nowMonth);
      return sendJson(req, res, 200, payload);
    }

    /* 꼬리물기 명단 갈아 끼우기 — 장부에서 새로 옮긴 명단을 넣는다. */
    if (url.searchParams.get("roster")) {
      const roster = body && (body.roster || null);
      if (!roster || typeof roster !== "object" || !roster.bands || typeof roster.bands !== "object") {
        return sendJson(req, res, 400, {
          ok: false,
          code: "ROSTER_REQUIRED",
          message: "명단(bands)이 없습니다."
        });
      }
      const json = JSON.stringify(roster);
      if (json.length > 200000) {
        return sendJson(req, res, 413, { ok: false, code: "ROSTER_TOO_LARGE", message: "명단이 너무 큽니다." });
      }
      try {
        await writeRoster(roster);
      } catch (err) {
        console.error("[challenge] roster write failed:", err && err.name + ": " + err.message);
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "명단을 저장하지 못했습니다." });
      }
      return sendJson(req, res, 200, { ok: true, round: (roster.source && roster.source.round) || null, roster: roster });
    }

    const id = String(body.id || url.searchParams.get("id") || "").trim();
    if (!id) {
      return sendJson(req, res, 400, { ok: false, code: "ID_REQUIRED", message: "고칠 신청 id 가 없습니다." });
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "신청서 저장소에 잠시 연결하지 못했습니다." });
    }
    const target = store.items.find((c) => c.id === id);
    if (!target) {
      return sendJson(req, res, 404, { ok: false, code: "NOT_FOUND", message: "이미 지워졌거나 없는 신청입니다." });
    }

    const now = new Date().toISOString();
    const boolish = (v) => v === true || String(v) === "true" || String(v) === "1";
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    let fields = null;

    if (isAdmin) {
      /* 관리자 — 입금확인·검산도표·메모만 고친다(신청서 내용은 그대로). */
      fields = {};
      if (has("depositChecked")) {
        fields.depositChecked = boolish(body.depositChecked);
        fields.depositCheckedAt = fields.depositChecked ? now : null;
      }
      if (has("chartChecked")) {
        fields.chartChecked = boolish(body.chartChecked);
        fields.chartCheckedAt = fields.chartChecked ? now : null;
      }
      if (has("adminNote")) {
        fields.adminNote = cleanText(body.adminNote, MAX_MEMO);
      }
      if (!Object.keys(fields).length) {
        return sendJson(req, res, 400, { ok: false, code: "NOTHING_TO_UPDATE", message: "고칠 내용이 없습니다." });
      }
    } else {
      /* 본인 수정 — 신청할 때 받은 editToken(권장) 또는 신청서에 적은 연락처로 확인한다.
         타인이 남의 신청을 임의로 고치지 못하게 이 두 가지 중 하나를 반드시 맞춰야 한다. */
      const ownerToken = String(body.editToken || "").trim();
      const ownerPhone = normalizePhone(body.phone || "");
      const tokenHit = sameSecret(ownerToken, target.editToken);
      const phoneHit = !!ownerPhone && normalizePhone(target.phone) === ownerPhone;
      if (!tokenHit && !phoneHit) {
        return sendJson(req, res, 403, {
          ok: false,
          code: "OWNER_ONLY",
          message: "본인 신청만 수정할 수 있습니다. 신청할 때 쓰신 연락처를 적어 주세요."
        });
      }

      const kind = KINDS.has(String(body.kind || "").trim()) ? String(body.kind).trim() : target.kind;
      let round = "";
      if (kind === "continue" || kind === "pause") {
        /* 회차를 안 보냈으면 원래 값을 그대로 둔다(메모만 고치는 경우 등). */
        const rawRound = has("round") ? String(body.round || "").trim() : (target.kind === kind ? String(target.round || "") : "");
        if (!ROUNDS.has(rawRound)) {
          return sendJson(req, res, 400, { ok: false, code: "ROUND_REQUIRED", message: "완주 회차 구간을 골라 주세요." });
        }
        round = rawRound;
      }

      const name = cleanText(has("name") ? body.name : target.name, MAX_NAME);
      if (!name) {
        return sendJson(req, res, 400, { ok: false, code: "NAME_REQUIRED", message: "이름(닉네임)을 적어 주세요." });
      }
      const phone = normalizePhone(has("phone") ? body.phone : target.phone);
      if (!phone) {
        return sendJson(req, res, 400, { ok: false, code: "PHONE_INVALID", message: "연락처를 010-0000-0000 형식으로 적어 주세요." });
      }
      const memo = has("memo") ? cleanText(body.memo, MAX_MEMO) : String(target.memo || "");

      let teatime = false;
      let finisher = null;
      if (kind === "teatime") {
        teatime = true;
        const f = has("finisher") ? body.finisher : target.finisher;
        if (f === true || String(f) === "true" || String(f) === "1") finisher = true;
        else if (f === false || String(f) === "false" || String(f) === "0") finisher = false;
        else {
          return sendJson(req, res, 400, { ok: false, code: "FINISHER_REQUIRED", message: "완주자이신지 골라 주세요. 완주자는 티타임이 무료입니다." });
        }
      } else {
        teatime = has("teatime") ? boolish(body.teatime) : !!target.teatime;
      }

      /* 이름을 바꿨는데 같은 달에 이미 그 이름이 있으면 저장하지 않는다(본인 건은 빼고 센다). */
      const ownerBase = baseNameOf(name);
      if (ownerBase && store.items.some((c) => c.id !== id && c.month === target.month && baseNameOf(c.name) === ownerBase)) {
        return sendJson(req, res, 409, {
          ok: false,
          code: "DUPLICATE_NAME",
          message: "이번 달에 이미 신청된 이름입니다. 다른 이름으로 고치거나 기존 신청을 취소해 주세요."
        });
      }

      fields = {
        kind,
        round,
        name,
        phone,
        teatime,
        finisher,
        fee: feeOf(kind, round, finisher),
        memo,
        updatedAt: now
      };
      /* 닉네임이 바뀌면 예전 카페 점검 결과는 그 사람 것이 아니다 — 지운다. */
      if (baseNameOf(name) !== baseNameOf(target.name)) fields.cafe = null;
    }

    const applyTo = (list) => list.map((c) => (c.id === id ? { ...c, ...fields } : c));
    let items = applyTo(store.items);
    try {
      await writeStore(items, store.etag);
    } catch (err) {
      console.error("[challenge] patch retry:", err && err.name + ": " + err.message);
      const again = await readStore();
      if (!again.ok || !again.items.some((c) => c.id === id)) {
        return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요." });
      }
      items = applyTo(again.items);
      try {
        await writeStore(items, null);
      } catch (err2) {
        console.error("[challenge] patch failed:", err2 && err2.name + ": " + err2.message);
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "수정이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요." });
      }
    }

    const updated = items.find((c) => c.id === id);

    /* 본인 수정이면 고친 내용이 반영된 이번 달 꼬리물기를 함께 돌려준다 — 완료 화면의 공유 버튼이 바로 쓴다. */
    let tailText = "";
    if (!isAdmin) {
      try {
        tailText = await tailTextFor(items, updated.month);
      } catch (err) {
        tailText = "";
        console.error("[challenge] tail text failed:", err && err.name + ": " + err.message);
      }
    }

    return sendJson(req, res, 200, {
      ok: true,
      id: updated.id,
      month: updated.month,
      ...(isAdmin ? {} : { editToken: updated.editToken, tailText }),
      application: adminView(updated),
      counts: countsOf(items, updated.month)
    });
  }

  /* ---------- 삭제 (관리자 또는 본인 취소) ---------- */
  if (req.method === "DELETE") {
    if (!originOk(req)) {
      return sendJson(req, res, 403, { ok: false, code: "ORIGIN_NOT_ALLOWED", message: "허용되지 않은 곳에서 온 요청입니다." });
    }
    const body = initBody(req) || {};
    const isAdmin = tokenOk(req, body);
    const id = String(url.searchParams.get("id") || body.id || "").trim();
    if (!id) {
      return sendJson(req, res, 400, { ok: false, code: "ID_REQUIRED", message: "삭제할 신청 id 가 없습니다." });
    }

    const store = await readStore();
    if (!store.ok) {
      return sendJson(req, res, 503, { ok: false, code: "STORE_UNAVAILABLE", message: "신청서 저장소에 잠시 연결하지 못했습니다." });
    }
    const target = store.items.find((c) => c.id === id);
    if (!target) {
      return sendJson(req, res, 404, { ok: false, code: "NOT_FOUND", message: "이미 지워졌거나 없는 신청입니다." });
    }

    if (!isAdmin) {
      /* 본인 취소 — 신청할 때 받은 editToken(권장) 또는 신청서에 적은 연락처로 확인한다. */
      const ownerToken = String(body.editToken || "").trim();
      const ownerPhone = normalizePhone(body.phone || "");
      const tokenHit = sameSecret(ownerToken, target.editToken);
      const phoneHit = !!ownerPhone && normalizePhone(target.phone) === ownerPhone;
      if (!tokenHit && !phoneHit) {
        return sendJson(req, res, 403, {
          ok: false,
          code: "OWNER_ONLY",
          message: "본인 신청만 취소할 수 있습니다. 신청할 때 쓰신 연락처를 적어 주세요."
        });
      }
    }

    const items = store.items.filter((c) => c.id !== id);
    try {
      await writeStore(items, store.etag);
    } catch (err) {
      const again = await readStore();
      if (!again.ok) {
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "삭제가 끝나지 않았습니다." });
      }
      try {
        await writeStore(again.items.filter((c) => c.id !== id), null);
      } catch (err2) {
        return sendJson(req, res, 502, { ok: false, code: "SAVE_FAILED", message: "삭제가 끝나지 않았습니다." });
      }
    }

    /* 명단·누적(?people=1)은 신청 기록에서 그때그때 다시 만들므로, 이 건이 빠지면
       이번 달 명단에서도 함께 빠진다. 관리자가 손으로 고친 누적값은 사람별 값이라 건드리지 않는다. */
    return sendJson(req, res, 200, { ok: true, id, month: target.month, counts: countsOf(items, target.month) });
  }

  return sendJson(req, res, 405, {
    ok: false,
    code: "METHOD_NOT_ALLOWED",
    message: "GET·POST·PATCH·DELETE 로만 부를 수 있습니다."
  });
}
