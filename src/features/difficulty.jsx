import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { EXAM_DIFFICULTY_PROFILES } from "../config/examDifficultyProfiles.jsx"; // @split-import
import { splitPassageAndFootnotes } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   D2. 학년·시기별 난이도 반영 지문 생성 (측정 → 목표 → 지시문 → 실측 검증)
   ═══════════════════════════════════════════════════════════════════════════ */
const DIFFICULTY_SEASONS = {
  off: { label: "기존 기준 (난이도 프로파일 끔)" },
  mar: { label: "3월 모의고사 실측", short: "3월", month: 3 },
  jun: { label: "6월 모의고사 실측 (고3: 평가원 6월 모평)", short: "6월", month: 6 },
  sep: { label: "9월 모의고사 실측 (고3: 평가원 9월 모평)", short: "9월", month: 9 },
};

const DIFFICULTY_BANDS = {
  easy: { label: "쉬움", shift: "p25", hint: "해당 시험 지문의 하위 25% 수준" },
  mid: { label: "표준", shift: "med", hint: "해당 시험 지문의 중앙값 수준" },
  hard: { label: "어렵게", shift: "p75", hint: "해당 시험 지문의 상위 25% 수준" },
};

const DIFFICULTY_TYPE_GROUP = {
  topic: "general", title: "general", main_point: "general", claim: "general", content_match: "general",
  irrelevant: "general", implication: "blank", blank: "blank", grammar: "grammar", vocabulary: "vocab",
  ordering: "order", insertion: "insert", summary: "summary", purpose: "practical", mood: "practical",
  atmosphere: "practical", custom: null,
};

const DIFFICULTY_METRICS = [
  { key: "words", label: "분량(단어)", unit: "", digits: 0, minTol: 10 },
  { key: "avg_sent", label: "문장당 단어", unit: "", digits: 1, minTol: 2.5 },
  { key: "avg_wlen", label: "평균 단어 길이(자)", unit: "", digits: 2, minTol: 0.15 },
  { key: "long9", label: "9자 이상 단어(%)", unit: "%", digits: 1, minTol: 3 },
  { key: "fk", label: "FK 학년 지수", unit: "", digits: 1, minTol: 1.5 },
];

function countSyllables(word) {
  const w = String(word).toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  let s = (w.match(/[aeiouy]+/g) || []).length;
  if (w.endsWith("e") && s > 1) s -= 1;
  return Math.max(1, s);
}

function measurePassage(rawText) {
  const { bodyText, footnoteLines } = splitPassageAndFootnotes(rawText || "");
  const body = bodyText.replace(/\[(?:BLANK|BLANK_A|BLANK_B)\]/g, "").replace(/[①②③④⑤]/g, "");
  const words = body.match(/[A-Za-z][A-Za-z’'\-]*/g) || [];
  const sentences = body
    .split(/(?<=[.!?])\s+/)
    .filter((s) => ((s.match(/[A-Za-z]+/g) || []).length) > 2);
  const n = words.length;
  const ns = Math.max(1, sentences.length);
  const letters = words.map((w) => w.replace(/[^A-Za-z]/g, "").length);
  const sy = words.reduce((a, w) => a + countSyllables(w), 0);
  const footnotes = (footnoteLines.join(" ").match(/\*+\s*[A-Za-z][^:*]*:/g) || []).length;
  const r1 = (v) => Math.round(v * 10) / 10;
  return {
    words: n,
    sentences: ns,
    avg_sent: n ? r1(n / ns) : 0,
    avg_wlen: n ? Math.round((letters.reduce((a, b) => a + b, 0) / n) * 100) / 100 : 0,
    long9: n ? r1((100 * letters.filter((l) => l >= 9).length) / n) : 0,
    fk: n ? r1(0.39 * (n / ns) + 11.8 * (sy / n) - 15.59) : 0,
    footnotes,
  };
}

function getDifficultyProfile(season, grade) {
  const exam = EXAM_DIFFICULTY_PROFILES[season];
  if (!exam) return null;
  return exam.grades[String(grade)] || null;
}

/** 시기·학년·난이도 밴드·문항 유형 → 지표별 목표값과 허용 범위 */
function resolveDifficultyTarget({ season, grade, band = "mid", type = null }) {
  const profile = getDifficultyProfile(season, grade);
  if (!profile) return null;
  const bandKey = DIFFICULTY_BANDS[band] ? band : "mid";
  const pick = DIFFICULTY_BANDS[bandKey].shift;
  const group = type ? DIFFICULTY_TYPE_GROUP[type] : null;
  const g = group ? profile.groups[group] : null;
  const useGroup = g && g.n >= 2;
  const metrics = {};
  DIFFICULTY_METRICS.forEach((m) => {
    const c = profile.core[m.key];
    const half = Math.max(m.minTol, (c.p75 - c.p25) / 2);
    let center = c[pick];
    if (useGroup && m.key === "words") center += g.words - c.med;
    metrics[m.key] = { center: Math.round(center * 100) / 100, lo: Math.round((center - half) * 100) / 100, hi: Math.round((center + half) * 100) / 100 };
  });
  const foot = profile.foot;
  return {
    season,
    grade,
    band: bandKey,
    group: useGroup ? group : null,
    metrics,
    footnotes: { mean: foot.mean, max: foot.max },
    sourceLabel: EXAM_DIFFICULTY_PROFILES[season].label,
  };
}

function compareToTarget(measured, target) {
  if (!target || !measured || !measured.words) return [];
  const rows = DIFFICULTY_METRICS.map((m) => {
    const t = target.metrics[m.key];
    const v = measured[m.key];
    const status = v < t.lo ? "low" : v > t.hi ? "high" : "ok";
    return { key: m.key, label: m.label, value: v, lo: t.lo, hi: t.hi, center: t.center, status };
  });
  const footStatus = measured.footnotes > target.footnotes.max ? "high" : "ok";
  rows.push({ key: "footnotes", label: "하단 각주(개)", value: measured.footnotes, lo: 0, hi: target.footnotes.max, center: target.footnotes.mean, status: footStatus });
  return rows;
}

function buildDifficultyDirective(target) {
  if (!target) return "";
  const m = target.metrics;
  const f = (k, d = 0) => `${m[k].lo.toFixed(d)}~${m[k].hi.toFixed(d)}`;
  return `<난이도 목표 — ${target.sourceLabel} · 고${target.grade} · ${DIFFICULTY_BANDS[target.band].label}(${DIFFICULTY_BANDS[target.band].hint})>
아래 수치는 실제 시험 문제지의 지문을 측정한 값이며, 반드시 이 범위 안에 들어가도록 작성하십시오.
- 분량: ${Math.round(m.words.lo)}~${Math.round(m.words.hi)}단어 (목표 ${Math.round(m.words.center)}단어)
- 문장 길이: 문장당 평균 ${f("avg_sent", 1)}단어 — 짧은 문장과 긴 문장을 섞되 평균을 맞출 것
- 어휘 밀도: 9자 이상 단어 비율 ${f("long9", 1)}%, 평균 단어 길이 ${f("avg_wlen", 2)}자
- 종합 난이도: Flesch-Kincaid 학년 지수 ${f("fk", 1)}
- 하단 각주(* 단어: 뜻): 평균 ${target.footnotes.mean}개, 최대 ${target.footnotes.max}개 (이 학년 시험의 실제 빈도)
- 어휘를 어렵게 만들기 위해 분량을 늘리지 말고, 위 범위를 벗어나는 지표가 없도록 균형을 맞출 것`;
}

function buildDifficultyFixPrompt(text, rows, target) {
  const bad = rows.filter((r) => r.status !== "ok");
  const lines = bad
    .map((r) => `- ${r.label}: 현재 ${r.value} → 목표 ${r.lo}~${r.hi} (${r.status === "high" ? "줄일 것" : "늘릴 것"})`)
    .join("\n");
  return `아래 영어 지문의 논지·논리 전개·소재는 그대로 유지하고, 어휘와 문장 구조만 조정하여 다음 난이도 목표에 맞게 다시 쓰십시오.

${buildDifficultyDirective(target)}

<실측 결과 — 벗어난 지표>
${lines}

규칙: 하나의 단일 문단으로 작성하고, 각주가 있다면 본문 다음 줄에 "* word: 한국어 뜻" 형식으로만 표기하십시오. 부가 설명 없이 지문(및 각주 줄)만 출력하십시오.

[현재 지문]
${text}`;
}

const DIFF_STATUS_CLS = {
  ok: "text-emerald-300",
  low: "text-sky-300",
  high: "text-amber-300",
};
const DIFF_STATUS_LABEL = { ok: "적합", low: "낮음", high: "높음" };

function isDifficultySeasonAvailable(k) {
  return k === "off" || !!EXAM_DIFFICULTY_PROFILES[k];
}

/** 수업 시기(오늘 날짜)에서 달 수로 가장 가까운 모의고사 시기. 같은 거리면 가장 최근에 치른 시험 */
function pickDefaultDifficultySeason(date = new Date()) {
  const m = date.getMonth() + 1;
  let best = null;
  Object.entries(DIFFICULTY_SEASONS).forEach(([k, v]) => {
    if (!v.month || !isDifficultySeasonAvailable(k)) return;
    const back = (m - v.month + 12) % 12;
    const ahead = (v.month - m + 12) % 12;
    const dist = Math.min(back, ahead);
    const past = back <= ahead;
    if (!best || dist < best.dist || (dist === best.dist && past && !best.past)) best = { key: k, dist, past };
  });
  return best ? best.key : "off";
}

/** 선택한 시기·학년의 지문 분량 실측 범위 (일반 / 실용문·심경 / 요약문). 시기를 끄면 null */
function resolveWordGuide({ season, grade, band = "mid" }) {
  if (!season || season === "off") return null;
  const pick = (type) => {
    const t = resolveDifficultyTarget({ season, grade, band, type });
    if (!t) return null;
    const w = t.metrics.words;
    return { lo: Math.round(w.lo), hi: Math.round(w.hi), center: Math.round(w.center) };
  };
  const general = pick(null);
  if (!general) return null;
  return {
    season,
    short: DIFFICULTY_SEASONS[season].short,
    label: EXAM_DIFFICULTY_PROFILES[season].label,
    general,
    practical: pick("purpose") || general,
    summary: pick("summary") || general,
  };
}

function DifficultyControls({ season, band, autoFix, onChange, autoSeason = "off", seasonManual = false, todayMonth = null }) {
  const sel = "bg-slate-950 px-2 py-1.5 rounded-lg text-xs text-white border border-slate-700 outline-none";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300" data-testid="difficulty-controls">
      <span className="font-bold text-blue-200">🎚️ 난이도 기준</span>
      <select
        aria-label="난이도 기준 시험"
        value={season}
        onChange={(e) => onChange({ season: e.target.value })}
        className={sel}
      >
        {Object.entries(DIFFICULTY_SEASONS).map(([k, v]) => (
          <option key={k} value={k} disabled={!isDifficultySeasonAvailable(k)}>
            {v.label}
          </option>
        ))}
      </select>
      {autoSeason !== "off" && (
        <span
          data-testid="difficulty-season-badge"
          className={`px-2 py-1 rounded-full text-[11px] font-bold border ${
            seasonManual ? "bg-amber-500/15 text-amber-200 border-amber-400/40" : "bg-emerald-500/15 text-emerald-200 border-emerald-400/40"
          }`}
        >
          {seasonManual
            ? `✋ 직접 선택 (오늘 ${todayMonth}월 기준 추천: ${DIFFICULTY_SEASONS[autoSeason].short})`
            : `📅 오늘 ${todayMonth}월 → ${DIFFICULTY_SEASONS[autoSeason].short} 기준 자동 선택`}
        </span>
      )}
      {seasonManual && autoSeason !== "off" && (
        <button
          type="button"
          onClick={() => onChange({ season: autoSeason, seasonManual: false })}
          className="px-2 py-1 rounded-lg text-[11px] font-bold bg-slate-800 text-emerald-200 border border-emerald-400/30 hover:bg-slate-700 cursor-pointer"
        >
          자동으로 되돌리기
        </button>
      )}
      <select
        aria-label="난이도 수준"
        value={band}
        onChange={(e) => onChange({ band: e.target.value })}
        disabled={season === "off"}
        className={sel + " disabled:opacity-40"}
      >
        {Object.entries(DIFFICULTY_BANDS).map(([k, v]) => (
          <option key={k} value={k}>
            {v.label}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-1 cursor-pointer">
        <input
          type="checkbox"
          checked={autoFix}
          disabled={season === "off"}
          onChange={(e) => onChange({ autoFix: e.target.checked })}
        />
        범위 밖이면 1회 자동 재작성
      </label>
    </div>
  );
}

function DifficultyReport({ text, season, grade, band, type }) {
  const target = useMemo(
    () => (season === "off" ? null : resolveDifficultyTarget({ season, grade, band, type })),
    [season, grade, band, type]
  );
  const rows = useMemo(() => (target ? compareToTarget(measurePassage(text), target) : []), [text, target]);
  if (!target || rows.length === 0) return null;
  const outCount = rows.filter((r) => r.status !== "ok").length;
  return (
    <div className="mt-2 rounded-xl border border-slate-700 bg-slate-900/60 p-3" data-testid="difficulty-report">
      <div className="flex items-center justify-between text-xs mb-1.5">
        <span className="font-bold text-slate-200">
          📏 지문 난이도 실측 · 고{grade} {target.sourceLabel} · {DIFFICULTY_BANDS[target.band].label}
        </span>
        <span className={outCount === 0 ? "text-emerald-300 font-bold" : "text-amber-300 font-bold"}>
          {outCount === 0 ? "모든 지표 적합" : `${outCount}개 지표 범위 밖`}
        </span>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-slate-400 text-left">
            <th className="py-0.5 font-semibold">지표</th>
            <th className="py-0.5 font-semibold">현재</th>
            <th className="py-0.5 font-semibold">목표 범위</th>
            <th className="py-0.5 font-semibold">판정</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-slate-800">
              <td className="py-0.5 text-slate-300">{r.label}</td>
              <td className="py-0.5 text-white font-mono">{r.value}</td>
              <td className="py-0.5 text-slate-400 font-mono">{r.key === "footnotes" ? `0~${r.hi}` : `${r.lo}~${r.hi}`}</td>
              <td className={`py-0.5 font-bold ${DIFF_STATUS_CLS[r.status]}`}>{DIFF_STATUS_LABEL[r.status]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// @split-body-end
export { DIFFICULTY_SEASONS, isDifficultySeasonAvailable, pickDefaultDifficultySeason, resolveWordGuide, DIFFICULTY_BANDS, DIFFICULTY_TYPE_GROUP, DIFFICULTY_METRICS, measurePassage, getDifficultyProfile, resolveDifficultyTarget, compareToTarget, buildDifficultyDirective, buildDifficultyFixPrompt, DifficultyControls, DifficultyReport }; // @split-export
