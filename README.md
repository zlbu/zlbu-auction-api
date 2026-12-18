# 즐부 물건분석 API (`zlbu-auction-api`)

즐부 허브 `물건분석` 탭이 **타경번호 하나로** 아래를 조회할 수 있게 하는 무료 중계 서버입니다.

- 대법원 법원경매정보: 법원·주소·감정가·최저가·매각기일·유찰 횟수·이해관계인
- 국토교통부 아파트 매매 실거래가(공공데이터포털): 최근 실거래가, 최근 1년 거래량
- 주변 50km 유사면적 평균 거래가, 최근 6개월 월평균 거래량

Vercel Node.js 서버리스 · 서울 리전(`icn1`) · 무료(Hobby) 플랜.
프로덕션: **https://zlbu-auction-api.vercel.app**

## 엔드포인트

| 경로 | 설명 |
| --- | --- |
| `GET /api/analyze?caseNo=2025타경6271&court=부산지법 동부지원` | 물건분석 리포트(JSON) |
| `GET /api/analyze?kind=gongmae&q=송파구` | **온비드 공매 물건 검색**(목록: 감정가·최저입찰가·입찰기간·용도·처분방식·유찰) |
| `GET /api/analyze?kind=gongmae&no=2024-0100-008372` | **온비드 공매 물건분석**(경매와 같은 8항목 + 공매 권리포인트) |
| `GET /api/analyze?kind=gongmae&probe=1` | 온비드 연동 점검(키·목록·상세 상태, 비밀값 없음) |
| `GET /api/property?q=2025타경6271&court=부산지법 동부지원` | 대출상담 서식용 기본 부동산 표시(면적·준공·세대수) + 최근 3개월 실거래 + KB시세 |
| `GET /api/property?q=남양주시 호평동 호평파라곤` | 주소/단지명으로 위와 같은 조회 |
| `GET /api/analyze?kind=track&caseNo=2025타경57285&court=…&after=2026-11-03&price=3200` | **낙찰 후 물건 추적** — 같은 단지·평형·층의 국토부 매매·전월세 실거래(검산도표가 사용) |
| `GET /api/trades?lawdCd=26350&ym=202611` | 실거래가 원본 확인용 |
| `GET /api/probe?caseNo=...&court=...` | 외부 연동 진단(공공데이터 키·대법원 접속) — Hobby 함수 12개 제한 때문에 `/api/trades?probe=1` 로 rewrite 되어 같은 함수가 처리 |
| `POST /api/payapp` | 페이앱 결제창 링크(`payurl`) 발급 — 즐부 허브 후원·책 구매 |
| `POST /api/payapp-feedback` | 페이앱 결제 결과 웹훅(`linkval` 검증 후 `SUCCESS` 응답) |
| `GET/POST/DELETE /api/support-comments` | 즐부 응원 페이지의 응원 댓글(방명록) — 조회·작성·관리자 삭제 |
| `GET/POST/PATCH/DELETE /api/challenge` | 물건검색 챌린지 신청 접수·공개 집계·관리자 목록/입완·검산 토글/삭제 |
| `GET /api/interior-vendor` | 인테리어 문의 — 물건지 지역·공종에 맞는 업체 **1곳**만 반환 |
| `POST /api/book-return` · `GET /api/book-download` | 전자책 결제 확인 → 다운로드 토큰 → PDF(암호문 보관) |
| `GET /api/auth/status` | 카카오·구글 로그인 사용 가능 여부(허브가 버튼을 열 때) |
| `GET /api/auth/kakao` · `GET /api/auth/kakao/callback` | 카카오 간편 로그인 시작·복귀(302 → 허브) |
| `GET /api/auth/google` · `GET /api/auth/google/callback` | 구글 간편 로그인 시작·복귀(302 → 허브) |
| `GET /api/auth/me` | 지금 세션의 프로필(`Authorization: Bearer <토큰>`) |
| `GET/POST /api/auth/sync` | 찜·메모 등 기기 동기화 — 키별 최신 시각 승리 병합 |
| `POST /api/auth/logout` | (토큰은 브라우저가 지운다) 확인 응답 |
| `GET /api/auth/stats` | 관리자 — 회원 수·최근 로그인·동기화 문서(`X-Admin-Token`) |

### `/api/analyze?kind=gongmae` — 온비드 공매

즐부 허브 물건분석의 **「온비드 공매」 모드**가 씁니다. Vercel Hobby 함수 12개 한도 때문에 새 함수를
만들지 않고 `/api/analyze` 안에서 `kind=gongmae` 로 갈라집니다.

```
GET  /api/analyze?kind=gongmae&q=송파구            → { ok, mode:"search", items:[…], total }
GET  /api/analyze?kind=gongmae&q=2024-0100-008372  → { ok, mode:"detail", item:{…}, meta:{…} }
GET  /api/analyze?kind=gongmae&no=2024-0100-008372&pbctCdtnNo=6080291
POST /api/analyze { kind:"gongmae", no:"2024-0100-008372", pbctCdtnNo, hint:{raw:{…}} }
GET  /api/analyze?kind=gongmae&probe=1             → 키·목록·상세 점검
```

- 데이터: 공공데이터포털 · 한국자산관리공사 「차세대 온비드」
  - 목록 `https://apis.data.go.kr/B010003/OnbidRlstListSrvc2/getRlstCltrList2`
  - 상세 `https://apis.data.go.kr/B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2`
- 검색은 ① 물건명 부분일치 → ② 검색어가 `~구/시/군/동`이면 소재지 조건, 각각 수의계약 불가(N)·가능(Y) 순으로 시도합니다.
- 카드의 4~7번(국토부 실거래·거래량·주변 시세)은 `api/_lib/pricing.js` 가 계산하며, 경매 물건분석과 같은 규칙(단지명 → 지번 → 법정동+유사면적)을 씁니다.
- 공매 특유 항목: 공매보증금, 배분요구종기, 인도·인수 책임, 점유관계, 지분(alcYn), 일괄입찰, 정정여부, 의뢰·공고기관,
  재산유형(압류재산·국유재산·수탁재산 …), 처분방식(매각·임대), 회차·유찰 횟수. 값이 없으면 비워 두고 `meta.warnings` 에 이유를 남깁니다.
- 상세 응답의 필드명이 문서와 달라도 버티도록 이름 패턴으로 찾습니다(`deepFind`). 상세가 비면 화면이 보낸 목록 값(`hint.raw`)으로 채웁니다.
- **필요한 활용신청**: 공공데이터포털에서 「차세대 온비드 부동산 물건목록 조회서비스」와 「부동산 물건상세 조회서비스」.
  신청하지 않은 키는 게이트웨이가 `30 SERVICE_KEY_IS_NOT_REGISTERED` 로 거절하고, 응답은 `code:"KEY_NOT_REGISTERED"` 입니다(화면은 신청 링크를 띄웁니다).
  인증키는 `ONBID_SERVICE_KEY` 가 있으면 그것을, 없으면 기존 `DATA_GO_KR_SERVICE_KEY` 를 씁니다(같은 포털 일반 인증키).

### 응답(공매 요약)

```json
{"ok":true,"mode":"detail","item":{"kind":"gongmae","caseNo":"2024-0100-008372",
 "court":"온비드 공매 · 기타일반재산","name":"105호 근린생활시설","status":"입찰준비중 · 유찰 7회",
 "address":{"lot":"서울특별시 서대문구 창천동 72-22 …","area":"36.68㎡"},
 "rights":{"deposit":"9,530만","assume":"인도·인수 책임 매수자",…},
 "appraisal":{"value":"15억 1,000만","minPrice":"9억 5,309만","rate":"63%"},
 "gongmae":{"cltrMngNo":"2024-0100-008372","propertyType":"기타일반재산","allocationDeadline":"2021.05.17",
             "delivery":"매수자","failedCount":7,"bidStart":"2026.11.02 14:00","onbidUrl":"https://www.onbid.co.kr/…"}},
 "meta":{"source":"온비드 + 국토교통부 아파트 매매 실거래가","warnings":[]}}
```

| 환경변수 | 필수 | 설명 |
| --- | --- | --- |
| `ONBID_SERVICE_KEY` | - | 온비드 전용 키(있으면 우선). 없으면 `DATA_GO_KR_SERVICE_KEY` 사용 |

### `/api/analyze` 파라미터

| 이름 | 필수 | 예 | 설명 |
| --- | --- | --- | --- |
| `caseNo` | O | `2025타경6271` | 띄어쓰기·기호 무관(`2025 타경 6271` 가능) |
| `court` | 권장 | `부산지법 동부지원` | 줄임말 허용(`부산지법`, `광주지법 순천지원`, `서울중앙지법`) 또는 법원코드 `B000412` |
| `address` | - | `부산 해운대구 반여동 105동` | 대법원 조회 실패 시 실거래 계산용 |
| `aptName` | - | `해운대더샵센텀그린` | 단지명 매칭 정확도 향상 |
| `area` | - | `84.94` | 전용면적(㎡). 없으면 같은 단지 실거래의 대표면적을 사용 |
| `nearby=0` | - | | 주변 시세 계산 생략(빠름) |
| `debug=1` | - | | 대법원 원본 응답 포함 |


### 물건 종류별 실거래(4~7번) — `api/_lib/rtms-types.js`

물건분석 카드의 4~7번은 **법원 물건용도**에 맞는 국토부 실거래 데이터셋으로 계산합니다
(`useName`: 아파트 / 연립·다세대 / 단독주택 / 상가·업무용 / 오피스텔 / 토지).

| 물건 용도 | 데이터셋 | 오퍼레이션 | 활용신청(공공데이터포털) |
| --- | --- | --- | --- |
| 아파트 | 아파트 매매 | `RTMSDataSvcAptTradeDev` | 승인됨(현 키) |
| 연립·다세대 | 연립다세대 매매 | `RTMSDataSvcRHTrade` | **필요** · https://www.data.go.kr/data/15126467/openapi.do |
| 오피스텔 | 오피스텔 매매 | `RTMSDataSvcOffiTrade` | **필요** · https://www.data.go.kr/data/15126464/openapi.do |
| 단독주택 | 단독/다가구 매매 | `RTMSDataSvcSHTrade` | **필요** · https://www.data.go.kr/data/15126465/openapi.do |
| 상가·업무용·공장 | 상업업무용 매매 | `RTMSDataSvcNrgTrade` | **필요** · https://www.data.go.kr/data/15126463/openapi.do |
| 토지 | 토지 매매 | `RTMSDataSvcLandTrade` | **필요** · https://www.data.go.kr/data/15126466/openapi.do |

- 활용신청은 모두 **자동승인**이다. 같은 포털 일반 인증키(`DATA_GO_KR_SERVICE_KEY`)로 신청만 하면
  바로 조회되고, 승인 전에는 게이트웨이가 `SERVICE_KEY_IS_NOT_REGISTERED`(30)로 거절한다.
- 승인 전이어도 화면이 비지 않게: 같은 유형 거래는 **0건으로 단정하지 않고**
  `item.market.typeUnavailable`·`needApply{label,url}` 로 이유와 신청 링크를 내려주고,
  6·7번(주변 시세·거래량)은 **아파트 매매 실거래로 계산**해 `fallbackNote` 로 밝힌다.
- 응답 `item.market` = `{kind,label,unit,dataset,datasetLabel,typeMatched,nearbyDataset,nearbyLabel,note,fallback,fallbackNote,typeUnavailable,needApply}`
- 점검: `GET /api/probe?lawdCd=46770&ym=202611` → `datasets.{apt,rh,offi,sh,nrg,land}` 에
  각 데이터셋의 `ok/code/count/sample` 이 나온다(키 승인 상태 확인용).

### 응답(요약)

```json
{"ok":true,"item":{"caseNo":"2026타경10253","court":"부산지방법원","name":"미주비치아파트",
"status":"유찰 1회 · 매각기일 2026.12.11 10:00",
"address":{"road":"부산광역시 영도구 일산봉로 62 (청학동,미주비치아파트)",
           "lot":"부산광역시 영도구 청학동 69-83 미주비치아파트 101동 16층1609호",
           "building":"미주비치아파트 101동 16층1609호","area":"59.95㎡ (실거래 기준)"},
"rights":{"base":"가압류권자 있음, 근저당권자 있음, 배당요구권자 있음","baseNote":"...",
          "deposit":"1,057만","depositNote":"매수신청보증금(최저가의 10%) ...","assume":"","assumeNote":"..."},
"appraisal":{"value":"1억 5,100만","minPrice":"1억 570만","rate":"70%"},
"trades":[{"date":"2026-10-25","price":"1억 1,300만","area":"59.95㎡","floor":16}],
"volume12m":8,
"nearby":{"avg":"3억 8,259만","count":587,"scope":"반경 50km 내 최근접 6개 시군구(...) · 최근 6개월 · 유사면적 48~72㎡"},
"nearbyVolume":{"avg":97.8,"months":6,"total":587},
"registry":["청구금액 1억 175만 (법원 자료)","..."],"updatedAt":"2026-12-06"},
"meta":{"regionName":"부산광역시 영도구","tradeScope":"부산광역시 영도구 · 단지명 기준",
        "courtError":null,"courtLink":"https://www.courtauction.go.kr/...","warnings":[]}}
```

조회 실패 시에는 `ok:true`(HTTP 200)이지만 `meta.courtError`에 `NOT_FOUND` / `COURT_NOT_FOUND` / `IP_BLOCKED` 등이 담깁니다.

## 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `DATA_GO_KR_SERVICE_KEY` | O | 공공데이터포털 '국토교통부_아파트 매매 실거래가 상세 자료' 일반 인증키(Decoding) |
| `PAYAPP_USERID` | 결제 시 O | 페이앱 판매자 아이디(`zlbuzlbu`) |
| `PAYAPP_LINKKEY` | - | 페이앱 연동 KEY(웹훅 검증용, 서버에만 보관) |
| `PAYAPP_LINKVAL` | 웹훅 시 O | 페이앱 연동 VALUE(`/api/payapp-feedback` 이 대조) |
| `BOOK_KEY` | 권장 | 다운로드 토큰 서명 + PDF 복호화 열쇠. 없으면 저장소에 공개된 기본값(보호 약함) |
| `GOOGLE_PLAY_SA_B64` | 앱 결제 시 O | 구글 플레이 구매 확인용 서비스 계정 JSON(base64) |
| `LOAN_AGENTS_B64` | 대출상담 O | 담당 대출상담사 명단(지역별 이름·전화·비고). JSON 을 gzip 압축한 뒤 base64 로 인코딩한 값 — 저장소에는 두지 않는다. |
| `INTERIOR_VENDORS_B64` | - | 인테리어 업체DB 비상용. Vercel Blob(`interior/vendors.json`)을 못 읽을 때만 쓴다. 같은 방식(gzip+base64)이다. |
| `SUPPORT_ADMIN_TOKEN` | - | 응원 댓글 삭제 비밀값. 없으면 `zlbu`(support.html 의 `?admin=zlbu` 화면과 같은 값). |
| `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` | 응원 댓글·챌린지 신청·로그인 동기화 O | Vercel Blob 스토어 `zlbu-support`(비공개, icn1) 연결 시 자동 생성. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | 구글 로그인 O | Google Cloud `zlbu-hub` 프로젝트의 OAuth 웹 클라이언트 |
| `KAKAO_CLIENT_ID` / `KAKAO_CLIENT_SECRET` | 카카오 로그인 O | Kakao Developers 앱 `즐부 허브`(1693270)의 REST API 키·클라이언트 시크릿(카카오 로그인용) |
| `AUTH_SECRET` | 로그인 O | 세션 토큰 서명 열쇠(32바이트 이상 난수). 바꾸면 기존 로그인이 모두 풀린다 |
| `ADMIN_TOKEN` | - | `/api/auth/stats`(회원 수) 열쇠 |
| `HUB_URL` | - | 로그인 후 돌아갈 허브 주소(기본 `https://zlbu.kr/`) |

Vercel 대시보드 → Project → Settings → Environment Variables 에서 설정합니다. 키를 바꾸면 재배포해야 반영됩니다.

### `/api/loan-agent` — 담당 대출상담사 1명

즐부 허브 대출상담 카드가 씁니다. **한 번에 한 명만** 돌려주고 전체 명단은 내보내지 않습니다.

```
GET /api/loan-agent?region=서울/수도권&index=0
GET /api/loan-agent?address=서울 송파구 석촌동&index=2
GET /api/loan-agent            → { ok, ready, version, regions, total } 점검용(연락처 없음)
```

응답: `{ ok, region, total, index, order, next, fallback, agent:{ name, phone, display, note } }`

- `index` 는 지역 인원수로 감겨 돕니다(클릭할 때마다 `next` 로 넘기면 지역 안에서 순환).
- `region` 이 없거나 모르는 값이면 `address` 에서 지역을 판독하고, 그래도 못 찾으면 서울/수도권(`fallback:true`).
- 허용 Origin(즐부 페이지·로컬)이 아닌 브라우저 요청은 403 — 다른 사이트가 명단을 긁어 가지 못합니다.
- 캐시하지 않습니다(`Cache-Control: no-store`).

### `/api/interior-vendor` — 인테리어 업체 1곳

즐부 허브 「인테리어 문의」 카드가 씁니다. **한 번에 한 곳만** 돌려주고 전체 명단은 내보내지 않습니다.

```
GET /api/interior-vendor?sido=서울&sigungu=송파구&trade=도배&index=0
GET /api/interior-vendor?address=서울 송파구 석촌동 12-3&trade=철거&index=2
GET /api/interior-vendor?address=경기 남양주시 호평동&trade=도배/장판
GET /api/interior-vendor            → { ok, ready, total, trades, sidos } 점검용(연락처 없음)
```

응답: `{ ok, query, region, tradeLabel, matchLevel, matchName, matchNote, matchedCount, total, index, order, next, hasMore, vendor:{ key, name, trade, sido, sigungu, address, phone, display, region } }`

- 지역 매칭 순서: ① 시/도 + 시/군/구 + 공종 → ② 시/도 + 공종 → ③ 전국 공종 후보. `matchLevel` 이 1/2/3(4는 공종 자료 없음 → 지역만).
- `address` 는 `서울특별시 강남구 …`처럼 정식 명칭도 읽습니다. `sido`·`sigungu` 를 직접 줘도 됩니다.
- `trade` 는 `전체`/빈 값이면 모든 공종. `샤시`·`창호`·`전기`·`배관`·`벽지` 같은 말도 DB 공종으로 옮겨 찾습니다. `도배/장판` 처럼 두 공종을 함께 볼 수 있습니다.
- `index` 는 후보 수로 감겨 돕니다(업체 바꾸기 = `next`). `exclude=업체명|전화번호,…` 로 이미 본 업체를 건너뛸 수도 있습니다.
- 명단 보관: Vercel Blob 비공개 스토어의 `interior/vendors.json`(gzip) — 함수가 서버 메모리에 10분 캐시합니다. 저장소에는 전화번호가 있는 DB 를 두지 않습니다.
- 적재: 함수는 **읽기 전용**입니다. 데이터를 새로 올릴 때만 `api/_lib/interior-seed.js` 의 `seed()` 를 `api/interior-vendor.js` 에 잠깐 물려 배포하고 `node scripts/seed-interior-vendors.mjs <vendors.json.gz>` 를 실행한 뒤 다시 뺍니다(공개 쓰기 경로를 남기지 않음).
- 허용 Origin 이 아닌 브라우저 요청은 403, `Cache-Control: no-store`.

### `/api/payapp` — 페이앱 결제창 만들기

```
POST /api/payapp
Content-Type: application/json

{ "goodname": "즐부 콘텐츠·도구 응원 패스", "price": 10000,
  "phone": "01012345678", "email": "a@b.c", "method": "card",
  "memo": "응원", "source": "support" }
```

| 필드 | 필수 | 설명 |
| --- | --- | --- |
| `price` | O | 1,000~1,000,000원 |
| `phone` | O | 구매자 휴대폰(`01012345678`) — 페이앱 필수값 |
| `goodname` | - | 기본 `즐부 콘텐츠·도구 응원 패스` |
| `method` | - | `card`·`kakaopay`·`naverpay`·`tosspay`·`phone`·`rbank`·`smilepay`·`payco` (빈 값이면 판매자 설정 전체) |
| `email` | - | 영수증 받을 메일 |
| `ret` | - | 결제 후 돌아갈 주소(`https://zlbu.kr/...`·옛 `https://zlbu.github.io/zlbu/...` 만 허용) |

응답: `{ ok:true, payurl, qrurl, mul_no, orderId, goodname, price, method }`
실패: `{ ok:false, code, message }` — 페이앱이 준 사유를 `message` 에 담는다(예: `결제수단이 존재하지 않습니다`).

`GET /api/payapp` 은 키가 서버에 들어왔는지만 알려 주는 점검용이다(비밀값은 내보내지 않음).

### `/api/payapp-feedback` — 결제 결과 웹훅

페이앱이 `application/x-www-form-urlencoded` 로 POST 한다. `linkval`(과 `userid`)이 환경변수와 같을 때만
로그를 남기고 본문 `SUCCESS` 로 답한다. 다르면 403 `FORBIDDEN`. DB 는 두지 않으므로 매출·정산의 원본은
페이앱 판매자 관리 사이트의 거래내역이다. 로그는 Vercel → Logs 에서 `[payapp-feedback]` 로 찾는다.

### `/api/support-comments` — 응원 댓글(방명록)

```
GET    /api/support-comments?limit=30
POST   /api/support-comments   { "name": "닉네임", "amount": 10000, "message": "응원 한 마디" }
DELETE /api/support-comments?id=c...    헤더 x-admin-token: <SUPPORT_ADMIN_TOKEN>
```

- 저장소는 **Vercel Blob** 비공개 스토어(`zlbu-support`, icn1)의 `support/comments.json` 한 파일이다.
  매번 읽어 고쳐 쓰되 `ifMatch`(ETag)로 동시 저장을 조정하고, 실패하면 한 번 다시 읽어 합친다. 최근 300개만 남긴다.
- `amount` 는 0(응원만) 또는 1,000~1,000,000원. 화면에서는 닉네임 옆 금색 배지로 보여 준다.
- 빈 메시지 거절, 닉네임 20자·메시지 300자 제한, 꺾쇠괄호 제거, 같은 IP 15초 쿨다운, 허니팟(`hp`) 칸.
- 삭제 비밀값은 `SUPPORT_ADMIN_TOKEN`(없으면 `zlbu`). 응답·오류는 `{ ok, code, message }` 형식.

### `/api/challenge` — 물건검색 챌린지 신청서

즐부 허브 `challenge.html` 이 씁니다. Vercel Hobby 플랜의 배포당 함수 12개 한도 때문에
새 함수 파일을 만들지 않고, `vercel.json` 의 rewrite 로 `/api/challenge` → `/api/support-comments?api=challenge`
에 연결합니다(받는 쪽이 `api/_lib/challenge.js` 로 넘깁니다).

```
POST   /api/challenge  { kind, round?, name, phone, teatime?, finisher?, memo?, hp? }
GET    /api/challenge                    공개 — 익명 집계만
GET    /api/challenge?check=1&nickname=정기철   완주 점검 (네이버 카페 실시간, 5분 캐시)
GET    /api/challenge?admin=1&month=2026-12&kind=&q=   관리자 — 목록 (헤더 x-admin-token)
PATCH  /api/challenge  { id, depositChecked?, chartChecked?, adminNote? }
DELETE /api/challenge?id=ch...
PUT    /api/challenge?hall=1  { hall:["행부",…], hallAlias?:[["행부","심미옥"],…] }
                                관리자 — 명예의 전당 명단(bands 제외용) 갈아 끼우기
```

- **완주 점검** (`?check=1&nickname=`): 네이버 카페 「즐기는 부자들」(clubid `31033974`)의
  물건검색 게시판(`menuId=21`)과 최종 검산도표 게시판(`menuId=28`)을 공개 목록 API로 읽어,
  요청한 닉네임 **한 명**의 월별 글 수와 검산도표 등록 여부만 돌려줍니다 — 남의 명단·글 수는 돌려주지 않습니다.
  판정은 15건 이상 + 검산도표 = `완주`(지속 3만·24회 이상 무료, 중단 환급 가능),
  글은 있는데 모자람 = `진행중`(재도전 10만), 글 없음 = `신규`(재도전 10만). 신청서 저장 시 이 결과도 `cafe` 로 함께 남습니다.
  월별 게시판은 5분 메모리 캐시(최대 25쪽·12초 예산).
- **월 정산**(`ledger`): 기존 완주자 입금 · 신규·재도전 입금 · 티타임만 입금 · 중단 환급(1인 7만 원) · 실수익금을 월별·전체로 계산합니다.
- **인원별 누적**(`people`): 이름+연락처로 묶어 신청 횟수·완주(검산도표 완료) 횟수·최근 월/회차 — 관리자 응답에만 넣습니다.

- 저장소는 **Vercel Blob** 비공개 스토어의 `challenge/applications.json` 한 파일(최근 20,000건 · 사실상 영구 누적). `ifMatch`(ETag) 동시성 제어는 support-comments 와 같다.
  지우지 않는 한 지난달 신청도 그대로 남고, 관리자 화면의 월 선택·엑셀(CSV)에서 그대로 꺼내 쓴다.
- 신청 구분 `kind`: `continue`(지속 완주자 3만·24회 이상 무료) · `new`(신규·재도전 10만) · `pause`(중단·휴식, 입금 없음) · `teatime`(티타임만 2.5만·완주자 무료).
  완주 회차 `round`: `24`·`20`·`12`·`6`·`3`·`1`. 금액(`fee`)은 **신청서 저장 시 서버가 구분·회차로 계산해 필드에 남긴다**(브라우저가 보낸 금액은 쓰지 않는다).
  관리자 조회는 그 `fee`의 월별/전체 합계를 `sums`로 함께 준다(공개 응답에는 금액을 넣지 않는다).
- 공개 조회는 이름·연락처·메모를 **절대** 돌려주지 않고 `{ total, continue, newRetry, pause, teatime, deposit, chart }` 수치만 준다.
- 연락처는 숫자만 남겨 `010-0000-0000` 으로 맞춰 저장, 같은 IP 20초 쿨다운·시간당 12건 제한, 허니팟(`hp`).
- 관리자 열쇠는 `SUPPORT_ADMIN_TOKEN`(없으면 `zlbu`) — `challenge.html?admin=zlbu` 와 짝.
- **명예의 전당 명단**(`hall`·`hallAlias`): 공개 코드에 굽지 않고 비공개 Blob `challenge/tail-people.json`에만 둔다.
  관리자 `PUT ?hall=1` 로 갈아 끼우며(보내지 않은 `hallAlias` 는 저장된 값 유지), 명단에 있는 이름은 꼬리물기 등급 칸에서 빠지고 「명예」 줄로 나간다.
  공개 화면(`zlbu/zlbu` `index.html`)의 명단은 따로 고정 HTML이라 같이 맞춰야 한다.

### `/api/book-return` · `/api/book-download` — 전자책 결제 직후 PDF 내려받기

즐부 허브 `books.html` 의 카드·간편결제(페이앱)가 쓰는 흐름입니다.

```
books.html  ──POST /api/payapp { items:["gyeongmae","imdae"], phone }──▶ 결제창(payurl)
   ▲                                                                        │ 결제
   │                                             ┌──────────────────────────┘
   │                       POST /api/book-return (페이앱이 결제정보 전달)
   │                                             │ userid·linkval·금액·pay_state=4 확인
   └────────── books.html?paid=1&t=<토큰>&b=… ◀──┘ 302 + 다운로드 토큰(30일)
                    │
                    └─GET /api/book-download?t=<토큰>&i=gyeongmae ─▶ PDF
```

| 경로 | 설명 |
| --- | --- |
| `POST /api/payapp` `{ items:[…] }` | 금액·상품명·돌아올 주소를 **서버가** 정한다(브라우저가 보낸 금액은 무시). `skip_cstpage=y` 로 결제 직후 복귀 |
| `GET/POST /api/book-return?o=&b=&e=&s=` | 페이앱 returnurl. 서명 확인 → `linkval`·`userid`·`linkkey`·금액·`pay_state` 확인 → 토큰 발급 후 화면으로 302 |
| `GET /api/book-download?t=&i=` | 토큰에 담긴 책만 PDF 로 스트리밍. 토큰 없음·만료·주문 밖의 책은 403 |
| `GET /api/book-download?t=&info=1` | 그 토큰의 주문 내용(책 목록·만료일) |
| `POST /api/book-grant` `{sku, token}` | 구글 플레이 인앱결제 확인(서비스 계정) 후 다운로드 토큰 — `GOOGLE_PLAY_SA_B64` 필요 |

- 판매 목록·가격은 `api/_lib/books.js` 한 곳에 있습니다. 경매근육 7,000 · 임대근육 7,000 · 2부작 세트 11,000 · 아무것도 아닌 암 7,000 · 1억 근육 7,000 · 경매 전과정 실전 30쪽 템플릿 3,000(표지 포함 30쪽).
- PDF 는 저장소에 **암호문**(`private/books/*.enc`, AES-256-GCM)으로만 두고, 결제가 확인된 요청에만 풀어서 보냅니다. 파일을 다시 잠글 때는 `node scripts/build-book-blobs.mjs <pdf폴더>`.
- 토큰·파일 열쇠는 환경변수 `BOOK_KEY` 로 만듭니다. **없으면 저장소에 공개된 기본값**을 쓰므로, 운영에서는 `BOOK_KEY` 를 넣고 블롭을 다시 만드세요(키를 바꾸면 예전 블롭은 풀리지 않습니다).
- 흐름 전체는 서버 없이 검증할 수 있습니다: `node scripts/test-flow.mjs <pdf폴더>` (40개 확인).

## 로그인·기기 동기화 (`/api/auth/*`)

즐부 허브 상단의 「로그인」 버튼(`auth.js`)이 씁니다. 카카오·구글 OAuth 로 회원을 받고,
찜·메모를 계정에 붙여 다른 기기에서도 이어지게 합니다. 로그인하지 않은 사람은 예전처럼
이 기기(localStorage)에만 저장되어 아무 것도 달라지지 않습니다.

```
GET  /api/auth/status                       { providers:{google,kakao}, store }
GET  /api/auth/kakao  → /api/auth/kakao/callback      302 → {HUB_URL}?login=ok#t=<토큰>
GET  /api/auth/google → /api/auth/google/callback     302 → {HUB_URL}?login=ok#t=<토큰>
GET  /api/auth/me       Authorization: Bearer <토큰>  → { user:{uid,provider,name,email,picture} }
GET  /api/auth/sync     Authorization: Bearer <토큰>  → { docs:{키:{v,t}}, updatedAt }
POST /api/auth/sync     { docs:{키:{v,t}} }            → 키별로 t 가 더 큰 쪽만 저장(지우기는 v:null)
GET  /api/auth/stats    X-Admin-Token: <ADMIN_TOKEN>  → 회원 수·최근 로그인·동기화 문서 수
```

- **함수 12개 한도**: Hobby 플랜이라 새 함수 파일을 만들지 않는다. `vercel.json` 의 rewrite 로
  `/api/auth/*` → `/api/support-comments?api=auth&p=…` 에 연결하고 `api/_lib/auth.js` 가 받는다
  (`/api/challenge` 와 같은 방식). rewrite 는 원래 쿼리(`code`·`state`)를 그대로 넘긴다.
- **세션**: 서버에 저장하지 않는다. `AUTH_SECRET` 으로 서명한 토큰(30일)을 콜백에서 허브로
  넘기고(주소 조각 `#t=…` — 서버 로그에 안 남음), 허브가 localStorage 에 두고 `Bearer` 로 보낸다.
  비밀번호는 받지 않는다.
- **저장소**: Vercel Blob 비공개 스토어의 `auth/users/<uid>.json`(프로필·마지막 로그인·횟수),
  `auth/sync/<uid>.json`(동기화 문서). `uid = sha256(provider:제공자 회원번호)[:24]` — 이메일을 저장 키로 쓰지 않는다.
- **CSRF**: 로그인 시작 때 `zlbu_oauth` 쿠키(Path=/api/auth, SameSite=Lax, 15분)에 state 를 두고
  콜백에서 대조한다. 틀리면 `?login=error&reason=…` 으로 허브에 돌려보낸다.
- **CORS**: 허브(`zlbu.kr`, 옛 `zlbu.github.io`)가 `Authorization` 을 붙여 부르므로, OPTIONS 사전요청에도 허용 헤더를 내려야 한다
  (`authHandler` 가 `handlePreflight` 를 거친다 — 빠지면 브라우저가 실제 요청을 막는다).
- **같은 사람이 카카오·구글로 각각 로그인하면 다른 계정**이 된다(카카오는 이메일 동의를 받지 않아 연결 근거가 없다).
  지금은 의도된 동작이고, 계정 연결이 필요해지면 `auth/links/<uid>.json` 으로 확장하면 된다.
- 운영 콘솔: Google Cloud 프로젝트 `zlbu-hub`(OAuth 동의화면 「즐부 허브」, 프로덕션 게시) ·
  Kakao Developers 앱 「즐부 허브」(1693270, 카카오 로그인 ON, 리다이렉트 URI `/api/auth/kakao/callback`,
  닉네임 필수·프로필사진 선택, 국외이전 Vercel Inc.).

## 동작 메모

- **최근 3개월 실거래**: 국토부 아파트 매매 실거래에서 같은 단지(단지명 → 지번 → 법정동+유사면적 순) 계약을
  최근 3개월(이번 달 포함)로 잘라 건수·최저·평균·최고와 목록을 돌려줍니다.
  `/api/analyze` 응답의 `item.trades3m`, 대출상담 서식은 `property.trades3m`을 씁니다.
- **KB시세**: KB부동산 공개 웹 JSON(비로그인) 3단계 — 단지 검색(`intgraSerch`, `SRC_HSCM`)
  → 평형별 시세(`mpriByType`) → 기준년월(`WholQuotList`). 전용면적이 같으면 그 평형,
  모르면 KB가 단지 대표로 내세우는 평형(`complex/main`의 `대표면적일련번호`)을 씁니다.
  시세가 없거나 비아파트면 값을 지어내지 않고 `kbPrice:null` + `kbNote`(이유)로 돌려줍니다.
- **대법원 조회**: 사건검색 페이지에서 세션 쿠키를 먼저 받은 뒤 `POST /pgj/pgj15A/selectAuctnCsSrchRslt.on`
  (`{"dma_srchCsDtlInf":{"cortOfcCd":"B000412","csNo":"2025타경6271"}}`).
  법원은 코드로 보내야 하므로 `api/_lib/courts-data.js`(60개 법원)에서 이름→코드를 변환합니다.
- **실거래가**: `법정동코드 앞 5자리(시군구)` + `YYYYMM` 단위(최근 12개월 = 12회 호출).
- **주변 시세**: 반경 50km 안에서 가까운 시군구 6곳 × 최근 6개월.
- 응답은 CDN 캐시(`s-maxage=21600`)를 붙여 같은 타경번호 재조회 시 공공데이터 호출을 아낍니다.
- 시군구 코드/중심좌표: `api/_lib/regions-data.js` — 행정안전부 법정동코드 전체자료(2026-11-25, 269개)
  + 통계청 2013 시군구 경계 중심값(신설 구는 근사값).

## 배포

`main` 브랜치에 푸시하면 Vercel이 자동 배포합니다(GitHub 연동). 로컬 실행은 `vercel dev`.
