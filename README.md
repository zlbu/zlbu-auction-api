# 즐부 물건분석 API (`zlbu-auction-api`)

즐부 허브 `물건분석` 탭이 **타경번호 하나로** 아래를 조회할 수 있게 하는 무료 중계 서버입니다.

- 대법원 법원경매정보: 법원·주소·감정가·최저가·매각기일·상태
- 국토교통부 아파트 매매 실거래가(공공데이터포털): 최근 실거래가, 최근 1년 거래량
- 주변 50km 유사면적 평균 거래가, 최근 6개월 월평균 거래량

Vercel Node.js 서버리스 · 서울 리전(`icn1`) · 무료(Hobby) 플랜.

## 엔드포인트

| 경로 | 설명 |
| --- | --- |
| `GET /api/analyze?caseNo=2025타경6271&court=부산지법 동부지원` | 물건분석 리포트(JSON) |
| `GET /api/trades?lawdCd=26350&ym=202611` | 실거래가 원본 확인용 |
| `GET /api/probe?caseNo=...&court=...` | 외부 연동 진단(공공데이터 키·대법원 접속) |

### `/api/analyze` 파라미터

| 이름 | 필수 | 예 | 설명 |
| --- | --- | --- | --- |
| `caseNo` | O | `2025타경6271` | 띄어쓰기·기호 무관(`2025 타경 6271` 가능) |
| `court` | 권장 | `부산지법 동부지원` | 없으면 대법원 조회 생략(실거래만 계산) |
| `address` | - | `부산 해운대구 반여동 105동` | 대법원 조회 실패 시 실거래 계산용 |
| `aptName` | - | `해운대더샵센텀그린` | 단지명 매칭 정확도 향상 |
| `area` | - | `84.94` | 전용면적(㎡) |
| `nearby=0` | - | | 주변 시세 계산 생략(빠름) |
| `debug=1` | - | | 대법원 원본 응답 포함 |

### 응답(요약)

```json
{"ok":true,"item":{"caseNo":"2025타경6271","court":"부산지법 동부지원","name":"해운대더샵센텀그린",
"address":{"road":"","lot":"부산 해운대구 반여동 ...","building":"","area":"84.94㎡"},
"rights":{"base":"","baseNote":"...","deposit":"","depositNote":"...","assume":"","assumeNote":"..."},
"appraisal":{"value":"4억 5,000만","minPrice":"3억 1,500만","rate":"70%"},
"trades":[{"date":"2026-11-18","price":"4억 2,000만","area":"84.94㎡"}],
"volume12m":7,
"nearby":{"avg":"3억 9,000만","count":42,"scope":"반경 50km 내 최근접 6개 시군구 ..."},
"nearbyVolume":{"avg":8.4,"months":6,"total":50},
"registry":["..."],"updatedAt":"2026-12-06"},
"meta":{"source":"...","courtError":null,"courtLink":"...","warnings":[]}}
```

## 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `DATA_GO_KR_SERVICE_KEY` | O | 공공데이터포털 '국토교통부_아파트 매매 실거래가 상세 자료' 일반 인증키(Decoding 권장) |

Vercel 대시보드 → Project → Settings → Environment Variables 에서 설정합니다.
키를 바꾸면 재배포(Redeploy)해야 반영됩니다.

## 동작 메모

- 실거래가는 `법정동코드 앞 5자리(시군구)` + `YYYYMM` 단위로 조회합니다(최근 12개월 = 12회 호출).
- 주변 시세는 반경 50km 안에서 **가까운 시군구 6곳**을 골라 최근 6개월치를 합산합니다
  (`api/_lib/analyze.js`의 `nearbyRegions(region, 50, 6)`에서 조정).
- 응답은 CDN 캐시(`s-maxage=21600`)를 붙여 같은 타경번호 재조회 시 공공데이터 호출을 아낍니다.
- 대법원 사이트는 해외/데이터센터 IP를 차단할 수 있습니다. `/api/probe`로 상태를 확인하세요.
  차단되면 `item`의 실거래 항목은 정상 동작하고, 경매 항목은 링크(`meta.courtLink`)로 안내합니다.
- 시군구 코드/중심좌표: `api/_lib/regions-data.js`(통계청 2013 시군구 경계 기준 251개).

## 배포

GitHub `zlbu/zlbu-auction-api` → Vercel 프로젝트 연결 시 자동 배포됩니다. 로컬 실행은 `vercel dev`.
