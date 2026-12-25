import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ENGLISH_STANDARDS_2022 } from "../config/curriculumEnglish.jsx"; // @split-import
import { ENGLISH_LEVELS_2022 } from "../config/curriculumLevels.jsx"; // @split-import
import { CIRCLE_NUMS } from "../data/samplePassages.jsx"; // @split-import
import { BLUEPRINT_CUSTOM_COURSE, BLUEPRINT_STORAGE_KEY, buildBlueprintRows } from "./blueprint.jsx"; // @split-import
import { buildInfosheetHwpxBlob, isNum, validateInfosheetSpec } from "../hwpx/infosheetBuilder.jsx"; // @split-import
import { saveBlobFile, toSafeFileName } from "../runtime/artifactBridge.jsx"; // @split-import
import { wrapHwpxInZip } from "../hwpx/basicHwpx.jsx"; // @split-import
import { safeLoadStorage, safeSaveStorage } from "../utils/storage.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   B5. 학교 양식 문항정보표 · 서술형평가 채점기준표
   - 선택형: 장바구니 + 이원목적분류표(성취기준·난이도) 설정을 그대로 가져온다.
   - 서술형: 채점기준표 편집기의 문항(학교 양식 항목: 내용영역·수준·성취기준·평가기준·점수 구간).
   - 평가기준 상/중/하 = 2022 개정 성취수준 A/C/E 글자 그대로(학교 양식 예시에서 확인한 규칙).
   ═══════════════════════════════════════════════════════════════════════════ */
const INFOSHEET_STORAGE_KEY = "csat_engine_infosheet_v61";
const INFOSHEET_AREA = {
  topic: "글의 주제", title: "글의 제목", main_point: "글의 요지", claim: "필자의 주장", purpose: "글의 목적",
  mood: "심경 변화", atmosphere: "글의 분위기", blank: "빈칸 추론", implication: "함축 의미 추론",
  grammar: "어법", vocabulary: "어휘", ordering: "글의 순서", insertion: "문장 삽입",
  irrelevant: "무관한 문장", summary: "요약문 완성", content_match: "내용 일치",
};
const INFOSHEET_ZERO_BAND = "전혀 수행하지 못하거나, 제시한 모든 구성요소가 틀렸을 경우";

function defaultInfosheetMeta() {
  const now = new Date();
  return {
    year: String(now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear()),
    semester: now.getMonth() >= 7 || now.getMonth() < 2 ? "2" : "1",
    exam: "",
    grade: "",
    subject: "",
    month: "",
    day: "",
    period: "1",
    authors: "",
    mark: "○",
    pointsMode: "cart", // cart | level
    levelPoints: { 상: 4, 중: 3.5, 하: 3 },
    priorIncluded: false,
    priorReason: "",
  };
}

function areaLabel(item) {
  if (INFOSHEET_AREA[item.type]) return INFOSHEET_AREA[item.type];
  return String(item.typeLabel || "").replace(/\s*\([^)]*\)\s*$/, "").trim() || "기타";
}

function standardLabel(code, text) {
  const c = String(code || "").trim();
  const t = String(text || "").trim();
  if (!c) return t;
  return `[${c.replace(/^\[|\]$/g, "")}] ${t}`.trim();
}

/** 2022 성취수준 A/C/E → {상, 중, 하}. 데이터에 없으면 null */
function curriculumLevels(course, code) {
  const hit = ENGLISH_LEVELS_2022[`${course}|${code}`];
  return hit ? { 상: hit[0], 중: hit[1], 하: hit[2] } : null;
}

/** 서술형 문항(채점기준표 편집기)의 성취기준 문자열 */
function rubricStandardText(it) {
  if (it.stdCode && it.stdCourse && ENGLISH_STANDARDS_2022[it.stdCourse]) {
    const s = ENGLISH_STANDARDS_2022[it.stdCourse].find((x) => x.code === it.stdCode);
    if (s) return standardLabel(s.code, s.statement || "");
  }
  return String(it.stdCustom || "").trim();
}

/** 채점 요소 → 점수 구간. 구간이 없으면 [만점 기준, 0점] 두 줄 */
function elementBands(c) {
  const bands = (c.bands || []).filter((b) => String(b.text || "").trim() || String(b.score ?? "").trim());
  if (bands.length) return bands.map((b) => ({ text: String(b.text || "").trim(), score: String(b.score ?? "").trim() }));
  return [
    { text: String(c.standard || "").trim() || `${c.element} 요소를 모두 충족한 경우`, score: isNum(c.points) },
    { text: INFOSHEET_ZERO_BAND, score: "0" },
  ];
}

function rubricToSchoolBlock(it, no) {
  const crit = (it.criteria || []).filter((c) => String(c.element || "").trim() || String(c.standard || "").trim());
  const ded = (it.deductions || []).filter((d) => String(d.reason || "").trim());
  const acc = String(it.acceptable || "").split("\n").map((a) => a.trim()).filter(Boolean);
  const elements = crit.map((c) => ({
    name: `${String(c.element || "").trim()}\n(${isNum(c.points)}점)`,
    criteria: elementBands(c),
  }));
  if (elements.length && ded.length) {
    elements[elements.length - 1].note = `단, ${ded.map((d) => `${d.reason} 시 ${isNum(d.points)}점씩 감점`).join(", ")}`;
  }
  const model = [String(it.modelAnswer || "").trim(), acc.length ? `(인정 답안) ${acc.join(" / ")}` : ""].filter(Boolean).join("\n");
  return {
    no,
    standard: rubricStandardText(it),
    levels: { 상: it.levels?.상 || "", 중: it.levels?.중 || "", 하: it.levels?.하 || "" },
    model_answer: model,
    elements,
  };
}

/** 장바구니·이원목적분류표·채점기준표 → 스킬과 같은 spec */
function buildInfosheetSpec({ cartItems, blueprint, rubric, meta }) {
  const course = blueprint?.course && (ENGLISH_STANDARDS_2022[blueprint.course] || blueprint.course === BLUEPRINT_CUSTOM_COURSE) ? blueprint.course : "영어Ⅰ";
  const rows = buildBlueprintRows(cartItems, course, blueprint?.overrides || {});
  const byLevel = meta.pointsMode === "level";
  const objective = rows.map((r, i) => {
    const ai = CIRCLE_NUMS.indexOf(r.answer);
    return {
      no: i + 1,
      area: areaLabel(cartItems[i]),
      standard: standardLabel(r.code, r.statement),
      level: r.level,
      points: byLevel ? Number(meta.levelPoints?.[r.level]) || 0 : Number(r.points) || 0,
      answer: ai >= 0 ? ai + 1 : String(r.answer || ""),
    };
  });
  const essay = (rubric || []).map((it, i) => ({
    no: i + 1,
    area: String(it.area || "").trim() || "서술형",
    standard: rubricStandardText(it),
    level: it.level || "중",
    points: Number(it.points) || 0,
  }));
  const rubrics = (rubric || []).map((it, i) => rubricToSchoolBlock(it, i + 1));
  const authors = String(meta.authors || "").split(/[,\s]+/).map((a) => a.trim()).filter(Boolean);
  return {
    meta: {
      year: meta.year,
      semester: meta.semester,
      exam: meta.exam,
      grade: meta.grade,
      subject: meta.subject,
      date: meta.month ? { year: meta.year, month: meta.month, day: meta.day, period: meta.period } : null,
      authors,
      total: 100,
      mark: meta.mark || "○",
      prior_learning: { included: !!meta.priorIncluded, reason: meta.priorReason || "" },
    },
    objective,
    essay,
    rubrics,
  };
}

/* ── 채점기준표 편집기 안의 '학교 양식 항목' ─────────────────────────────── */
function RubricSchoolFields({ item, set, inputCls }) {
  const course = item.stdCourse || "";
  const list = ENGLISH_STANDARDS_2022[course] || [];
  const isCustom = !course || course === BLUEPRINT_CUSTOM_COURSE;
  const setCrit = (i, patch) => set({ criteria: item.criteria.map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  const fillLevels = (crs, code) => {
    const lv = curriculumLevels(crs, code);
    return lv ? { levels: lv } : {};
  };
  const lvFromData = !isCustom && item.stdCode ? curriculumLevels(course, item.stdCode) : null;
  return (
    <details className="rounded border border-slate-800 bg-slate-900/60 p-2" open={!!item.schoolOpen} onToggle={(e) => set({ schoolOpen: e.currentTarget.open })}>
      <summary className="cursor-pointer text-[11px] font-bold text-teal-200">🏫 학교 양식 항목 (문항정보표·채점기준표 hwpx)</summary>
      <div className="mt-2 space-y-2 text-[11px] text-slate-300">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1">
            내용영역
            <input aria-label={`서술형 ${item.no} 내용영역`} value={item.area || ""} placeholder="예: 쓰기, 어법성 판단" onChange={(e) => set({ area: e.target.value })} className={`${inputCls} w-32`} />
          </label>
          <label className="flex items-center gap-1">
            문항 수준
            <select aria-label={`서술형 ${item.no} 문항 수준`} value={item.level || "중"} onChange={(e) => set({ level: e.target.value })} className={`${inputCls} cursor-pointer`}>
              <option value="상">어려움(상)</option>
              <option value="중">보통(중)</option>
              <option value="하">쉬움(하)</option>
            </select>
          </label>
          <select
            aria-label={`서술형 ${item.no} 성취기준 과목`}
            value={course || BLUEPRINT_CUSTOM_COURSE}
            onChange={(e) => set({ stdCourse: e.target.value, stdCode: "" })}
            className={`${inputCls} cursor-pointer`}
          >
            {Object.keys(ENGLISH_STANDARDS_2022).map((c) => (
              <option key={c} value={c}>
                {c} (2022 개정)
              </option>
            ))}
            <option value={BLUEPRINT_CUSTOM_COURSE}>직접 입력 (2015 개정 등)</option>
          </select>
        </div>
        {isCustom ? (
          <input
            aria-label={`서술형 ${item.no} 성취기준 직접 입력`}
            value={item.stdCustom || ""}
            placeholder="[12심영Ⅰ04-02] 다양한 장르의 글을 읽고 요약하여 쓴다. (교과진도계획표의 문장 그대로)"
            onChange={(e) => set({ stdCustom: e.target.value })}
            className={`${inputCls} w-full`}
          />
        ) : (
          <select
            aria-label={`서술형 ${item.no} 성취기준`}
            value={item.stdCode || ""}
            onChange={(e) => set({ stdCode: e.target.value, ...fillLevels(course, e.target.value) })}
            className={`${inputCls} w-full cursor-pointer`}
          >
            <option value="">성취기준 선택…</option>
            {list.map((s) => (
              <option key={s.code} value={s.code}>
                [{s.code}] {s.statement || "(진술문 미수록)"}
              </option>
            ))}
          </select>
        )}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-200">평가기준</span>
            {lvFromData ? (
              <button type="button" onClick={() => set({ levels: lvFromData })} className="rounded px-2 py-0.5 bg-teal-500/20 text-teal-100 border border-teal-400/40 cursor-pointer">
                성취수준 A·C·E 넣기
              </button>
            ) : (
              <span className="text-slate-500">2015 개정 과목은 학교 평가계획의 평가기준을 그대로 적으세요.</span>
            )}
          </div>
          {["상", "중", "하"].map((k) => (
            <div key={k} className="flex items-start gap-2">
              <span className="w-4 pt-1 font-bold">{k}</span>
              <textarea
                aria-label={`서술형 ${item.no} 평가기준 ${k}`}
                rows={1}
                value={item.levels?.[k] || ""}
                onChange={(e) => set({ levels: { ...(item.levels || {}), [k]: e.target.value } })}
                className={`${inputCls} flex-1`}
              />
            </div>
          ))}
        </div>
        <div className="space-y-1.5">
          <span className="font-bold text-slate-200">채점 요소별 점수 구간</span>
          <span className="ml-2 text-slate-500">비워 두면 '세부 기준 = 만점, 전혀 수행하지 못한 경우 = 0점' 두 줄로 나갑니다.</span>
          {(item.criteria || []).map((c, i) => (
            <div key={i} className="space-y-1 rounded border border-slate-800 p-1.5">
              <div className="flex items-center gap-2">
                <span className="font-bold text-teal-200">{c.element || `요소 ${i + 1}`}</span>
                <span className="text-slate-500">({isNum(c.points) || 0}점)</span>
                <button
                  type="button"
                  onClick={() => setCrit(i, { bands: [...(c.bands || []), { text: "", score: "" }] })}
                  className="ml-auto rounded px-2 py-0.5 bg-slate-800 cursor-pointer"
                >
                  + 구간
                </button>
              </div>
              {(c.bands || []).map((b, j) => (
                <div key={j} className="flex items-center gap-2">
                  <input
                    aria-label={`서술형 ${item.no} 요소 ${i + 1} 구간 ${j + 1} 기준`}
                    value={b.text}
                    placeholder="~한 경우"
                    onChange={(e) => setCrit(i, { bands: c.bands.map((x, k) => (k === j ? { ...x, text: e.target.value } : x)) })}
                    className={`${inputCls} flex-1`}
                  />
                  <input
                    aria-label={`서술형 ${item.no} 요소 ${i + 1} 구간 ${j + 1} 점수`}
                    value={b.score}
                    placeholder="점수"
                    onChange={(e) => setCrit(i, { bands: c.bands.map((x, k) => (k === j ? { ...x, score: e.target.value } : x)) })}
                    className={`${inputCls} w-16`}
                  />
                  <button type="button" aria-label="구간 삭제" onClick={() => setCrit(i, { bands: c.bands.filter((_, k) => k !== j) })} className="text-slate-500 hover:text-rose-300 cursor-pointer">
                    ✕
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}

/* ── ④ 학교 양식 내보내기 ─────────────────────────────────────────────── */
function InfosheetSection({ cartItems, rubric, showToast }) {
  const [meta, setMeta] = useState(() => ({ ...defaultInfosheetMeta(), ...(safeLoadStorage(INFOSHEET_STORAGE_KEY, {}) || {}) }));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    safeSaveStorage(INFOSHEET_STORAGE_KEY, meta);
  }, [meta]);
  const set = (patch) => setMeta((m) => ({ ...m, ...patch }));
  const blueprint = safeLoadStorage(BLUEPRINT_STORAGE_KEY, {}) || {};
  const spec = useMemo(() => buildInfosheetSpec({ cartItems, blueprint, rubric, meta }), [cartItems, rubric, meta, JSON.stringify(blueprint)]);
  const { warn } = validateInfosheetSpec(spec);
  const objPts = spec.objective.reduce((s, it) => s + it.points, 0);
  const essPts = spec.essay.reduce((s, it) => s + it.points, 0);
  const inputCls = "rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-white";
  const field = (key, label, w = "w-16", ph = "") => (
    <label className="flex items-center gap-1">
      {label}
      <input aria-label={`문항정보표 ${label}`} value={meta[key] ?? ""} placeholder={ph} onChange={(e) => set({ [key]: e.target.value })} className={`${inputCls} ${w}`} />
    </label>
  );

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // 분류표는 다른 패널이 저장소에 쓰므로, 화면에 그려진 값 대신 저장 직전 값을 다시 읽는다.
      const latestBlueprint = safeLoadStorage(BLUEPRINT_STORAGE_KEY, {}) || {};
      const { blob, warn: w } = await buildInfosheetHwpxBlob(buildInfosheetSpec({ cartItems, blueprint: latestBlueprint, rubric, meta }));
      const name = toSafeFileName(`${meta.year}_${meta.semester}학기_${meta.exam || "시험"}_${meta.subject || "영어"}_문항정보표_및_채점기준표`);
      const tail = w.length ? ` 확인할 점 ${w.length}건: ${w[0]}` : " 한글에서 열어 확인하세요.";
      await saveBlobFile(
        blob,
        `${name}.hwpx`,
        (r) => (r.zipped ? "문항정보표·채점기준표를 압축 파일(.zip)로 저장했습니다. 압축을 풀면 나오는 .hwpx 파일을 한글에서 여세요." : "문항정보표·채점기준표(.hwpx)를 저장했습니다.") + tail,
        {
          onRejectedExtension: async () => ({ blob: await wrapHwpxInZip(blob, `${name}.hwpx`), fileName: `${name}_한글파일.zip` }),
        }
      );
    } catch (err) {
      showToast(`문항정보표 생성 실패: ${err.message || err}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-2">
      <h5 className="m-0 text-[11px] font-extrabold text-slate-200">④ 학교 양식 문항정보표 · 서술형평가 채점기준표 (.hwpx)</h5>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
        {field("year", "학년도", "w-14")}
        {field("semester", "학기", "w-8")}
        {field("exam", "시험명", "w-20", "중간고사")}
        {field("grade", "학년", "w-8")}
        {field("subject", "과목", "w-24", "공통영어2")}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
        {field("month", "월", "w-10")}
        {field("day", "일", "w-10")}
        {field("period", "교시", "w-8")}
        {field("authors", "출제자", "w-40", "홍길동, 김철수")}
        <label className="flex items-center gap-1">
          수준 표시
          <select aria-label="문항정보표 수준 표시" value={meta.mark} onChange={(e) => set({ mark: e.target.value })} className={`${inputCls} cursor-pointer`}>
            <option value="○">○</option>
            <option value="ㅇ">ㅇ</option>
            <option value="V">V</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
        <span className="font-bold">선택형 배점</span>
        <label className="flex items-center gap-1 cursor-pointer">
          <input type="radio" name="is-points" checked={meta.pointsMode === "cart"} onChange={() => set({ pointsMode: "cart" })} />
          장바구니 배점 그대로
        </label>
        <label className="flex items-center gap-1 cursor-pointer">
          <input type="radio" name="is-points" checked={meta.pointsMode === "level"} onChange={() => set({ pointsMode: "level" })} />
          난이도별
        </label>
        {meta.pointsMode === "level" &&
          ["상", "중", "하"].map((k) => (
            <label key={k} className="flex items-center gap-1">
              {k}
              <input
                aria-label={`문항정보표 ${k} 배점`}
                type="number"
                step={0.5}
                value={meta.levelPoints?.[k] ?? ""}
                onChange={(e) => set({ levelPoints: { ...meta.levelPoints, [k]: e.target.value } })}
                className={`${inputCls} w-14`}
              />
            </label>
          ))}
        <label className="flex items-center gap-1 cursor-pointer">
          <input type="checkbox" checked={!!meta.priorIncluded} onChange={(e) => set({ priorIncluded: e.target.checked })} />
          선행학습 문제 출제
        </label>
        {meta.priorIncluded && field("priorReason", "사유", "w-48", "문항번호와 사유")}
      </div>
      <p className="m-0 text-[11px] text-slate-400">
        선택형 {spec.objective.length}문항 {isNum(objPts)}점 + 서술형 {spec.essay.length}문항 {isNum(essPts)}점 = <b className={Math.abs(objPts + essPts - 100) < 1e-6 ? "text-emerald-300" : "text-amber-300"}>{isNum(objPts + essPts)}점</b>
        {" · "}성취기준·문항 수준은 ‘이원목적분류표’ 설정, 서술형은 위 채점기준표의 ‘🏫 학교 양식 항목’에서 가져옵니다.
      </p>
      {warn.length > 0 && (
        <ul className="m-0 list-disc pl-4 text-[10px] text-amber-300">
          {warn.slice(0, 5).map((w, i) => (
            <li key={i}>{w}</li>
          ))}
          {warn.length > 5 && <li>외 {warn.length - 5}건</li>}
        </ul>
      )}
      <button
        type="button"
        onClick={save}
        disabled={busy}
        className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold border cursor-pointer bg-teal-500/20 text-teal-100 border-teal-400/40 disabled:opacity-40"
      >
        {busy ? "만드는 중…" : "🏫 문항정보표·채점기준표 (HWPX)"}
      </button>
    </section>
  );
}

// @split-body-end
export { INFOSHEET_STORAGE_KEY, INFOSHEET_AREA, INFOSHEET_ZERO_BAND, defaultInfosheetMeta, areaLabel, standardLabel, curriculumLevels, rubricStandardText, elementBands, rubricToSchoolBlock, buildInfosheetSpec, RubricSchoolFields, InfosheetSection }; // @split-export
