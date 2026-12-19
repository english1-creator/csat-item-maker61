import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ARTIFACT_RT, startArtifactRuntime } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   6. CLAUDE AI(sample) CLIENT (Timeout, Retry, Safe JSON Parsing, Abort)
   ═══════════════════════════════════════════════════════════════════════════ */
function safeParseJsonResponse(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("AI 응답 데이터가 비어 있습니다.");
  }
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        throw new Error("AI 응답의 JSON 형식을 해석할 수 없습니다. 다시 시도해 주세요.");
      }
    }
    throw new Error("AI 응답 형식이 올바르지 않습니다. 지문을 점검한 뒤 다시 시도해 주세요.");
  }
}

const AI_MODEL_TIER = "default";
// 단계별 모델(quick | default | complex). 생성·교정은 가장 강한 모델, 풀이·감수·형식 수리는 기본 모델.
// complex는 더 오래 생각하고 사용자 한도를 더 많이 쓴다. quick은 글쓰기 품질이 낮아 쓰지 않는다.
const AI_STAGE_TIERS = {
  draft: "complex",
  refine: "complex",
  planner: "default",
  solver: "default",
  audit: "default",
  passage: "default",
  repair: "default",
};
const AI_REPAIR_MAX_CHARS = 60000;

const AI_UNAVAILABLE_MESSAGE =
  "이 화면에서는 Claude AI를 사용할 수 없습니다. claude.ai에 로그인한 상태에서 아티팩트 링크로 열어 주세요. (문제 은행·시험지 내보내기는 AI 없이 사용할 수 있습니다.)";

const AI_ERROR_MESSAGES = {
  not_granted: "Claude AI 사용 권한이 허용되지 않았습니다. 페이지를 새로 열어 권한 확인 창에서 허용해 주세요.",
  sampling_disabled: "이 계정 또는 조직에서는 Claude AI를 사용할 수 없습니다.",
  not_declared: AI_UNAVAILABLE_MESSAGE,
  capability_disabled: AI_UNAVAILABLE_MESSAGE,
  session_expired: "Claude 로그인이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요.",
  rate_limited: "Claude 사용 한도에 도달했습니다. 잠시 후 다시 시도해 주세요. (사용량은 본인 Claude 계정 한도에서 차감됩니다)",
  prompt_too_large: "지문이 너무 길어 처리할 수 없습니다. 지문을 줄여 다시 시도해 주세요.",
  refused: "Claude가 이 요청에 응답하지 않았습니다. 지문이나 조건을 바꿔 다시 시도해 주세요.",
  empty_completion: "빈 응답으로 인해 문항을 생성하지 못했습니다. 조건을 줄여 다시 시도해 주세요.",
  invalid_request: "AI 요청 형식 오류가 발생했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.",
  upstream_error: "Claude 서버와의 연결이 일시적으로 불안정합니다. 잠시 후 다시 시도해 주세요.",
};

/* ───────────── A5: AI 응답 진행 상황(실시간) ───────────── */
const AI_STAGE_LABELS = {
  draft: "출제 초안 작성",
  refine: "검토위원 자가 교정",
  planner: "지문 진단·출제 설계",
  solver: "블라인드 수험생 풀이",
  audit: "검토위원 감수",
  passage: "지문 생성·난이도 조정",
  repair: "응답 형식 수리",
  rubric: "서술형 채점 기준 초안",
};
const AI_PROGRESS = { seq: 0, active: new Map(), listeners: new Set() };
const AI_CALL_STATS = { calls: 0, localFixes: 0, repairs: 0, repairFailures: 0 };

function notifyAiProgress() {
  AI_PROGRESS.listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // 구독자 오류 무시
    }
  });
}
function aiProgressStart(stage, tier) {
  const id = ++AI_PROGRESS.seq;
  AI_PROGRESS.active.set(id, { stage, tier, chars: 0, startedAt: Date.now() });
  notifyAiProgress();
  return id;
}
function aiProgressUpdate(id, chars) {
  const cur = AI_PROGRESS.active.get(id);
  if (!cur || cur.chars === chars) return;
  AI_PROGRESS.active.set(id, { ...cur, chars });
  notifyAiProgress();
}
function aiProgressEnd(id) {
  if (AI_PROGRESS.active.delete(id)) notifyAiProgress();
}

function AiProgressPanel() {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    AI_PROGRESS.listeners.add(fn);
    const timer = setInterval(() => {
      if (AI_PROGRESS.active.size > 0) fn();
    }, 1000);
    return () => {
      AI_PROGRESS.listeners.delete(fn);
      clearInterval(timer);
    };
  }, []);

  const rows = Array.from(AI_PROGRESS.active.entries());
  if (rows.length === 0) return null;
  const now = Date.now();
  return (
    <div className="print:hidden fixed bottom-24 left-3 z-[61] w-[min(320px,calc(100vw-1.5rem))] rounded-xl border border-cyan-500/40 bg-slate-950/95 px-3 py-2 text-[11px] text-slate-200 shadow-lg backdrop-blur">
      <div className="sr-only" role="status" aria-live="polite">
        {rows.map(([, r]) => AI_STAGE_LABELS[r.stage] || "AI 응답").join(", ")} 진행 중
      </div>
      {rows.map(([id, r]) => {
        const sec = Math.max(0, Math.round((now - r.startedAt) / 1000));
        return (
          <div key={id} className="flex items-center justify-between gap-2 py-0.5" aria-hidden="true">
            <span className="flex items-center gap-1.5 font-extrabold text-cyan-200">
              <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-cyan-400" />
              {AI_STAGE_LABELS[r.stage] || "AI 응답"}
            </span>
            <span className="tabular-nums font-bold text-slate-300">
              {r.chars > 0 ? `${r.chars.toLocaleString("ko-KR")}자 수신` : "생각 중…"} · {sec}초
            </span>
          </div>
        );
      })}
      <div className="mt-1 text-[10px] text-slate-500" aria-hidden="true">
        강한 모델(초안·교정)은 첫 글자까지 1분 이상 걸릴 수 있습니다.
      </div>
    </div>
  );
}

function extractPayloadText(parts) {
  return (Array.isArray(parts) ? parts : [])
    .map((p) => (p && typeof p.text === "string" ? p.text : ""))
    .filter(Boolean)
    .join("\n");
}

function payloadWantsJson(payload) {
  const cfg = payload?.generationConfig || {};
  return cfg.responseMimeType === "application/json" || !!cfg.responseSchema;
}

/**
 * Gemini 형식 payload(contents / systemInstruction / responseSchema)를
 * sample()이 받는 [{role, content}] 메시지로 바꾼다. sample()은 이전 대화를 기억하지 않으므로
 * 시스템 지침·출력 형식을 모두 메시지 안에 넣는다.
 */
function buildAiMessages(payload) {
  const system = extractPayloadText(payload?.systemInstruction?.parts);
  const schema = payload?.generationConfig?.responseSchema;
  const wantsJson = payloadWantsJson(payload);

  const turns = (Array.isArray(payload?.contents) ? payload.contents : [])
    .map((c) => ({
      role: c?.role === "model" ? "assistant" : "user",
      content: extractPayloadText(c?.parts),
    }))
    .filter((t) => t.content);

  const merged = [];
  turns.forEach((t) => {
    const last = merged[merged.length - 1];
    if (last && last.role === t.role) last.content += `\n\n${t.content}`;
    else merged.push({ ...t });
  });
  if (merged.length === 0 || merged[0].role !== "user") {
    merged.unshift({ role: "user", content: "아래 지침에 따라 작업을 수행하십시오." });
  }
  if (merged[merged.length - 1].role !== "user") {
    merged.push({ role: "user", content: "위 지침에 따라 작업을 수행하십시오." });
  }

  if (system) merged[0].content = `[시스템 지침]\n${system}\n\n[사용자 입력]\n${merged[0].content}`;

  if (wantsJson) {
    const last = merged[merged.length - 1];
    let rule =
      "\n\n[응답 형식 규칙]\n- 설명, 머리말, 마크다운 코드펜스 없이 JSON 객체 하나만 출력하십시오.\n- 문자열 안의 줄바꿈은 \\n 으로, 큰따옴표는 \\\" 로 이스케이프하여 유효한 JSON을 만드십시오.\n- 아래 스키마의 모든 필수(required) 필드를 빠뜨리지 말고, 지정된 필드 이름과 자료형을 그대로 따르십시오(type 값은 OBJECT=객체, STRING=문자열, ARRAY=배열, INTEGER·NUMBER=숫자, BOOLEAN=참/거짓, nullable=null 허용).";
    if (schema) rule += `\n\n[JSON 스키마]\n${JSON.stringify(schema)}`;
    last.content += rule;
  }
  return merged;
}

/* ───────────── JSON 복구: 호출 없이 고칠 수 있는 흔한 오류부터 ───────────── */
function escapeRawControlCharsInStrings(src) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) {
        esc = false;
        out += ch;
      } else if (ch === "\\") {
        esc = true;
        out += ch;
      } else if (ch === '"') {
        inStr = false;
        out += ch;
      } else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else if (ch < " ") out += " ";
      else out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

function tryLooseJsonParse(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first === -1 || last <= first) return undefined;
  s = s.slice(first, last + 1);
  const attempts = [
    s,
    s.replace(/,\s*([}\]])/g, "$1"),
    escapeRawControlCharsInStrings(s),
    escapeRawControlCharsInStrings(s.replace(/,\s*([}\]])/g, "$1")),
    escapeRawControlCharsInStrings(s.replace(/[“”]/g, '"')).replace(/,\s*([}\]])/g, "$1"),
  ];
  for (const a of attempts) {
    try {
      const v = JSON.parse(a);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      // 다음 방법 시도
    }
  }
  return undefined;
}

function isPlainJsonObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function buildJsonRepairPrompt(brokenText, schema) {
  const body = String(brokenText || "").slice(0, AI_REPAIR_MAX_CHARS);
  let p =
    "아래 [깨진 응답]은 JSON 객체여야 하지만 형식이 올바르지 않습니다. 내용(문항, 선택지, 정답, 해설)은 바꾸지 말고, 형식만 고쳐 유효한 JSON 객체 하나로 다시 출력하십시오.\n- 설명이나 코드펜스 없이 JSON만 출력\n- 문자열 안의 줄바꿈은 \\n, 큰따옴표는 \\\" 로 이스케이프\n- 응답이 중간에 끊겼다면, 끊긴 필드는 앞 내용과 일관되게 마무리";
  if (schema) p += `\n- 아래 스키마의 필드 이름·자료형을 따를 것\n\n[JSON 스키마]\n${JSON.stringify(schema)}`;
  p += `\n\n[깨진 응답]\n${body}`;
  return p;
}

function toAiError(err) {
  const code = err?.code;
  if (code && AI_ERROR_MESSAGES[code]) {
    const e = new Error(AI_ERROR_MESSAGES[code]);
    e.aiCode = code;
    return e;
  }
  if (err instanceof Error) return err;
  const e = new Error(`AI 호출 오류: ${err?.message || code || "알 수 없는 오류"}`);
  e.aiCode = code || "unknown";
  return e;
}

const aiSleep = (ms) => new Promise((res) => setTimeout(res, ms));

/**
 * Claude 호출. JSON 요청이면 sample.json으로 받아 JSON 문자열로 돌려준다(기존 호출부는 그대로 safeParseJsonResponse 사용).
 * - 해석 실패: ① 호출 없이 흔한 오류 복구 → ② 형식 수리 요청 1회 → ③ 실패 시 안내
 * - 재시도: 일시 오류(upstream_error)만 1회. 한도 초과·권한 문제는 재시도하지 않는다(플랫폼 지침).
 * - 시간 제한: 페이지에서 따로 두지 않는다(동의 창 대기 시간까지 세어 버리므로). 사용자는 취소 버튼으로 멈춘다.
 */
async function callAiWithResilience({ payload, externalSignal = null, maxRetries = 1, modelTier = AI_MODEL_TIER, stage = "draft" }) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error("현재 인터넷 연결이 끊어져 있습니다. 네트워크 상태를 확인해 주세요.");
  }
  if (externalSignal?.aborted) throw new Error("사용자에 의해 요청이 취소되었습니다.");

  startArtifactRuntime();
  const sample = await ARTIFACT_RT.samplePromise;
  if (!sample) throw new Error(AI_UNAVAILABLE_MESSAGE);

  const wantsJson = payloadWantsJson(payload);
  const schema = payload?.generationConfig?.responseSchema || null;
  const messages = buildAiMessages(payload);
  const canJson = typeof sample.json === "function";
  const upstreamRetries = Math.min(1, Math.max(0, maxRetries));

  const runOnce = async (input, asJson, tier = modelTier, stg = stage) => {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (externalSignal) externalSignal.addEventListener("abort", onAbort, { once: true });
    const pid = aiProgressStart(stg, tier);
    AI_CALL_STATS.calls += 1;
    try {
      const opts = {
        signal: controller.signal,
        modelTier: tier,
        cache: false,
        onText: ({ text }) => aiProgressUpdate(pid, typeof text === "string" ? text.length : 0),
      };
      return asJson ? await sample.json(input, opts) : await sample(input, opts);
    } finally {
      aiProgressEnd(pid);
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
    }
  };

  const withUpstreamRetry = async (fn) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (externalSignal?.aborted || err?.code === "cancelled") throw new Error("요청이 취소되었습니다.");
        const transient = err?.code === "upstream_error" || (!err?.code && !(err instanceof Error && err.aiCode));
        if (transient && attempt < upstreamRetries) {
          await aiSleep(2500);
          continue;
        }
        throw err;
      }
    }
  };

  if (!wantsJson) {
    try {
      const res = await withUpstreamRetry(() => runOnce(messages, false));
      const text = typeof res?.text === "string" ? res.text.trim() : "";
      if (!text) throw new Error(AI_ERROR_MESSAGES.empty_completion);
      if (res.truncated) throw new Error("응답이 너무 길어 중간에 잘렸습니다. 지문을 줄이거나 다시 시도해 주세요.");
      return text;
    } catch (err) {
      throw toAiError(err);
    }
  }

  // ── JSON 요청 ──
  let brokenText = "";
  try {
    if (canJson) {
      const value = await withUpstreamRetry(() => runOnce(messages, true));
      if (isPlainJsonObject(value)) return JSON.stringify(value);
      brokenText = JSON.stringify(value);
    } else {
      const res = await withUpstreamRetry(() => runOnce(messages, false));
      const parsed = tryLooseJsonParse(res?.text);
      if (parsed && !res.truncated) return JSON.stringify(parsed);
      brokenText = res?.text || "";
    }
  } catch (err) {
    if (err?.code === "capability_removed" && canJson) {
      // sample.json이 없는 오래된 앱: 일반 호출 + 로컬 해석으로 대체
      try {
        const res = await withUpstreamRetry(() => runOnce(messages, false));
        const parsed = tryLooseJsonParse(res?.text);
        if (parsed && !res.truncated) return JSON.stringify(parsed);
        brokenText = res?.text || "";
      } catch (err2) {
        throw toAiError(err2);
      }
    } else if (err?.code === "invalid_json") {
      brokenText = typeof err.text === "string" ? err.text : "";
      const local = tryLooseJsonParse(brokenText);
      if (local) {
        AI_CALL_STATS.localFixes += 1;
        return JSON.stringify(local);
      }
    } else {
      throw toAiError(err);
    }
  }

  // ── 형식 수리 요청: 1회만 ──
  if (!brokenText.trim()) throw new Error(AI_ERROR_MESSAGES.empty_completion);
  AI_CALL_STATS.repairs += 1;
  try {
    const repairInput = buildJsonRepairPrompt(brokenText, schema);
    if (canJson) {
      const fixed = await runOnce(repairInput, true, AI_STAGE_TIERS.repair, "repair");
      if (isPlainJsonObject(fixed)) return JSON.stringify(fixed);
    } else {
      const res = await runOnce(repairInput, false, AI_STAGE_TIERS.repair, "repair");
      const parsed = tryLooseJsonParse(res?.text);
      if (parsed) return JSON.stringify(parsed);
    }
  } catch (err) {
    if (externalSignal?.aborted || err?.code === "cancelled") throw new Error("요청이 취소되었습니다.");
    if (err?.code === "invalid_json") {
      const local = tryLooseJsonParse(err.text);
      if (local) return JSON.stringify(local);
    } else if (err?.code && err.code !== "upstream_error") {
      throw toAiError(err);
    }
  }
  AI_CALL_STATS.repairFailures += 1;
  throw new Error("AI 응답을 문항 형식(JSON)으로 해석하지 못했습니다. 다시 시도하거나 지문을 줄여 주세요.");
}

// @split-body-end
export { safeParseJsonResponse, AI_MODEL_TIER, AI_STAGE_TIERS, AI_REPAIR_MAX_CHARS, AI_UNAVAILABLE_MESSAGE, AI_ERROR_MESSAGES, AI_STAGE_LABELS, AI_PROGRESS, AI_CALL_STATS, notifyAiProgress, aiProgressStart, aiProgressUpdate, aiProgressEnd, AiProgressPanel, extractPayloadText, payloadWantsJson, buildAiMessages, escapeRawControlCharsInStrings, tryLooseJsonParse, isPlainJsonObject, buildJsonRepairPrompt, toAiError, aiSleep, callAiWithResilience }; // @split-export
