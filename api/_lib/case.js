/* 즐부 물건분석 API — 사건번호 정규화 (타경번호 / 주소 판별 공용) */

/** "2025 타경 6271" / "2025-6271" / "2025타경6271" / "6271" → "2025타경6271" (실패 시 "") */
export function normalizeCaseNo(input) {
  const compact = String(input || "").replace(/\s+/g, "");
  const m = compact.match(/(20\d{2})\D*?(?:타경|경매|타)?\D*?(\d{1,7})/);
  if (!m) return "";
  return `${m[1]}타경${String(Number(m[2]))}`;
}

/**
 * "2024타경6934-2" · "2024타경6934(2)" · "2024타경6934 물건2" · "2024타경6934 물건번호 2번" · "2024타경6934 2번"
 * 처럼 뒤에 붙은 물건번호를 떼어 낸다.
 * 접미사가 없으면 itemNo 는 0. (analyze/property/track 이 같은 규칙을 쓴다)
 */
export function splitItemSuffix(input) {
  const s = String(input == null ? "" : input)
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .trim();
  if (!s) return { caseNo: s, itemNo: 0 };

  /* 사건번호가 이미 확실한 앞부분일 때만 접미사를 물건번호로 본다
     — "2025-57285" 의 -57285 를 물건번호로 잘못 떼지 않도록 */
  const sureEnough = (base) =>
    /타\s*경/.test(base) || /^(19|20)\d{2}\D+\d+/.test(base.replace(/\s+/g, "")) || base.replace(/\D/g, "").length >= 7;

  let m = s.match(/^(.*?)\s*물건\s*번?호?\s*[-–_#·]?\s*(\d{1,3})\s*번?$/);
  if (m && m[1] && sureEnough(m[1])) return { caseNo: m[1].trim(), itemNo: parseInt(m[2], 10) || 0 };

  m = s.match(/^(.*?[\d타경\)\]])\s*[\(\[]\s*(\d{1,3})\s*[\)\]]\s*$/);
  if (m && sureEnough(m[1])) return { caseNo: m[1].trim(), itemNo: parseInt(m[2], 10) || 0 };

  m = s.match(/^(.*?[\d타경])\s*[-–_#·]\s*(\d{1,3})\s*번?$/);
  if (m && sureEnough(m[1])) return { caseNo: m[1].trim(), itemNo: parseInt(m[2], 10) || 0 };

  return { caseNo: s, itemNo: 0 };
}

/** 입력이 타경번호로 읽히는지 (숫자만 있는 값은 주소일 수 있으므로 7자리 이상만 인정) */
export function looksLikeCaseNo(input) {
  const raw = String(input || "").trim();
  if (!raw) return false;
  if (/타\s*경/.test(raw)) return Boolean(normalizeCaseNo(raw));
  if (/^(19|20)\d{2}[-_ ]?\d{1,7}$/.test(raw.replace(/\s+/g, ""))) return true;
  return false;
}
