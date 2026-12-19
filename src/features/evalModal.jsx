import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AI_CALL_STATS, AI_STAGE_TIERS, tryLooseJsonParse } from "../ai/aiClient.jsx"; // @split-import
import { STEM_PRESETS } from "../config/stemPresets.jsx"; // @split-import
import { CIRCLE_NUMS, resolveAnswerIndex, stripLeadingChoicePrefix, validateQuestionStructure } from "../data/samplePassages.jsx"; // @split-import
import { saveBlobFile } from "../runtime/artifactBridge.jsx"; // @split-import
import { safeLoadStorage, safeSaveStorage } from "../utils/storage.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   A7. 품질 점검(회귀 평가)
   - 정답을 아는 문항(기출 등)을 블라인드 수험생 AI에게 풀려 정답 일치율을 잰다.
   - 선택: 같은 지문·유형으로 새 문항을 만들어 형식 오류율과 자기 일치율을 잰다.
   - 모델·프롬프트를 바꿀 때마다 같은 평가 세트로 돌려 결과를 비교한다.
   ═══════════════════════════════════════════════════════════════════════════ */
const EVAL_SET_STORAGE_KEY = "csat_engine_eval_set_v56";
const EVAL_RUNS_STORAGE_KEY = "csat_engine_eval_runs_v56";
const EVAL_MAX_CASES = 30;
const EVAL_MAX_RUNS = 30;

const EVAL_TEMPLATE = {
  설명: "cases 배열에 정답을 아는 문항을 넣으세요(기출·학평·교재 등). type은 아래 유형 코드 중 하나, answer는 1~5 또는 ①~⑤.",
  유형코드: STEM_PRESETS.map((p) => `${p.type}=${p.label}`).join(", "),
  cases: [
    {
      name: "예시 1 (직접 만든 연습 문항)",
      type: "topic",
      question: "다음 글의 주제로 가장 적절한 것은?",
      passage:
        "Many students believe that rereading a textbook is the best way to prepare for an exam. However, studies show that testing yourself is far more effective. When learners try to recall information without looking at their notes, they strengthen the memory paths they will need later. Rereading, by contrast, creates a feeling of familiarity that is easily mistaken for real understanding. Teachers can therefore help students most by giving frequent low-stakes quizzes rather than more review sheets.",
      options: [
        "why self-testing improves learning more than rereading",
        "the history of textbooks in modern schools",
        "the stress students feel before final exams",
        "how teachers design review sheets",
        "the role of familiarity in building friendships",
      ],
      answer: 1,
      insertion_sentence: "",
      summary_sentence: "",
    },
  ],
};

function parseEvalAnswer(v) {
  if (typeof v === "number" && v >= 1 && v <= 5) return Math.round(v);
  const s = String(v ?? "").trim();
  const circle = CIRCLE_NUMS.indexOf(s.charAt(0));
  if (circle !== -1) return circle + 1;
  const n = parseInt(s, 10);
  return n >= 1 && n <= 5 ? n : null;
}

function normalizeEvalCase(raw, i) {
  if (!raw || typeof raw !== "object") return { error: `${i + 1}번: 객체가 아닙니다.` };
  const type = String(raw.type || "").trim();
  const preset = STEM_PRESETS.find((p) => p.type === type);
  const options = Array.isArray(raw.options) ? raw.options.map((o) => stripLeadingChoicePrefix(String(o)) || String(o)) : [];
  const answer = parseEvalAnswer(raw.answer);
  const passage = String(raw.passage || raw.modified_passage || "").trim();
  const ps = raw.passage_structure && typeof raw.passage_structure === "object" ? raw.passage_structure : null;
  if (!preset) return { error: `${i + 1}번: 알 수 없는 유형 코드 '${type}'` };
  if (!passage && !ps) return { error: `${i + 1}번: 지문(passage)이 없습니다.` };
  if (options.length !== 5) return { error: `${i + 1}번: 선택지가 5개가 아닙니다(${options.length}개).` };
  if (!answer) return { error: `${i + 1}번: 정답(answer)을 1~5 또는 ①~⑤로 적어 주세요.` };
  return {
    case: {
      id: `ev_${i}_${Math.abs(hashString(passage.slice(0, 200) + type))}`,
      name: String(raw.name || `${i + 1}번 ${preset.label}`).slice(0, 80),
      type,
      question: String(raw.question || preset.value),
      passage,
      options,
      answer,
      insertion_sentence: String(raw.insertion_sentence || ""),
      summary_sentence: String(raw.summary_sentence || ""),
      passage_structure: ps,
    },
  };
}

function hashString(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

function bankItemToEvalRaw(item) {
  const r = item?.result || {};
  return {
    name: `[은행] ${(item?.typeLabel || item?.type || "").toString()} ${(r.question || "").slice(0, 24)}`,
    type: item?.type,
    question: r.question,
    passage: r.modified_passage || item?.passage || "",
    options: r.options,
    answer: resolveAnswerIndex(r.options || [], r.answer) + 1,
    insertion_sentence: r.insertion_sentence,
    summary_sentence: r.summary_sentence,
    passage_structure: r.passage_structure,
  };
}

function summarizeEvalRows(rows, withGen) {
  const done = rows.filter((r) => r.solve);
  const correct = done.filter((r) => r.solve.ok).length;
  const conf = done.filter((r) => typeof r.solve.confidence === "number");
  const gen = rows.filter((r) => r.gen);
  const genErr = gen.filter((r) => !r.gen.ok).length;
  const genSolved = gen.filter((r) => r.gen.ok && r.gen.selfMatch !== null);
  const genMatch = genSolved.filter((r) => r.gen.selfMatch).length;
  const secs = rows.filter((r) => r.ms).map((r) => r.ms / 1000);
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  return {
    total: rows.length,
    solved: done.length,
    accuracy: pct(correct, done.length),
    correct,
    avgConfidence: conf.length ? Math.round(conf.reduce((s, r) => s + r.solve.confidence, 0) / conf.length) : null,
    ambiguity: done.filter((r) => r.solve.ambiguous).length,
    withGen,
    genTotal: gen.length,
    genErrorRate: withGen ? pct(genErr, gen.length) : null,
    genSelfMatch: withGen ? pct(genMatch, genSolved.length) : null,
    avgSec: secs.length ? Math.round((secs.reduce((a, b) => a + b, 0) / secs.length) * 10) / 10 : null,
  };
}

function EvalModal({ isOpen, onClose, questionBank, requestBlindSolverAPI, requestSingleQuestionAPI, showToast }) {
  const [cases, setCases] = useState(() => {
    const saved = safeLoadStorage(EVAL_SET_STORAGE_KEY, []);
    return Array.isArray(saved) ? saved : [];
  });
  const [runs, setRuns] = useState(() => {
    const saved = safeLoadStorage(EVAL_RUNS_STORAGE_KEY, []);
    return Array.isArray(saved) ? saved : [];
  });
  const [pasteText, setPasteText] = useState("");
  const [importErrors, setImportErrors] = useState([]);
  const [withGen, setWithGen] = useState(false);
  const [rows, setRows] = useState([]);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [bankCount, setBankCount] = useState(10);
  const abortRef = useRef(null);

  useEffect(() => {
    safeSaveStorage(EVAL_SET_STORAGE_KEY, cases);
  }, [cases]);
  useEffect(() => {
    safeSaveStorage(EVAL_RUNS_STORAGE_KEY, runs);
  }, [runs]);
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!isOpen) return null;

  const callsPerCase = withGen ? 3 : 1;
  const summary = rows.length ? summarizeEvalRows(rows, withGen) : null;

  const importRawList = (list, mode) => {
    const errs = [];
    const ok = [];
    list.forEach((raw, i) => {
      const r = normalizeEvalCase(raw, i);
      if (r.error) errs.push(r.error);
      else ok.push(r.case);
    });
    setImportErrors(errs);
    if (ok.length === 0) {
      showToast("가져올 수 있는 문항이 없습니다. 아래 오류를 확인해 주세요.");
      return;
    }
    setCases((prev) => {
      const base = mode === "replace" ? [] : prev;
      const ids = new Set(base.map((c) => c.id));
      const merged = [...base, ...ok.filter((c) => !ids.has(c.id))];
      if (merged.length > EVAL_MAX_CASES) showToast(`평가 세트는 최대 ${EVAL_MAX_CASES}문항까지 저장합니다.`);
      return merged.slice(0, EVAL_MAX_CASES);
    });
    setRows([]);
    showToast(`평가 문항 ${ok.length}개를 불러왔습니다.${errs.length ? ` (${errs.length}개 제외)` : ""}`);
  };

  const handleImportJson = (text) => {
    const parsed = tryLooseJsonParse(text) ?? (() => {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    })();
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cases) ? parsed.cases : null;
    if (!list) {
      setImportErrors(["JSON 형식이 아니거나 cases 배열이 없습니다. '양식 내려받기'로 형식을 확인해 주세요."]);
      return;
    }
    importRawList(list, "append");
    setPasteText("");
  };

  const handleFile = async (file) => {
    if (!file) return;
    try {
      handleImportJson(await file.text());
    } catch {
      showToast("파일을 읽지 못했습니다.");
    }
  };

  const handleFromBank = () => {
    const usable = (questionBank || []).filter((it) => it?.result?.options?.length === 5 && it?.type);
    if (usable.length === 0) {
      showToast("문제 은행에 평가에 쓸 수 있는 문항이 없습니다.");
      return;
    }
    importRawList(usable.slice(0, Math.max(1, Math.min(EVAL_MAX_CASES, bankCount))).map(bankItemToEvalRaw), "append");
  };

  const runEval = async () => {
    setConfirming(false);
    const controller = new AbortController();
    abortRef.current = controller;
    const statsBefore = { ...AI_CALL_STATS };
    const startedAt = Date.now();
    const work = cases.map((c) => ({ id: c.id, name: c.name, type: c.type, answer: c.answer, status: "pending" }));
    setRows(work);
    setRunning(true);
    const update = (i, patch) => {
      work[i] = { ...work[i], ...patch };
      setRows([...work]);
    };

    for (let i = 0; i < cases.length; i++) {
      if (controller.signal.aborted) break;
      const c = cases[i];
      const t0 = Date.now();
      update(i, { status: "running" });
      try {
        const draft = {
          question: c.question,
          modified_passage: c.passage,
          options: c.options,
          insertion_sentence: c.insertion_sentence,
          summary_sentence: c.summary_sentence,
          passage_structure: c.passage_structure,
        };
        const sol = await requestBlindSolverAPI(c.type, c.passage, draft, controller.signal);
        const picked = Number(sol?.selected_option_number) || null;
        update(i, {
          solve: {
            picked,
            ok: picked === c.answer,
            confidence: Number.isFinite(Number(sol?.confidence_score)) ? Number(sol.confidence_score) : null,
            ambiguous: !!sol?.has_ambiguity,
          },
        });

        if (withGen && !controller.signal.aborted) {
          const preset = STEM_PRESETS.find((p) => p.type === c.type);
          try {
            const gen = await requestSingleQuestionAPI(c.type, preset?.value || c.question, c.passage, controller.signal);
            const issues = gen && gen.is_suitable !== false ? validateQuestionStructure(gen, c.type) : ["부적합 판정"];
            let selfMatch = null;
            if (issues.length === 0) {
              const genSol = await requestBlindSolverAPI(c.type, c.passage, gen, controller.signal);
              selfMatch = Number(genSol?.selected_option_number) === resolveAnswerIndex(gen.options, gen.answer) + 1;
            }
            update(i, { gen: { ok: issues.length === 0, issues, selfMatch } });
          } catch (err) {
            if (controller.signal.aborted) throw err;
            update(i, { gen: { ok: false, issues: [err.message || "생성 실패"], selfMatch: null } });
          }
        }
        update(i, { status: "done", ms: Date.now() - t0 });
      } catch (err) {
        if (controller.signal.aborted) {
          update(i, { status: "cancelled" });
          break;
        }
        update(i, { status: "error", error: err.message || "오류", ms: Date.now() - t0 });
        if (/한도|권한|로그인|사용할 수 없습니다/.test(err.message || "")) {
          showToast(`평가를 멈췄습니다: ${err.message}`);
          break;
        }
      }
    }

    setRunning(false);
    abortRef.current = null;
    const s = summarizeEvalRows(work, withGen);
    if (s.solved > 0) {
      const run = {
        at: Date.now(),
        cases: cases.length,
        tiers: { ...AI_STAGE_TIERS },
        repairs: AI_CALL_STATS.repairs - statsBefore.repairs,
        localFixes: AI_CALL_STATS.localFixes - statsBefore.localFixes,
        calls: AI_CALL_STATS.calls - statsBefore.calls,
        minutes: Math.round((Date.now() - startedAt) / 6000) / 10,
        ...s,
      };
      setRuns((prev) => [run, ...prev].slice(0, EVAL_MAX_RUNS));
      showToast(`품질 점검 완료: 정답 일치율 ${s.accuracy}% (${s.correct}/${s.solved})`);
    }
  };

  const exportCsv = () => {
    const head = ["번호", "이름", "유형", "정답", "AI 풀이", "일치", "확신도", "모호성", "생성 형식", "생성 문항 자기 일치", "소요(초)", "오류"];
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = rows.map((r, i) =>
      [
        i + 1,
        r.name,
        r.type,
        r.answer,
        r.solve?.picked ?? "",
        r.solve ? (r.solve.ok ? "O" : "X") : "",
        r.solve?.confidence ?? "",
        r.solve?.ambiguous ? "있음" : "",
        r.gen ? (r.gen.ok ? "정상" : `오류: ${r.gen.issues.join(" / ")}`) : "",
        r.gen?.selfMatch === null || r.gen?.selfMatch === undefined ? "" : r.gen.selfMatch ? "O" : "X",
        r.ms ? (r.ms / 1000).toFixed(1) : "",
        r.error || "",
      ]
        .map(esc)
        .join(",")
    );
    saveBlobFile(
      new Blob(["\uFEFF" + [head.map(esc).join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" }),
      `CSAT_품질점검_${new Date().toISOString().slice(0, 10)}.csv`,
      "품질 점검 결과(.csv)를 저장했습니다."
    );
  };

  const fmtPct = (v) => (v === null || v === undefined ? "–" : `${v}%`);
  const statusText = { pending: "대기", running: "진행 중", done: "완료", error: "오류", cancelled: "취소" };

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label="품질 점검">
      <div className="w-full max-w-5xl rounded-2xl border border-slate-700 bg-slate-950 text-slate-200 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="m-0 text-base font-black text-white">🧪 품질 점검 (회귀 평가)</h2>
            <p className="m-0 mt-1 text-[11px] text-slate-400">
              정답을 아는 문항으로 AI 검증 단계의 정확도를 잽니다. 모델·프롬프트를 바꾼 뒤 같은 세트로 다시 돌려 비교하세요.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={running} className="rounded-lg px-3 py-1.5 text-xs font-bold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer">
            닫기
          </button>
        </div>

        <div className="grid gap-4 p-5 lg:grid-cols-[1fr_1.4fr]">
          <section className="space-y-3">
            <h3 className="m-0 text-xs font-extrabold text-teal-300">① 평가 세트 ({cases.length}문항 / 최대 {EVAL_MAX_CASES})</h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  saveBlobFile(
                    new Blob([JSON.stringify(EVAL_TEMPLATE, null, 2)], { type: "application/json;charset=utf-8" }),
                    "CSAT_품질점검_양식.json",
                    "평가 세트 양식(.json)을 저장했습니다. 기출 문항을 채워 불러오세요."
                  )
                }
                className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer"
              >
                ⬇️ 양식 내려받기
              </button>
              <label className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer">
                📂 JSON 파일 불러오기
                <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => handleFile(e.target.files?.[0])} disabled={running} />
              </label>
              <button
                type="button"
                onClick={() => {
                  setCases([]);
                  setRows([]);
                }}
                disabled={running || cases.length === 0}
                className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold bg-slate-800 border border-rose-500/40 text-rose-200 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
              >
                비우기
              </button>
            </div>
            <div className="flex items-center gap-2 text-[11px]">
              <label htmlFor="eval-bank-count" className="font-bold text-slate-300">문제 은행 최근</label>
              <input
                id="eval-bank-count"
                type="number"
                min={1}
                max={EVAL_MAX_CASES}
                value={bankCount}
                onChange={(e) => setBankCount(Number(e.target.value) || 1)}
                className="w-16 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-white"
              />
              <button type="button" onClick={handleFromBank} disabled={running} className="rounded-lg px-2.5 py-1.5 font-bold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 disabled:opacity-40 cursor-pointer">
                개 가져오기
              </button>
            </div>
            <p className="m-0 text-[10px] leading-relaxed text-slate-500">
              문제 은행 문항은 AI가 만든 정답 기준이라 '자기 일치' 점검입니다. 정확도를 제대로 재려면 기출처럼 정답이 확정된 문항을 쓰세요.
            </p>
            <label htmlFor="eval-paste" className="block text-[11px] font-bold text-slate-300">
              JSON 붙여넣기
            </label>
            <textarea
              id="eval-paste"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={4}
              placeholder='{"cases":[{"type":"topic","passage":"...","options":["..."],"answer":3}]}'
              className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-[11px] text-white"
            />
            <button type="button" onClick={() => handleImportJson(pasteText)} disabled={running || !pasteText.trim()} className="rounded-lg px-3 py-1.5 text-[11px] font-bold bg-teal-500/20 text-teal-200 border border-teal-400/40 hover:bg-teal-500/30 disabled:opacity-40 cursor-pointer">
              붙여넣은 JSON 추가
            </button>
            {importErrors.length > 0 && (
              <ul className="m-0 max-h-24 overflow-auto rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 pl-5 text-[10px] text-rose-200">
                {importErrors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            )}
            {cases.length > 0 && (
              <ul className="m-0 max-h-40 overflow-auto rounded-lg border border-slate-800 p-2 pl-5 text-[11px] text-slate-300">
                {cases.map((c) => (
                  <li key={c.id}>
                    {c.name} · <span className="text-slate-500">{c.type} · 정답 {CIRCLE_NUMS[c.answer - 1]}</span>
                  </li>
                ))}
              </ul>
            )}

            <h3 className="m-0 pt-2 text-xs font-extrabold text-teal-300">② 실행</h3>
            <label className="flex items-start gap-2 text-[11px] font-bold text-slate-300 cursor-pointer">
              <input type="checkbox" checked={withGen} onChange={(e) => setWithGen(e.target.checked)} disabled={running} className="mt-0.5" />
              <span>
                생성 형식 점검도 함께 (같은 지문·유형으로 새 문항 생성 → 구조 검사 → 블라인드 풀이 자기 일치)
              </span>
            </label>
            <p className="m-0 text-[11px] font-bold text-cyan-300">
              예상 Claude 호출: 약 {cases.length * callsPerCase}회 (문항당 {callsPerCase}회, 형식 수리 시 추가) · 본인 한도에서 차감
            </p>
            {!running && !confirming && (
              <button type="button" onClick={() => setConfirming(true)} disabled={cases.length === 0} className="w-full rounded-xl py-2.5 text-xs font-black text-slate-950 bg-gradient-to-r from-cyan-400 to-teal-400 hover:brightness-105 disabled:opacity-40 cursor-pointer">
                ▶ 품질 점검 시작
              </button>
            )}
            {confirming && (
              <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] text-amber-100">
                <p className="m-0">
                  {cases.length}문항을 점검합니다. Claude 호출 약 {cases.length * callsPerCase}회가 사용되고, 문항당 1~3분 걸릴 수 있습니다. 진행할까요?
                </p>
                <div className="flex gap-2">
                  <button type="button" onClick={runEval} className="rounded-lg px-3 py-1.5 font-black bg-amber-400 text-slate-950 cursor-pointer">
                    시작
                  </button>
                  <button type="button" onClick={() => setConfirming(false)} className="rounded-lg px-3 py-1.5 font-bold bg-slate-800 cursor-pointer">
                    취소
                  </button>
                </div>
              </div>
            )}
            {running && (
              <button type="button" onClick={() => abortRef.current?.abort()} className="w-full rounded-xl py-2.5 text-xs font-black bg-rose-500/20 text-rose-200 border border-rose-400/40 cursor-pointer">
                ■ 점검 중지
              </button>
            )}
          </section>

          <section className="space-y-3 min-w-0">
            <h3 className="m-0 text-xs font-extrabold text-teal-300">③ 결과</h3>
            {summary && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ["정답 일치율", fmtPct(summary.accuracy), `${summary.correct}/${summary.solved}`],
                  ["평균 확신도", summary.avgConfidence === null ? "–" : `${summary.avgConfidence}%`, `모호성 보고 ${summary.ambiguity}건`],
                  ["생성 형식 오류율", withGen ? fmtPct(summary.genErrorRate) : "–", withGen ? `${summary.genTotal}문항 생성` : "꺼짐"],
                  ["생성 문항 자기 일치", withGen ? fmtPct(summary.genSelfMatch) : "–", summary.avgSec === null ? "" : `평균 ${summary.avgSec}초/문항`],
                ].map(([k, v, sub]) => (
                  <div key={k} className="rounded-xl border border-slate-800 bg-slate-900 p-2.5">
                    <div className="text-[10px] font-bold text-slate-400">{k}</div>
                    <div className="text-lg font-black text-white tabular-nums">{v}</div>
                    <div className="text-[10px] text-slate-500">{sub}</div>
                  </div>
                ))}
              </div>
            )}
            {rows.length > 0 ? (
              <div className="max-h-72 overflow-auto rounded-xl border border-slate-800">
                <table className="w-full border-collapse text-[11px]">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400">
                    <tr>
                      {["#", "문항", "정답", "AI", "확신도", "생성", "상태"].map((h) => (
                        <th key={h} className="px-2 py-1.5 text-left font-bold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={r.id} className="border-t border-slate-800">
                        <td className="px-2 py-1.5 text-slate-500">{i + 1}</td>
                        <td className="px-2 py-1.5 max-w-[220px] truncate" title={r.name}>
                          {r.name}
                        </td>
                        <td className="px-2 py-1.5">{CIRCLE_NUMS[r.answer - 1]}</td>
                        <td className={`px-2 py-1.5 font-black ${r.solve ? (r.solve.ok ? "text-emerald-300" : "text-rose-300") : "text-slate-500"}`}>
                          {r.solve?.picked ? `${CIRCLE_NUMS[r.solve.picked - 1] || r.solve.picked} ${r.solve.ok ? "✓" : "✗"}` : "–"}
                        </td>
                        <td className="px-2 py-1.5 tabular-nums">{r.solve?.confidence ?? "–"}</td>
                        <td className="px-2 py-1.5" title={r.gen?.issues?.join(" / ") || ""}>
                          {r.gen ? (r.gen.ok ? (r.gen.selfMatch ? "정상·일치" : r.gen.selfMatch === false ? "정상·불일치" : "정상") : "형식 오류") : "–"}
                        </td>
                        <td className="px-2 py-1.5 text-slate-400" title={r.error || ""}>
                          {statusText[r.status] || r.status}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="m-0 rounded-xl border border-dashed border-slate-800 p-4 text-center text-[11px] text-slate-500">
                평가 세트를 불러온 뒤 점검을 시작하세요.
              </p>
            )}
            {rows.length > 0 && !running && (
              <button type="button" onClick={exportCsv} className="rounded-lg px-3 py-1.5 text-[11px] font-bold bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer">
                ⬇️ 결과 CSV 저장
              </button>
            )}

            <h3 className="m-0 pt-2 text-xs font-extrabold text-teal-300">④ 이전 점검 기록 (이 브라우저, 최근 {EVAL_MAX_RUNS}회)</h3>
            {runs.length === 0 ? (
              <p className="m-0 text-[11px] text-slate-500">아직 기록이 없습니다.</p>
            ) : (
              <div className="max-h-56 overflow-auto rounded-xl border border-slate-800">
                <table className="w-full border-collapse text-[11px]">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400">
                    <tr>
                      {["일시", "문항", "정답 일치", "형식 오류", "자기 일치", "형식 수리", "호출", "모델(초안/풀이)"].map((h) => (
                        <th key={h} className="px-2 py-1.5 text-left font-bold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((r) => (
                      <tr key={r.at} className="border-t border-slate-800">
                        <td className="px-2 py-1.5 whitespace-nowrap">{new Date(r.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                        <td className="px-2 py-1.5">{r.solved}/{r.cases}</td>
                        <td className="px-2 py-1.5 font-black text-white">{fmtPct(r.accuracy)}</td>
                        <td className="px-2 py-1.5">{r.withGen ? fmtPct(r.genErrorRate) : "–"}</td>
                        <td className="px-2 py-1.5">{r.withGen ? fmtPct(r.genSelfMatch) : "–"}</td>
                        <td className="px-2 py-1.5">{r.repairs}</td>
                        <td className="px-2 py-1.5">{r.calls}</td>
                        <td className="px-2 py-1.5 text-slate-400">
                          {r.tiers?.draft}/{r.tiers?.solver}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

// @split-body-end
export { EVAL_SET_STORAGE_KEY, EVAL_RUNS_STORAGE_KEY, EVAL_MAX_CASES, EVAL_MAX_RUNS, EVAL_TEMPLATE, parseEvalAnswer, normalizeEvalCase, hashString, bankItemToEvalRaw, summarizeEvalRows, EvalModal }; // @split-export
