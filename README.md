# 서울 아파트 매물 수집과 분석

예약 작업을 다시 등록하면 한국시간 03:00에 수집을 시작하고 최대 3시간 실행합니다. 실제 전체 수집이 117분 걸려 기존 04:50 시작·1시간 제한으로는 완료할 수 없기 때문입니다. 등록된 작업을 바꾸려면 관리자 PowerShell에서 `npm.cmd run schedule`을 다시 실행해야 합니다. 네이버페이 부동산 화면의 매매 매물 중 공급면적 30평 이상 40평 미만을 읽습니다. 기존 `latest.json`과 `latest.csv`는 공급타입별 최저가 최대 3건을 유지합니다. 별도의 분석 결과와 Excel을 추가합니다.

[현재 구조와 단계별 개발 계획](docs/PLATFORM_PLAN.md)을 먼저 참고하세요.

[국토부 실거래 사용법](docs/molit-phase2.md)과 [통합 운영 안내](docs/OPERATIONS.md)를 참고하세요.

## 운영 순서

1. `scripts/start-browser.ps1`이 수집용 Chrome을 준비합니다.
2. `src/collect.js`가 `complexes.json`의 수집 준비 단지를 순회합니다. 화면에 나타난 후보군은 `output/candidates.json`, 기존 결과는 `output/latest.json`과 `output/latest.csv`에 저장합니다. 직전 정상 `latest.json`과 후보군은 `output/history/`에 보존합니다.
3. 국토부 공식 API의 최근 계약월을 다시 조회하고, 주소·전용면적이 검증된 네이버 타입의 실거래 통계를 갱신합니다.
4. `src/analyze.js`가 JSON/CSV 일치와 당일 수집 여부를 검사하고, 직전 정상 수집본·실거래와 비교합니다.
5. `scripts/publish-github.ps1`이 해시를 확인한 뒤 모든 분석 파일을 **하나의 GitHub 커밋**으로 올립니다. 이어 실거래 DB의 로컬 압축 백업을 만듭니다.
6. 기존 수집 성공 후 절전 확인 단계가 실행됩니다.

수집 실패 또는 분석 실패 시 새 결과는 업로드하지 않습니다. `output/logs/`와 `output/failures.json`을 확인하세요.

## 실행

일반 PowerShell에서 프로젝트 폴더로 이동합니다.

```powershell
cd "C:\Users\hamdo\Documents\Codex\2026-08-17\referenced-chatgpt-conversation-this-is-an\outputs\naver-real-estate-collector"
npm.cmd test
npm.cmd run browser
npm.cmd run collect
npm.cmd run molit:sync -- -Mode auto
npm.cmd run molit:merge
npm.cmd run molit:import
npm.cmd run molit:stats
npm.cmd run analyze
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/publish-github.ps1 -ValidateOnly
npm.cmd run publish
```

예약 작업은 이미 설치되어 있습니다. 현재 등록 상태는 `Get-ScheduledTask -TaskName "Naver Real Estate Daily Collection"`로 확인합니다. PC가 완전히 꺼져 있으면 예약 작업은 수행되지 않습니다. 분석만 다시 실행할 때는 당일 정상 수집본이 필요합니다.

## 파일과 데이터 스키마

| GitHub 경로 | 내용 |
| --- | --- |
| `data/latest.json` | 기존 형식 `{generatedAt, rows, failures}`. `rows`는 공급타입별 최대 3건 |
| `data/latest.csv` | 기존 12개 열. `latest.json.rows`와 정확히 일치하도록 검증 |
| `data/candidates.json` | 화면에서 관측한 더 넓은 후보군과 단지별 관측 카드 수, 카드 수 제한 가능성 |
| `data/complex_mapping.json` | 검증된 네이버 단지·공급타입과 국토부 단지·전용면적 매핑 |
| `data/transaction_summary.json` | 2020년 이후 실거래 최저·최고·최근 값과 호가 비교. 미매핑은 제외 |
| `data/kb_prices.json` | 이전 파일을 읽는 시스템과의 호환용. 현재 `NOT_USED`이며 분석에 사용하지 않음 |
| `data/daily_analysis.json` | 요약, 공급타입별 관측 최저가, 변화, 세안고 후보, 잠정 급매, 품질 |
| `data/daily_changes.json` | 직전 정상 수집본 대비 새로 관측·이번 수집에서 미관측·동일 매물 가격 변화 |
| `data/tenant_candidates.json` | 세안고 관련 매물 `rows`와 상세 미수집·상충·판단 불명확 매물 `reviewRows` |
| `data/bargain_candidates.json` | 일반·세안고 잠정 후보를 분리한 `generalRows`, `tenantRows`와 근거·주의사항 |
| `data/data_quality.json` | 수집 범위·누락·불확실성 및 `groupDetails`의 그룹 펼침 성공/실패, 개별 광고 수, 설명·보증금·만기 확보 건수 |
| `data/daily_report.xlsx` | 요약, 가격 변화, 급매·세안고, 확인 필요 매물, 5개 지역, 실거래, 데이터 품질 등 14개 시트 |
| `data/report_manifest.json` | 실행 ID, 수집시각, 파일별 SHA-256, 보고서 상태. 게시 완료 기준 |

기존 행의 `dealPrice`는 만원, `supplySpace`는 공급면적 ㎡입니다. 후보군에만 `region`, `exclusiveArea`(전용면적 ㎡), `articleUrl`, `collectedAt`, `sourceText`가 추가됩니다. 확보하지 못한 값은 `null` 또는 빈 값입니다. 세안고 `deposit`과 `requiredCapital`도 만원이며, 부대비용을 포함하지 않습니다.

중개사 여러 곳이 올린 그룹 매물은 화면에서 그룹을 한 번 펼쳐 개별 광고를 `realtorArticles` 배열에 저장합니다. 대표 매물번호와 기존 `articleFeatureDescription` 필드는 유지하며, 배열에는 광고별 매물번호·호가·설명·중개사·확인일·집주인 확인 여부·링크를 기록합니다. `groupDetailStatus`가 `complete`가 아니면 상세 수집이 불완전하므로 일반 매물로 단정하지 않습니다. 세안고 판정은 광고별 문구를 종합하며, 긍정·부정 또는 보증금이 상충하면 `상충 정보`로 표시합니다. `전세 7.7억` 같은 금액만으로 임차인 존재를 확정하지 않으며, 현재 보증금으로 판별된 경우에만 매매가와의 차액을 계산합니다. `leaseExpiry`는 광고에 명시된 연월 또는 연월일만 저장합니다.

`ONLY_COMPLEX_NAME`으로 한 단지만 다시 수집하면 기존 단지의 매물은 이전 수집본에서 유지됩니다. 이 경우 `data_quality.json`의 전체 그룹 상세 수집률에는 이전 단지의 미수집 그룹도 분모에 포함됩니다. 새 로직의 전체 수집률과 소요시간은 모든 단지를 다시 수집한 뒤 확인하세요.

수집 방식 변경으로 후보군 범위가 넓어졌습니다. `collectionSchemaVersion`이 다른 수집본끼리는 새로 관측·이번 수집에서 미관측 건수를 계산하지 않으며, 같은 매물번호의 가격 변화만 비교합니다. 다음 정상 전체 수집부터 동일 방식의 전일 비교가 가능합니다.

`daily_analysis.json.areaMinimums`는 **관측된** 공급타입별 최저호가입니다. `changes.appeared`와 `changes.missing`은 새 등록과 실제 삭제를 확정하지 않습니다. 화면의 전체 매물 수와 수집 후보군이 일치한다고 검증되지 않았기 때문입니다. 매물번호가 없으면 단지·타입·동·층·가격을 보조키로 쓰므로 가격 변경이 새로 관측/미관측으로 분류될 수 있습니다. 세안고 분류는 광고 문구 기반이며 계약 상태 확정이 아닙니다. 미매핑 실거래 값은 `null`이며, 잠정 급매를 확정 급매로 부르지 않습니다.

## ChatGPT 일일 리포트 입력

오전 6시 자동 리포트는 먼저 `data/report_manifest.json`을 읽고 `reportDateKst`가 오늘인지 확인합니다. 이어 `data/latest.json`과 `data/daily_analysis.json`의 `generatedAt`이 매니페스트와 같은지, 실거래 분석 파일이 같은 보고일인지 확인합니다. 다르면 업로드가 미완료된 상태로 보고 최신 리포트 작성을 보류합니다. `data/data_quality.json`의 `issues`와 `fullInventoryVerified`를 읽고, `daily_analysis.json`의 이미 계산된 요약·면적별 최저가·가격 변화·실거래 비교·후보 근거를 사용합니다. Excel은 상세 검토용이며, 원본의 재계산은 예외 검증용입니다.

## 설정과 주의사항

`complexes.json`의 53개 관심 단지는 임의로 변경하지 않습니다. `analysis-config.json`의 할인율 임계값과 가중치는 **잠정 후보 추출 기준**입니다. 실거래 매핑이 없으면 해당 비교 값은 점수에 넣지 않습니다. KB 시세는 사용하지 않습니다. 현재 PC가 완전히 꺼져 있으면 예약 작업을 실행할 수 없습니다.

현재 수집은 수집용 Chrome에 표시된 화면을 이용합니다. 네이버 화면 변경, 접근 제한, 카드 로딩 실패가 생기면 우회하지 않고 실패로 남깁니다. 신규 후보군도 실제 전체 매물의 전수 목록이라고 보증하지 않습니다.
