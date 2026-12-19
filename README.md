# CSAT 문항 제작 엔진 v6.0 (Claude 아티팩트 버전)

수능·학평 영어 변형 문항을 만들고 검증하는 교사용 앱입니다. 이 폴더는 원래 1만 2천 줄짜리 단일 파일을 **기능별 26개 모듈**로 나눈 소스입니다.

## 폴더 구조

| 경로 | 내용 |
|---|---|
| `src/App.jsx` | 메인 화면(App) |
| `src/main.jsx` | 시작점(화면에 App을 띄움) |
| `src/config/` | 저장소 키, 문항 유형·발문, 학년별 기준 |
| `src/utils/storage.jsx` | 입력 정리, 브라우저 저장 |
| `src/runtime/artifactBridge.jsx` | Claude 아티팩트 기능(AI 호출·계정 저장·파일 저장), 상태 칩 |
| `src/ai/aiClient.jsx` | Claude 호출, 재시도, JSON 복구, 단계별 모델, 진행 표시 |
| `src/prompts/` | 출제·블라인드 풀이·감수·설계 프롬프트 |
| `src/data/samplePassages.jsx` | 샘플 지문, 문항 정규화·난이도 계산 |
| `src/components/` | 결과 카드, 인쇄 시험지, 문제 은행 창 |
| `src/hwpx/` | 한글 시험지(기본 2단, 원안지 양식). `wonanjiKits.jsx`는 자동 생성 파일이라 손대지 않음 |
| `src/features/` | 품질 점검, 실측 난이도, 중복·유사 검출, 정답 배치·A/B형(`answerLayout`), 이원목적분류표(`blueprint`), 정답표·OMR형 답안지·서술형 채점기준표(`answerSheets`) |
| `src/config/curriculumEnglish.jsx` | 2022 개정 고교 영어과 성취기준 209건(자동 생성, 손대지 않음) |
| `src/sheets/` | 구글 시트 연동(아티팩트에서는 외부 연결이 막혀 복사·CSV만 동작) |
| `src/modules.json` | 모듈 순서표. 단일 파일로 다시 합칠 때 사용 |
| `tests/` | 회귀 테스트(19개 시나리오, 131개 점검) |

## 명령

```bash
npm install          # 처음 한 번
npm run build        # dist/에 index.html, app.js, app.css 생성 → 이 세 파일이 아티팩트
npm test             # 모든 시나리오 테스트 (일부만: npm test -- ai eval)
npm run merge        # dist/csat_engine_single.tsx: 모듈을 다시 하나로 합친 단일 파일
```

## 수정할 때

- **고칠 기능의 파일만 AI에게 주세요.** 예: 실측 보정 문구는 `src/features/fieldStats.jsx`, 출제 프롬프트는 `src/prompts/kicePrompts.jsx`. 파일 전체를 주지 않아도 됩니다.
- **파일 맨 위 `import` 줄과 맨 아래 `export` 줄, `// @split-...` 표식은 지우지 마세요.** 다시 합칠 때 씁니다.
- 새 함수를 만들어 다른 파일에서 쓰려면, 그 파일 맨 아래 `export { ... }`에 이름을 추가하고, 쓰는 쪽 파일 맨 위 `import`에 이름을 추가하세요.
- Tailwind 클래스를 새로 쓰면 `npm run build`가 CSS에 자동으로 넣습니다(CDN 불필요).
- 고친 뒤에는 `npm test`로 기존 기능이 깨지지 않았는지 확인하세요.

## Gemini Canvas에서 쓰려면

`npm run merge`로 만든 단일 파일을 Canvas 코드 화면에 붙여넣습니다. 단, 이 버전은 Claude 아티팩트 기능(AI 호출·계정 저장)을 쓰므로 Canvas에서는 AI 기능이 동작하지 않습니다. Canvas용은 별도의 v5.3을 쓰세요.

## 데이터 저장 위치

| 데이터 | 저장 위치 |
|---|---|
| 문제 은행, 장바구니, 폴더, 다지문 큐, 실측 결과 | 사용자 본인의 Claude 계정(다른 사람은 볼 수 없음) + 이 브라우저 |
| 품질 점검 세트·기록, 원안지 시험 정보, 이원목적분류표 수정값, B형 배치 번호, 서술형 채점기준표, 답안지 설정, 화면 설정 | 이 브라우저에만 |
