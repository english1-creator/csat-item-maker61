import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { splitPassageAndFootnotes } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   7. PASSAGE & SPECIALIZED UI RENDERERS
   ═══════════════════════════════════════════════════════════════════════════ */
const PIPELINE_LEVELS = {
  full: {
    label: "🧠 정밀 검수",
    calls: [3, 5],
    desc: "출제위원 초안 → 블라인드 수험생 풀이 → 검토위원 감수. 불일치·모호성이 있으면 자가 교정과 2차 재풀이까지 수행합니다.",
  },
  light: {
    label: "⚖️ 가벼운 검수",
    calls: [2, 2],
    desc: "초안을 만든 뒤 블라인드 수험생 AI가 1회 풀어 정답 일치만 확인합니다. 불일치하면 경고를 표시합니다(자가 교정 없음).",
  },
  fast: {
    label: "⚡ 빠른 출제",
    calls: [1, 1],
    desc: "단일 호출로 초안만 생성합니다. 검증은 교사가 직접 합니다.",
  },
};

function formatAiCallRange(level, itemCount) {
  const per = (PIPELINE_LEVELS[level] || PIPELINE_LEVELS.full).calls;
  const n = Math.max(0, itemCount || 0);
  const lo = per[0] * n;
  const hi = per[1] * n;
  return lo === hi ? `약 ${lo}회` : `약 ${lo}~${hi}회`;
}

function StatusBadge({ status }) {
  const configs = {
    idle: { bg: "bg-slate-500/15", textCls: "text-slate-300", label: "대기 중" },
    planning: { bg: "bg-indigo-500/20", textCls: "text-indigo-300", label: "플래너 지문 DNA 진단 중..." },
    analyzing: { bg: "bg-blue-500/20", textCls: "text-blue-300", label: "출제위원 초안 설계 중..." },
    generating: { bg: "bg-purple-500/20", textCls: "text-purple-300", label: "KICE 기준 문항 설계 중..." },
    blind_solving: { bg: "bg-cyan-500/20", textCls: "text-cyan-300", label: "블라인드 수험생 독립 풀이 중..." },
    reviewing: { bg: "bg-amber-500/20", textCls: "text-amber-300", label: "수석 검토위원 감수 중..." },
    critic_refining: { bg: "bg-orange-500/25", textCls: "text-orange-300", label: "결함 감지 · 자가 교정 중..." },
    re_verifying: { bg: "bg-teal-500/20", textCls: "text-teal-300", label: "교정본 2차 블라인드 재검증 중..." },
    done: { bg: "bg-emerald-500/20", textCls: "text-emerald-300", label: "검증 및 출제 완료" },
    error: { bg: "bg-rose-500/20", textCls: "text-rose-300", label: "오류 발생" },
  };
  const c = configs[status] || configs.idle;
  const isRunning = [
    "planning",
    "analyzing",
    "generating",
    "blind_solving",
    "reviewing",
    "critic_refining",
    "re_verifying",
  ].includes(status);

  return (
    <span
      role="status"
      aria-live="polite"
      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold ${c.bg} ${c.textCls}`}
    >
      {isRunning && <span className="w-2 h-2 rounded-full bg-current animate-ping" />}
      {c.label}
    </span>
  );
}

const AUDIT_WARNING_VERDICTS = new Set(["WARNING_REVIEW", "LIGHT_WARNING"]);

function AgentAuditPanel({ audit }) {
  if (!audit) return null;

  const verdictConfig = {
    VERIFIED_PASS: {
      title: "1차 블라인드 크로스체크 무결성 통과",
      badgeCls: "bg-emerald-500/20 text-emerald-300 border-emerald-400/40",
      icon: "🛡️",
    },
    SELF_CORRECTED: {
      title: "검토위원 자가 교정(Self-Correction) 및 재검증 완료",
      badgeCls: "bg-amber-500/20 text-amber-200 border-amber-400/40",
      icon: "🛠️",
    },
    WARNING_REVIEW: {
      title: "자가 교정 수행됨 · 교사 최종 검토 권장",
      badgeCls: "bg-rose-500/20 text-rose-200 border-rose-400/40",
      icon: "⚠️",
    },
    LIGHT_PASS: {
      title: "가벼운 검수 · 블라인드 1회 풀이 정답 일치",
      badgeCls: "bg-sky-500/20 text-sky-200 border-sky-400/40",
      icon: "⚖️",
    },
    LIGHT_WARNING: {
      title: "가벼운 검수 · 정답 불일치/모호성 감지 · 교사 확인 필요",
      badgeCls: "bg-rose-500/20 text-rose-200 border-rose-400/40",
      icon: "⚠️",
    },
  };
  const vc = verdictConfig[audit.verdict] || verdictConfig.VERIFIED_PASS;

  return (
    <div className="mb-4 p-4 sm:p-5 rounded-2xl bg-slate-950/90 border border-cyan-500/35 space-y-4 text-xs sm:text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <span className="text-base">{vc.icon}</span>
          <div>
            <div className="font-extrabold text-cyan-200">
              AI 출제·검토 위원회 다중 에이전트 심의 회의록
            </div>
            <div className="text-[11px] text-slate-400">
              출제위원(Drafter) → 블라인드 수험생(Blind Solver) → 수석 검토위원(Critic) 3자 교차 검증
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`px-2.5 py-1 rounded-lg text-xs font-extrabold border ${vc.badgeCls}`}>
            {vc.title}
          </span>
          <span className="px-2.5 py-1 rounded-lg text-xs font-black bg-cyan-500/20 text-cyan-200 border border-cyan-400/30">
            신뢰도 {audit.finalConfidence || 95}%
          </span>
        </div>
      </div>

      {Array.isArray(audit.solverAttempts) &&
        audit.solverAttempts.map((att, idx) => (
          <div
            key={idx}
            className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-extrabold text-cyan-300">
                🧑‍🎓 블라인드 수험생 에이전트 {att.round}차 독립 풀이 (정답 미제공 상태)
              </span>
              <div className="flex items-center gap-2 text-xs">
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                  출제 의도: {att.intendedAnswerNum}번 / 수험생 도출: {att.selectedOptionNum}번
                </span>
                <span
                  className={`px-2 py-0.5 rounded font-extrabold ${
                    att.isMatch && !att.hasAmbiguity
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {att.isMatch
                    ? att.hasAmbiguity
                      ? "정답 일치 · 모호성 지적"
                      : `정답 일치 (확신도 ${att.confidence}%)`
                    : "정답 불일치 감지!"}
                </span>
              </div>
            </div>

            <p className="text-slate-200 leading-relaxed m-0">
              <strong className="text-slate-400 mr-1">[풀이 추론]</strong>
              {att.reasoningTrace}
            </p>

            {att.hasAmbiguity && att.ambiguityReport && (
              <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-200 text-xs">
                <strong>🚩 복수 정답 / 모호성 지적:</strong> {att.ambiguityReport}
              </div>
            )}

            {att.optionEvaluations && (
              <details className="text-xs text-slate-300 pt-1">
                <summary className="cursor-pointer font-bold text-slate-400 hover:text-cyan-300">
                  ▸ 수험생 에이전트의 선지 ①~⑤ 소거 근거 펼쳐보기
                </summary>
                <div className="mt-2 space-y-1 pl-2 border-l-2 border-cyan-500/30">
                  {["1", "2", "3", "4", "5"].map((k) =>
                    att.optionEvaluations[k] ? (
                      <div key={k}>
                        <strong className="text-cyan-300 mr-1.5">
                          {String.fromCharCode(9311 + Number(k))}
                        </strong>
                        {att.optionEvaluations[k]}
                      </div>
                    ) : null
                  )}
                </div>
              </details>
            )}
          </div>
        ))}

      {audit.criticReport && (
        <div className="p-3.5 rounded-xl bg-indigo-950/25 border border-indigo-400/30 space-y-2">
          <div className="font-extrabold text-indigo-300">
            👨‍⚖️ 수석 검토위원 에이전트 최종 평결 및 교정 보고
          </div>
          {audit.criticReport.defectAnalysis && (
            <p className="text-slate-200 leading-relaxed m-0">
              <strong className="text-amber-300 mr-1.5">[결함 원인 분석]</strong>
              {audit.criticReport.defectAnalysis}
            </p>
          )}
          <p className="text-slate-200 leading-relaxed m-0">
            <strong className="text-emerald-300 mr-1.5">
              {audit.verdict === "SELF_CORRECTED" ? "[자가 교정 조치]" : "[감수 총평]"}
            </strong>
            {audit.criticReport.summary}
          </p>
          {Array.isArray(audit.criticReport.checklist) &&
            audit.criticReport.checklist.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {audit.criticReport.checklist.map((chk, i) => (
                  <span
                    key={i}
                    className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-500/15 text-emerald-200 border border-emerald-500/25"
                  >
                    ✓ {chk}
                  </span>
                ))}
              </div>
            )}
        </div>
      )}
    </div>
  );
}

function PassageRender({ text, label, type, darkMode = true }) {
  const { singleBodyText, footnoteLines } = useMemo(() => {
    const { bodyText, footnoteLines: fns } = splitPassageAndFootnotes(text);
    const merged = bodyText
      .replace(/-\r?\n\s*([a-z])/g, "$1")
      .replace(/\r?\n+/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    return { singleBodyText: merged, footnoteLines: fns };
  }, [text]);

  const parts = useMemo(() => {
    if (!singleBodyText) return [];
    const resultParts = [];
    const re = /\[BLANK\]|\[TARGET:([^\]]+)\]|\[([①②③④⑤])([^\]]*)\]|\{([①②③④⑤])\}/g;
    let lastIndex = 0;
    let match;
    while ((match = re.exec(singleBodyText)) !== null) {
      if (match.index > lastIndex) {
        resultParts.push({ kind: "text", value: singleBodyText.slice(lastIndex, match.index) });
      }
      if (match[0] === "[BLANK]") {
        resultParts.push({ kind: "blank" });
      } else if (match[1] !== undefined) {
        resultParts.push({ kind: "target", expr: match[1] });
      } else if (match[2]) {
        resultParts.push({ kind: "underline", num: match[2], word: match[3] });
      } else if (match[4]) {
        resultParts.push({ kind: "marker", num: match[4] });
      }
      lastIndex = re.lastIndex;
    }
    if (lastIndex < singleBodyText.length) {
      resultParts.push({ kind: "text", value: singleBodyText.slice(lastIndex) });
    }
    return resultParts;
  }, [singleBodyText]);

  if (!text) return null;
  const isIrrelevant = type === "irrelevant";

  return (
    <div
      className={`p-4 sm:p-5 rounded-xl mb-4 border ${
        darkMode
          ? "bg-slate-900/60 border-slate-700/70 text-slate-100"
          : "bg-slate-50 border-slate-300 text-slate-900"
      }`}
    >
      {label && (
        <div className="text-[11px] font-extrabold text-slate-400 uppercase tracking-wider mb-2.5">
          {label}
        </div>
      )}
      <p className="leading-[2.05] m-0 font-serif tracking-wide text-justify indent-3">
        {parts.map((p, i) => {
          if (p.kind === "blank") {
            return (
              <span
                key={i}
                aria-label="빈칸 추론 위치"
                className="inline-block min-w-[140px] sm:min-w-[175px] h-[1.35em] align-middle mx-1.5 px-3 rounded bg-purple-500/20 border-b-2 border-purple-400 ring-1 ring-purple-400/30"
              />
            );
          }
          if (p.kind === "target") {
            return (
              <span
                key={i}
                className="underline decoration-2 decoration-teal-400 underline-offset-4 bg-teal-500/15 px-1.5 py-0.5 rounded font-bold text-teal-200"
              >
                {p.expr}
              </span>
            );
          }
          if (p.kind === "underline") {
            return (
              <span
                key={i}
                className={`underline decoration-2 decoration-purple-400 underline-offset-4 font-bold mx-0.5 ${
                  darkMode ? "text-white" : "text-slate-900"
                }`}
              >
                <sup className="text-xs text-purple-300 font-extrabold mr-0.5">{p.num}</sup>
                {p.word}
              </span>
            );
          }
          if (p.kind === "marker") {
            return (
              <span
                key={i}
                className={`inline-flex items-center justify-center px-2 py-0.5 mx-1 rounded text-xs font-extrabold align-middle ${
                  isIrrelevant
                    ? "bg-amber-500/20 text-amber-200 border border-amber-400/40"
                    : "bg-rose-500/20 text-rose-200 border border-rose-400/40"
                }`}
              >
                {isIrrelevant ? p.num : `[ ${p.num} ]`}
              </span>
            );
          }
          return <span key={i}>{p.value}</span>;
        })}
      </p>
      {footnoteLines.length > 0 && (
        <div className="mt-3 pt-2 border-t border-slate-700/40 text-right text-xs text-slate-400 font-sans space-y-0.5">
          {footnoteLines.map((fn, idx) => (
            <div key={idx}>{fn}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function SummaryBox({ summarySentence }) {
  if (!summarySentence) return null;
  const parts = [];
  const re = /\[BLANK_A\]|\[BLANK_B\]|\(A\)\s*_{2,}|\(B\)\s*_{2,}/g;
  let lastIndex = 0;
  let match;
  while ((match = re.exec(summarySentence)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ kind: "text", value: summarySentence.slice(lastIndex, match.index) });
    }
    parts.push({ kind: "blank", label: match[0].includes("A") ? "(A)" : "(B)" });
    lastIndex = re.lastIndex;
  }
  if (lastIndex < summarySentence.length) {
    parts.push({ kind: "text", value: summarySentence.slice(lastIndex) });
  }

  return (
    <div className="mb-4">
      <div className="flex justify-center my-2" aria-hidden="true">
        <div className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-black bg-violet-500/20 text-violet-200 border border-violet-400/40">
          ↓
        </div>
      </div>
      <div className="p-4 sm:p-5 rounded-xl bg-violet-950/30 border border-violet-500/40">
        <div className="text-[11px] font-extrabold text-violet-300 uppercase tracking-wider mb-2">
          Summary (요약문)
        </div>
        <p className="leading-[2.0] text-slate-100 m-0 font-serif">
          {parts.map((p, i) =>
            p.kind === "blank" ? (
              <span
                key={i}
                className="inline-flex items-center gap-1.5 mx-1.5 px-3 py-0.5 rounded bg-violet-500/25 border-b-2 border-violet-300 font-bold text-violet-100"
              >
                <span>{p.label}</span>
                <span className="tracking-widest opacity-75">________</span>
              </span>
            ) : (
              <span key={i}>{p.value}</span>
            )
          )}
        </p>
      </div>
    </div>
  );
}

function OrderingDisplay({ structure }) {
  if (!structure || typeof structure !== "object") return null;
  const hasContent = ["intro", "A", "B", "C"].some((k) => Boolean(structure[k]));
  if (!hasContent) return null;

  const meta = {
    intro: { label: "주어진 글", cls: "border-blue-500/40 bg-blue-950/20 text-blue-300" },
    A: { label: "(A)", cls: "border-amber-500/40 bg-amber-950/20 text-amber-300" },
    B: { label: "(B)", cls: "border-emerald-500/40 bg-emerald-950/20 text-emerald-300" },
    C: { label: "(C)", cls: "border-purple-500/40 bg-purple-950/20 text-purple-300" },
  };

  return (
    <div className="space-y-2.5 mb-4">
      {["intro", "A", "B", "C"].map((key) => {
        const val = structure[key];
        if (!val) return null;
        return (
          <div key={key} className={`p-3.5 sm:p-4 rounded-xl border ${meta[key].cls}`}>
            <span className="inline-block text-xs font-extrabold mr-2 px-2 py-0.5 rounded bg-white/10">
              {meta[key].label}
            </span>
            <span className="leading-[1.95] text-slate-100 font-serif">{val}</span>
          </div>
        );
      })}
    </div>
  );
}

// @split-body-end
export { PIPELINE_LEVELS, formatAiCallRange, StatusBadge, AUDIT_WARNING_VERDICTS, AgentAuditPanel, PassageRender, SummaryBox, OrderingDisplay }; // @split-export
