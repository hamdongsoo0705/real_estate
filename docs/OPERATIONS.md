# 서울 아파트 분석 운영 안내

## 매일 아침

Windows 작업 스케줄러의 `Naver Real Estate Daily Collection`이 한국시간 04:50에 `scripts/daily-collect.ps1`을 실행한다. Chrome 화면 수집 → 국토부 최근 계약월 재조회 → 단지·면적 검증 → KB 수동 입력본 확인 → 분석·Excel 생성 → GitHub 한 커밋 업로드 → 로컬 DB 압축 백업 순서다. PC가 완전히 꺼져 있으면 실행되지 않는다. 절전 상태에서는 예약 작업의 깨우기 설정이 필요하다.

국토부 갱신 실패는 기존 정상 월별 거래를 지우지 않는다. 분석에는 `STALE_INPUT`을 기록하고 해당 실거래 대비 호가 비교를 비운다. KB 입력이 없거나 오래됐으면 `MISSING_OR_STALE`로 표시하며 할인율을 만들지 않는다. 네이버 수집이나 필수 분석 검증 실패 시 GitHub 게시를 중단한다.

## 수동 KB 시세 입력

[KB부동산의 해당 단지 시세 화면](https://kbland.kr/)에서 단지와 전용면적을 직접 확인한다. 공개적으로 확인 가능한 공식 단지별 시세 API 접근 권한이 확보되지 않았으므로 자동 수집하지 않는다. CSV 입력 기능을 사용한다.

1. 프로젝트 폴더에서 `npm.cmd run kb:template`을 실행한다. `output/kb_prices_input.csv`를 만들거나 새로 검증된 공급타입만 추가한다. 기존 입력값은 유지하므로 매핑이 늘어난 뒤 다시 실행해도 된다.
2. `complexNumber`, `supplySpaceName`, `exclusiveArea`가 채워진 행에서 KB 시세를 확인한 타입의 `priceDate`, `generalPrice`, `lowerPrice`, `upperPrice`, `sourceUrl`을 입력한다. 금액은 모두 **만원**, 날짜는 `YYYY-MM-DD`, 링크는 `https://` 형식이다. 아직 확인하지 않은 행은 가격을 비워 둔다.
3. `npm.cmd run kb:import`로 DB에 반영한다. 단지·타입·전용면적, 가격 순서, 날짜를 검증한다. 오류가 있으면 전체 입력을 거부하며 기존 시세를 유지한다. 같은 날짜를 다시 입력하면 기존 행을 수정한다.
4. `npm.cmd run kb:report`로 현재 적용 범위를 확인한다. 매주 갱신을 권장한다. `kb-config.json`의 `maxAgeDays`(현재 10일)를 넘은 값은 오래된 값으로 표시하고 급매 점수에 넣지 않는다.

CSV 헤더:

```csv
complexNumber,supplySpaceName,exclusiveArea,priceDate,generalPrice,lowerPrice,upperPrice,sourceUrl
```

KB 데이터가 없으면 리포트의 KB 가격과 할인율은 공란이다. 국토부 실거래가나 네이버 호가를 KB 시세로 대체하지 않는다.

## 수동 재실행

일반 PowerShell에서 아래 프로젝트 폴더로 이동한 뒤 일일 스크립트를 실행한다. 현재 시각에 수집한 자료로 다시 게시하며, 새벽 예약 시간 밖에서는 PC 절전을 요청하지 않는다.

```powershell
cd "C:\Users\hamdo\Documents\Codex\2026-08-17\referenced-chatgpt-conversation-this-is-an\outputs\naver-real-estate-collector"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/daily-collect.ps1
```

수집용 Chrome에서 네이버 매물이 표시돼야 한다. 로그는 `output/logs/YYYY-MM-DD-daily.log`, 실패 단지는 `output/failures.json`을 확인한다. 게시 전 재검증만 하려면 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/publish-github.ps1 -ValidateOnly`를 실행한다.

## 데이터 읽는 순서

1. `data/report_manifest.json`의 `reportDateKst`, `generatedAt`, `runId`, `files` 해시를 확인한다.
2. `data/latest.json` 및 `data/daily_analysis.json`의 `generatedAt`이 매니페스트와 같은지 확인한다.
3. `data/data_quality.json`의 `issues`, `externalData`, `fullInventoryVerified`를 확인한다.
4. `data/daily_analysis.json`의 이미 계산된 가격 변화·잠정 후보·근거를 읽는다.
5. 필요할 때 `data/transaction_summary.json`과 `data/kb_prices.json`의 `reportDate`, `analysisStatus`, 가격 기준일을 확인한다. 개별 공급타입의 `null`은 확인 불가를 뜻하며 0원으로 해석하지 않는다.

파일들은 GitHub의 **하나의 커밋**으로 교체된다. 게시가 끝나기 전에는 이전 커밋이 보인다. 가격 단위는 만원, 공급면적과 전용면적은 각각 ㎡이다. 실거래 기간은 계약일 기준 2020-01-01부터 리포트 전날까지다. 계약해제 거래는 원본에 보존하되 통계에서는 제외한다.

## 보존 및 복구

원본 실거래는 `storage/molit.sqlite`에 있고 GitHub에는 올리지 않는다. 매일 게시 후 `storage/backups/molit-YYYYMMDD.zip`을 만들며 최근 7개를 보존한다. 이 백업은 같은 PC의 파일 손상에 대비한 로컬 사본이다. PC 또는 디스크 전체 손실에 대비하려면 별도 드라이브나 개인 클라우드로 백업 파일을 복사해야 한다. 저장소 공개 데이터에는 인증키가 들어가지 않는다.

GitHub 데이터 파일은 최신본만 유지한다. 직전 네이버 수집본은 `output/history/`에 남아 전일 비교에 사용한다. 같은 날 다시 수집해도 각 수집시각이 구분되며, 같은 구·월 실거래를 중복 추가하지 않고 완전한 응답으로 교체한다.

## 판단 범위

상위 3개는 네이버 화면에서 관측한 실제 공급타입별 최저 매물이며 전체 시장 매물의 보증된 전수는 아니다. `candidates.json`은 화면에서 관측한 더 넓은 목록이지만 화면 로딩 제한 가능성을 `data_quality.json`에 남긴다. 새로 관측·미관측은 실제 신규 등록·삭제나 거래 성사를 뜻하지 않는다. 세안고는 광고 문구 기반 후보이며 계약 사실, 토지거래허가, 실거주 조건을 확정하지 않는다. 급매 순위는 설정 가중치에 따른 **잠정 후보**이고, 자료가 없는 지표는 점수와 신뢰도에서 제외한다.
