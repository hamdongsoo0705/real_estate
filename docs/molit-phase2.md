# 국토부 실거래 연동: 2단계

## 현재 범위

공식 **국토교통부 아파트 매매 실거래가 상세 자료** API에서 강서구·양천구·강남구·서초구·송파구를 자치구/계약월 단위로 조회한다. 기준은 KST 리포트 발행일의 전날까지이며 시작일은 2020-01-01이다. 현재 네이버 호가 수집, 오전 예약 작업, GitHub 업로드 순서는 바꾸지 않았다. 실거래 기능은 별도 명령으로 검증한 상태다.

SQLite는 기존 Windows PC의 반복 실행과 월별 전체 교체에 맞는다. `storage/molit.sqlite`에 원본 필드와 정규화 값을 함께 보존한다. `storage/`는 GitHub에 올리지 않는다. PC가 교체되거나 디스크가 손상되면 로컬 DB 복원이 필요하며, 전체 기간을 다시 조회해 재구축할 수도 있다. GitHub Actions Cache를 영구 저장소로 사용하지 않는다.

## 인증키

공공데이터포털에서 발급한 일반 인증키(Decoding)를 Windows **사용자** 환경변수 `MOLIT_API_KEY`에 저장한다. 키를 채팅, 소스코드, 공개 저장소에 넣지 않는다. `scripts/run-molit.ps1`이 사용자 환경변수를 읽는다.

## 실행

프로젝트 폴더에서 일반 PowerShell을 사용한다. Node.js 24 이상이 필요하다.

```powershell
npm.cmd install
npm.cmd run molit:probe
npm.cmd run molit:sync -- -Mode initial
npm.cmd run molit:sync -- -Mode daily
npm.cmd run molit:sync -- -Mode auto
npm.cmd run molit:review
npm.cmd run molit:verify
npm.cmd run molit:import
npm.cmd run molit:stats
```

`initial`은 이미 성공한 구·월 구간을 건너뛰고 실패·미수집 구간에서 재개한다. `daily`는 최근 3개 계약월, `monthly`는 최근 12개, `full`은 2020년 1월 이후 전체를 다시 조회한다. `auto`는 매일은 `daily`, 매월 1일은 `monthly`, 1·4·7·10월 1일은 `full`을 선택한다. 범위와 호출 간격은 `molit-config.json`에서 바꿀 수 있다. API 사용량 제한이나 서버 오류가 나면 실패 구·월을 `output/molit-sync-status.json`에 기록한다. 불완전한 응답은 기존 정상 구·월 데이터를 덮어쓰지 않는다.

## 단지·면적 매핑

`npm.cmd run molit:review`가 `output/molit-mapping-review.json`을 만든다. 이름이 비슷한 후보와 국토부 `aptSeq`, 법정동, 지번, 거래 전용면적을 보여주지만 **모든 후보는 미확인**이다. 이 목록만으로 호가와 실거래를 결합하지 않는다. 네이버 공급면적(예: 119㎡)을 국토부 전용면적(예: 84.99㎡)으로 간주해서는 안 된다.

`molit:verify`는 로컬에 남아 있는 네이버 화면 기록과 당일 `latest.json`을 사용한다. 화면 기록의 단지명·법정동 코드·지번과 공식 거래의 단지명·법정동 코드·지번이 유일하게 일치하고, 공급타입별 네이버 전용면적과 공식 전용면적이 소수 둘째 자리까지 사실상 동일한 경우에만 `output/molit-verified-snapshot-mappings.json`에 승인 후보를 만든다. 화면 기록이 없거나 면적이 여러 개와 일치하면 `unresolved`에 남긴다. 이 결과는 실행 당시 화면 기록의 정확성에 의존한다. `molit-mappings.json`에는 검증된 항목만 반영하며, 미해결 항목은 실거래 통계를 연결하지 않는다.

승인된 대응 관계는 `molit-mappings.json`의 `mappings` 배열에 다음 필드를 넣는다.

| 필드 | 의미 |
| --- | --- |
| `complexNumber`, `supplySpaceName` | 네이버 단지 ID와 화면의 정확한 공급타입 이름 |
| `districtCode`, `aptSeq` | 국토부 자치구 코드와 단지 식별번호 |
| `legalDongCode`, `jibun` | 국토부 응답의 법정동 코드와 지번 |
| `exclusiveArea`, `naverExclusiveArea` | 국토부 거래 전용면적과 네이버 화면에서 확인한 같은 타입의 전용면적, 단위 ㎡ |
| `status` | 직접 확인했을 때만 `APPROVED` |
| `evidence` | 네이버 화면·주소·전용면적을 확인한 근거 |

`npm.cmd run molit:merge`는 당일 `candidates.json`에 담긴 네이버 단지 주소·전용면적과 국토부 기록을 다시 대조한다. 검증된 신규 타입만 `molit-mappings.json`에 더하고 기존 매핑과 충돌하면 유지·경고한다. 이어 `molit:import`가 승인 상태, 전용면적 오차(`areaToleranceSqm`), 국토부 단지 ID·법정동·지번·전용면적을 확인해 DB에 반영한다. 모두 통과하지 않으면 수정을 거부한다. 이름만 맞는 후보는 승인되지 않는다. 동일 전용면적의 A/B/C 타입은 국토부 응답에서 구분되지 않을 수 있으므로 이 한계를 근거에 남긴다.

## 통계와 단위

`npm.cmd run molit:stats`는 승인된 매핑에 한해서 `output/transaction_summary.json`을 만든다. 2020년 이후 최저·최고·최근 계약가와 계약일·층·직거래 여부, 유효 거래 수, 최근 30/90일 건수, 최근 90일 중앙값, 최초 확보 계약일, 최종 동기화일을 계산한다. 계약해제 거래는 원본에 남지만 통계에서는 제외한다. 직거래 포함 기준과 제외 기준을 따로 계산한다. 금액 단위는 네이버 호가와 동일한 **만원**이다.

비교식은 `src/molit/stats.js`에 정의되어 있다. 과거 실거래의 현재 호가 대비 비율은 `(실거래가 - 호가) / 호가`이고, 현재 호가의 최근 실거래 대비 할인율은 `(호가 - 실거래가) / 실거래가`이다. 역사적 가격 위치는 `(호가 - 최저 실거래가) / (최고 실거래가 - 최저 실거래가)`이며 0~100%로 제한하지 않는다. 최저와 최고가 같거나 매핑이 미확인인 경우 `null`로 둔다. 최근 계약의 신고 지연으로 최근 거래 건수는 바뀔 수 있다.

`analysisStatus: MAPPING_REQUIRED`는 실거래 원본 수집에 성공했더라도 개별 네이버 타입과 연결되지 않았다는 뜻이다. 이 상태에서는 최저·최고 실거래를 특정 네이버 공급타입의 가격으로 표시하지 않는다. 실거래 증분 갱신·호가 분석·GitHub 분석 파일 게시는 기존 일일 예약 스크립트에 연결돼 있다.

`PARTIAL_MAPPING`은 확인된 타입에만 통계와 호가 비교가 있다는 뜻이다. `STALE_INPUT`은 당일 KST 네이버 수집 또는 국토부 증분 갱신이 확인되지 않아 호가 비교를 만들지 않았다는 뜻이다. `transaction_summary.json`의 `observedSupplyTypeCount`, `approvedSupplyTypeCount`, `warnings`를 함께 확인한다.
