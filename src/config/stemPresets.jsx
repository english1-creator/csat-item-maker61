import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   3. CSAT STEM PRESETS (16종 표준 유형 + 직접 입력)
   ═══════════════════════════════════════════════════════════════════════════ */
const STEM_PRESETS = [
  { group: "대의 파악", label: "주제 (Topic)", value: "다음 글의 주제로 가장 적절한 것은?", type: "topic" },
  { group: "대의 파악", label: "제목 (Title)", value: "다음 글의 제목으로 가장 적절한 것은?", type: "title" },
  { group: "대의 파악", label: "요지 (Main Point)", value: "다음 글의 요지로 가장 적절한 것은?", type: "main_point" },
  { group: "대의 파악", label: "주장 (Claim)", value: "다음 글에서 필자가 주장하는 바로 가장 적절한 것은?", type: "claim" },
  { group: "대의 파악", label: "목적 (Purpose)", value: "다음 글의 목적으로 가장 적절한 것은?", type: "purpose" },
  { group: "심경/분위기", label: "심경 변화 (Mood)", value: "다음 글에 드러난 'I'의 심경 변화로 가장 적절한 것은?", type: "mood" },
  { group: "심경/분위기", label: "분위기 (Atmosphere)", value: "다음 글의 분위기로 가장 적절한 것은?", type: "atmosphere" },
  { group: "추론", label: "빈칸추론 (Blank)", value: "다음 글의 빈칸에 들어갈 말로 가장 적절한 것은?", type: "blank" },
  { group: "추론", label: "함축의미 (Implication)", value: "다음 글의 밑줄 친 부분이 의미하는 바로 가장 적절한 것은?", type: "implication" },
  { group: "어법/어휘", label: "어법 (Grammar)", value: "다음 글의 밑줄 친 부분 중, 어법상 틀린 것은?", type: "grammar" },
  { group: "어법/어휘", label: "어휘 (Vocabulary)", value: "다음 글의 밑줄 친 부분 중, 문맥상 낱말의 쓰임이 적절하지 않은 것은?", type: "vocabulary" },
  { group: "글의 구조", label: "글의 순서 (Ordering)", value: "주어진 글 다음에 이어질 글의 순서로 가장 적절한 것은?", type: "ordering" },
  { group: "글의 구조", label: "문장 삽입 (Insertion)", value: "글의 흐름으로 보아, 주어진 문장이 들어가기에 가장 적절한 곳은?", type: "insertion" },
  { group: "글의 구조", label: "무관한 문장 (Irrelevant)", value: "다음 글에서 전체 흐름과 관계 없는 문장은?", type: "irrelevant" },
  { group: "기타", label: "요약문완성 (Summary)", value: "다음 글의 내용을 한 문장으로 요약하고자 한다. 빈칸 (A), (B)에 들어갈 말로 가장 적절한 것은?", type: "summary" },
  { group: "기타", label: "내용 일치/불일치", value: "다음 글의 내용과 일치하지 않는 것은?", type: "content_match" },
  { group: "기타", label: "직접 입력", value: "", type: "custom" },
];

const GROUPS = [...new Set(STEM_PRESETS.map((p) => p.group))];

const BATCH_PRESETS = [
  { label: "🔥 내신 빈출 4종", types: ["topic", "blank", "grammar", "ordering"] },
  { label: "🧠 킬러 추론 4종", types: ["blank", "implication", "ordering", "insertion"] },
  { label: "📖 대의·요약 3종", types: ["topic", "title", "summary"] },
  { label: "🔍 어법·어휘·무관 3종", types: ["grammar", "vocabulary", "irrelevant"] },
];

const TYPE_META = {
  topic: { emoji: "📋", color: "#3b82f6" },
  title: { emoji: "🏷️", color: "#8b5cf6" },
  main_point: { emoji: "💡", color: "#f59e0b" },
  claim: { emoji: "📢", color: "#ef4444" },
  purpose: { emoji: "🎯", color: "#10b981" },
  mood: { emoji: "🎭", color: "#ec4899" },
  atmosphere: { emoji: "🌫️", color: "#6366f1" },
  blank: { emoji: "🔲", color: "#a855f7" },
  implication: { emoji: "🔍", color: "#14b8a6" },
  grammar: { emoji: "📐", color: "#f97316" },
  vocabulary: { emoji: "📖", color: "#06b6d4" },
  ordering: { emoji: "🔀", color: "#84cc16" },
  insertion: { emoji: "📌", color: "#e11d48" },
  irrelevant: { emoji: "✂️", color: "#a8a29e" },
  summary: { emoji: "📝", color: "#7c3aed" },
  content_match: { emoji: "✅", color: "#059669" },
  custom: { emoji: "⚙️", color: "#94a3b8" },
};

const ANALYSIS_LABELS = {
  genre: "담화 장르",
  topic: "중심 소재",
  main_idea: "핵심 논지 (Main Idea)",
  key_vocabulary: "핵심 평가 어휘",
  structure: "논리 전개 구조",
  grammar_points: "주요 구문·어법",
  cohesion_devices: "응집·결속 장치",
};

// @split-body-end
export { STEM_PRESETS, GROUPS, BATCH_PRESETS, TYPE_META, ANALYSIS_LABELS }; // @split-export
