import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ENGLISH_STANDARDS_2022 } from "../config/curriculumEnglish.jsx"; // @split-import
import { CIRCLE_NUMS, evaluateQuestionDifficulty, getEffectivePoints, resolveAnswerIndex } from "../data/samplePassages.jsx"; // @split-import
import { latestFieldStat } from "./fieldStats.jsx"; // @split-import
import { saveBlobFile, toSafeFileName } from "../runtime/artifactBridge.jsx"; // @split-import
import { safeLoadStorage, safeSaveStorage } from "../utils/storage.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   B1. 이원목적분류표 (문항별 성취기준·행동 영역·난이도·배점·정답)
   - 성취기준은 2022 개정 데이터(ENGLISH_STANDARDS_2022)에서만 고른다. 기억으로 코드를 만들지 않는다.
   - 2015 개정 과목은 '직접 입력'으로 코드·내용을 적는다.
   ═══════════════════════════════════════════════════════════════════════════ */
const BLUEPRINT_STORAGE_KEY = "csat_engine_blueprint_v59";
const BLUEPRINT_CUSTOM_COURSE = "__custom__";
const BLUEPRINT_BEHAVIORS = ["사실적 이해", "추론적 이해", "비판적 이해", "언어 형식(어휘·어법)"];
const BLUEPRINT_LEVELS = ["상", "중", "하"];

// 유형 → 성취기준 진술문에서 찾을 낱말(앞의 것부터). 찾지 못하면 비워 두고 교사가 고른다.
const BLUEPRINT_TYPE_KEYWORDS = {
  content_match: ["세부 정보"],
  topic: ["주제나 요지"],
  title: ["주제나 요지"],
  main_point: ["주제나 요지"],
  claim: ["주제나 요지"],
  summary: ["주제나 요지"],
  purpose: ["의도"],
  mood: ["심정"],
  atmosphere: ["분위기", "심정"],
  implication: ["함축적 의미"],
  blank: ["논리적 관계"],
  ordering: ["논리적 관계", "전개 방식"],
  insertion: ["논리적 관계", "전개 방식"],
  irrelevant: ["논리적 관계", "전개 방식"],
  // 어법·어휘는 2022 개정 이해 영역에 직접 대응하는 성취기준이 없어 자동 배정하지 않는다(교사가 선택).
  grammar: [],
  vocabulary: [],
};

function defaultBehavior(type) {
  if (type === "content_match") return "사실적 이해";
  if (type === "grammar" || type === "vocabulary") return "언어 형식(어휘·어법)";
  return "추론적 이해";
}

function defaultStandardCode(course, type) {
  const list = ENGLISH_STANDARDS_2022[course] || [];
  for (const kw of BLUEPRINT_TYPE_KEYWORDS[type] || []) {
    const hit = list.find((s) => s.statement && s.statement.includes(kw));
    if (hit) return hit.code;
  }
  return "";
}

/** 실측 정답률이 있으면 그것으로(70% 이상 하, 40% 미만 상), 없으면 예측 난이도 점수로(58 이상 상, 40 미만 하) */
function defaultLevel(item) {
  const st = latestFieldStat(item);
  if (st && typeof st.correctRate === "number") {
    return { level: st.correctRate >= 70 ? "하" : st.correctRate < 40 ? "상" : "중", basis: `실측 ${st.correctRate}%` };
  }
  const score = item?.result?.difficulty_score ?? evaluateQuestionDifficulty(item.type, item.result, item.passage).score;
  return { level: score >= 58 ? "상" : score < 40 ? "하" : "중", basis: `예측 ${score}` };
}

function buildBlueprintRows(items, course, overrides) {
  return items.map((it, i) => {
    const ov = overrides[it.id] || {};
    const isCustom = course === BLUEPRINT_CUSTOM_COURSE;
    const list = ENGLISH_STANDARDS_2022[course] || [];
    const code = isCustom ? ov.customCode || "" : ov.code ?? defaultStandardCode(course, it.type);
    const std = isCustom ? null : list.find((s) => s.code === code) || null;
    const lv = defaultLevel(it);
    const ai = resolveAnswerIndex(it?.result?.options || [], it?.result?.answer);
    const st = latestFieldStat(it);
    return {
      id: it.id,
      no: i + 1,
      type: it.type,
      typeLabel: it.typeLabel || it.type,
      code,
      statement: isCustom ? ov.customText || "" : std?.statement || "",
      verified: isCustom ? null : std?.verified ?? null,
      review: isCustom ? false : !!std?.review,
      behavior: ov.behavior || defaultBehavior(it.type),
      level: ov.level || lv.level,
      levelBasis: ov.level ? "직접 지정" : lv.basis,
      points: getEffectivePoints(it),
      answer: ai >= 0 ? CIRCLE_NUMS[ai] : String(it?.result?.answer ?? ""),
      fieldRate: st?.correctRate ?? null,
    };
  });
}

function summarizeBlueprint(rows) {
  const levels = { 상: 0, 중: 0, 하: 0 };
  const answers = [0, 0, 0, 0, 0];
  const byCode = {};
  let total = 0;
  rows.forEach((r) => {
    levels[r.level] = (levels[r.level] || 0) + 1;
    const ai = CIRCLE_NUMS.indexOf(r.answer);
    if (ai >= 0) answers[ai] += 1;
    total += Number(r.points) || 0;
    const key = r.code || "(미지정)";
    byCode[key] = (byCode[key] || 0) + 1;
  });
  return { levels, answers, byCode, total, n: rows.length };
}

function escapeHtmlText(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function buildBlueprintCsv(rows, meta) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["문항 번호", "평가 요소(유형)", "성취기준 코드", "성취기준", "행동 영역", "난이도", "배점", "정답", "실측 정답률", "비고"];
  const lines = rows.map((r) =>
    [
      r.no,
      r.typeLabel,
      r.code ? `[${r.code}]` : "",
      r.statement,
      r.behavior,
      r.level,
      r.points,
      r.answer,
      r.fieldRate ?? "",
      r.verified === true || !r.code ? "" : "성취기준 원문 대조 필요",
    ]
      .map(esc)
      .join(",")
  );
  const s = summarizeBlueprint(rows);
  const foot = [
    "",
    `"난이도 분포","상 ${s.levels.상} / 중 ${s.levels.중} / 하 ${s.levels.하}"`,
    `"배점 합계","${s.total}"`,
    `"정답 분포","${CIRCLE_NUMS.map((c, i) => `${c} ${s.answers[i]}`).join(" / ")}"`,
    `"출처","${meta.course}"`,
  ];
  return "\uFEFF" + [esc(meta.title), "", head.map(esc).join(","), ...lines, ...foot].join("\r\n");
}

function buildBlueprintHtml(rows, meta) {
  const s = summarizeBlueprint(rows);
  const tr = rows
    .map(
      (r) => `<tr><td>${r.no}</td><td>${escapeHtmlText(r.typeLabel)}</td><td class="code">${r.code ? `[${escapeHtmlText(r.code)}]` : ""}</td><td class="std">${escapeHtmlText(
        r.statement
      )}</td><td>${escapeHtmlText(r.behavior)}</td><td>${r.level}</td><td>${r.points}</td><td>${escapeHtmlText(r.answer)}</td></tr>`
    )
    .join("");
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${escapeHtmlText(meta.title)} 이원목적분류표</title>
<style>@page{size:A4 landscape;margin:12mm}body{font-family:"Malgun Gothic","맑은 고딕",sans-serif;color:#000;font-size:10.5pt}
h1{font-size:15pt;text-align:center;margin:0 0 4px}.sub{text-align:center;margin:0 0 10px;font-size:10pt}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #000;padding:4px 5px;text-align:center;vertical-align:middle}
th{background:#e8e8e8}td.std{text-align:left}td.code{white-space:nowrap}.sum{margin-top:8px;font-size:10pt}</style></head><body>
<h1>${escapeHtmlText(meta.title)} 이원목적분류표</h1><p class="sub">${escapeHtmlText(meta.course)} · 총 ${s.n}문항 · ${s.total}점</p>
<table><thead><tr><th>번호</th><th>평가 요소</th><th>성취기준 코드</th><th>성취기준</th><th>행동 영역</th><th>난이도</th><th>배점</th><th>정답</th></tr></thead><tbody>${tr}</tbody></table>
<p class="sum">난이도: 상 ${s.levels.상} · 중 ${s.levels.중} · 하 ${s.levels.하} &nbsp;|&nbsp; 정답 분포: ${CIRCLE_NUMS.map((c, i) => `${c} ${s.answers[i]}`).join(" · ")}</p>
</body></html>`;
}

function BlueprintPanel({ cartItems, examTitle, showToast }) {
  const saved = useMemo(() => safeLoadStorage(BLUEPRINT_STORAGE_KEY, {}) || {}, []);
  const [open, setOpen] = useState(false);
  const [course, setCourse] = useState(() =>
    saved.course && (ENGLISH_STANDARDS_2022[saved.course] || saved.course === BLUEPRINT_CUSTOM_COURSE) ? saved.course : "영어Ⅰ"
  );
  const [overrides, setOverrides] = useState(() => (saved.overrides && typeof saved.overrides === "object" ? saved.overrides : {}));

  useEffect(() => {
    safeSaveStorage(BLUEPRINT_STORAGE_KEY, { course, overrides });
  }, [course, overrides]);

  const rows = useMemo(() => buildBlueprintRows(cartItems, course, overrides), [cartItems, course, overrides]);
  const summary = useMemo(() => summarizeBlueprint(rows), [rows]);

  if (cartItems.length === 0) return null;
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-xl py-2.5 text-xs font-extrabold bg-emerald-500/15 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/25 cursor-pointer"
      >
        📋 이원목적분류표 만들기 (성취기준·행동 영역·난이도·배점·정답)
      </button>
    );
  }

  const isCustom = course === BLUEPRINT_CUSTOM_COURSE;
  const list = ENGLISH_STANDARDS_2022[course] || [];
  const setOv = (id, patch) => setOverrides((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }));
  const courseLabel = isCustom ? "성취기준 직접 입력" : `2022 개정 교육과정 · ${course}`;
  const meta = { title: examTitle || "영어 평가", course: courseLabel };
  const unverified = rows.filter((r) => r.code && r.verified !== true).length;
  const missing = rows.filter((r) => !r.code).length;

  return (
    <div className="space-y-3 rounded-xl border border-emerald-400/35 bg-slate-900 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 text-xs font-extrabold text-emerald-200">📋 이원목적분류표 · {meta.title}</h4>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2 py-1 text-[11px] font-bold bg-slate-800 cursor-pointer">
          닫기
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <label htmlFor="bp-course" className="font-bold text-slate-300">
          과목
        </label>
        <select
          id="bp-course"
          value={course}
          onChange={(e) => setCourse(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-bold text-white cursor-pointer"
        >
          {Object.keys(ENGLISH_STANDARDS_2022).map((c) => (
            <option key={c} value={c}>
              {c} (2022 개정)
            </option>
          ))}
          <option value={BLUEPRINT_CUSTOM_COURSE}>직접 입력 (2015 개정 과목 등)</option>
        </select>
        <button
          type="button"
          onClick={() => {
            setOverrides((prev) => {
              const next = { ...prev };
              cartItems.forEach((it) => {
                if (next[it.id]) {
                  const { code, ...rest } = next[it.id];
                  next[it.id] = rest;
                }
              });
              return next;
            });
            showToast("성취기준을 유형 기준 자동 배정으로 되돌렸습니다.");
          }}
          className="rounded-lg px-2 py-1 font-bold bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer"
        >
          자동 배정으로 되돌리기
        </button>
      </div>
      <div className="max-h-96 overflow-auto rounded-lg border border-slate-800">
        <table className="w-full border-collapse text-[11px]">
          <thead className="sticky top-0 bg-slate-950 text-slate-400">
            <tr>
              {["#", "평가 요소", "성취기준", "행동 영역", "난이도", "배점", "정답"].map((h) => (
                <th key={h} className="px-2 py-1.5 text-left font-bold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-slate-800 align-top">
                <td className="px-2 py-1.5 text-slate-400">{r.no}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">{r.typeLabel}</td>
                <td className="px-2 py-1.5 min-w-[240px]">
                  {isCustom ? (
                    <div className="flex flex-col gap-1">
                      <input
                        aria-label={`${r.no}번 성취기준 코드`}
                        value={r.code}
                        placeholder="코드 예: 12영Ⅰ02-01"
                        onChange={(e) => setOv(r.id, { customCode: e.target.value })}
                        className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white"
                      />
                      <input
                        aria-label={`${r.no}번 성취기준 내용`}
                        value={r.statement}
                        placeholder="성취기준 내용(고시 원문 그대로)"
                        onChange={(e) => setOv(r.id, { customText: e.target.value })}
                        className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white"
                      />
                    </div>
                  ) : (
                    <>
                      <select
                        aria-label={`${r.no}번 성취기준`}
                        value={r.code}
                        onChange={(e) => setOv(r.id, { code: e.target.value })}
                        className="w-full rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white cursor-pointer"
                      >
                        <option value="">— 선택 —</option>
                        {list.map((s) => (
                          <option key={s.code} value={s.code}>
                            [{s.code}] {s.statement || "진술문 미수록 — 원문 확인 필요"}
                          </option>
                        ))}
                      </select>
                      {r.code && r.verified !== true && (
                        <div className="mt-0.5 text-[10px] text-amber-300">원문 대조 필요(데이터 신뢰 등급 낮음)</div>
                      )}
                    </>
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <select
                    aria-label={`${r.no}번 행동 영역`}
                    value={r.behavior}
                    onChange={(e) => setOv(r.id, { behavior: e.target.value })}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white cursor-pointer"
                  >
                    {BLUEPRINT_BEHAVIORS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-2 py-1.5">
                  <select
                    aria-label={`${r.no}번 난이도`}
                    value={r.level}
                    onChange={(e) => setOv(r.id, { level: e.target.value })}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white cursor-pointer"
                  >
                    {BLUEPRINT_LEVELS.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <div className="mt-0.5 text-[10px] text-slate-500">{r.levelBasis}</div>
                </td>
                <td className="px-2 py-1.5 tabular-nums">{r.points}</td>
                <td className="px-2 py-1.5">{r.answer}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-2">
          난이도 <b className="text-white">상 {summary.levels.상} · 중 {summary.levels.중} · 하 {summary.levels.하}</b>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-2">
          배점 합계 <b className="text-white">{summary.total}점</b>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-2 col-span-2">
          정답 분포 <b className="text-white">{CIRCLE_NUMS.map((c, i) => `${c} ${summary.answers[i]}`).join(" · ")}</b>
        </div>
      </div>
      {(unverified > 0 || missing > 0) && (
        <p className="m-0 text-[10px] text-amber-300">
          {missing > 0 ? `성취기준 미지정 ${missing}문항(어법·어휘 등은 직접 고르세요). ` : ""}
          {unverified > 0 ? `원문 대조가 필요한 성취기준 ${unverified}건(데이터의 두 출처가 다르거나 단일 출처) — KICE 학생평가지원포털(stas.moe.go.kr)에서 확인하세요.` : ""}
        </p>
      )}
      <p className="m-0 text-[10px] leading-relaxed text-slate-500">
        성취기준은 2022 개정 교육과정 고시 문장 그대로입니다(유형에 맞는 기준을 자동으로 골랐으니 확인 후 바꾸세요). 난이도는 실측 정답률이 있으면 그것을, 없으면 예측 점수를 씁니다. 배점·정답은 장바구니(현재 A/B형)와 같습니다.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() =>
            saveBlobFile(
              new Blob([buildBlueprintCsv(rows, meta)], { type: "text/csv;charset=utf-8" }),
              `${toSafeFileName(meta.title)}_이원목적분류표.csv`,
              "이원목적분류표(.csv)를 저장했습니다. 엑셀에서 열 수 있습니다."
            )
          }
          className="rounded-lg px-3 py-1.5 text-[11px] font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 hover:bg-emerald-500/30 cursor-pointer"
        >
          ⬇️ 엑셀용 CSV
        </button>
        <button
          type="button"
          onClick={() =>
            saveBlobFile(
              new Blob([buildBlueprintHtml(rows, meta)], { type: "text/html;charset=utf-8" }),
              `${toSafeFileName(meta.title)}_이원목적분류표.html`,
              "이원목적분류표(.html)를 저장했습니다. 브라우저로 열어 인쇄하거나, 표를 복사해 한글에 붙여넣으세요."
            )
          }
          className="rounded-lg px-3 py-1.5 text-[11px] font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 cursor-pointer"
        >
          🖨️ 인쇄·한글 붙여넣기용 HTML
        </button>
      </div>
    </div>
  );
}
// @split-body-end
export { BLUEPRINT_STORAGE_KEY, BLUEPRINT_CUSTOM_COURSE, BLUEPRINT_TYPE_KEYWORDS, defaultStandardCode, defaultLevel, buildBlueprintRows, summarizeBlueprint, buildBlueprintCsv, buildBlueprintHtml, BlueprintPanel }; // @split-export
