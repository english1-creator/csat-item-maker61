import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AUDIT_WARNING_VERDICTS, AgentAuditPanel, OrderingDisplay, PassageRender, SummaryBox } from "./renderers.jsx"; // @split-import
import { ANALYSIS_LABELS, STEM_PRESETS, TYPE_META } from "../config/stemPresets.jsx"; // @split-import
import { CIRCLE_NUMS, evaluateQuestionDifficulty, formatStemWithPoints, getEffectivePoints, getPassageLabel, getRegenQuickChips, normalizeQuestionResult, resolveAnswerIndex, stripLeadingChoicePrefix, validateQuestionStructure } from "../data/samplePassages.jsx"; // @split-import
import { sanitizeInputText } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   8. AUTONOMOUS BLUEPRINT PLANNER PANEL & QUESTION RESULT CARD
   ═══════════════════════════════════════════════════════════════════════════ */
function BlueprintPlannerPanel({
  blueprint,
  isBusy,
  onRescan,
  onClose,
  onRunSingleFromPlan,
  onApplyBatchTypesOnly,
  onLaunchOrchestratedBatch,
}) {
  if (!blueprint) return null;

  const validPortfolio = (blueprint.recommended_portfolio || []).filter((item) =>
    STEM_PRESETS.some((p) => p.type === item.type_code && p.type !== "custom")
  );
  const portfolioTypeCodes = validPortfolio.map((item) => item.type_code);

  const metrics = [
    { label: "응집·결속 밀도", score: blueprint.cohesion_score ?? 85, barCls: "from-cyan-500 to-blue-500" },
    { label: "추론·함의 깊이", score: blueprint.inference_score ?? 85, barCls: "from-purple-500 to-indigo-500" },
    { label: "어법·어휘 잠재력", score: blueprint.linguistic_score ?? 85, barCls: "from-emerald-500 to-teal-500" },
  ];

  return (
    <section
      aria-label="자율 지문 진단 및 N제 출제 설계도"
      className="mb-5 p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-indigo-950/55 via-slate-900/95 to-slate-950 border border-indigo-400/40 shadow-xl space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-indigo-500/25">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base">🧭</span>
            <h3 className="m-0 text-sm sm:text-base font-black text-indigo-200">
              AI 지문 DNA 진단 & N제 타겟 분산 설계도 (Blueprint)
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-500/25 text-indigo-200 border border-indigo-400/35">
              공유 메모리 타겟 분산 연동
            </span>
          </div>
          <p className="text-xs text-slate-400 m-0 mt-1">
            논리 전개 패턴:{" "}
            <strong className="text-slate-200">{blueprint.structure_pattern}</strong>
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={onRescan}
            className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-indigo-200 border border-indigo-500/30 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
          >
            🔄 재진단
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="설계도 접기"
            className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {metrics.map((m) => (
          <div key={m.label} className="p-3 rounded-xl bg-slate-950/80 border border-slate-800">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-bold text-slate-300">{m.label}</span>
              <span className="font-mono font-extrabold text-white">{m.score}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full bg-gradient-to-r ${m.barCls}`}
                style={{ width: `${Math.min(100, Math.max(8, m.score))}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      <div className="p-3.5 rounded-xl bg-indigo-950/35 border border-indigo-400/30 text-xs sm:text-sm text-indigo-100 leading-relaxed">
        <strong className="text-indigo-300 mr-1.5">💡 플래너 전략 브리핑:</strong>
        {blueprint.executive_briefing}
      </div>

      {validPortfolio.length > 0 && (
        <div className="space-y-2.5">
          <div className="text-xs font-extrabold text-slate-300">
            🎯 최적 추천 포트폴리오 및 문항별 타겟 분산 배정 ({validPortfolio.length}종)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {validPortfolio.map((item, idx) => {
              const preset = STEM_PRESETS.find((p) => p.type === item.type_code);
              const meta = TYPE_META[item.type_code] || TYPE_META.custom;
              return (
                <div
                  key={`${item.type_code}_${idx}`}
                  className="p-3.5 rounded-xl bg-slate-950/85 border border-slate-800 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-xs px-2.5 py-0.5 rounded-lg font-extrabold"
                        style={{
                          background: meta.color + "22",
                          color: meta.color,
                          border: `1px solid ${meta.color}45`,
                        }}
                      >
                        #{idx + 1} {meta.emoji} {preset?.label || item.type_code}
                      </span>
                      <span className="px-2 py-0.5 rounded-md text-xs font-black bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                        적합도 {item.fit_score}%
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed m-0">{item.rationale}</p>
                    <div className="p-2 rounded-lg bg-indigo-950/40 border border-indigo-500/25 text-[11px] text-indigo-200 leading-relaxed">
                      <strong className="text-indigo-300">🎯 배정 타겟:</strong> {item.assigned_target}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onRunSingleFromPlan(item)}
                      className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-slate-800 hover:bg-purple-600 text-slate-200 hover:text-white border border-slate-700 transition disabled:opacity-40 cursor-pointer"
                    >
                      ⚡ 이 설계로 단일 출제
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {Array.isArray(blueprint.unsuitable_types) && blueprint.unsuitable_types.length > 0 && (
        <div className="p-3 rounded-xl bg-rose-950/25 border border-rose-500/25 text-xs text-rose-200">
          <strong className="text-rose-300 mr-1.5">🚫 출제 비권장 유형:</strong>
          {blueprint.unsuitable_types.join(" · ")}
        </div>
      )}

      {portfolioTypeCodes.length > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onApplyBatchTypesOnly(portfolioTypeCodes)}
            className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-slate-800 text-amber-200 border border-amber-400/35 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
          >
            📌 N제 유형 선택에만 반영 ({portfolioTypeCodes.length}종)
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onLaunchOrchestratedBatch(portfolioTypeCodes)}
            className="px-4 py-2 rounded-xl text-xs font-black bg-gradient-to-r from-amber-400 to-orange-500 text-slate-950 shadow-lg hover:brightness-105 disabled:opacity-40 cursor-pointer"
          >
            🚀 추천 {portfolioTypeCodes.length}종 N제 타겟 분산 일괄 출제
          </button>
        </div>
      )}
    </section>
  );
}

function QuestionResultCard({
  result,
  itemType,
  itemLabel,
  rawPassage,
  questionNumber = null,
  sourceTitle = "",
  folderName = "",
  itemTags = [],
  bankId = null,
  isInCart = false,
  onToggleCart = null,
  recommendedIdx = -1,
  onSwitchRecommended = null,
  onUpdateResult = null,
  onRegenerate = null,
  onDelete = null,
  isRegenerating = false,
  darkMode = true,
}) {
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [showSolution, setShowSolution] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [draftQuestion, setDraftQuestion] = useState("");
  const [draftOptions, setDraftOptions] = useState([]);
  const [editError, setEditError] = useState("");
  const [showRegenPanel, setShowRegenPanel] = useState(false);
  const [regenCondition, setRegenCondition] = useState("");

  useEffect(() => {
    if (result) {
      setDraftQuestion(result.question || "");
      setDraftOptions(Array.isArray(result.options) ? [...result.options] : []);
      setEditError("");
      setShowRegenPanel(false);
    }
  }, [result]);

  const quickChips = useMemo(() => getRegenQuickChips(itemType), [itemType]);

  const handleTriggerRegen = (condText = "") => {
    if (!onRegenerate || isRegenerating) return;
    const clean = typeof condText === "string" ? condText.trim() : "";
    onRegenerate(clean);
  };

  const handleAppendChip = (chipText) => {
    setRegenCondition((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return chipText;
      if (trimmed.includes(chipText)) return trimmed;
      return `${trimmed}, ${chipText}`;
    });
  };

  const renderRegenConditionDrawer = () => {
    if (!showRegenPanel || !onRegenerate) return null;
    return (
      <div className="mb-4 p-4 rounded-xl bg-slate-950/90 border border-cyan-400/45 shadow-inner space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-extrabold text-cyan-200 flex items-center gap-1.5">
            <span>🎛️ 맞춤 조건 지정 재생성</span>
            <span className="text-[11px] font-normal text-slate-400">
              원하는 출제 방향·타겟 위치·난이도 조건을 입력하면 AI가 최우선 반영합니다.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowRegenPanel(false)}
            className="text-xs text-slate-400 hover:text-white px-2 py-0.5 rounded cursor-pointer"
          >
            닫기 ✕
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {quickChips.map((chip, idx) => (
            <button
              key={idx}
              type="button"
              disabled={isRegenerating}
              onClick={() => handleAppendChip(chip)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-900 text-cyan-200 border border-cyan-500/30 hover:bg-cyan-500/20 transition cursor-pointer"
            >
              + {chip}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={regenCondition}
            onChange={(e) => setRegenCondition(e.target.value)}
            disabled={isRegenerating}
            placeholder="예: 빈칸을 마지막 문장의 핵심 어구로 뚫어줘 / 관계부사 어법을 정답으로 출제해줘 / 선지를 더 쉽게..."
            aria-label="문항 재생성 조건 입력"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isRegenerating) {
                handleTriggerRegen(regenCondition);
              }
            }}
            className="flex-1 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm bg-slate-900 border border-slate-700 focus:border-cyan-400 text-white outline-none"
          />
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isRegenerating || !regenCondition.trim()}
              onClick={() => handleTriggerRegen(regenCondition)}
              className="px-3.5 py-2.5 rounded-xl text-xs font-extrabold bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow hover:brightness-110 disabled:opacity-40 cursor-pointer"
            >
              {isRegenerating ? "⏳ 반영 중..." : "✨ 조건 반영 재생성"}
            </button>
            <button
              type="button"
              disabled={isRegenerating}
              onClick={() => handleTriggerRegen("")}
              title="별도 조건 없이 즉시 새로 출제합니다"
              className="px-3 py-2.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              ⚡ 바로 재생성
            </button>
          </div>
        </div>
      </div>
    );
  };

  const structuralIssues = useMemo(
    () => (result?.is_suitable === false ? [] : validateQuestionStructure(result, itemType)),
    [result, itemType]
  );
  const diffMeta = useMemo(
    () => (result ? evaluateQuestionDifficulty(itemType, result, rawPassage) : null),
    [itemType, result, rawPassage]
  );

  if (!result) return null;
  const meta = TYPE_META[itemType] || TYPE_META.custom;
  const answerIndex = resolveAnswerIndex(result.options, result.answer);
  const effectivePoints = getEffectivePoints(result, itemType, rawPassage);
  const isAllBareCircles =
    Array.isArray(result.options) &&
    result.options.length === 5 &&
    result.options.every((opt) => CIRCLE_NUMS.includes(String(opt).trim()));

  const handleTogglePointBadge = () => {
    if (!onUpdateResult) return;
    const nextPts = effectivePoints === 3 ? 2 : 3;
    onUpdateResult({
      ...result,
      points: nextPts,
      difficulty_score: result.difficulty_score ?? diffMeta.score,
      difficulty_reason: result.difficulty_reason ?? diffMeta.reason,
    });
  };

  const handleSaveInlineEdit = () => {
    if (!onUpdateResult) {
      setIsEditing(false);
      return;
    }
    const emptyIdx = draftOptions.findIndex((o) => !String(o ?? "").trim());
    if (emptyIdx !== -1) {
      setEditError(`${emptyIdx + 1}번 선택지가 비어 있어 저장하지 않았습니다. 내용을 채운 뒤 [수정 완료]를 눌러 주세요.`);
      return;
    }
    setEditError("");
    const prevAnsIdx = resolveAnswerIndex(result.options, result.answer);
    const updatedAnswer =
      prevAnsIdx !== -1 && draftOptions[prevAnsIdx] ? draftOptions[prevAnsIdx] : result.answer;

    onUpdateResult(
      normalizeQuestionResult(
        {
          ...result,
          question: sanitizeInputText(draftQuestion, 500),
          options: draftOptions.map((o) => sanitizeInputText(o, 400)),
          answer: updatedAnswer,
        },
        itemType
      )
    );
    setIsEditing(false);
  };

  if (result.is_suitable === false) {
    return (
      <div
        role="alert"
        className="p-5 rounded-2xl mb-4 bg-rose-950/30 border border-rose-500/40 shadow-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-rose-300 mb-3">
          <div className="flex items-center gap-2">
            <span className="text-xl" aria-hidden="true">⚠️</span>
            <h3 className="m-0 text-base font-extrabold">
              {questionNumber ? `[문항 ${questionNumber} - ${itemLabel}] ` : ""}
              선택한 유형으로 출제하기에 적합하지 않은 지문입니다
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {onRegenerate && (
              <button
                type="button"
                disabled={isRegenerating}
                onClick={() => setShowRegenPanel((v) => !v)}
                aria-expanded={showRegenPanel}
                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-slate-800 text-cyan-200 border border-cyan-400/40 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
              >
                {isRegenerating ? "⏳ 재생성 중..." : "🔄 조건 입력·재생성"}
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                disabled={isRegenerating}
                onClick={onDelete}
                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-500/20 text-rose-200 border border-rose-400/40 hover:bg-rose-500/30 disabled:opacity-40 cursor-pointer"
              >
                🗑️ 삭제
              </button>
            )}
          </div>
        </div>
        {renderRegenConditionDrawer()}
        <p className="text-sm text-slate-200 leading-relaxed mb-4">
          <strong className="text-rose-300">출제 심의 의견:</strong> {result.unsuitable_reason}
        </p>
        {result.recommended_type && (
          <div className="p-3.5 rounded-xl bg-slate-900/80 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-sm font-bold text-amber-200">
              💡 추천 대체 유형:{" "}
              <span className="underline underline-offset-4">
                {recommendedIdx !== -1 ? STEM_PRESETS[recommendedIdx].label : result.recommended_type}
              </span>
            </div>
            {recommendedIdx !== -1 && onSwitchRecommended && (
              <button
                type="button"
                onClick={onSwitchRecommended}
                className="px-4 py-2.5 rounded-xl text-xs font-extrabold text-slate-950 bg-amber-400 hover:bg-amber-300 focus:ring-2 focus:ring-amber-200 transition cursor-pointer shrink-0"
              >
                ⚡ '{STEM_PRESETS[recommendedIdx].label.split(" ")[0]}' 유형으로 즉시 전환 후 출제
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <article
      className={`rounded-2xl p-4 sm:p-6 mb-5 border shadow-lg ${
        darkMode
          ? "bg-slate-900/75 border-purple-500/25"
          : "bg-white border-purple-300"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          {questionNumber !== null && (
            <span className="px-2.5 py-1 rounded-lg text-xs font-black text-white bg-gradient-to-r from-purple-600 to-indigo-600">
              문항 #{questionNumber}
            </span>
          )}
          <span
            className="text-xs px-2.5 py-1 rounded-lg font-extrabold"
            style={{
              background: meta.color + "22",
              color: meta.color,
              border: `1px solid ${meta.color}45`,
            }}
          >
            {meta.emoji} {itemLabel || itemType}
          </span>
          {sourceTitle && (
            <span className="text-[11px] px-2.5 py-1 rounded-lg font-extrabold bg-amber-500/15 text-amber-200 border border-amber-400/35">
              📄 {sourceTitle}
            </span>
          )}
          {folderName && (
            <span className="text-[11px] px-2 py-1 rounded-lg font-bold bg-slate-800 text-slate-300 border border-slate-700">
              📁 {folderName}
            </span>
          )}
          {Array.isArray(itemTags) &&
            itemTags.slice(0, 3).map((tg) => (
              <span
                key={tg}
                className="text-[11px] px-2 py-0.5 rounded-md font-bold bg-purple-500/15 text-purple-200 border border-purple-400/30"
              >
                #{tg}
              </span>
            ))}
          <button
            type="button"
            onClick={handleTogglePointBadge}
            disabled={!onUpdateResult}
            title={`난이도 지수 ${result.difficulty_score ?? diffMeta.score} (${
              result.difficulty_reason ?? diffMeta.reason
            }) — 클릭하여 2점/3점 배점 전환`}
            className={`text-xs px-2.5 py-1 rounded-lg font-black border transition ${
              onUpdateResult ? "cursor-pointer hover:brightness-110" : "cursor-default"
            } ${
              effectivePoints === 3
                ? "bg-rose-500/20 text-rose-200 border-rose-400/50"
                : "bg-slate-800 text-slate-300 border-slate-600"
            }`}
          >
            {effectivePoints === 3 ? "🔥 [3점]" : "2점"}
            <span className="ml-1 text-[10px] font-mono opacity-80">
              (난이도 {result.difficulty_score ?? diffMeta.score})
            </span>
          </button>
          {result.orchestration_note && (
            <span
              title={result.orchestration_note}
              className="text-[11px] px-2.5 py-1 rounded-lg font-extrabold bg-indigo-500/20 text-indigo-200 border border-indigo-400/35"
            >
              🧭 타겟 분산 조율됨
            </span>
          )}
          {result.applied_regen_condition && (
            <span
              title={`반영된 재생성 조건: ${result.applied_regen_condition}`}
              className="text-[11px] px-2.5 py-1 rounded-lg font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 max-w-[240px] truncate"
            >
              🎯 조건 반영: {result.applied_regen_condition}
            </span>
          )}
          {result.analysis && (
            <button
              type="button"
              onClick={() => setShowAnalysis((v) => !v)}
              aria-expanded={showAnalysis}
              className="px-2.5 py-1 rounded-lg text-xs font-bold bg-blue-500/15 text-blue-300 border border-blue-400/30 hover:bg-blue-500/25 transition cursor-pointer"
            >
              {showAnalysis ? "▾ 담화 분석 접기" : "▸ 지문 담화 분석"}
            </button>
          )}
          {result.agent_audit && (
            <button
              type="button"
              onClick={() => setShowAudit((v) => !v)}
              aria-expanded={showAudit}
              className={`px-2.5 py-1 rounded-lg text-xs font-extrabold border transition cursor-pointer flex items-center gap-1 ${
                AUDIT_WARNING_VERDICTS.has(result.agent_audit.verdict)
                  ? "bg-rose-500/20 text-rose-200 border-rose-400/40 hover:bg-rose-500/30"
                  : result.agent_audit.verdict === "SELF_CORRECTED"
                  ? "bg-amber-500/20 text-amber-200 border-amber-400/45 hover:bg-amber-500/30"
                  : "bg-cyan-500/15 text-cyan-200 border-cyan-400/40 hover:bg-cyan-500/25"
              }`}
            >
              <span>
                {AUDIT_WARNING_VERDICTS.has(result.agent_audit.verdict)
                  ? "⚠️ 교사 확인 필요"
                  : result.agent_audit.verdict === "SELF_CORRECTED"
                  ? "🛠️ AI 자가교정 완료"
                  : "🛡️ 블라인드 검증 통과"}
              </span>
              <span className="font-mono opacity-90">
                ({result.agent_audit.finalConfidence || 95}%)
              </span>
              <span>{showAudit ? "▾" : "▸ 심의록"}</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRegenerate && (
            <button
              type="button"
              disabled={isRegenerating}
              onClick={() => setShowRegenPanel((v) => !v)}
              aria-expanded={showRegenPanel}
              title="원하는 조건을 입력하거나 즉시 문항을 다시 생성합니다"
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold border disabled:opacity-40 transition cursor-pointer ${
                showRegenPanel
                  ? "bg-cyan-500 text-slate-950 border-cyan-300"
                  : "bg-cyan-500/15 text-cyan-200 border-cyan-400/40 hover:bg-cyan-500/25"
              }`}
            >
              {isRegenerating
                ? "⏳ 재생성 중..."
                : showRegenPanel
                ? "🎛️ 재생성 조건 접기"
                : "🔄 재생성 (조건 지정)"}
            </button>
          )}

          {onUpdateResult && !isAllBareCircles && (
            <button
              type="button"
              onClick={() => (isEditing ? handleSaveInlineEdit() : setIsEditing(true))}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-slate-200 border border-slate-600 hover:bg-slate-700 transition cursor-pointer"
            >
              {isEditing ? "💾 수정 완료" : "✏️ 발문·선지 다듬기"}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowSolution((v) => !v)}
            aria-pressed={showSolution}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
              showSolution
                ? "bg-purple-500/20 text-purple-200 border-purple-400/40"
                : "bg-slate-800 text-slate-300 border-slate-600"
            }`}
          >
            {showSolution ? "👁️ 정답·해설 표시" : "🙈 정답 숨김"}
          </button>

          {bankId && onToggleCart && (
            <button
              type="button"
              onClick={() => onToggleCart(bankId)}
              aria-pressed={isInCart}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold border transition cursor-pointer ${
                isInCart
                  ? "bg-amber-500/25 text-amber-200 border-amber-400/50"
                  : "bg-slate-800 text-slate-200 border-slate-600 hover:border-amber-400/50"
              }`}
            >
              {isInCart ? "🛒 장바구니 담김 ✓" : "🛒 장바구니 담기"}
            </button>
          )}

          {onDelete && (
            <button
              type="button"
              disabled={isRegenerating}
              onClick={onDelete}
              title="이 문항을 화면과 보관함에서 삭제합니다"
              className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-500/15 text-rose-300 border border-rose-500/35 hover:bg-rose-500/25 disabled:opacity-40 transition cursor-pointer"
            >
              🗑️ 삭제
            </button>
          )}
        </div>
      </div>

      {renderRegenConditionDrawer()}

      {isEditing && editError && (
        <div role="alert" className="mb-4 p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/45 text-xs font-bold text-rose-200">
          ⚠️ {editError}
        </div>
      )}

      {structuralIssues.length > 0 && (
        <div
          role="alert"
          className="mb-4 p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/45 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="text-xs text-rose-200 space-y-0.5">
            <div className="font-extrabold text-rose-300">
              ⚠️ 문항 형식·마커 점검 알림 ({structuralIssues.length}건)
            </div>
            <ul className="list-disc list-inside m-0 pl-1">
              {structuralIssues.map((iss, idx) => (
                <li key={idx}>{iss}</li>
              ))}
            </ul>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRegenerate && (
              <button
                type="button"
                disabled={isRegenerating}
                onClick={() => setShowRegenPanel(true)}
                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-cyan-400 text-slate-950 hover:bg-cyan-300 disabled:opacity-40 cursor-pointer"
              >
                🎛️ 조건 지정 재생성
              </button>
            )}
            {onRegenerate && (
              <button
                type="button"
                disabled={isRegenerating}
                onClick={() => handleTriggerRegen("")}
                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
              >
                {isRegenerating ? "⏳ 재생성 중..." : "🔄 즉시 재생성"}
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                disabled={isRegenerating}
                onClick={onDelete}
                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-500 text-white hover:bg-rose-400 disabled:opacity-40 cursor-pointer"
              >
                🗑️ 문항 삭제
              </button>
            )}
          </div>
        </div>
      )}

      {showAnalysis && result.analysis && (
        <div className="mb-4 p-4 rounded-xl bg-blue-950/25 border border-blue-400/25 text-xs sm:text-sm leading-relaxed space-y-1.5">
          {Object.entries(result.analysis).map(([key, val]) => {
            if (!val || (Array.isArray(val) && val.length === 0)) return null;
            return (
              <div key={key}>
                <span className="font-extrabold text-blue-300 mr-1.5">
                  - {ANALYSIS_LABELS[key] || key}:
                </span>
                <span className="text-slate-200">
                  {Array.isArray(val) ? val.join(", ") : String(val)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {showAudit && result.agent_audit && <AgentAuditPanel audit={result.agent_audit} />}

      <div className="p-4 rounded-xl mb-4 bg-purple-950/25 border border-purple-400/30">
        <div className="text-[11px] font-extrabold uppercase tracking-wider text-purple-300 mb-1">
          발문 (Stem)
        </div>
        {isEditing ? (
          <input
            type="text"
            value={draftQuestion}
            onChange={(e) => setDraftQuestion(e.target.value)}
            aria-label="발문 수정"
            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-purple-400 text-white font-bold"
          />
        ) : (
          <p className="font-extrabold leading-relaxed text-white m-0">
            {questionNumber !== null ? `${questionNumber}. ` : ""}
            {formatStemWithPoints(result.question, effectivePoints)}
          </p>
        )}
      </div>

      {result.insertion_sentence && (
        <div className="p-4 rounded-xl mb-4 bg-rose-950/25 border border-rose-400/35">
          <div className="text-[11px] font-extrabold uppercase tracking-wider mb-1.5 text-rose-300">
            주어진 문장 (Given Sentence)
          </div>
          <p className="leading-relaxed m-0 text-rose-50 font-serif font-medium">
            {result.insertion_sentence}
          </p>
        </div>
      )}

      {itemType === "ordering" && result.passage_structure ? (
        <OrderingDisplay structure={result.passage_structure} />
      ) : (
        <PassageRender
          text={result.modified_passage || rawPassage}
          label={getPassageLabel(itemType)}
          type={itemType}
          darkMode={darkMode}
        />
      )}

      {itemType === "summary" && result.summary_sentence && (
        <SummaryBox summarySentence={result.summary_sentence} />
      )}

      {!isEditing && isAllBareCircles ? (
        <div className="grid grid-cols-5 gap-2 mb-3">
          {CIRCLE_NUMS.map((circleNum, i) => {
            const isAnswer = showSolution && i === answerIndex;
            return (
              <div
                key={i}
                className={`flex flex-col sm:flex-row items-center justify-center gap-1.5 py-3 px-2 rounded-xl border transition ${
                  isAnswer
                    ? "bg-emerald-950/40 border-emerald-400/60 text-emerald-200 font-extrabold"
                    : "bg-slate-950/45 border-slate-700/60 text-slate-200 font-bold"
                }`}
              >
                <span className="text-base">{circleNum}</span>
                {isAnswer && (
                  <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-500/25 text-emerald-300 border border-emerald-400/30">
                    정답
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2 mb-3">
          {(isEditing ? draftOptions : result.options)?.map((opt, i) => {
            const circleNum = String.fromCharCode(9312 + i);
            const isAnswer = showSolution && i === answerIndex;

            return (
              <div
                key={i}
                className={`flex items-start gap-3 p-3.5 rounded-xl border transition ${
                  isAnswer
                    ? "bg-emerald-950/35 border-emerald-400/50"
                    : "bg-slate-950/45 border-slate-700/60"
                }`}
              >
                <span
                  className={`w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-xs font-extrabold mt-0.5 ${
                    isAnswer
                      ? "bg-emerald-500 text-slate-950"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {circleNum}
                </span>
                {isEditing ? (
                  <input
                    type="text"
                    value={opt}
                    aria-label={`${i + 1}번 선택지 수정`}
                    onChange={(e) => {
                      const copy = [...draftOptions];
                      copy[i] = e.target.value;
                      setDraftOptions(copy);
                    }}
                    className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-600 text-white"
                  />
                ) : (
                  <span
                    className={`leading-relaxed ${
                      isAnswer ? "text-emerald-200 font-bold" : "text-slate-200"
                    }`}
                  >
                    {stripLeadingChoicePrefix(opt) || opt}
                    {isAnswer && (
                      <span className="ml-2 text-[11px] font-extrabold px-2 py-0.5 rounded bg-emerald-500/25 text-emerald-300 border border-emerald-400/30">
                        정답
                      </span>
                    )}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showSolution && (
        <div className="mt-4 space-y-3 pt-3 border-t border-slate-700/60">
          {result.answer_detail && (
            <div className="p-4 rounded-xl bg-emerald-950/25 border border-emerald-500/30">
              <div className="text-[11px] font-extrabold uppercase tracking-wider mb-1 text-emerald-300">
                정답 도출 핵심 단서
              </div>
              <p className="text-sm leading-relaxed text-emerald-50 m-0">{result.answer_detail}</p>
            </div>
          )}

          {result.explanation && (
            <div className="p-4 rounded-xl bg-amber-950/20 border border-amber-500/25">
              <div className="text-[11px] font-extrabold uppercase tracking-wider mb-1.5 text-amber-300">
                수능·학평 기준 상세 해설
              </div>
              <p className="text-sm leading-relaxed text-slate-200 m-0 whitespace-pre-wrap">
                {result.explanation}
              </p>
            </div>
          )}

          {result.distractor_logic && (
            <div className="p-4 rounded-xl bg-indigo-950/20 border border-indigo-500/25">
              <div className="text-[11px] font-extrabold uppercase tracking-wider mb-2.5 text-indigo-300">
                선택지별 정오답 및 매력적 오답(교란지) 분석
              </div>
              <div className="space-y-1.5">
                {["1", "2", "3", "4", "5"].map((key) => {
                  const val = result.distractor_logic[key];
                  if (!val) return null;
                  const idx = Number(key) - 1;
                  const isAns = idx === answerIndex;
                  return (
                    <div
                      key={key}
                      className={`p-2.5 rounded-lg text-xs sm:text-sm leading-relaxed ${
                        isAns
                          ? "bg-emerald-500/10 text-emerald-100 border border-emerald-500/25"
                          : "bg-slate-900/60 text-slate-200"
                      }`}
                    >
                      <span className="font-extrabold text-indigo-300 mr-2">
                        {String.fromCharCode(9311 + Number(key))}
                      </span>
                      {val}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

// @split-body-end
export { BlueprintPlannerPanel, QuestionResultCard }; // @split-export
