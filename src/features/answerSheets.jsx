import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AI_STAGE_TIERS, callAiWithResilience, safeParseJsonResponse } from "../ai/aiClient.jsx"; // @split-import
import { CIRCLE_NUMS, getEffectivePoints, resolveAnswerIndex } from "../data/samplePassages.jsx"; // @split-import
import { buildFormBItems } from "./answerLayout.jsx"; // @split-import
import { sanitizeInputText, saveBlobFile, toSafeFileName } from "../runtime/artifactBridge.jsx"; // @split-import
import { safeLoadStorage, safeSaveStorage } from "../utils/storage.jsx"; // @split-import
import { InfosheetSection, RubricSchoolFields } from "./infosheet.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   B4. 정답표 · OMR형 답안지 · 서술형 채점기준표
   - 정답표: 현재 형(A/B) 또는 A·B형 대조표. HTML(인쇄·한글 붙여넣기)과 CSV.
   - OMR형 답안지: 학생용(빈 칸) / 교사용 정답 OMR(정답 칸 칠함). 수기 채점용이며 판독기용 양식이 아니다.
   - 서술형 채점기준표: 교사가 문항·모범답안·배점을 넣고, 채점 요소·감점·인정 답안을 정리(선택: Claude 초안).
   ═══════════════════════════════════════════════════════════════════════════ */
const RUBRIC_STORAGE_KEY = "csat_engine_rubric_v60";
const OMR_PREF_STORAGE_KEY = "csat_engine_omr_prefs_v60";

function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function answerKeyRows(items) {
  return items.map((it, i) => {
    const ai = resolveAnswerIndex(it?.result?.options || [], it?.result?.answer);
    return {
      no: i + 1,
      id: it.id,
      typeLabel: it.typeLabel || it.type || "",
      answerIdx: ai,
      answer: ai >= 0 ? CIRCLE_NUMS[ai] : String(it?.result?.answer ?? ""),
      points: getEffectivePoints(it),
    };
  });
}

const PRINT_BASE_CSS = `@page{size:A4;margin:12mm}body{font-family:"Malgun Gothic","맑은 고딕",sans-serif;color:#000;font-size:10.5pt;margin:0}
h1{font-size:15pt;text-align:center;margin:0 0 4px}.sub{text-align:center;margin:0 0 10px;font-size:10pt}
table{border-collapse:collapse}th,td{border:1px solid #000;padding:3px 6px;text-align:center}th{background:#e8e8e8}
.note{font-size:9pt;color:#333;margin-top:8px}`;

function buildAnswerKeyHtml({ title, formLabel, rows, rowsB = null }) {
  const total = rows.reduce((s, r) => s + (Number(r.points) || 0), 0);
  const perCol = 25;
  const cols = [];
  for (let i = 0; i < rows.length; i += perCol) cols.push(rows.slice(i, i + perCol));
  const head = rowsB
    ? "<tr><th>번호</th><th>유형</th><th>A형</th><th>B형</th><th>배점</th></tr>"
    : "<tr><th>번호</th><th>유형</th><th>정답</th><th>배점</th></tr>";
  const tables = cols
    .map(
      (col) =>
        `<table class="key">${head}${col
          .map((r) => {
            const b = rowsB ? rowsB.find((x) => x.id === r.id) : null;
            return rowsB
              ? `<tr><td>${r.no}</td><td>${escHtml(r.typeLabel)}</td><td class="ans">${escHtml(r.answer)}</td><td class="ans">${escHtml(b?.answer ?? "")}</td><td>${r.points}</td></tr>`
              : `<tr><td>${r.no}</td><td>${escHtml(r.typeLabel)}</td><td class="ans">${escHtml(r.answer)}</td><td>${r.points}</td></tr>`;
          })
          .join("")}</table>`
    )
    .join("");
  const dist = (rs) => CIRCLE_NUMS.map((c, i) => `${c} ${rs.filter((r) => r.answerIdx === i).length}`).join(" · ");
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${escHtml(title)} 정답표</title><style>${PRINT_BASE_CSS}
.wrap{display:flex;gap:10mm;justify-content:center;align-items:flex-start}.key td.ans{font-size:13pt;font-weight:700}</style></head><body>
<h1>${escHtml(title)} 정답표</h1><p class="sub">${escHtml(formLabel)} · 총 ${rows.length}문항 · ${total}점</p>
<div class="wrap">${tables}</div>
<p class="note">정답 분포 — ${rowsB ? `A형: ${dist(rows)} / B형: ${dist(rowsB)}` : dist(rows)}</p></body></html>`;
}

function buildAnswerKeyCsv({ title, rows, rowsB = null }) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = rowsB ? ["번호", "유형", "A형 정답", "B형 정답", "배점"] : ["번호", "유형", "정답", "배점"];
  const lines = rows.map((r) => {
    const b = rowsB ? rowsB.find((x) => x.id === r.id) : null;
    return (rowsB ? [r.no, r.typeLabel, r.answer, b?.answer ?? "", r.points] : [r.no, r.typeLabel, r.answer, r.points]).map(esc).join(",");
  });
  return "\uFEFF" + [esc(`${title} 정답표`), "", head.map(esc).join(","), ...lines].join("\r\n");
}

/** OMR형 답안지. keyRows가 있으면 정답 칸을 칠한 교사용. */
function buildOmrHtml({ title, count, essayCount = 0, form = "", keyRows = null, showIdGrid = true }) {
  const perCol = Math.min(25, Math.max(10, Math.ceil(count / 2)));
  const cols = [];
  for (let s = 1; s <= count; s += perCol) cols.push([s, Math.min(count, s + perCol - 1)]);
  const bubble = (label, filled) => `<span class="b${filled ? " on" : ""}">${label}</span>`;
  const keyByNo = keyRows ? Object.fromEntries(keyRows.map((r) => [r.no, r.answerIdx])) : {};
  const grid = cols
    .map(
      ([a, b]) =>
        `<table class="omr"><tr><th>번호</th><th colspan="5">답 란</th></tr>${Array.from({ length: b - a + 1 }, (_, k) => {
          const no = a + k;
          return `<tr${(no - 1) % 5 === 4 ? ' class="sep"' : ""}><td class="no">${no}</td>${[1, 2, 3, 4, 5]
            .map((d) => `<td>${bubble(d, keyRows && keyByNo[no] === d - 1)}</td>`)
            .join("")}</tr>`;
        }).join("")}</table>`
    )
    .join("");
  const digitCol = (label) =>
    `<table class="idg"><tr><th>${label}</th></tr>${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<tr><td>${bubble(d, false)}</td></tr>`).join("")}</table>`;
  const idGrid = showIdGrid
    ? `<div class="ids"><div class="idbox"><div class="cap">반</div><div class="cols">${digitCol("십")}${digitCol("일")}</div></div><div class="idbox"><div class="cap">번호</div><div class="cols">${digitCol("십")}${digitCol("일")}</div></div>${
        form ? `<div class="idbox"><div class="cap">유형</div><div class="cols"><table class="idg"><tr><td>${bubble("A", keyRows ? form === "A" : false)}</td></tr><tr><td>${bubble("B", keyRows ? form === "B" : false)}</td></tr></table></div></div>` : ""
      }</div>`
    : "";
  const essays = Array.from(
    { length: essayCount },
    (_, k) => `<div class="essay"><div class="eh">서술형 ${k + 1}</div>${'<div class="line"></div>'.repeat(4)}</div>`
  ).join("");
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${escHtml(title)} 답안지</title><style>${PRINT_BASE_CSS}
.info{width:100%;margin-bottom:6px}.info td{height:22px;text-align:left}.info th{width:12%}
.top{display:flex;gap:6mm;align-items:flex-start}.omr tr{height:7mm}.ids{display:flex;gap:3mm}.idbox{border:1.5px solid #000;padding:2px}.cap{text-align:center;font-weight:700;font-size:9pt;border-bottom:1px solid #000;margin-bottom:2px}
.cols{display:flex;gap:1px}.idg th,.idg td{border:none;padding:1px 2px;font-size:8pt}
.grid{display:flex;gap:5mm;flex:1;justify-content:center;align-items:flex-start}.omr th{font-size:9pt}.omr td{border:none;border-left:1px solid #999;padding:2px 3px}.omr td.no{border:1px solid #000;font-weight:700;background:#f2f2f2;width:22px}
.omr tr.sep td{border-bottom:1.5px solid #000}.b{display:inline-block;width:16px;height:22px;line-height:22px;border:1px solid #c33;border-radius:9px;font-size:8pt;color:#c33}
.b.on{background:#000;color:#fff;border-color:#000}.essay{border:1.5px solid #000;margin-top:5mm;padding:2mm 3mm}.eh{font-weight:700;font-size:10pt}.line{border-bottom:1px solid #999;height:9mm}
.badge{display:inline-block;border:1.5px solid #000;padding:1px 8px;font-weight:700;margin-left:6px}</style></head><body>
<h1>${escHtml(title)} 답안지${keyRows ? '<span class="badge">교사용 정답</span>' : ""}</h1>
<p class="sub">${form ? `${escHtml(form)}형 · ` : ""}객관식 ${count}문항${essayCount ? ` · 서술형 ${essayCount}문항` : ""}</p>
<table class="info"><tr><th>학년</th><td></td><th>반</th><td></td><th>번호</th><td></td><th>이름</th><td style="width:28%"></td></tr></table>
<div class="top">${idGrid}<div class="grid">${grid}</div></div>${essays}
<p class="note">※ 답란의 번호 하나에만 표시하세요. ※ 이 답안지는 수기 채점용 양식이며, OMR 판독기용 규격 양식이 아닙니다.</p></body></html>`;
}

/* ───────────── 서술형 채점기준표 ───────────── */
function newRubricItem(no) {
  return {
    id: `rb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    no,
    question: "",
    modelAnswer: "",
    points: 5,
    criteria: [{ element: "", standard: "", points: "", bands: [] }],
    deductions: [],
    acceptable: "",
    notes: "",
    area: "",
    level: "중",
    stdCourse: "",
    stdCode: "",
    stdCustom: "",
    levels: {},
  };
}

function rubricCriteriaSum(item) {
  return (item.criteria || []).reduce((s, c) => s + (Number(c.points) || 0), 0);
}

const RUBRIC_SCHEMA = {
  type: "OBJECT",
  properties: {
    criteria: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          element: { type: "STRING" },
          standard: { type: "STRING" },
          points: { type: "NUMBER" },
          bands: { type: "ARRAY", items: { type: "OBJECT", properties: { text: { type: "STRING" }, score: { type: "NUMBER" } }, required: ["text", "score"] } },
        },
        required: ["element", "standard", "points", "bands"],
      },
    },
    deductions: { type: "ARRAY", items: { type: "OBJECT", properties: { reason: { type: "STRING" }, points: { type: "NUMBER" } }, required: ["reason", "points"] } },
    acceptable: { type: "ARRAY", items: { type: "STRING" } },
    notes: { type: "STRING" },
  },
  required: ["criteria", "deductions", "acceptable", "notes"],
};

function buildRubricPayload(item) {
  const sys = `당신은 한국 고등학교 영어과 서술형 평가 채점기준표를 작성하는 수석 교사입니다.
- 채점 요소는 서로 겹치지 않게 2~4개로 나누고, 각 요소의 배점 합계가 정확히 총점과 같아야 합니다.
- 세부 기준은 채점자가 같은 답안에 같은 점수를 주도록 관찰 가능한 기준(포함해야 할 내용·형식·조건)으로 씁니다.
- 감점 기준은 철자·어법·조건 위반 등 자주 나오는 오류를 1~4개, 감점 크기와 함께 씁니다(감점은 해당 요소 배점을 넘지 않게).
- 인정 답안은 모범답안과 의미가 같은 다른 표현을 0~5개 씁니다(영어 답안이면 영어로).
- 각 채점 요소의 bands에는 학교 채점기준표처럼 점수 구간을 만점부터 0점까지 2~5단계로 씁니다. 문장은 '~한 경우'로 끝내고(예: "예시 답안과 일치하는 경우", "단어 오류 또는 누락이 1개 있는 경우"), 첫 구간 점수는 그 요소 배점과 같고 마지막 구간은 0점입니다.
- 문항에 없는 조건을 지어내지 말고, 정보가 부족하면 notes에 교사가 확인할 점을 적습니다.`;
  const user = `[총점] ${Number(item.points) || 0}점
[서술형 문항]
${sanitizeInputText(item.question, 4000)}

[모범 답안]
${sanitizeInputText(item.modelAnswer, 3000)}`;
  return {
    contents: [{ parts: [{ text: user }] }],
    systemInstruction: { parts: [{ text: sys }] },
    generationConfig: { responseMimeType: "application/json", responseSchema: RUBRIC_SCHEMA },
  };
}

function normalizeRubricDraft(raw, total) {
  const criteria = (Array.isArray(raw?.criteria) ? raw.criteria : [])
    .map((c) => ({
      element: String(c?.element || "").trim(),
      standard: String(c?.standard || "").trim(),
      points: Number(c?.points) || 0,
      bands: (Array.isArray(c?.bands) ? c.bands : [])
        .map((b) => ({ text: String(b?.text || "").trim(), score: String(Number(b?.score) || 0) }))
        .filter((b) => b.text),
    }))
    .filter((c) => c.element);
  const deductions = (Array.isArray(raw?.deductions) ? raw.deductions : [])
    .map((d) => ({ reason: String(d?.reason || "").trim(), points: Math.abs(Number(d?.points) || 0) }))
    .filter((d) => d.reason);
  const acceptable = (Array.isArray(raw?.acceptable) ? raw.acceptable : []).map((a) => String(a).trim()).filter(Boolean);
  const sum = criteria.reduce((s, c) => s + c.points, 0);
  return { criteria, deductions, acceptable: acceptable.join("\n"), notes: String(raw?.notes || "").trim(), sumMismatch: Math.abs(sum - total) > 1e-9 };
}

function buildRubricHtml({ title, items }) {
  const blocks = items
    .map((it) => {
      const crit = (it.criteria || []).filter((c) => c.element || c.standard);
      const ded = (it.deductions || []).filter((d) => d.reason);
      const acc = String(it.acceptable || "").split("\n").map((a) => a.trim()).filter(Boolean);
      return `<section><h2>서술형 ${escHtml(it.no)} <span>(${escHtml(it.points)}점)</span></h2>
<table class="w"><tr><th style="width:16%">문항</th><td class="l">${escHtml(it.question).replace(/\n/g, "<br>")}</td></tr>
<tr><th>모범 답안</th><td class="l">${escHtml(it.modelAnswer).replace(/\n/g, "<br>")}</td></tr></table>
<table class="w"><tr><th style="width:22%">채점 요소</th><th>세부 기준</th><th style="width:10%">배점</th></tr>${crit
        .map(
          (c) =>
            `<tr><td>${escHtml(c.element)}</td><td class="l">${escHtml(c.standard)}${
              (c.bands || []).filter((b) => b.text).length
                ? `<ul class="bands">${c.bands.filter((b) => b.text).map((b) => `<li>${escHtml(b.text)} → ${escHtml(b.score)}점</li>`).join("")}</ul>`
                : ""
            }</td><td>${escHtml(c.points)}</td></tr>`
        )
        .join("")}<tr><th colspan="2">합계</th><th>${rubricCriteriaSum(it)}</th></tr></table>
${ded.length ? `<table class="w"><tr><th>감점 사유</th><th style="width:10%">감점</th></tr>${ded.map((d) => `<tr><td class="l">${escHtml(d.reason)}</td><td>-${escHtml(d.points)}</td></tr>`).join("")}</table>` : ""}
${acc.length ? `<p><b>인정 답안</b><br>${acc.map(escHtml).join("<br>")}</p>` : ""}${it.notes ? `<p><b>유의 사항</b><br>${escHtml(it.notes).replace(/\n/g, "<br>")}</p>` : ""}</section>`;
    })
    .join("");
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${escHtml(title)} 서술형 채점기준표</title><style>${PRINT_BASE_CSS}
h2{font-size:12pt;margin:10px 0 4px}h2 span{font-weight:400}.w{width:100%;margin-bottom:4px}td.l{text-align:left}section{page-break-inside:avoid;margin-bottom:8px}ul.bands{margin:2px 0 0 14px;padding:0;font-size:9pt}p{margin:4px 0;font-size:10pt}</style></head><body>
<h1>${escHtml(title)} 서술형 채점기준표</h1><p class="sub">서술형 ${items.length}문항 · 총 ${items.reduce((s, it) => s + (Number(it.points) || 0), 0)}점</p>${blocks}</body></html>`;
}

function buildRubricCsv({ title, items }) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [esc(`${title} 서술형 채점기준표`), "", ["문항", "총점", "구분", "내용", "세부 기준", "점수"].map(esc).join(",")];
  items.forEach((it) => {
    lines.push([`서술형 ${it.no}`, it.points, "문항", it.question, "", ""].map(esc).join(","));
    lines.push([`서술형 ${it.no}`, it.points, "모범 답안", it.modelAnswer, "", ""].map(esc).join(","));
    (it.criteria || []).forEach((c) => lines.push([`서술형 ${it.no}`, it.points, "채점 요소", c.element, c.standard, c.points].map(esc).join(",")));
    (it.deductions || []).forEach((d) => lines.push([`서술형 ${it.no}`, it.points, "감점", d.reason, "", `-${d.points}`].map(esc).join(",")));
    if (it.acceptable) lines.push([`서술형 ${it.no}`, it.points, "인정 답안", it.acceptable.replace(/\n/g, " / "), "", ""].map(esc).join(","));
    if (it.notes) lines.push([`서술형 ${it.no}`, it.points, "유의 사항", it.notes, "", ""].map(esc).join(","));
  });
  return "\uFEFF" + lines.join("\r\n");
}

function RubricEditor({ item, onChange, onRemove, onDraft, drafting }) {
  const set = (patch) => onChange({ ...item, ...patch });
  const setCrit = (i, patch) => set({ criteria: item.criteria.map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  const setDed = (i, patch) => set({ deductions: item.deductions.map((d, k) => (k === i ? { ...d, ...patch } : d)) });
  const sum = rubricCriteriaSum(item);
  const total = Number(item.points) || 0;
  const inputCls = "rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-white";
  return (
    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-extrabold text-violet-200">서술형 {item.no}</span>
        <label className="flex items-center gap-1 text-[11px] text-slate-300">
          총점
          <input aria-label={`서술형 ${item.no} 총점`} type="number" min={0} step={0.5} value={item.points} onChange={(e) => set({ points: e.target.value })} className={`${inputCls} w-16`} />
        </label>
        <button type="button" onClick={onDraft} disabled={drafting || !item.question.trim() || !item.modelAnswer.trim()} className="rounded-lg px-2 py-1 text-[11px] font-bold bg-violet-500/20 text-violet-200 border border-violet-400/40 hover:bg-violet-500/30 disabled:opacity-40 cursor-pointer">
          {drafting ? "초안 작성 중…" : "✨ Claude로 채점 기준 초안"}
        </button>
        <button type="button" onClick={onRemove} className="ml-auto rounded-lg px-2 py-1 text-[11px] font-bold bg-slate-800 text-rose-200 border border-rose-400/30 cursor-pointer">
          삭제
        </button>
      </div>
      <textarea aria-label={`서술형 ${item.no} 문항`} rows={2} value={item.question} placeholder="서술형 문항(조건 포함)" onChange={(e) => set({ question: e.target.value })} className={`${inputCls} w-full`} />
      <textarea aria-label={`서술형 ${item.no} 모범 답안`} rows={2} value={item.modelAnswer} placeholder="모범 답안" onChange={(e) => set({ modelAnswer: e.target.value })} className={`${inputCls} w-full`} />
      <table className="w-full border-collapse text-[11px]">
        <thead className="text-slate-400">
          <tr>
            <th className="px-1 py-1 text-left font-bold">채점 요소</th>
            <th className="px-1 py-1 text-left font-bold">세부 기준</th>
            <th className="px-1 py-1 text-left font-bold">배점</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {item.criteria.map((c, i) => (
            <tr key={i}>
              <td className="px-1 py-0.5">
                <input aria-label={`서술형 ${item.no} 채점 요소 ${i + 1}`} value={c.element} onChange={(e) => setCrit(i, { element: e.target.value })} className={`${inputCls} w-full`} />
              </td>
              <td className="px-1 py-0.5">
                <input aria-label={`서술형 ${item.no} 세부 기준 ${i + 1}`} value={c.standard} onChange={(e) => setCrit(i, { standard: e.target.value })} className={`${inputCls} w-full`} />
              </td>
              <td className="px-1 py-0.5">
                <input aria-label={`서술형 ${item.no} 요소 배점 ${i + 1}`} type="number" step={0.5} value={c.points} onChange={(e) => setCrit(i, { points: e.target.value })} className={`${inputCls} w-16`} />
              </td>
              <td className="px-1 py-0.5">
                <button type="button" aria-label="요소 삭제" onClick={() => set({ criteria: item.criteria.filter((_, k) => k !== i) })} className="text-slate-500 hover:text-rose-300 cursor-pointer">
                  ✕
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <button type="button" onClick={() => set({ criteria: [...item.criteria, { element: "", standard: "", points: "", bands: [] }] })} className="rounded px-2 py-0.5 bg-slate-800 cursor-pointer">
          + 채점 요소
        </button>
        <button type="button" onClick={() => set({ deductions: [...item.deductions, { reason: "", points: "" }] })} className="rounded px-2 py-0.5 bg-slate-800 cursor-pointer">
          + 감점 기준
        </button>
        <span className={sum === total ? "text-emerald-300" : "text-amber-300"}>
          요소 배점 합계 {sum} / 총점 {total}
          {sum === total ? " ✓" : " — 합계를 총점에 맞추세요"}
        </span>
      </div>
      {item.deductions.map((d, i) => (
        <div key={i} className="flex items-center gap-2">
          <input aria-label={`서술형 ${item.no} 감점 사유 ${i + 1}`} value={d.reason} placeholder="감점 사유" onChange={(e) => setDed(i, { reason: e.target.value })} className={`${inputCls} flex-1`} />
          <input aria-label={`서술형 ${item.no} 감점 ${i + 1}`} type="number" step={0.5} value={d.points} placeholder="감점" onChange={(e) => setDed(i, { points: e.target.value })} className={`${inputCls} w-16`} />
          <button type="button" aria-label="감점 기준 삭제" onClick={() => set({ deductions: item.deductions.filter((_, k) => k !== i) })} className="text-slate-500 hover:text-rose-300 cursor-pointer">
            ✕
          </button>
        </div>
      ))}
      <textarea aria-label={`서술형 ${item.no} 인정 답안`} rows={2} value={item.acceptable} placeholder="인정 답안(한 줄에 하나)" onChange={(e) => set({ acceptable: e.target.value })} className={`${inputCls} w-full`} />
      <textarea aria-label={`서술형 ${item.no} 유의 사항`} rows={1} value={item.notes} placeholder="채점 유의 사항" onChange={(e) => set({ notes: e.target.value })} className={`${inputCls} w-full`} />
      <RubricSchoolFields item={item} set={set} inputCls={inputCls} />
    </div>
  );
}

function AnswerSheetsPanel({ cartItems, baseCartItems, formSeed, examForm, examTitle, showToast }) {
  const [open, setOpen] = useState(false);
  const [rubric, setRubric] = useState(() => {
    const s = safeLoadStorage(RUBRIC_STORAGE_KEY, []);
    return Array.isArray(s) ? s : [];
  });
  const [omrPrefs, setOmrPrefs] = useState(() => ({ idGrid: true, essayBoxes: true, ...(safeLoadStorage(OMR_PREF_STORAGE_KEY, {}) || {}) }));
  const [draftingId, setDraftingId] = useState(null);
  const draftAbortRef = useRef(null);

  useEffect(() => {
    safeSaveStorage(RUBRIC_STORAGE_KEY, rubric);
  }, [rubric]);
  useEffect(() => {
    safeSaveStorage(OMR_PREF_STORAGE_KEY, omrPrefs);
  }, [omrPrefs]);
  useEffect(() => () => draftAbortRef.current?.abort(), []);

  if (cartItems.length === 0) return null;
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-xl py-2.5 text-xs font-extrabold bg-violet-500/15 text-violet-200 border border-violet-400/35 hover:bg-violet-500/25 cursor-pointer"
      >
        🧾 정답표 · OMR형 답안지 · 서술형 채점기준표
      </button>
    );
  }

  const baseTitle = examTitle || "영어 평가";
  const safe = toSafeFileName(baseTitle);
  const rows = answerKeyRows(cartItems);
  const essayCount = omrPrefs.essayBoxes ? rubric.length : 0;

  const saveHtml = (html, name, msg) => saveBlobFile(new Blob([html], { type: "text/html;charset=utf-8" }), name, msg);
  const saveCsv = (csv, name, msg) => saveBlobFile(new Blob([csv], { type: "text/csv;charset=utf-8" }), name, msg);

  const saveAbKey = () => {
    const rowsA = answerKeyRows(baseCartItems);
    const rowsB = answerKeyRows(buildFormBItems(baseCartItems, formSeed));
    const t = String(baseTitle).replace(/\s*\(B형\)$/, "");
    saveHtml(
      buildAnswerKeyHtml({ title: t, formLabel: "A·B형 대조", rows: rowsA, rowsB }),
      `${toSafeFileName(t)}_정답표_AB대조.html`,
      "A·B형 대조 정답표(.html)를 저장했습니다."
    );
  };

  const draftRubric = async (item) => {
    if (draftingId) return;
    const ctl = new AbortController();
    draftAbortRef.current = ctl;
    setDraftingId(item.id);
    try {
      const raw = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.audit,
        stage: "rubric",
        payload: buildRubricPayload(item),
        maxRetries: 1,
        externalSignal: ctl.signal,
      });
      const d = normalizeRubricDraft(safeParseJsonResponse(raw), Number(item.points) || 0);
      if (d.criteria.length === 0) throw new Error("채점 요소를 만들지 못했습니다. 문항과 모범 답안을 더 구체적으로 적어 주세요.");
      setRubric((prev) =>
        prev.map((x) => (x.id === item.id ? { ...x, criteria: d.criteria, deductions: d.deductions, acceptable: d.acceptable, notes: d.notes } : x))
      );
      showToast(
        d.sumMismatch
          ? `서술형 ${item.no} 채점 기준 초안을 넣었습니다. 요소 배점 합계가 총점과 달라 조정이 필요합니다.`
          : `서술형 ${item.no} 채점 기준 초안을 넣었습니다. 확인 후 고쳐 쓰세요.`
      );
    } catch (err) {
      if (!ctl.signal.aborted) showToast(`채점 기준 초안 실패: ${err.message || "다시 시도해 주세요."}`);
    } finally {
      setDraftingId(null);
      draftAbortRef.current = null;
    }
  };

  const btn = "rounded-lg px-2.5 py-1.5 text-[11px] font-bold border cursor-pointer";
  return (
    <div className="space-y-3 rounded-xl border border-violet-400/35 bg-slate-900 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 text-xs font-extrabold text-violet-200">🧾 정답표 · 답안지 · 채점기준표 · {baseTitle}</h4>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2 py-1 text-[11px] font-bold bg-slate-800 cursor-pointer">
          닫기
        </button>
      </div>

      <section className="space-y-1.5">
        <h5 className="m-0 text-[11px] font-extrabold text-slate-200">① 정답표</h5>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              saveHtml(
                buildAnswerKeyHtml({ title: baseTitle, formLabel: `${examForm}형`, rows }),
                `${safe}_정답표.html`,
                `${examForm}형 정답표(.html)를 저장했습니다.`
              )
            }
            className={`${btn} bg-violet-500/20 text-violet-100 border-violet-400/40`}
          >
            📄 {examForm}형 정답표 (HTML)
          </button>
          <button type="button" onClick={saveAbKey} className={`${btn} bg-slate-800 text-slate-200 border-slate-700`}>
            🔀 A·B형 대조 정답표
          </button>
          <button
            type="button"
            onClick={() => saveCsv(buildAnswerKeyCsv({ title: baseTitle, rows }), `${safe}_정답표.csv`, "정답표(.csv)를 저장했습니다.")}
            className={`${btn} bg-slate-800 text-slate-200 border-slate-700`}
          >
            ⬇️ CSV
          </button>
        </div>
      </section>

      <section className="space-y-1.5">
        <h5 className="m-0 text-[11px] font-extrabold text-slate-200">② OMR형 답안지 (객관식 {cartItems.length}문항{essayCount ? ` + 서술형 ${essayCount}칸` : ""})</h5>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
          <label className="flex items-center gap-1 cursor-pointer">
            <input type="checkbox" checked={omrPrefs.idGrid} onChange={(e) => setOmrPrefs((p) => ({ ...p, idGrid: e.target.checked }))} />
            반·번호·유형 마킹 칸
          </label>
          <label className="flex items-center gap-1 cursor-pointer">
            <input type="checkbox" checked={omrPrefs.essayBoxes} onChange={(e) => setOmrPrefs((p) => ({ ...p, essayBoxes: e.target.checked }))} />
            서술형 답란(아래 채점기준표 문항 수만큼)
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              saveHtml(
                buildOmrHtml({ title: baseTitle, count: cartItems.length, essayCount, form: examForm, showIdGrid: omrPrefs.idGrid }),
                `${safe}_답안지.html`,
                "학생용 OMR형 답안지(.html)를 저장했습니다. 브라우저에서 열어 인쇄하세요."
              )
            }
            className={`${btn} bg-violet-500/20 text-violet-100 border-violet-400/40`}
          >
            📝 학생용 답안지
          </button>
          <button
            type="button"
            onClick={() =>
              saveHtml(
                buildOmrHtml({ title: baseTitle, count: cartItems.length, essayCount: 0, form: examForm, keyRows: rows, showIdGrid: omrPrefs.idGrid }),
                `${safe}_정답OMR_교사용.html`,
                "교사용 정답 OMR(.html)을 저장했습니다. 투명지에 인쇄해 겹쳐 채점할 수 있습니다."
              )
            }
            className={`${btn} bg-slate-800 text-slate-200 border-slate-700`}
          >
            ✅ 교사용 정답 OMR
          </button>
        </div>
        <p className="m-0 text-[10px] text-slate-500">수기 채점용 양식입니다. 학교 OMR 판독기용 규격 카드가 아닙니다.</p>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="m-0 text-[11px] font-extrabold text-slate-200">③ 서술형 채점기준표 ({rubric.length}문항)</h5>
          <button
            type="button"
            onClick={() => setRubric((prev) => [...prev, newRubricItem(prev.length + 1)])}
            className={`${btn} bg-slate-800 text-violet-200 border-violet-400/30`}
          >
            + 서술형 문항 추가
          </button>
        </div>
        {rubric.length === 0 && (
          <p className="m-0 text-[11px] text-slate-500">
            서술형 문항과 모범 답안, 총점을 넣으면 채점 요소·감점·인정 답안을 정리해 표로 내보냅니다. '✨ Claude로 채점 기준 초안'은 호출 1회를 씁니다.
          </p>
        )}
        {rubric.map((it, idx) => (
          <RubricEditor
            key={it.id}
            item={{ ...it, no: idx + 1 }}
            drafting={draftingId === it.id}
            onChange={(next) => setRubric((prev) => prev.map((x) => (x.id === it.id ? { ...next, no: idx + 1 } : x)))}
            onRemove={() => setRubric((prev) => prev.filter((x) => x.id !== it.id).map((x, k) => ({ ...x, no: k + 1 })))}
            onDraft={() => draftRubric({ ...it, no: idx + 1 })}
          />
        ))}
        {rubric.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                const bad = rubric.filter((it) => rubricCriteriaSum(it) !== (Number(it.points) || 0)).map((it) => it.no);
                saveHtml(buildRubricHtml({ title: baseTitle, items: rubric }), `${safe}_서술형_채점기준표.html`, bad.length ? `채점기준표를 저장했습니다. 서술형 ${bad.join(", ")}번은 요소 배점 합계가 총점과 다릅니다.` : "서술형 채점기준표(.html)를 저장했습니다.");
              }}
              className={`${btn} bg-violet-500/20 text-violet-100 border-violet-400/40`}
            >
              📑 채점기준표 (HTML)
            </button>
            <button
              type="button"
              onClick={() => saveCsv(buildRubricCsv({ title: baseTitle, items: rubric }), `${safe}_서술형_채점기준표.csv`, "서술형 채점기준표(.csv)를 저장했습니다.")}
              className={`${btn} bg-slate-800 text-slate-200 border-slate-700`}
            >
              ⬇️ CSV
            </button>
          </div>
        )}
      </section>

      <InfosheetSection cartItems={cartItems} rubric={rubric} showToast={showToast} />
    </div>
  );
}
// @split-body-end
export { RUBRIC_STORAGE_KEY, OMR_PREF_STORAGE_KEY, escHtml, answerKeyRows, buildAnswerKeyHtml, buildAnswerKeyCsv, buildOmrHtml, newRubricItem, rubricCriteriaSum, RUBRIC_SCHEMA, buildRubricPayload, normalizeRubricDraft, buildRubricHtml, buildRubricCsv, RubricEditor, AnswerSheetsPanel }; // @split-export
