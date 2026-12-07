/* 즐부 물건분석 API — 사건번호 정규화 (타경번호 / 주소 판별 공용) */

/** "2025 타경 6271" / "2025-6271" / "2025타경6271" / "6271" → "2025타경6271" (실패 시 "") */
export function normalizeCaseNo(input) {
  const compact = String(input || "").replace(/\s+/g, "");
  const m = compact.match(/(20\d{2})\D*?(?:타경|경매|타)?\D*?(\d{1,7})/);
  if (!m) return "";
  return `${m[1]}타경${String(Number(m[2]))}`;
}

/** 입력이 타경번호로 읽히는지 (숫자만 있는 값은 주소일 수 있으므로 7자리 이상만 인정) */
export function looksLikeCaseNo(input) {
  const raw = String(input || "").trim();
  if (!raw) return false;
  if (/타\s*경/.test(raw)) return Boolean(normalizeCaseNo(raw));
  if (/^(19|20)\d{2}[-_ ]?\d{1,7}$/.test(raw.replace(/\s+/g, ""))) return true;
  return false;
}
