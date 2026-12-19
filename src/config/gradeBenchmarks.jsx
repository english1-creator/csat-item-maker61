import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   3-B. EMPIRICAL GRADE BENCHMARKS (2026 9월 고1·고2 학평 & 2027 대수능 실측 기준)
   ═══════════════════════════════════════════════════════════════════════════ */
const GRADE_BENCHMARKS = {
  1: {
    code: "G1",
    label: "고1 학평 수준",
    examRef: "2026학년도 9월 고1 전국연합학력평가",
    cefr: "CEFR B1 ~ 초급 B2",
    wordRange: { min: 140, idealMin: 150, idealMax: 175, max: 190, practical: "115~135", summary: "165~185" },
    sentenceWords: "평균 14~18단어 (명확한 주절 + 종속절/분사구문 1~2개 결합)",
    vocabPolicy:
      "교육부 기본 1,800~2,200어휘 중심. 추상적·전문적 B2 이상 어휘(예: prerequisite, catastrophe, captive, manifest, affirm, surmise, harness, tribute, fungus 수준)는 지문 우측 하단에 반드시 '* 단어: 한국어 뜻' 각주(1~3개)로 제시.",
    syntaxAndThemes:
      "일상적 경험·심리·진화 생물·기초 과학·미디어 습관 등 친숙한 소재에서 출발해 명확한 교훈/논지로 귀결. 과도한 이중 부정이나 난해한 철학적 명사화 지양.",
    optionStyle:
      "영문 선택지는 5~10단어 이내의 평이하고 직관적인 어휘로 구성하며, 현학적 명사구 대신 명확한 동명사구/명사구/평서문 사용.",
    grammarTargets:
      "고1 기출 핵심 어법: ① 전치사구 수식을 받는 주어-동사 수일치(예: the first few minutes of an intense workout is → are), ② 분사(현재분사 vs 과거분사), ③ 관계대명사(which/that/what), ④ 형용사 vs 부사 보어.",
  },
  2: {
    code: "G2",
    label: "고2 학평 수준",
    examRef: "2026학년도 9월 고2 전국연합학력평가",
    cefr: "CEFR B2 (중상급 학술)",
    wordRange: { min: 145, idealMin: 155, idealMax: 185, max: 200, practical: "120~150", summary: "170~195" },
    sentenceWords: "평균 17~22단어 (부정어/부사구 도치, It ~ that 강조구문, 대시(―) 부연절 적극 활용)",
    vocabPolicy:
      "고교 심화 2,500~3,000어휘(curate, credibility, fragmentation, compensate, inconsistency, manifestation, explicit/implicit, autonomy 등)는 주석 없이 사용. C1급 저빈도·학술 용어(예: ingest, prelude, modulation, cash nexus, flux, niche, transience, accentuate, defuse, perpetuate, nudge 수준)만 지문 하단에 '* 단어: 한국어 뜻' 각주(1~3개)로 제시.",
    syntaxAndThemes:
      "행동경제학(선택 설계·도덕적 면허), 미디어 리터러시, 조직심리학, 문화언어학, 디지털 트윈 등 사회과학·융합 학술 소재 및 실험·대조 구조 활용.",
    optionStyle:
      "영문 선택지는 6~12단어의 학술적 패러프레이징(예: 'a fluid process that adapts to shifting focuses', 'accumulate over time but are not apparent day to day')으로 설계.",
    grammarTargets:
      "고2 기출 핵심 어법: ① 관계대명사 which vs 관계부사 where / 전치사+which 완전·불완전 절 판별(예: places which → where/in which), ② 지각·사역·준사역 구문 보어, ③ 복합 수일치 및 동명사 주어, ④ 원급·비교급 대동사 및 부사 수식.",
  },
  3: {
    code: "G3",
    label: "고3 수능 수준",
    examRef: "2027학년도 대학수학능력시험(KICE)",
    cefr: "CEFR B2+ ~ C1 (최상위 학술·추상)",
    wordRange: { min: 150, idealMin: 158, idealMax: 185, max: 205, practical: "118~140", summary: "170~195" },
    sentenceWords: "평균 19~25단어 (고밀도 추상 명사화, 부정어 도치 'Nor are...', 삽입 양보절 '― not, be it noted, ... ―', 복합 관계사절)",
    vocabPolicy:
      "수능 3,000+ 어휘 및 고급 학술 파생어(proprietary, deliberate, retentive, underlying, reflectively, objectify, additive, transgenerational, sustainment, predominantly, conformity, proprietor, mediate 등)는 주석 없이 사용. 오직 초저빈도 전문어(예: anthropologist, corollary, luminosity, recess, epistemic, innately, antitrust, terracentric 수준)만 '* 단어: 한국어 뜻' 각주(0~3개)로 제시.",
    syntaxAndThemes:
      "인식론·박물관학, 공간예술의 구도와 시간예술의 리듬, 문화인류학적 규범 순응, 집단지성의 한계, VR과 영화 미학 비교 등 고도의 철학·미학·인문·과학 담화.",
    optionStyle:
      "영문 선택지는 7~13단어의 고밀도 추상 명사구·동사구 패러프레이징(예: 'a significant degree of conformity to norm', 'patterns of lines and colors successively perceived in time')으로 통사적 평행성을 완벽히 유지.",
    grammarTargets:
      "고3 수능 기출 핵심 어법: ① 길어진 수식어구 속 동명사/to부정사 주어 vs 동사원형 함정(예: think reflectively ... helps → thinking), ② 대동사(do/does vs be) 및 생략 구문(those who do not), ③ 선행사 포함 관계대명사 what vs 접속사 that, ④ 분사구문 태(능·수동)와 의미상 주어.",
  },
};

// @split-body-end
export { GRADE_BENCHMARKS }; // @split-export
