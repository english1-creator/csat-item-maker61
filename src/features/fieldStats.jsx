import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { CIRCLE_NUMS, resolveAnswerIndex } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   C2. 실측 난이도 (시험 후 정답률·변별도 → 문제 은행 저장 → 다음 출제 보정)
   변별도 해석 기준: Ebel(1965) — 0.40 이상 매우 양호, 0.30~0.39 양호, 0.20~0.29 수정 검토, 0.19 이하 개선 필요
   ═══════════════════════════════════════════════════════════════════════════ */
const FIELD_STATS_MAX_PER_ITEM = 10;
const FIELD_TARGET_BANDS = {
  off: { label: "보정 끔", min: null, max: null },
  easy: { label: "쉬움 (정답률 70~85%)", min: 70, max: 85 },
  mid: { label: "보통 (정답률 45~70%)", min: 45, max: 70 },
  hard: { label: "어려움 (정답률 25~45%)", min: 25, max: 45 },
};

function classifyCorrectRate(rate) {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return null;
  if (rate >= 80) return { label: "매우 쉬움", tone: "sky" };
  if (rate >= 60) return { label: "쉬움", tone: "emerald" };
  if (rate >= 40) return { label: "보통", tone: "amber" };
  if (rate >= 20) return { label: "어려움", tone: "orange" };
  return { label: "매우 어려움", tone: "rose" };
}

function classifyDiscrimination(d) {
  if (typeof d !== "number" || !Number.isFinite(d)) return null;
  if (d < 0) return { label: "역변별(정답·오답 재검토)", tone: "rose" };
  if (d < 0.2) return { label: "개선 필요", tone: "rose" };
  if (d < 0.3) return { label: "수정 검토", tone: "amber" };
  if (d < 0.4) return { label: "양호", tone: "emerald" };
  return { label: "매우 양호", tone: "sky" };
}

const FIELD_TONE_CLS = {
  sky: "bg-sky-500/15 text-sky-200 border-sky-400/35",
  emerald: "bg-emerald-500/15 text-emerald-200 border-emerald-400/35",
  amber: "bg-amber-500/15 text-amber-200 border-amber-400/35",
  orange: "bg-orange-500/15 text-orange-200 border-orange-400/35",
  rose: "bg-rose-500/15 text-rose-200 border-rose-400/35",
};

function latestFieldStat(item) {
  const list = Array.isArray(item?.fieldStats) ? item.fieldStats : [];
  return list.length ? list[0] : null;
}

/** "72.5" "0.725" "72%" → 72.5 / 빈칸·잘못된 값 → null */
function parseCorrectRateInput(v) {
  const s = String(v ?? "").replace(/[%\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return NaN;
  const pct = n > 0 && n <= 1 && s.includes(".") ? n * 100 : n;
  return pct < 0 || pct > 100 ? NaN : Math.round(pct * 10) / 10;
}
function parseDiscriminationInput(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= -1 && n <= 1 ? Math.round(n * 1000) / 1000 : NaN;
}

/** 붙여넣은 문항 분석표: "번호 정답률 변별도" (탭·쉼표·공백 구분, 머리글 줄 무시) */
function parseFieldStatsPaste(text) {
  const rows = {};
  String(text || "")
    .split(/\r?\n/)
    .forEach((line) => {
      const cells = line.split(/[\t,;|]+|\s{1,}/).map((c) => c.trim()).filter(Boolean);
      if (cells.length < 2) return;
      const no = parseInt(cells[0].replace(/[번.]/g, ""), 10);
      if (!Number.isInteger(no) || no < 1) return;
      rows[no] = { correctRate: cells[1] ?? "", discrimination: cells[2] ?? "" };
    });
  return rows;
}

function computeFieldCalibration(bank, type, gradeLabel) {
  const measured = (bank || []).filter((it) => it?.type === type && latestFieldStat(it)?.correctRate != null);
  const sameGrade = measured.filter((it) => it.gradeLabel === gradeLabel);
  const pool = (sameGrade.length >= 2 ? sameGrade : measured)
    .slice()
    .sort((a, b) => (latestFieldStat(b).date || "").localeCompare(latestFieldStat(a).date || ""))
    .slice(0, 10);
  if (pool.length === 0) return null;
  const rates = pool.map((it) => latestFieldStat(it).correctRate);
  const discs = pool.map((it) => latestFieldStat(it).discrimination).filter((d) => typeof d === "number");
  const avg = (arr) => Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10;
  return {
    n: pool.length,
    sameGrade: sameGrade.length >= 2,
    avgCorrect: avg(rates),
    avgDisc: discs.length ? Math.round((discs.reduce((a, b) => a + b, 0) / discs.length) * 100) / 100 : null,
    lowDisc: discs.filter((d) => d < 0.2).length,
  };
}

function fieldCalibrationDirection(cal, bandKey) {
  const band = FIELD_TARGET_BANDS[bandKey];
  if (!cal || !band || band.min == null) return null;
  if (cal.avgCorrect > band.max + 3) return "harder";
  if (cal.avgCorrect < band.min - 3) return "easier";
  return "keep";
}

function buildFieldCalibrationDirective(cal, bandKey, typeLabel) {
  const band = FIELD_TARGET_BANDS[bandKey];
  const dir = fieldCalibrationDirection(cal, bandKey);
  if (!dir) return "";
  const lines = [
    `\n\n<실측 난이도 보정 (이 교사가 실제 시험에서 측정한 결과 — 반드시 반영)>`,
    `- 같은 유형 [${typeLabel}] 최근 실측 ${cal.n}문항${cal.sameGrade ? "(같은 학년)" : ""}: 평균 정답률 ${cal.avgCorrect}% / 목표 ${band.min}~${band.max}%${
      cal.avgDisc != null ? ` / 평균 변별도 ${cal.avgDisc}` : ""
    }`,
  ];
  if (dir === "harder") {
    lines.push(
      "- 조정: 실제 학생에게 목표보다 쉬웠습니다. 난이도를 한 단계 높이십시오.",
      "  · 정답 근거를 지문의 두 곳 이상 정보를 결합해야 찾도록 설계",
      "  · 정답 선지는 지문 표현을 그대로 쓰지 말고 상위어·재진술로 바꿔 쓰기",
      "  · 부분 일치·과잉 일반화·초점 이동형 매력적 오답을 2개 이상 배치"
    );
  } else if (dir === "easier") {
    lines.push(
      "- 조정: 실제 학생에게 목표보다 어려웠습니다. 난이도를 한 단계 낮추십시오.",
      "  · 정답 근거 문장을 지문 안에서 분명히 식별할 수 있게 유지",
      "  · 지나치게 추상적인 선지 표현과 이중 부정·함정 어구 피하기",
      "  · 오답은 지문과 명확히 어긋나는 지점이 1곳 이상 보이게 설계"
    );
  } else {
    lines.push("- 조정: 실측 정답률이 목표 범위 안입니다. 현재 난이도 수준을 유지하십시오.");
  }
  if (cal.avgDisc != null && cal.avgDisc < 0.2) {
    lines.push(
      "- 변별도 보완: 실측 변별도가 낮았습니다(0.2 미만). 상위권과 하위권을 가르도록, 지문 전체 논지를 이해해야만 배제되는 매력적 오답을 두고 단순 어휘 일치로 풀리는 단서는 없애십시오."
    );
  }
  return lines.join("\n");
}

function FieldStatBadge({ item }) {
  const st = latestFieldStat(item);
  if (!st) return null;
  const rc = classifyCorrectRate(st.correctRate);
  const dc = classifyDiscrimination(st.discrimination);
  const title = `${st.label || "시험"} ${st.date || ""}${st.takers ? ` · 응시 ${st.takers}명` : ""}`;
  return (
    <>
      {rc && (
        <span title={title} className={`text-[11px] px-2 py-0.5 rounded font-bold border ${FIELD_TONE_CLS[rc.tone]}`}>
          📊 정답률 {st.correctRate}% · {rc.label}
        </span>
      )}
      {dc && (
        <span title={title} className={`text-[11px] px-2 py-0.5 rounded font-bold border ${FIELD_TONE_CLS[dc.tone]}`}>
          변별도 {st.discrimination} · {dc.label}
        </span>
      )}
    </>
  );
}

function FieldStatsPanel({ cartItems, examTitle, onSave, showToast }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState(examTitle || "");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [takers, setTakers] = useState("");
  const [vals, setVals] = useState({});
  const [paste, setPaste] = useState("");

  useEffect(() => {
    if (!label && examTitle) setLabel(examTitle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examTitle]);

  if (cartItems.length === 0) return null;

  const setVal = (id, key, v) => setVals((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), [key]: v } }));

  const applyPaste = () => {
    const rows = parseFieldStatsPaste(paste);
    let filled = 0;
    const next = { ...vals };
    cartItems.forEach((it, i) => {
      const r = rows[i + 1];
      if (!r) return;
      next[it.id] = { correctRate: r.correctRate, discrimination: r.discrimination };
      filled += 1;
    });
    setVals(next);
    showToast(filled ? `${filled}문항에 값을 채웠습니다. 확인 후 저장하세요.` : "번호와 값을 찾지 못했습니다. '번호 정답률 변별도' 형식으로 붙여넣어 주세요.");
  };

  const handleSave = () => {
    const entries = {};
    const errors = [];
    cartItems.forEach((it, i) => {
      const v = vals[it.id] || {};
      const cr = parseCorrectRateInput(v.correctRate);
      const dc = parseDiscriminationInput(v.discrimination);
      if (Number.isNaN(cr)) errors.push(`${i + 1}번 정답률`);
      if (Number.isNaN(dc)) errors.push(`${i + 1}번 변별도`);
      if (cr != null && !Number.isNaN(cr)) entries[it.id] = { correctRate: cr, discrimination: Number.isNaN(dc) ? null : dc };
    });
    if (errors.length) {
      showToast(`값을 확인해 주세요(정답률 0~100, 변별도 -1~1): ${errors.slice(0, 5).join(", ")}`);
      return;
    }
    const n = Object.keys(entries).length;
    if (n === 0) {
      showToast("정답률을 한 문항 이상 입력해 주세요.");
      return;
    }
    const t = parseInt(takers, 10);
    onSave(entries, { label: String(label || "시험").trim().slice(0, 60), date, takers: Number.isFinite(t) && t > 0 ? t : null });
    setVals({});
    setPaste("");
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-xl py-2.5 text-xs font-extrabold bg-indigo-500/15 text-indigo-200 border border-indigo-400/35 hover:bg-indigo-500/25 cursor-pointer"
      >
        📊 시험 후 실측 결과 입력 (정답률·변별도 → 문제 은행 저장 → 다음 출제 난이도 보정)
      </button>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-indigo-400/35 bg-slate-900 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 text-xs font-extrabold text-indigo-200">📊 실측 결과 입력 · 장바구니 순서 = 시험지 문항 번호</h4>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2 py-1 text-[11px] font-bold bg-slate-800 cursor-pointer">
          닫기
        </button>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label htmlFor="fs-label" className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          시험 이름
          <input id="fs-label" type="text" value={label} onChange={(e) => setLabel(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white" />
        </label>
        <label htmlFor="fs-date" className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          시행일
          <input id="fs-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white" />
        </label>
        <label htmlFor="fs-takers" className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
          응시 인원(선택)
          <input id="fs-takers" type="number" min={1} value={takers} onChange={(e) => setTakers(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white" />
        </label>
      </div>
      <details className="rounded-lg border border-slate-800 p-2 text-[11px] text-slate-300">
        <summary className="cursor-pointer font-bold">문항 분석표 붙여넣기 (번호 정답률 변별도)</summary>
        <textarea
          id="fs-paste"
          aria-label="문항 분석표 붙여넣기"
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
          rows={4}
          placeholder={"1\t72.5\t0.41\n2\t58\t0.33\n3\t0.81\t0.12"}
          className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-[11px] text-white"
        />
        <button type="button" onClick={applyPaste} disabled={!paste.trim()} className="mt-1 rounded-lg px-2.5 py-1 font-bold bg-indigo-500/20 text-indigo-200 border border-indigo-400/40 disabled:opacity-40 cursor-pointer">
          표에 채우기
        </button>
        <p className="m-0 mt-1 text-[10px] text-slate-500">엑셀·나이스 문항 분석표에서 번호·정답률·변별도 열을 복사해 붙여넣으세요. 정답률 0.72처럼 소수로 적어도 %로 바꿉니다.</p>
      </details>
      <div className="max-h-72 overflow-auto rounded-lg border border-slate-800">
        <table className="w-full border-collapse text-[11px]">
          <thead className="sticky top-0 bg-slate-950 text-slate-400">
            <tr>
              {["#", "유형", "정답", "정답률(%)", "변별도", "이전 실측"].map((h) => (
                <th key={h} className="px-2 py-1.5 text-left font-bold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cartItems.map((it, i) => {
              const v = vals[it.id] || {};
              const prev = latestFieldStat(it);
              const ai = resolveAnswerIndex(it.result?.options || [], it.result?.answer);
              return (
                <tr key={it.id} className="border-t border-slate-800">
                  <td className="px-2 py-1 text-slate-400">{i + 1}</td>
                  <td className="px-2 py-1">{it.typeLabel || it.type}</td>
                  <td className="px-2 py-1">{ai >= 0 ? CIRCLE_NUMS[ai] : "–"}</td>
                  <td className="px-2 py-1">
                    <input
                      id={`fs-cr-${i + 1}`}
                      aria-label={`${i + 1}번 정답률`}
                      inputMode="decimal"
                      value={v.correctRate ?? ""}
                      onChange={(e) => setVal(it.id, "correctRate", e.target.value)}
                      className="w-20 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white"
                    />
                  </td>
                  <td className="px-2 py-1">
                    <input
                      id={`fs-dc-${i + 1}`}
                      aria-label={`${i + 1}번 변별도`}
                      inputMode="decimal"
                      value={v.discrimination ?? ""}
                      onChange={(e) => setVal(it.id, "discrimination", e.target.value)}
                      className="w-20 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-white"
                    />
                  </td>
                  <td className="px-2 py-1 text-slate-500">{prev ? `${prev.correctRate}% / ${prev.discrimination ?? "–"} (${prev.date || ""})` : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[10px] leading-relaxed text-slate-500">
        변별도 해석(Ebel): 0.40 이상 매우 양호 · 0.30~0.39 양호 · 0.20~0.29 수정 검토 · 0.19 이하 개선 필요 · 음수는 정답·오답 재검토. 빈칸으로 둔 문항은 저장하지 않습니다.
      </p>
      <button type="button" onClick={handleSave} className="w-full rounded-xl py-2 text-xs font-black text-slate-950 bg-gradient-to-r from-indigo-300 to-sky-300 hover:brightness-105 cursor-pointer">
        문제 은행에 실측 결과 저장
      </button>
    </div>
  );
}

function FieldCalibrationHint({ cal, bandKey, onChangeBand, typeLabel }) {
  const dir = fieldCalibrationDirection(cal, bandKey);
  const msg = !cal
    ? `이 유형은 아직 실측 결과가 없습니다. 시험 후 장바구니에서 정답률·변별도를 입력하면 다음 출제부터 반영됩니다.`
    : bandKey === "off"
    ? `실측 ${cal.n}문항(평균 정답률 ${cal.avgCorrect}%)이 있지만 보정을 껐습니다.`
    : `실측 ${cal.n}문항 평균 정답률 ${cal.avgCorrect}%${cal.avgDisc != null ? ` · 변별도 ${cal.avgDisc}` : ""} → ${
        dir === "harder" ? "더 어렵게" : dir === "easier" ? "더 쉽게" : "현재 수준 유지"
      } 출제하도록 지시합니다${cal.avgDisc != null && cal.avgDisc < 0.2 ? " (변별도 보완 포함)" : ""}.`;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] text-indigo-100">
      <span className="font-extrabold">📊 실측 보정 · {typeLabel}</span>
      <span className="flex-1 min-w-[180px] text-indigo-200/90">{msg}</span>
      <label htmlFor="field-target-band" className="sr-only">
        목표 정답률
      </label>
      <select
        id="field-target-band"
        value={bandKey}
        onChange={(e) => onChangeBand(e.target.value)}
        className="rounded-lg border border-indigo-400/40 bg-slate-950 px-2 py-1 text-[11px] font-bold text-white cursor-pointer"
      >
        {Object.entries(FIELD_TARGET_BANDS).map(([k, b]) => (
          <option key={k} value={k}>
            목표: {b.label}
          </option>
        ))}
      </select>
    </div>
  );
}

// @split-body-end
export { FIELD_STATS_MAX_PER_ITEM, FIELD_TARGET_BANDS, classifyCorrectRate, classifyDiscrimination, FIELD_TONE_CLS, latestFieldStat, parseCorrectRateInput, parseDiscriminationInput, parseFieldStatsPaste, computeFieldCalibration, fieldCalibrationDirection, buildFieldCalibrationDirective, FieldStatBadge, FieldStatsPanel, FieldCalibrationHint }; // @split-export
