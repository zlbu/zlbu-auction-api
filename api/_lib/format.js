/* 즐부 물건분석 API — 표시용 포맷터 (금액·면적·날짜) */

/** 45000(만원) → "4억 5,000만" */
export function formatWon(manwon) {
  const n = Number(manwon);
  if (!Number.isFinite(n) || n <= 0) return "";
  const eok = Math.floor(n / 10000);
  const man = Math.round(n % 10000);
  if (eok > 0 && man > 0) return `${eok}억 ${man.toLocaleString("ko-KR")}만`;
  if (eok > 0) return `${eok}억`;
  return `${man.toLocaleString("ko-KR")}만`;
}

/** "45,000" 또는 45000 → 45000 (만원 단위 숫자) */
export function parseWon(value) {
  if (value === null || value === undefined) return 0;
  const cleaned = String(value).replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/** 법원 자료처럼 '원' 단위로 오는 금액을 만원 단위로 바꾼다. */
export function wonToManwon(value) {
  const n = parseWon(value);
  if (!n) return 0;
  return n >= 1000000 ? Math.round(n / 10000) : n;
}

export function formatArea(sqm) {
  const n = Number(sqm);
  if (!Number.isFinite(n) || n <= 0) return "";
  return `${n.toFixed(2)}㎡`;
}

export function formatDate(y, m, d) {
  const yy = String(y || "").slice(-4);
  const mm = String(m || "").padStart(2, "0");
  const dd = String(d || "").padStart(2, "0");
  if (!yy || !monthOk(m) || !dayOk(d)) return "";
  return `${yy}-${mm}-${dd}`;
}

function monthOk(m) {
  const n = Number(m);
  return n >= 1 && n <= 12;
}
function dayOk(d) {
  const n = Number(d);
  return n >= 1 && n <= 31;
}

export function todaySeoul() {
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

/** YYYYMM 목록 (최근 n개월, 이번 달 포함) */
export function recentMonths(n, base = new Date()) {
  const shifted = new Date(base.getTime() + 9 * 3600 * 1000);
  const out = [];
  let y = shifted.getUTCFullYear();
  let m = shifted.getUTCMonth() + 1;
  for (let i = 0; i < n; i++) {
    out.push(`${y}${String(m).padStart(2, "0")}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

/** "2026-12-04" → "2026.12.04" */
export function dotDate(iso) {
  return iso ? String(iso).replace(/-/g, ".") : "";
}
