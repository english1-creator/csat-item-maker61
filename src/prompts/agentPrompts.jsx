import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { GRADE_BENCHMARKS } from "../config/gradeBenchmarks.jsx"; // @split-import
import { TYPE_PROMPT_MODULES, buildGradeCalibrationBlock } from "./kicePrompts.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   4-B. AGENTIC AI MULTI-AGENT SCHEMAS & PROMPTS (Drafter → Blind Solver → Critic)
   ═══════════════════════════════════════════════════════════════════════════ */
const BLIND_SOLVER_SYSTEM_PROMPT = `당신은 수능 영어 영역 만점 수준의 최상위권 수험생이자 논리 검증 테스트 솔버(Blind Solver Agent)입니다.
당신에게는 출제자의 의도된 정답과 해설이 일절 제공되지 않습니다. 오직 시험지에 인쇄된 [발문], [지문], [선택지 ①~⑤]만 보고 독립적으로 문제를 푸십시오.

<수행 원칙>
1. 외부 배경지식을 배제하고 지문 내 명시적 근거와 패러프레이징만으로 각 선택지(1~5번)의 정오를 엄격히 소거하십시오.
2. 가장 적절한 최종 답안 번호(selected_option_number: 1~5 중 정수)와 정답 확신도(confidence_score: 0~100)를 산출하십시오.
3. 만약 ① 두 개 이상의 선택지가 모두 정답으로 해석될 여지(복수 정답 위험)가 있거나, ② 지문 내 근거가 부족해 비약이 필요하거나, ③ 어법/어휘/빈칸/삽입 위치 마커가 비문법적이거나 어색하다면 반드시 has_ambiguity를 true로 설정하고 ambiguity_report에 구체적 결함을 지적하십시오.`;

const BLIND_SOLVER_SCHEMA = {
  type: "OBJECT",
  properties: {
    selected_option_number: { type: "INTEGER" },
    confidence_score: { type: "INTEGER" },
    reasoning_trace: { type: "STRING" },
    option_evaluations: {
      type: "OBJECT",
      properties: {
        "1": { type: "STRING" },
        "2": { type: "STRING" },
        "3": { type: "STRING" },
        "4": { type: "STRING" },
        "5": { type: "STRING" },
      },
      required: ["1", "2", "3", "4", "5"],
    },
    has_ambiguity: { type: "BOOLEAN" },
    ambiguity_report: { type: "STRING" },
  },
  required: [
    "selected_option_number",
    "confidence_score",
    "reasoning_trace",
    "option_evaluations",
    "has_ambiguity",
    "ambiguity_report",
  ],
};

const CRITIC_AUDIT_SYSTEM_PROMPT = `당신은 한국교육과정평가원(KICE) 수능 영어 출제 본부의 [수석 검토위원장(Chief Critic Agent)]입니다.
[출제위원 초안]과 정답을 가린 채 문제를 푼 [블라인드 수험생의 풀이 로그]를 대조 감수하십시오.

<감수 기준>
1. 정답 유일성 및 학년 수준 적합성: 수험생이 도출한 답안과 출제자 의도 정답이 일치하더라도, 오답 선지 중 논란 소지가 있거나 목표 학년 대비 선택지 어휘·길이·통사 구조 불균형이 심각하면 needs_rewrite를 true로 판정하십시오.
2. 무결성이 입증되면 needs_rewrite를 false로 두고, 통과 근거(audit_summary), 최종 신뢰도 점수(final_confidence: 88~99), 검증 체크리스트(quality_checklist 3~4개 항목)를 작성하십시오.`;

const CRITIC_AUDIT_SCHEMA = {
  type: "OBJECT",
  properties: {
    needs_rewrite: { type: "BOOLEAN" },
    audit_summary: { type: "STRING" },
    final_confidence: { type: "INTEGER" },
    quality_checklist: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["needs_rewrite", "audit_summary", "final_confidence", "quality_checklist"],
};

function buildCriticRefinerPrompt(type, grade = 3, wordGuide = null) {
  const typeManual = TYPE_PROMPT_MODULES[type] || TYPE_PROMPT_MODULES.custom;
  const gradeBlock = buildGradeCalibrationBlock(grade, wordGuide);
  return `당신은 한국교육과정평가원(KICE) 수능 영어 출제 본부의 [수석 검토·교정 에이전트(Critic & Self-Correction Refiner)]입니다.
출제위원이 작성한 초안 문항에 대해 블라인드 수험생 에이전트가 문제를 푼 결과, [정답 불일치], [복수 정답/모호성 지적], 또는 [교란지·학년 수준 결함]이 발견되었습니다.

<교정 임무>
1. defect_analysis에 왜 정답 불일치나 모호성이 발생했는지 원인을 정확히 진단하십시오.
2. 결함이 있는 오답 선택지, 정답 단서, 또는 지문 마커를 정밀하게 수정하여 논란의 여지가 없는 유일한 정답이 도출되도록 문항을 재설계하십시오. 목표 학년(${GRADE_BENCHMARKS[grade]?.label || "고3 수능 수준"})의 선택지 어휘 난이도와 통사적 균형을 엄격히 맞추십시오.
3. 유형별 필수 지문 마커 규칙([BLANK], [TARGET:표현], [①단어]~[⑤단어], {①}~{⑤}, [BLANK_A]/[BLANK_B], passage_structure 등)을 절대 깨뜨리지 말고 그대로 준수하십시오.
4. 수정된 선지에 맞춰 answer, answer_detail, explanation, distractor_logic(1~5번 전체)을 완벽히 동기화하고, refinement_summary에 무엇을 어떻게 고쳤는지 교사에게 보고하십시오.

${gradeBlock}

${typeManual}`;
}

const CRITIC_REFINER_SCHEMA = {
  type: "OBJECT",
  properties: {
    defect_analysis: { type: "STRING" },
    refinement_summary: { type: "STRING" },
    quality_checklist: { type: "ARRAY", items: { type: "STRING" } },
    question: { type: "STRING" },
    modified_passage: { type: "STRING", nullable: true },
    summary_sentence: { type: "STRING", nullable: true },
    passage_structure: {
      type: "OBJECT",
      nullable: true,
      properties: {
        intro: { type: "STRING", nullable: true },
        A: { type: "STRING", nullable: true },
        B: { type: "STRING", nullable: true },
        C: { type: "STRING", nullable: true },
      },
    },
    insertion_sentence: { type: "STRING", nullable: true },
    options: { type: "ARRAY", items: { type: "STRING" } },
    answer: { type: "STRING" },
    answer_detail: { type: "STRING", nullable: true },
    explanation: { type: "STRING" },
    points: { type: "INTEGER", nullable: true },
    difficulty_reason: { type: "STRING", nullable: true },
    distractor_logic: {
      type: "OBJECT",
      properties: {
        "1": { type: "STRING" },
        "2": { type: "STRING" },
        "3": { type: "STRING" },
        "4": { type: "STRING" },
        "5": { type: "STRING" },
      },
      required: ["1", "2", "3", "4", "5"],
    },
  },
  required: [
    "defect_analysis",
    "refinement_summary",
    "quality_checklist",
    "question",
    "options",
    "answer",
    "explanation",
    "distractor_logic",
  ],
};

function buildBlindTestSheet(targetType, rawPassage, draft) {
  let sheet = `[문항 유형]: ${targetType}\n[발문]: ${draft.question || ""}\n\n`;
  if (draft.insertion_sentence) {
    sheet += `[주어진 문장]:\n${draft.insertion_sentence}\n\n`;
  }
  if (targetType === "ordering" && draft.passage_structure) {
    sheet += `[주어진 도입 글]:\n${draft.passage_structure.intro || ""}\n\n`;
    ["A", "B", "C"].forEach((k) => {
      if (draft.passage_structure[k]) {
        sheet += `(${k}) ${draft.passage_structure[k]}\n\n`;
      }
    });
  } else {
    sheet += `[지문]:\n${draft.modified_passage || rawPassage}\n\n`;
  }
  if (draft.summary_sentence) {
    sheet += `[요약문]:\n${draft.summary_sentence}\n\n`;
  }
  sheet += `[선택지]:\n`;
  (draft.options || []).forEach((opt, idx) => {
    sheet += `${idx + 1}번 (${String.fromCharCode(9312 + idx)}): ${opt}\n`;
  });
  return sheet;
}

// @split-body-end
export { BLIND_SOLVER_SYSTEM_PROMPT, BLIND_SOLVER_SCHEMA, CRITIC_AUDIT_SYSTEM_PROMPT, CRITIC_AUDIT_SCHEMA, buildCriticRefinerPrompt, CRITIC_REFINER_SCHEMA, buildBlindTestSheet }; // @split-export
