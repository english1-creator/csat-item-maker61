import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { CANONICAL_ORDERING_OPTIONS, CIRCLE_NUMS, isItemAnswerRelocatable, relocateItemAnswer, resolveAnswerIndex } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   B2. 정답 배치: 균등 분포 + 같은 번호 3연속 금지 + A/B형 선택지 섞기
   - 위치 고정형(어법·어휘·삽입·무관, 원문자만 있는 선택지)은 움직이지 않는다.
   - 글의 순서는 (A)(B)(C) 단락을 바꿔 정답 배열을 옮긴다(relocateItemAnswer).
   - 그 밖의 5지선다는 선택지 전체를 재배열하고, 해설·오답 근거의 ①~⑤도 함께 바꾼다.
   ═══════════════════════════════════════════════════════════════════════════ */
const EXAM_FORM_STORAGE_KEY = "csat_engine_exam_form_v59";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWith(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 텍스트 속 ①~⑤를 한 번에 바꾼다. oldToNew[old] = new (0~4) */
function remapCircleRefs(text, oldToNew) {
  if (typeof text !== "string") return text;
  return text.replace(/[①②③④⑤]/g, (ch) => {
    const oi = CIRCLE_NUMS.indexOf(ch);
    return oi === -1 ? ch : CIRCLE_NUMS[oldToNew[oi]];
  });
}

/** perm[new] = old. 일반 5지선다 문항의 선택지를 재배열한다. */
function permuteItemOptions(item, perm) {
  const res = item?.result;
  if (!res || !Array.isArray(res.options) || res.options.length !== 5) return item;
  const oldToNew = [];
  perm.forEach((oldIdx, newIdx) => {
    oldToNew[oldIdx] = newIdx;
  });
  const options = perm.map((oldIdx) => res.options[oldIdx]);
  const ansOld = resolveAnswerIndex(res.options, res.answer);
  const rawAns = String(res.answer ?? "").trim();
  let answer = res.answer;
  if (ansOld !== -1) {
    const ansNew = oldToNew[ansOld];
    if (CIRCLE_NUMS.includes(rawAns)) answer = CIRCLE_NUMS[ansNew];
    else if (/^[1-5]$/.test(rawAns)) answer = String(ansNew + 1);
    else answer = options[ansNew];
  }
  let distractor = res.distractor_logic;
  if (distractor && typeof distractor === "object") {
    distractor = {};
    perm.forEach((oldIdx, newIdx) => {
      const v = res.distractor_logic[String(oldIdx + 1)];
      if (v !== undefined) distractor[String(newIdx + 1)] = remapCircleRefs(v, oldToNew);
    });
  }
  const audit = res.agent_audit;
  const remapNum = (n) => (Number.isInteger(n) && n >= 1 && n <= 5 ? oldToNew[n - 1] + 1 : n);
  return {
    ...item,
    result: {
      ...res,
      options,
      answer,
      explanation: remapCircleRefs(res.explanation, oldToNew),
      answer_detail: remapCircleRefs(res.answer_detail, oldToNew),
      distractor_logic: distractor,
      agent_audit: audit
        ? {
            ...audit,
            solverAttempts: (audit.solverAttempts || []).map((a) => ({
              ...a,
              intendedAnswerNum: remapNum(a.intendedAnswerNum),
              selectedOptionNum: remapNum(a.selectedOptionNum),
            })),
          }
        : audit,
    },
  };
}

/** 정답을 targetIdx로 옮긴다. shuffleOthers면 나머지 선택지도 섞는다(글의 순서는 정해진 배열 유지). */
function moveItemAnswer(item, targetIdx, rng = null) {
  const res = item?.result;
  const cur = resolveAnswerIndex(res?.options, res?.answer);
  if (cur === -1) return item;
  if (item.type === "ordering") return cur === targetIdx ? item : relocateItemAnswer(item, targetIdx);
  const others = [0, 1, 2, 3, 4].filter((i) => i !== cur);
  const order = rng ? shuffleWith(others, rng) : others;
  const perm = [];
  let k = 0;
  for (let pos = 0; pos < 5; pos++) perm[pos] = pos === targetIdx ? cur : order[k++];
  if (perm.every((v, i) => v === i)) return item;
  return permuteItemOptions(item, perm);
}

function analyzeAnswerLayout(items) {
  const counts = [0, 0, 0, 0, 0];
  let maxStreak = 0;
  let streak = 0;
  let prev = -2;
  const answers = items.map((it) => resolveAnswerIndex(it?.result?.options, it?.result?.answer));
  answers.forEach((a) => {
    if (a >= 0) counts[a] += 1;
    streak = a >= 0 && a === prev ? streak + 1 : a >= 0 ? 1 : 0;
    prev = a;
    if (streak > maxStreak) maxStreak = streak;
  });
  return { counts, maxStreak, answers };
}

/**
 * 정답 위치 계획. 고정 문항은 그대로 두고, 움직일 수 있는 문항에 0~4를 배정한다.
 * 조건: 같은 번호 3연속 금지(필수), 번호별 개수 차이 최소(상한 = ceil(n/5), 고정 문항 때문에 넘치면 그 값),
 * 선호: keep(현재 번호 유지) 또는 avoid(A형과 다른 번호).
 */
function planAnswerPositions(items, { rng = Math.random, prefer = "keep", avoid = null } = {}) {
  const n = items.length;
  const movable = items.map((it) => isItemAnswerRelocatable(it));
  const current = items.map((it) => resolveAnswerIndex(it?.result?.options, it?.result?.answer));
  const fixedCounts = [0, 0, 0, 0, 0];
  items.forEach((_, i) => {
    if (!movable[i] && current[i] >= 0) fixedCounts[current[i]] += 1;
  });
  const baseCap = Math.ceil(n / 5);

  const movLeft = new Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) movLeft[i] = movLeft[i + 1] + (movable[i] ? 1 : 0);

  const attempt = (cap, forbidRuns, budget, minNeed) => {
    const caps = fixedCounts.map((c) => Math.max(cap, c));
    const counts = [...fixedCounts];
    const out = [...current];
    let steps = 0;
    const deficit = () => counts.reduce((sum, c) => sum + Math.max(0, minNeed - c), 0);
    const runBreaks = (i, c) => forbidRuns && i >= 2 && out[i - 1] === c && out[i - 2] === c;
    const fixedAheadBreaks = (i, c) =>
      forbidRuns && i + 2 < n && !movable[i + 1] && !movable[i + 2] && current[i + 1] === c && current[i + 2] === c;
    const dfs = (i) => {
      if (++steps > budget) return false;
      if (deficit() > movLeft[i]) return false;
      if (i === n) return true;
      if (!movable[i]) {
        const c = current[i];
        if (c >= 0 && runBreaks(i, c)) return false;
        return dfs(i + 1);
      }
      const cands = [0, 1, 2, 3, 4]
        .filter((c) => counts[c] < caps[c] && !runBreaks(i, c) && !fixedAheadBreaks(i, c))
        .map((c) => {
          let score = counts[c] * 2 + rng();
          if (prefer === "keep" && c === current[i]) score -= 3;
          if (prefer === "avoid" && avoid && c === avoid[i]) score += 4;
          if (i > 0 && out[i - 1] === c) score += 1.5;
          return { c, score };
        })
        .sort((a, b) => a.score - b.score);
      for (const { c } of cands) {
        out[i] = c;
        counts[c] += 1;
        if (dfs(i + 1)) return true;
        counts[c] -= 1;
      }
      out[i] = current[i];
      return false;
    };
    return dfs(0) ? out : null;
  };

  const floorNeed = Math.floor(n / 5);
  const plan =
    attempt(baseCap, true, 20000, floorNeed) ||
    attempt(baseCap, true, 20000, 0) ||
    attempt(baseCap + 1, true, 20000, 0) ||
    attempt(n, true, 20000, 0) ||
    attempt(n, false, 1000, 0);
  return { plan: plan || current, movable, current };
}

/** 장바구니를 균등 배치로: 바뀐 문항만 { id: 새 문항 } 으로 돌려준다. */
function buildBalancedLayout(items, rng = Math.random) {
  const { plan, movable, current } = planAnswerPositions(items, { rng, prefer: "keep" });
  const updatedMap = {};
  items.forEach((it, i) => {
    if (movable[i] && plan[i] !== current[i] && plan[i] >= 0) updatedMap[it.id] = moveItemAnswer(it, plan[i], null);
  });
  const after = items.map((it) => updatedMap[it.id] || it);
  return { updatedMap, movableTotal: movable.filter(Boolean).length, ...analyzeAnswerLayout(after) };
}

/** B형: 같은 문항, 선택지 순서만 다름(정답 위치는 A형과 되도록 다르게, 균등·3연속 금지). id는 그대로 둔다. */
function buildFormBItems(items, seed) {
  const rng = mulberry32(seed || 1);
  const avoid = items.map((it) => resolveAnswerIndex(it?.result?.options, it?.result?.answer));
  const { plan, movable } = planAnswerPositions(items, { rng, prefer: "avoid", avoid });
  return items.map((it, i) => (movable[i] && plan[i] >= 0 ? moveItemAnswer(it, plan[i], rng) : it));
}

function AnswerLayoutControls({ baseItems, examForm, onChangeForm, formSeed, onReshuffleB, undoSnapshot, onUndo }) {
  const fixedN = baseItems.filter((it) => !isItemAnswerRelocatable(it)).length;
  return (
    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-extrabold text-cyan-200">시험지 유형</span>
        <div role="group" aria-label="시험지 유형" className="inline-flex rounded-lg border border-slate-700 p-0.5">
          {["A", "B"].map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={examForm === f}
              onClick={() => onChangeForm(f)}
              className={`px-3 py-1 rounded-md text-[11px] font-black cursor-pointer ${examForm === f ? "bg-cyan-400 text-slate-950" : "text-slate-300 hover:text-white"}`}
            >
              {f}형
            </button>
          ))}
        </div>
        {examForm === "B" && (
          <button type="button" onClick={onReshuffleB} className="rounded-lg px-2 py-1 text-[11px] font-bold bg-slate-800 text-cyan-200 border border-slate-700 hover:bg-slate-700 cursor-pointer">
            🔀 B형 다시 섞기
          </button>
        )}
        {undoSnapshot && examForm === "A" && (
          <button type="button" onClick={onUndo} className="rounded-lg px-2 py-1 text-[11px] font-bold bg-slate-800 text-amber-200 border border-amber-400/40 hover:bg-slate-700 cursor-pointer">
            ↩ 균등 배분 되돌리기
          </button>
        )}
      </div>
      <p className="m-0 text-[10px] leading-relaxed text-slate-400">
        {examForm === "B"
          ? `B형 보기 중: 같은 문항, 선택지 순서만 다릅니다(정답 위치는 되도록 A형과 다르게, 3연속 없음). 미리보기·PDF·HWPX·TXT·이원목적분류표가 모두 B형으로 나갑니다. 위치 고정형 ${fixedN}문항은 A형과 같습니다. 문항 수정·배점·균등 배분은 A형에서 하세요.`
          : "A형은 문제 은행에 저장된 원래 배열입니다. 균등 배분은 같은 번호 3연속이 생기지 않게 배치하고, 해설·오답 근거의 ①~⑤ 표기도 함께 바꿉니다."}
      </p>
      <span className="sr-only">B형 배치 번호 {formSeed}</span>
    </div>
  );
}
// @split-body-end
export { EXAM_FORM_STORAGE_KEY, mulberry32, remapCircleRefs, permuteItemOptions, moveItemAnswer, analyzeAnswerLayout, planAnswerPositions, buildBalancedLayout, buildFormBItems, AnswerLayoutControls }; // @split-export
