/* 즐부 허브 — 인테리어 업체 1곳 추천 API
 *
 *   GET /api/interior-vendor?sido=서울&sigungu=송파구&trade=도배&index=0
 *   GET /api/interior-vendor?address=서울 송파구 석촌동 12-3&trade=철거&index=2
 *   GET /api/interior-vendor                     → 준비 상태(업체 연락처는 내보내지 않는다)
 *
 * 이 함수는 읽기 전용이다. 업체DB 적재는 api/_lib/interior-seed.js 참고.
 *
 *   응답: { ok, query, region, matchLevel, matchedCount, total, index, order, next,
 *           hasMore, vendor:{ key, name, trade, sido, sigungu, address, phone, display } }
 *
 * 지역 매칭 순서: ① 시/도 + 시/군/구 + 공종 → ② 시/도 + 공종 → ③ 전국 공종 후보.
 * 한 번에 업체 1곳만 내려 준다 — 전체 명단은 내보내지 않는다.
 * 명단은 Vercel Blob 비공개 스토어(interior/vendors.json)에만 있고 저장소에는 없다.
 */

import { handlePreflight, sendJson } from "./_lib/http.js";
import {
  loadInteriorData,
  normalizeSido,
  normalizeSigungu,
  parseAddress,
  pickPool
} from "./_lib/interior-data.js";

function displayPhone(phone) {
  const raw = String(phone || "").replace(/\s+/g, "");
  if (raw.indexOf("-") !== -1) return raw;
  const d = raw.replace(/\D/g, "");
  if (d.length === 11) return d.slice(0, 3) + "-" + d.slice(3, 7) + "-" + d.slice(7);
  if (d.length === 10) return d.slice(0, 3) + "-" + d.slice(3, 6) + "-" + d.slice(6);
  if (d.length === 8) return d.slice(0, 4) + "-" + d.slice(4);
  return raw;
}

function allowedOrigin(origin) {
  return (
    !origin ||
    origin === "https://zlbu.kr" ||
    origin === "https://www.zlbu.kr" ||
    /^https:\/\/(?:www\.)?zlbu\.kr$/i.test(origin) ||
    origin === "https://zlbu.github.io" ||
    /^https:\/\/zlbu[a-z0-9-]*\.github\.io$/i.test(origin) ||
    /^https?:\/\/localhost(:\d+)?$/i.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/i.test(origin)
  );
}

const MATCH_LABEL = {
  1: "물건지 구·시 단위에서 찾았습니다",
  2: "물건지 시/도 단위에서 찾았습니다",
  3: "물건지 지역 후보가 없어 전국에서 찾았습니다",
  4: "해당 공종 자료가 없어 지역만으로 찾았습니다"
};

const LEVEL_NAME = { 1: "시·군·구", 2: "시/도", 3: "전국", 4: "지역" };

export default async function handler(req, res) {
  if (handlePreflight(req, res)) return;

  /* 업체DB 적재(POST)는 api/_lib/interior-seed.js 에 있고 배포에서는 빠져 있다 —
     공개 쓰기 경로를 남기지 않는다. 데이터를 새로 올릴 때만 그 파일을 잠깐 물린다. */
  if (req.method !== "GET") {
    return sendJson(req, res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 으로 불러 주세요." });
  }

  const origin = String(req.headers.origin || "");
  if (!allowedOrigin(origin)) {
    return sendJson(req, res, 403, { ok: false, code: "ORIGIN_NOT_ALLOWED", message: "허용되지 않은 곳에서 온 요청입니다." });
  }

  let data;
  try {
    data = await loadInteriorData();
  } catch (err) {
    console.error("[interior-vendor] data load failed:", err && (err.name + ": " + err.message));
    return sendJson(req, res, 503, {
      ok: false,
      code: "NO_DATA",
      message: "인테리어 업체 자료를 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요."
    });
  }

  const q = req.query || {};

  const address = String(q.address || "").trim();
  const parsed = address ? parseAddress(address) : { sido: "", sigungu: "" };

  const sido = normalizeSido(q.sido) || parsed.sido;
  const sigungu = normalizeSigungu(q.sigungu) || parsed.sigungu;
  const tradeAsked = String(q.trade || "").trim();

  /* 점검용 — 무엇이 준비되어 있는지만 알려 주고 연락처는 내보내지 않는다. */
  if (!sido && !sigungu && !address && !tradeAsked) {
    return sendJson(req, res, 200, {
      ok: true,
      service: "zlbu-interior-vendor",
      ready: true,
      version: data.version,
      total: data.rows.length,
      trades: data.trades,
      sidos: data.sidos
    });
  }

  const { pool, matchLevel, trades } = pickPool(data, { sido, sigungu, trade: tradeAsked });
  const total = pool.length;

  if (!total) {
    return sendJson(req, res, 404, { ok: false, code: "NO_MATCH", message: "조건에 맞는 업체가 없습니다." });
  }

  const exclude = String(q.exclude || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const asked = Number(String(q.index == null ? "0" : q.index).replace(/[^\d-]/g, ""));
  let index = Number.isFinite(asked) ? ((Math.trunc(asked) % total) + total) % total : 0;

  /* exclude 가 오면 그 업체들을 건너뛰고 첫 후보를 고른다(모두 제외되면 순환). */
  if (exclude.length) {
    for (let step = 0; step < total; step++) {
      const cand = (index + step) % total;
      if (exclude.indexOf(pool[cand].key) === -1) {
        index = cand;
        break;
      }
    }
  }

  const row = pool[index];
  const regionText = [row.sido, row.sigungu === "-" ? "" : row.sigungu].filter(Boolean).join(" ");
  const tradeLabel = trades && trades.length ? trades.join("·") : "전체 공종";

  return sendJson(req, res, 200, {
    ok: true,
    query: { address, sido, sigungu, trade: tradeAsked || "전체" },
    region: { sido: row.sido, sigungu: row.sigungu, text: regionText },
    tradeLabel,
    matchLevel,
    matchName: LEVEL_NAME[matchLevel] || "",
    matchNote: MATCH_LABEL[matchLevel] || "",
    matchedCount: total,
    total,
    index,
    order: index + 1,
    next: total > 1 ? (index + 1) % total : 0,
    hasMore: total > 1,
    vendor: {
      key: row.key,
      name: row.name,
      trade: row.trade,
      sido: row.sido,
      sigungu: row.sigungu,
      address: row.address,
      phone: row.phone,
      display: displayPhone(row.phone),
      region: regionText
    }
  });
}
