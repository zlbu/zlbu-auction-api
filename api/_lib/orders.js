/* 즐부 전자책 — 주문 기록 (Vercel Blob 비공개 스토어)
 *
 * 페이앱 웹훅(/api/payapp-feedback)이 결제 상태를, 복귀 처리(/api/book-return)가
 * 확인 결과를 남긴다. 브라우저가 결제 정보 없이 돌아온 경우(returnurl 이 GET 으로
 * 도착하는 등)에도 이 기록으로 다운로드 토큰을 만들 수 있다.
 *
 * 스토어는 응원 댓글과 같은 비공개 스토어(BLOB_READ_WRITE_TOKEN). 파일 하나가 주문 하나라
 * 읽고-고쳐-쓰기 경합이 없다. Blob 이 없거나 실패해도 결제 흐름은 멈추지 않는다.
 *
 * kind: "support" 인 기록은 support/orders/ 아래에 따로 남는다 — 응원 결제 금액을
 *       서버가 확인하는 근거(/api/payapp?check=주문번호)로만 쓴다.
 */

const PREFIX = "books/orders/";
const SUPPORT_PREFIX = "support/orders/";

/* 전자책 주문(books)과 응원 결제(support)를 같은 방식으로 남긴다.
   support 기록은 결제 뒤 돌아온 브라우저의 금액을 서버가 확인하는 근거가 된다. */
function prefixFor(kind) {
  return kind === "support" ? SUPPORT_PREFIX : PREFIX;
}

let modPromise = null;
async function blob() {
  if (!modPromise) {
    modPromise = import("@vercel/blob").catch(() => null);
  }
  const m = await modPromise;
  return m && typeof m.put === "function" ? m : null;
}

export function ordersReady() {
  return !!String(process.env.BLOB_READ_WRITE_TOKEN || "").trim();
}

function validId(orderId) {
  return /^[a-zA-Z0-9_-]{6,64}$/.test(String(orderId || "").trim());
}

/* 주문 하나를 남긴다. 같은 주문번호의 기록이 이미 있으면 그 위에 덮어쓴다 —
 * 결제요청 때 적어 둔 구매자 이름·이메일을 웹훅·복귀 처리(결제완료)가 지우지 않도록
 * 먼저 읽어 합친 뒤 쓴다. (파일 하나 = 주문 하나라 읽고-고쳐-쓰기 경합이 없다) */
export async function saveOrder(rec) {
  const orderId = String((rec && rec.orderId) || "").trim();
  if (!ordersReady() || !validId(orderId)) return false;
  const m = await blob();
  if (!m) return false;
  let prev = null;
  try {
    prev = await loadOrder(orderId, rec && rec.kind);
  } catch (e) {
    prev = null;
  }
  try {
    const body = { ...(prev || {}), ...rec, savedAt: new Date().toISOString() };
    await m.put(prefixFor(rec && rec.kind) + orderId + ".json", JSON.stringify(body), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json"
    });
    return true;
  } catch (e) {
    console.error("[books-orders] save failed", orderId, String(e && e.message));
    return false;
  }
}

export async function loadOrder(orderId, kind) {
  if (!ordersReady() || !validId(orderId)) return null;
  const m = await blob();
  if (!m) return null;
  try {
    const r = await m.get(prefixFor(kind) + String(orderId).trim() + ".json", { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return null;
    const text = await new Response(r.stream).text();
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}
