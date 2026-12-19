import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   4-C. AUTONOMOUS BLUEPRINT PLANNER & SHARED MEMORY ORCHESTRATOR
   ═══════════════════════════════════════════════════════════════════════════ */
const BLUEPRINT_PLANNER_SYSTEM_PROMPT = `당신은 한국교육과정평가원(KICE) 수능 영어 출제 본부의 [자율 지문 진단 및 N제 설계 기획자(Autonomous Blueprint Planner Agent)]입니다.
사용자가 유형을 일일이 고민해 고르기 전에, 입력된 영어 지문의 담화 DNA(논리 전개 패턴, 응집·결속 장치 밀도, 추론·비유 깊이, 어법·어휘 변형 잠재력)를 정밀 스캔하여 최적의 출제 포트폴리오(3~4개 유형 조합)를 역제안하고, N제 세트 동시 출제 시 문항 간 타겟 구간이 절대 겹치지 않도록 [타겟 분산 설계도(Target Dispersion Blueprint)]를 수립하십시오.

<설계 원칙>
1. recommended_portfolio의 type_code는 반드시 [topic, title, main_point, claim, purpose, mood, atmosphere, blank, implication, grammar, vocabulary, ordering, insertion, irrelevant, summary, content_match] 중에서 지문에 가장 변별력이 높은 3~4개 유형만 엄선하여 적합도(fit_score: 75~99) 내림차순으로 제시하십시오.
2. [핵심: N제 타겟 분산 배정(assigned_target)]: 추천된 유형들을 한 시험지 세트로 동시 출제할 때 모든 문항이 똑같은 결론 문장 하나만 중복 타겟팅하지 않도록, 각 유형마다 서로 다른 타겟 문장 위치·전환 구간·구문 포인트를 구체적으로 배정하십시오.
3. 지문 특성상 출제가 부적합하거나 변별력이 떨어지는 유형(예: 학술 설명문에서의 심경 변화, 실용문 목적 등)은 unsuitable_types 배열에 한글 유형명과 사유를 짧게 명시하여 사전 경고하십시오.`;

const BLUEPRINT_PLANNER_SCHEMA = {
  type: "OBJECT",
  properties: {
    structure_pattern: { type: "STRING" },
    cohesion_score: { type: "INTEGER" },
    inference_score: { type: "INTEGER" },
    linguistic_score: { type: "INTEGER" },
    executive_briefing: { type: "STRING" },
    recommended_portfolio: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          type_code: { type: "STRING" },
          fit_score: { type: "INTEGER" },
          rationale: { type: "STRING" },
          assigned_target: { type: "STRING" },
        },
        required: ["type_code", "fit_score", "rationale", "assigned_target"],
      },
    },
    unsuitable_types: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
  },
  required: [
    "structure_pattern",
    "cohesion_score",
    "inference_score",
    "linguistic_score",
    "executive_briefing",
    "recommended_portfolio",
    "unsuitable_types",
  ],
};

function extractQuestionFootprint(type, label, resultObj) {
  if (!resultObj || resultObj.is_suitable === false) return null;
  let targetSummary = "";
  if (type === "blank" && resultObj.modified_passage) {
    const sentences = resultObj.modified_passage.split(/(?<=[.!?])\s+/);
    const blankSent = sentences.find((s) => s.includes("[BLANK]")) || "[BLANK] 포함 문장";
    targetSummary = `빈칸 타겟 문장: "${blankSent.slice(0, 110)}" (정답: ${resultObj.answer || ""})`;
  } else if (type === "implication" && resultObj.modified_passage) {
    const m = resultObj.modified_passage.match(/\[TARGET:([^\]]+)\]/);
    targetSummary = `함축 밑줄 표현: "${m ? m[1] : "비유 표현"}"`;
  } else if (type === "insertion" && resultObj.insertion_sentence) {
    targetSummary = `문장 삽입 추출문: "${resultObj.insertion_sentence.slice(0, 110)}"`;
  } else if ((type === "grammar" || type === "vocabulary") && resultObj.modified_passage) {
    const markers = [...resultObj.modified_passage.matchAll(/\[([①②③④⑤][^\]]+)\]/g)]
      .map((m) => m[1])
      .join(", ");
    targetSummary = `밑줄 포인트: [${markers}] / 정답 단서: ${resultObj.answer_detail || resultObj.answer || ""}`;
  } else if (type === "irrelevant" && resultObj.answer) {
    targetSummary = `무관한 문장 배치 번호: ${resultObj.answer}`;
  } else if (type === "summary" && resultObj.summary_sentence) {
    targetSummary = `요약문 구조: "${resultObj.summary_sentence.slice(0, 100)}"`;
  } else {
    targetSummary = `발문 초점: "${resultObj.question || label}" / 정답 핵심: "${(resultObj.answer || "").slice(0, 80)}"`;
  }
  return `- [${label}] ${targetSummary}`;
}

// @split-body-end
export { BLUEPRINT_PLANNER_SYSTEM_PROMPT, BLUEPRINT_PLANNER_SCHEMA, extractQuestionFootprint }; // @split-export
