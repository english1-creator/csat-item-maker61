import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";

/* ═══════════════════════════════════════════════════════════════════════════
   1. STORAGE KEYS & BACKWARD-COMPATIBLE CONFIGURATION
   - 기존 v3.3 / v4.0 저장 키(문제 은행, 장바구니, 임시저장) 100% 하위 호환 유지
   ═══════════════════════════════════════════════════════════════════════════ */
const BANK_STORAGE_KEY = "csat_engine_question_bank_v33";
const CART_STORAGE_KEY = "csat_engine_cart_ids_v33";
const DRAFT_STORAGE_KEY = "csat_engine_draft_state_v40";
const UI_PREF_STORAGE_KEY = "csat_engine_ui_prefs_v40";
const FOLDERS_STORAGE_KEY = "csat_engine_folders_v53";
const QUEUE_STORAGE_KEY = "csat_engine_multi_queue_v53";
const GAS_URL_STORAGE_KEY = "csat_engine_gas_webhook_url";
const GAS_SYNC_PREF_STORAGE_KEY = "csat_engine_gas_sync_prefs_v54";

const DEFAULT_FOLDERS = [
  "기본 보관함",
  "1학기 정기고사",
  "2학기 정기고사",
  "모의고사 변형",
  "수능특강·부교재",
];

function parseTagList(rawInput) {
  if (!rawInput) return [];
  const arr = Array.isArray(rawInput) ? rawInput : String(rawInput).split(/[,#]+/);
  const seen = new Set();
  const out = [];
  arr.forEach((item) => {
    const cleaned = sanitizeInputText(String(item || ""), 40).trim();
    if (cleaned && !seen.has(cleaned.toLowerCase())) {
      seen.add(cleaned.toLowerCase());
      out.push(cleaned);
    }
  });
  return out.slice(0, 10);
}

/* ═══════════════════════════════════════════════════════════════════════════
   2. SECURITY, STORAGE & SANITIZATION UTILITIES
   ═══════════════════════════════════════════════════════════════════════════ */
function safeLoadStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function safeSaveStorage(key, value) {
  let ok = false;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    ok = true;
  } catch {
    ok = false;
  }
  try {
    artifactDbPersist(key, value);
  } catch {
    // 계정 저장소 오류는 reportDbError에서 안내
  }
  return ok || (dbSync.hydrated && isDbSyncKey(key));
}

const BANK_MAX_ITEMS = 300;

function compactBankItemForStorage(item) {
  const audit = item?.result?.agent_audit;
  if (!audit) return item;
  return {
    ...item,
    result: {
      ...item.result,
      agent_audit: {
        ...audit,
        logs: [],
        solverAttempts: (audit.solverAttempts || []).map(({ optionEvaluations, ...rest }) => rest),
      },
    },
  };
}

function compactQueueItemForStorage(qItem) {
  return {
    ...qItem,
    results: [],
    status: qItem.status === "running" ? "pending" : qItem.status,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   2-C. CLAUDE 아티팩트 런타임 브리지 (v5.4)
   - sample    : Claude 호출(사용자 본인의 Claude 계정으로 실행, API 키 불필요)
   - db        : 로그인한 사용자 개인 저장소(data/users/<id>/), 남에게 공개되지 않음
   - downloads : 파일 저장(샌드박스에서는 <a download>가 차단되므로 필수)
   - user      : db 개인 경로에 필요한 사용자 id
   어느 기능이든 null일 수 있으므로(로그인 안 함, 외부 링크 등) 항상 대체 동작을 둔다.
   ═══════════════════════════════════════════════════════════════════════════ */
const ARTIFACT_RT = {
  started: false,
  sample: null,
  db: null,
  downloads: null,
  uid: null,
  aiStatus: "checking", // checking | ready | unavailable
  dbStatus: "checking", // checking | ready | local
  dlStatus: "checking", // checking | ready | unavailable
  dbError: null,
  samplePromise: null,
  dbPromise: null,
  downloadsPromise: null,
  listeners: new Set(),
};

let artifactToastHandler = null;
function setArtifactToastHandler(fn) {
  artifactToastHandler = typeof fn === "function" ? fn : null;
}
function artifactToast(msg) {
  try {
    if (artifactToastHandler) artifactToastHandler(msg);
  } catch {
    // 토스트 실패는 무시
  }
}

function notifyArtifactRt() {
  ARTIFACT_RT.listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // 구독자 오류 무시
    }
  });
}

function isArtifactSandbox() {
  return typeof window !== "undefined" && !!window.claude && typeof window.claude.use === "function";
}

async function useClaudeCapability(name) {
  try {
    if (!isArtifactSandbox()) return null;
    return (await window.claude.use(name)) || null;
  } catch {
    return null;
  }
}

function startArtifactRuntime() {
  if (ARTIFACT_RT.started) return;
  ARTIFACT_RT.started = true;

  ARTIFACT_RT.samplePromise = useClaudeCapability("sample").then((s) => {
    ARTIFACT_RT.sample = s;
    ARTIFACT_RT.aiStatus = s ? "ready" : "unavailable";
    notifyArtifactRt();
    return s;
  });

  ARTIFACT_RT.downloadsPromise = useClaudeCapability("downloads").then((d) => {
    ARTIFACT_RT.downloads = d;
    ARTIFACT_RT.dlStatus = d ? "ready" : "unavailable";
    notifyArtifactRt();
    return d;
  });

  ARTIFACT_RT.dbPromise = (async () => {
    const [db, user] = await Promise.all([useClaudeCapability("db"), useClaudeCapability("user")]);
    let uid = null;
    try {
      uid = user ? await user.id() : null;
    } catch {
      uid = null;
    }
    if (db && uid) {
      ARTIFACT_RT.db = db;
      ARTIFACT_RT.uid = uid;
      return db;
    }
    ARTIFACT_RT.dbStatus = "local";
    notifyArtifactRt();
    return null;
  })();
}

/* ───────────── 파일 저장 (downloads) ───────────── */
function legacyAnchorDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const DOWNLOAD_ERROR_MESSAGES = {
  declined: "파일 저장을 취소했습니다.",
  rate_limited: "저장 확인 창이 이미 열려 있습니다. 먼저 그 창에서 저장 여부를 선택해 주세요.",
  host_unavailable: "이 앱에서는 파일 저장이 지원되지 않습니다. 브라우저나 컴퓨터에서 열어 다시 시도해 주세요.",
  too_large: "파일이 너무 커서 저장하지 못했습니다.",
  rejected_extension: "이 파일 형식은 저장할 수 없습니다.",
  extension_not_enabled: "이 환경에서는 해당 형식의 저장이 꺼져 있습니다.",
};

/**
 * 파일 저장. 성공하면 { ok: true, zipped } 를 돌려준다.
 * 확장자가 허용 목록에 없으면(예: .hwpx) options.onRejectedExtension()이 돌려준 대체 파일을 저장한다.
 * successMsg: 문자열 또는 (결과) => 문자열
 */
async function saveBlobFile(blob, fileName, successMsg, options = {}) {
  startArtifactRuntime();
  const dl = await ARTIFACT_RT.downloadsPromise;
  if (!dl) {
    legacyAnchorDownload(blob, fileName);
    artifactToast(
      isArtifactSandbox()
        ? "이 화면에서는 파일 저장 기능이 막혀 있습니다. Claude에 로그인한 상태에서 열어 주세요."
        : "파일 저장을 시도했습니다. 브라우저의 다운로드 목록을 확인해 주세요."
    );
    return { ok: false };
  }

  const attempt = async (name) => dl.save({ filename: name, data: blob });
  let zipped = false;
  try {
    try {
      await attempt(fileName);
    } catch (err) {
      if (err?.code === "rejected_extension" && typeof options.onRejectedExtension === "function") {
        const alt = await options.onRejectedExtension();
        zipped = true;
        await dl.save({ filename: alt.fileName, data: alt.blob });
      } else {
        throw err;
      }
    }
    const result = { ok: true, zipped };
    const msg = typeof successMsg === "function" ? successMsg(result) : successMsg;
    if (msg) artifactToast(msg);
    return result;
  } catch (err) {
    const known = DOWNLOAD_ERROR_MESSAGES[err?.code];
    artifactToast(known || `파일 저장에 실패했습니다. (${err?.message || err?.code || "알 수 없는 오류"})`);
    return { ok: false };
  }
}

/* ───────────── 계정 저장소 (db) ───────────── */
const dbSync = {
  hydrated: false,
  latest: new Map(),
  timers: new Map(),
  lastJson: new Map(),
  bankDocJson: new Map(),
  chain: Promise.resolve(),
};

function isDbSyncKey(key) {
  return (
    key === BANK_STORAGE_KEY ||
    key === CART_STORAGE_KEY ||
    key === FOLDERS_STORAGE_KEY ||
    key === QUEUE_STORAGE_KEY
  );
}

function toDbId(raw) {
  const cleaned = String(raw ?? "").replace(/[^A-Za-z0-9_\-.~:@+]/g, "_").slice(0, 180);
  return !cleaned || /^\.+$/.test(cleaned) ? `_${cleaned || "item"}` : cleaned;
}

function dbStateColl() {
  return ARTIFACT_RT.db.collection(`data/users/${ARTIFACT_RT.uid}`);
}
function dbBankColl() {
  return ARTIFACT_RT.db.doc(`data/users/${ARTIFACT_RT.uid}/lists`).collection("bank");
}
function dbStateDocId(key) {
  return `k_${toDbId(key)}`;
}
const DB_BANK_MARKER = "k_bank_initialized";

const DB_ERROR_MESSAGES = {
  quota_exceeded: "Claude 저장 공간이 가득 차 일부 문항을 저장하지 못했습니다. JSON 백업 후 오래된 문항을 정리해 주세요.",
  invalid_argument: "저장 형식 문제로 일부 데이터를 계정에 저장하지 못했습니다. (이 브라우저에는 저장되어 있습니다)",
  resource_exhausted: "저장 요청이 너무 잦아 잠시 지연됩니다. 잠시 후 자동으로 다시 저장됩니다.",
};

function reportDbError(err) {
  const code = err?.code || "unknown";
  ARTIFACT_RT.dbError = { code, message: err?.message || "" };
  if (code === "revoked" || code === "not_granted" || code === "capability_disabled") {
    dbSync.hydrated = false;
    ARTIFACT_RT.dbStatus = "local";
  }
  notifyArtifactRt();
  artifactToast(
    DB_ERROR_MESSAGES[code] ||
      "Claude 계정 저장소에 저장하지 못했습니다. 이 브라우저에는 저장되어 있으니 [JSON 백업]을 권장합니다."
  );
}

async function writeBankToDb(items) {
  const coll = dbBankColl();
  const next = new Map();
  (Array.isArray(items) ? items : []).forEach((it) => {
    if (it && it.id != null) next.set(toDbId(it.id), JSON.stringify(it));
  });
  for (const id of Array.from(dbSync.bankDocJson.keys())) {
    if (!next.has(id)) {
      await coll.doc(id).delete();
      dbSync.bankDocJson.delete(id);
    }
  }
  for (const [id, json] of next) {
    if (dbSync.bankDocJson.get(id) !== json) {
      await coll.doc(id).set({ json, savedAt: Date.now() });
      dbSync.bankDocJson.set(id, json);
    }
  }
  if (!dbSync.lastJson.has(DB_BANK_MARKER)) {
    await dbStateColl().doc(DB_BANK_MARKER).set({ json: "1", savedAt: Date.now() });
    dbSync.lastJson.set(DB_BANK_MARKER, "1");
  }
}

async function writeStateKeyToDb(key, value) {
  const json = JSON.stringify(value);
  if (dbSync.lastJson.get(key) === json) return;
  await dbStateColl().doc(dbStateDocId(key)).set({ json, savedAt: Date.now() });
  dbSync.lastJson.set(key, json);
}

function flushDbKey(key) {
  dbSync.timers.delete(key);
  if (!dbSync.latest.has(key)) return;
  const value = dbSync.latest.get(key);
  dbSync.latest.delete(key);
  dbSync.chain = dbSync.chain
    .then(() => (key === BANK_STORAGE_KEY ? writeBankToDb(value) : writeStateKeyToDb(key, value)))
    .catch(reportDbError);
}

function artifactDbPersist(key, value) {
  if (!dbSync.hydrated || !ARTIFACT_RT.db || !isDbSyncKey(key)) return;
  dbSync.latest.set(key, value);
  const prev = dbSync.timers.get(key);
  if (prev) clearTimeout(prev);
  dbSync.timers.set(key, setTimeout(() => flushDbKey(key), 900));
}

/**
 * 계정 저장소에서 문제 은행·장바구니·폴더·큐를 한 번 불러온다.
 * 반환: null(사용 불가) 또는 { bank, bankFound, cart, folders, queue, missing:[키...] }
 */
async function hydrateArtifactDb() {
  startArtifactRuntime();
  await ARTIFACT_RT.dbPromise;
  if (!ARTIFACT_RT.db) return null;

  let timer = null;
  try {
    const [stateSnap, bankSnap] = await Promise.race([
      Promise.all([dbStateColl().get(), dbBankColl().get()]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 15000);
      }),
    ]);
    clearTimeout(timer);

    // 서버 확인이 끝나지 않은 빈 결과는 "저장된 것이 없다"는 뜻이 아니므로 쓰기를 켜지 않는다.
    const unconfirmedEmpty =
      (stateSnap?.metadata?.fromCache && stateSnap.empty) || (bankSnap?.metadata?.fromCache && bankSnap.empty);
    if (unconfirmedEmpty) {
      ARTIFACT_RT.dbStatus = "local";
      notifyArtifactRt();
      return null;
    }

    const jsonById = {};
    stateSnap.docs.forEach((d) => {
      const j = d.data()?.json;
      if (typeof j === "string") jsonById[d.id] = j;
    });
    const parseKey = (key) => {
      const id = dbStateDocId(key);
      if (jsonById[id] === undefined) return undefined;
      try {
        const v = JSON.parse(jsonById[id]);
        dbSync.lastJson.set(key, jsonById[id]);
        return v;
      } catch {
        return undefined;
      }
    };

    const bank = [];
    bankSnap.docs.forEach((d) => {
      const j = d.data()?.json;
      if (typeof j !== "string") return;
      try {
        const it = JSON.parse(j);
        if (it && it.id != null) {
          bank.push(it);
          dbSync.bankDocJson.set(d.id, j);
        }
      } catch {
        // 손상된 문서는 건너뜀
      }
    });
    bank.sort((a, b) => (b?.createdAt || 0) - (a?.createdAt || 0));

    const markerFound = jsonById[DB_BANK_MARKER] !== undefined;
    if (markerFound) dbSync.lastJson.set(DB_BANK_MARKER, "1");
    const bankFound = markerFound || bank.length > 0;

    const out = {
      bank,
      bankFound,
      cart: parseKey(CART_STORAGE_KEY),
      folders: parseKey(FOLDERS_STORAGE_KEY),
      queue: parseKey(QUEUE_STORAGE_KEY),
      missing: [],
    };
    if (!bankFound) out.missing.push(BANK_STORAGE_KEY);
    if (out.cart === undefined) out.missing.push(CART_STORAGE_KEY);
    if (out.folders === undefined) out.missing.push(FOLDERS_STORAGE_KEY);
    if (out.queue === undefined) out.missing.push(QUEUE_STORAGE_KEY);

    dbSync.hydrated = true;
    ARTIFACT_RT.dbStatus = "ready";
    notifyArtifactRt();
    return out;
  } catch (err) {
    clearTimeout(timer);
    ARTIFACT_RT.dbStatus = "local";
    notifyArtifactRt();
    return null;
  }
}

/* ───────────── 상태 표시 칩 ───────────── */
function ArtifactStatusChip() {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    ARTIFACT_RT.listeners.add(fn);
    return () => {
      ARTIFACT_RT.listeners.delete(fn);
    };
  }, []);

  if (!isArtifactSandbox()) return null;

  const ai = ARTIFACT_RT.aiStatus;
  const db = ARTIFACT_RT.dbStatus;
  const aiText =
    ai === "ready" ? "Claude AI 연결됨" : ai === "checking" ? "AI 연결 확인 중…" : "AI 사용 불가 · Claude에 로그인한 상태로 여세요";
  const dbText =
    db === "ready"
      ? "내 Claude 계정에 자동 저장"
      : db === "checking"
      ? "저장소 연결 중…"
      : "이 브라우저에만 저장 · JSON 백업 권장";
  const aiTone = ai === "ready" ? "bg-emerald-400" : ai === "checking" ? "bg-amber-400" : "bg-rose-400";
  const dbTone = db === "ready" ? "bg-emerald-400" : db === "checking" ? "bg-amber-400" : "bg-rose-400";

  return (
    <div
      className="print:hidden fixed bottom-3 left-3 z-[60] max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-700 bg-slate-950/90 px-3 py-2 text-[11px] font-bold text-slate-200 shadow-lg backdrop-blur"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2">
        <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${aiTone}`} />
        <span>{aiText}</span>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${dbTone}`} />
        <span>{dbText}</span>
      </div>
    </div>
  );
}

try {
  startArtifactRuntime();
} catch {
  // 런타임 시작 실패 시에도 앱은 동작해야 함
}


function toSafeFileName(name, fallback = "CSAT_시험지") {
  return (String(name || "").trim() || fallback).replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, "_");
}

function sanitizeInputText(str, maxLen = 12000) {
  if (typeof str !== "string") return "";
  return str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").slice(0, maxLen);
}

function copyTextSafe(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = true;
  }
  document.body.removeChild(ta);
  return ok || true;
}

/* ═══════════════════════════════════════════════════════════════════════════
   2-B. GOOGLE SHEETS FOLDER SYNC & CSV/TSV UTILITIES
   - 앱의 각 [보관 폴더] ↔ 구글 스프레드시트의 [개별 시트 탭] 1:1 매핑 양방향 연동
   ═══════════════════════════════════════════════════════════════════════════ */
function loadGasWebhookUrl() {
  try {
    const raw = localStorage.getItem(GAS_URL_STORAGE_KEY);
    if (!raw) return "";
    if (raw.startsWith('"')) {
      const parsed = JSON.parse(raw);
      return typeof parsed === "string" ? parsed.trim() : "";
    }
    return raw.trim();
  } catch {
    return "";
  }
}

function saveGasWebhookUrl(url) {
  try {
    localStorage.setItem(GAS_URL_STORAGE_KEY, JSON.stringify((url || "").trim()));
  } catch {
    // 저장소 예외 무시
  }
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return '""';
  let str = String(val).replace(/\r?\n/g, " ").trim();
  if (/^[=+\-@]/.test(str)) {
    str = "'" + str;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function escapeTsvCell(val) {
  if (val === null || val === undefined) return "";
  let str = String(val).replace(/[\t\r\n]+/g, " ").trim();
  if (/^[=+\-@]/.test(str)) {
    str = "'" + str;
  }
  return str;
}

const SHEET_EXPORT_HEADERS = [
  "문항ID",
  "생성일시",
  "보관폴더",
  "출처태그",
  "학년수준",
  "유형코드",
  "유형명",
  "배점",
  "난이도지수",
  "발문",
  "주어진문장",
  "출제지문",
  "요약문",
  "선택지①",
  "선택지②",
  "선택지③",
  "선택지④",
  "선택지⑤",
  "정답",
  "핵심단서",
  "상세해설",
];

function flattenBankItemToRow(item) {
  const res = item?.result || {};
  const opts = Array.isArray(res.options) ? res.options : [];
  const createdStr = item?.createdAt
    ? new Date(item.createdAt).toLocaleString("ko-KR", { hour12: false })
    : "";
  const passageText =
    item?.type === "ordering" && res.passage_structure
      ? [
          res.passage_structure.intro ? `[도입] ${res.passage_structure.intro}` : "",
          res.passage_structure.A ? `(A) ${res.passage_structure.A}` : "",
          res.passage_structure.B ? `(B) ${res.passage_structure.B}` : "",
          res.passage_structure.C ? `(C) ${res.passage_structure.C}` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : res.modified_passage || item?.passage || "";

  const pts = res.points === 3 ? 3 : 2;

  return [
    item?.id || "",
    createdStr,
    item?.folder || "기본 보관함",
    (item?.tags || []).join(", "),
    item?.gradeLabel || `고${item?.grade || 3}`,
    item?.type || "custom",
    item?.typeLabel || item?.type || "",
    pts,
    res.difficulty_score ?? "",
    res.question || "",
    res.insertion_sentence || "",
    passageText,
    res.summary_sentence || "",
    opts[0] || "",
    opts[1] || "",
    opts[2] || "",
    opts[3] || "",
    opts[4] || "",
    res.answer || "",
    res.answer_detail || "",
    res.explanation || "",
  ];
}

function buildCsvFromBankItems(items) {
  const headerLine = SHEET_EXPORT_HEADERS.map(escapeCsvCell).join(",");
  const bodyLines = (items || []).map((it) =>
    flattenBankItemToRow(it).map(escapeCsvCell).join(",")
  );
  return "\uFEFF" + [headerLine, ...bodyLines].join("\r\n");
}

function buildTsvFromBankItems(items) {
  const headerLine = SHEET_EXPORT_HEADERS.map(escapeTsvCell).join("\t");
  const bodyLines = (items || []).map((it) =>
    flattenBankItemToRow(it).map(escapeTsvCell).join("\t")
  );
  return [headerLine, ...bodyLines].join("\n");
}

function validateGasWebhookUrl(url) {
  const trimmed = (url || "").trim();
  if (!trimmed) {
    return "구글 Apps Script 웹 앱 URL을 입력해 주세요.";
  }
  if (trimmed.includes("docs.google.com/spreadsheets")) {
    return "구글 스프레드시트 문서 주소가 입력되었습니다. [확장 프로그램 > Apps Script > 배포 > 웹 앱]에서 발급된 'https://script.google.com/macros/s/.../exec' 주소를 입력해 주세요.";
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec/i.test(trimmed)) {
    return "올바른 Google Apps Script 웹 앱 주소('https://script.google.com/macros/s/.../exec') 형식이 아닙니다.";
  }
  return null;
}

function serializeItemForSheetSync(item) {
  const row = flattenBankItemToRow(item);
  return {
    id: item.id,
    folder: item.folder || "기본 보관함",
    rowValues: [...row, JSON.stringify(item)],
  };
}

function reconstructItemFromSheetRow(rowObj) {
  let base = null;
  if (rowObj.rawJson) {
    try {
      base = JSON.parse(rowObj.rawJson);
    } catch {
      base = null;
    }
  }

  const folderName = sanitizeInputText(rowObj.folder || base?.folder || "기본 보관함", 40).trim() || "기본 보관함";
  const tags = rowObj.tags !== undefined ? parseTagList(rowObj.tags) : base?.tags || [];
  const typeCode = sanitizeInputText(rowObj.type || base?.type || "topic", 30).trim() || "topic";
  const preset = STEM_PRESETS.find((p) => p.type === typeCode);
  const typeLabel = rowObj.typeLabel || base?.typeLabel || preset?.label || typeCode;
  const pts = Number(rowObj.points) === 3 ? 3 : Number(rowObj.points) === 2 ? 2 : base?.result?.points || 2;

  const sheetOpts = Array.isArray(rowObj.options)
    ? rowObj.options.map((o) => String(o ?? "").trim()).filter(Boolean)
    : [];

  const mergedResult = {
    ...(base?.result || { is_suitable: true }),
    is_suitable: true,
    question: rowObj.question || base?.result?.question || preset?.value || "",
    insertion_sentence:
      rowObj.insertionSentence !== undefined && rowObj.insertionSentence !== ""
        ? rowObj.insertionSentence
        : base?.result?.insertion_sentence || null,
    modified_passage:
      typeCode === "ordering"
        ? base?.result?.modified_passage || null
        : rowObj.passageText || base?.result?.modified_passage || base?.passage || "",
    summary_sentence:
      rowObj.summarySentence !== undefined && rowObj.summarySentence !== ""
        ? rowObj.summarySentence
        : base?.result?.summary_sentence || null,
    options: sheetOpts.length === 5 ? sheetOpts : base?.result?.options || ["①", "②", "③", "④", "⑤"],
    answer: rowObj.answer || base?.result?.answer || "①",
    answer_detail:
      rowObj.answerDetail !== undefined && rowObj.answerDetail !== ""
        ? rowObj.answerDetail
        : base?.result?.answer_detail || null,
    explanation:
      rowObj.explanation !== undefined && rowObj.explanation !== ""
        ? rowObj.explanation
        : base?.result?.explanation || "",
    points: pts,
  };

  return {
    ...(base || {}),
    id: rowObj.id || base?.id || `q_sheet_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: base?.createdAt || Date.now(),
    type: typeCode,
    typeLabel,
    grade: base?.grade || (String(rowObj.gradeLabel || "").includes("1") ? 1 : String(rowObj.gradeLabel || "").includes("2") ? 2 : 3),
    gradeLabel: rowObj.gradeLabel || base?.gradeLabel || "고3 수능 수준",
    folder: folderName,
    tags,
    passage: base?.passage || rowObj.passageText || "",
    result: mergedResult,
  };
}

async function callGasWebhook(gasUrl, payloadObject, timeoutMs = 25000) {
  const urlErr = validateGasWebhookUrl(gasUrl);
  if (urlErr) throw new Error(urlErr);
  if (isArtifactSandbox()) {
    throw new Error(
      "Claude 아티팩트에서는 외부 서버(Apps Script) 연결이 보안상 차단됩니다. 아래 '바로 쓰는 내보내기'(복사·CSV)를 이용해 주세요."
    );
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // CORS Preflight(OPTIONS) 차단을 피하기 위해 text/plain Simple Request 사용
    const res = await fetch(gasUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payloadObject),
      redirect: "follow",
      signal: controller.signal,
    });
    clearTimeout(timerId);
    if (!res.ok) {
      throw new Error(`구글 시트 웹앱 응답 오류 (HTTP ${res.status})`);
    }
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("구글 시트 웹앱이 JSON 대신 HTML 페이지를 반환했습니다. 배포 시 액세스 권한을 '모든 사용자(Anyone)'로 설정했는지 확인해 주세요.");
    }
    if (!parsed.ok) {
      throw new Error(parsed.error || "구글 시트 동기화 처리 중 오류가 발생했습니다.");
    }
    return parsed;
  } catch (err) {
    clearTimeout(timerId);
    if (err.name === "AbortError") {
      throw new Error("구글 시트 응답 시간이 초과되었습니다(25초).");
    }
    throw err;
  }
}

const GAS_FOLDER_SYNC_CODE = [
  "/**",
  " * CSAT 문항 제작 엔진 v5.2 — 보관 폴더 ↔ 구글 시트 탭 1:1 양방향 연동 스크립트",
  " * [설치 방법]",
  " * 1. 새 구글 스프레드시트 열기 -> 상단 메뉴 [확장 프로그램] > [Apps Script] 클릭",
  " * 2. 기존 코드를 모두 지우고 이 코드를 붙여넣은 뒤 저장(Ctrl+S)",
  " * 3. 우측 상단 [배포] > [새 배포] -> 유형: [웹 앱], 다음 사용자로 실행: [나], 액세스 권한: [모든 사용자] 선택 후 배포",
  " * 4. 발급된 웹 앱 URL(https://script.google.com/macros/s/.../exec)을 앱에 붙여넣으면 완료!",
  " */",
  "var HEADERS = [",
  '  "문항ID", "생성일시", "보관폴더", "출처태그", "학년수준", "유형코드", "유형명",',
  '  "배점", "난이도지수", "발문", "주어진문장", "출제지문", "요약문",',
  '  "선택지①", "선택지②", "선택지③", "선택지④", "선택지⑤",',
  '  "정답", "핵심단서", "상세해설", "원본JSON"',
  "];",
  "",
  "function sanitizeTabName(name) {",
  '  var clean = String(name || "기본 보관함").replace(/[\\\\/?*:\\[\\]]/g, "_").trim();',
  '  return clean ? clean.slice(0, 80) : "기본 보관함";',
  "}",
  "",
  "function ensureFolderSheet(ss, folderName) {",
  "  var tabName = sanitizeTabName(folderName);",
  "  var sheet = ss.getSheetByName(tabName);",
  "  if (!sheet) {",
  "    sheet = ss.insertSheet(tabName);",
  "  }",
  "  if (sheet.getLastRow() === 0 || sheet.getRange(1, 1).getValue() !== HEADERS[0]) {",
  "    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);",
  "    sheet.getRange(1, 1, 1, HEADERS.length)",
  '      .setFontWeight("bold")',
  '      .setBackground("#1e1b4b")',
  '      .setFontColor("#ffffff");',
  "    sheet.setFrozenRows(1);",
  "  }",
  "  return sheet;",
  "}",
  "",
  "function jsonResponse(obj) {",
  "  return ContentService.createTextOutput(JSON.stringify(obj))",
  "    .setMimeType(ContentService.MimeType.JSON);",
  "}",
  "",
  "function doGet(e) {",
  "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
  "  return jsonResponse({ ok: true, spreadsheetName: ss.getName(), message: 'CSAT Folder Sync Active' });",
  "}",
  "",
  "function doPost(e) {",
  "  var lock = LockService.getScriptLock();",
  "  lock.waitLock(15000);",
  "  try {",
  "    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');",
  "    var action = body.action || 'ping';",
  "    var ss = SpreadsheetApp.getActiveSpreadsheet();",
  "",
  "    if (action === 'ping') {",
  "      var tabs = ss.getSheets()",
  "        .filter(function(sh) { return sh.getLastRow() >= 1 && sh.getRange(1, 1).getValue() === HEADERS[0]; })",
  "        .map(function(sh) { return { name: sh.getName(), count: Math.max(0, sh.getLastRow() - 1) }; });",
  "      return jsonResponse({ ok: true, spreadsheetName: ss.getName(), tabs: tabs });",
  "    }",
  "",
  "    if (action === 'push') {",
  "      var folders = body.folders || [];",
  "      var items = body.items || [];",
  "      var grouped = {};",
  "      folders.forEach(function(f) { grouped[sanitizeTabName(f)] = []; });",
  "      items.forEach(function(it) {",
  "        var f = sanitizeTabName(it.folder || '기본 보관함');",
  "        if (!grouped[f]) grouped[f] = [];",
  "        grouped[f].push(it);",
  "      });",
  "",
  "      var updatedCount = 0;",
  "      var insertedCount = 0;",
  "      Object.keys(grouped).forEach(function(tabName) {",
  "        var sheet = ensureFolderSheet(ss, tabName);",
  "        var list = grouped[tabName];",
  "        if (!list || list.length === 0) return;",
  "        var lastRow = sheet.getLastRow();",
  "        var idMap = {};",
  "        if (lastRow >= 2) {",
  "          var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();",
  "          for (var i = 0; i < ids.length; i++) {",
  "            if (ids[i][0]) idMap[String(ids[i][0])] = i + 2;",
  "          }",
  "        }",
  "        var newRows = [];",
  "        list.forEach(function(entry) {",
  "          var rowVals = entry.rowValues || [];",
  "          while (rowVals.length < HEADERS.length) rowVals.push('');",
  "          rowVals[2] = tabName;",
  "          var existingRow = idMap[String(entry.id)];",
  "          if (existingRow) {",
  "            sheet.getRange(existingRow, 1, 1, HEADERS.length).setValues([rowVals.slice(0, HEADERS.length)]);",
  "            updatedCount++;",
  "          } else {",
  "            newRows.push(rowVals.slice(0, HEADERS.length));",
  "            insertedCount++;",
  "          }",
  "        });",
  "        if (newRows.length > 0) {",
  "          sheet.getRange(sheet.getLastRow() + 1, 1, newRows.length, HEADERS.length).setValues(newRows);",
  "        }",
  "      });",
  "      return jsonResponse({",
  "        ok: true,",
  "        spreadsheetName: ss.getName(),",
  "        insertedCount: insertedCount,",
  "        updatedCount: updatedCount",
  "      });",
  "    }",
  "",
  "    if (action === 'pull') {",
  "      var targetFolder = body.targetFolder || 'all';",
  "      var pulledFolders = [];",
  "      var pulledRows = [];",
  "      ss.getSheets().forEach(function(sh) {",
  "        if (sh.getLastRow() < 1) return;",
  "        if (sh.getRange(1, 1).getValue() !== HEADERS[0]) return;",
  "        var tabName = sh.getName();",
  "        pulledFolders.push(tabName);",
  "        if (targetFolder !== 'all' && tabName !== sanitizeTabName(targetFolder)) return;",
  "        if (sh.getLastRow() < 2) return;",
  "        var values = sh.getRange(2, 1, sh.getLastRow() - 1, HEADERS.length).getValues();",
  "        values.forEach(function(r) {",
  "          if (!r[0] && !r[9] && !r[11]) return;",
  "          pulledRows.push({",
  "            id: String(r[0] || ''),",
  "            folder: tabName,",
  "            tags: String(r[3] || ''),",
  "            gradeLabel: String(r[4] || ''),",
  "            type: String(r[5] || ''),",
  "            typeLabel: String(r[6] || ''),",
  "            points: r[7],",
  "            question: String(r[9] || ''),",
  "            insertionSentence: String(r[10] || ''),",
  "            passageText: String(r[11] || ''),",
  "            summarySentence: String(r[12] || ''),",
  "            options: [r[13], r[14], r[15], r[16], r[17]],",
  "            answer: String(r[18] || ''),",
  "            answerDetail: String(r[19] || ''),",
  "            explanation: String(r[20] || ''),",
  "            rawJson: String(r[21] || '')",
  "          });",
  "        });",
  "      });",
  "      return jsonResponse({",
  "        ok: true,",
  "        spreadsheetName: ss.getName(),",
  "        folders: pulledFolders,",
  "        rows: pulledRows",
  "      });",
  "    }",
  "",
  "    return jsonResponse({ ok: false, error: '알 수 없는 action 요청입니다: ' + action });",
  "  } catch (err) {",
  "    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });",
  "  } finally {",
  "    lock.releaseLock();",
  "  }",
  "}",
].join("\n");

/* ═══════════════════════════════════════════════════════════════════════════
   3. CSAT STEM PRESETS (16종 표준 유형 + 직접 입력)
   ═══════════════════════════════════════════════════════════════════════════ */
const STEM_PRESETS = [
  { group: "대의 파악", label: "주제 (Topic)", value: "다음 글의 주제로 가장 적절한 것은?", type: "topic" },
  { group: "대의 파악", label: "제목 (Title)", value: "다음 글의 제목으로 가장 적절한 것은?", type: "title" },
  { group: "대의 파악", label: "요지 (Main Point)", value: "다음 글의 요지로 가장 적절한 것은?", type: "main_point" },
  { group: "대의 파악", label: "주장 (Claim)", value: "다음 글에서 필자가 주장하는 바로 가장 적절한 것은?", type: "claim" },
  { group: "대의 파악", label: "목적 (Purpose)", value: "다음 글의 목적으로 가장 적절한 것은?", type: "purpose" },
  { group: "심경/분위기", label: "심경 변화 (Mood)", value: "다음 글에 드러난 'I'의 심경 변화로 가장 적절한 것은?", type: "mood" },
  { group: "심경/분위기", label: "분위기 (Atmosphere)", value: "다음 글의 분위기로 가장 적절한 것은?", type: "atmosphere" },
  { group: "추론", label: "빈칸추론 (Blank)", value: "다음 글의 빈칸에 들어갈 말로 가장 적절한 것은?", type: "blank" },
  { group: "추론", label: "함축의미 (Implication)", value: "다음 글의 밑줄 친 부분이 의미하는 바로 가장 적절한 것은?", type: "implication" },
  { group: "어법/어휘", label: "어법 (Grammar)", value: "다음 글의 밑줄 친 부분 중, 어법상 틀린 것은?", type: "grammar" },
  { group: "어법/어휘", label: "어휘 (Vocabulary)", value: "다음 글의 밑줄 친 부분 중, 문맥상 낱말의 쓰임이 적절하지 않은 것은?", type: "vocabulary" },
  { group: "글의 구조", label: "글의 순서 (Ordering)", value: "주어진 글 다음에 이어질 글의 순서로 가장 적절한 것은?", type: "ordering" },
  { group: "글의 구조", label: "문장 삽입 (Insertion)", value: "글의 흐름으로 보아, 주어진 문장이 들어가기에 가장 적절한 곳은?", type: "insertion" },
  { group: "글의 구조", label: "무관한 문장 (Irrelevant)", value: "다음 글에서 전체 흐름과 관계 없는 문장은?", type: "irrelevant" },
  { group: "기타", label: "요약문완성 (Summary)", value: "다음 글의 내용을 한 문장으로 요약하고자 한다. 빈칸 (A), (B)에 들어갈 말로 가장 적절한 것은?", type: "summary" },
  { group: "기타", label: "내용 일치/불일치", value: "다음 글의 내용과 일치하지 않는 것은?", type: "content_match" },
  { group: "기타", label: "직접 입력", value: "", type: "custom" },
];

const GROUPS = [...new Set(STEM_PRESETS.map((p) => p.group))];

const BATCH_PRESETS = [
  { label: "🔥 내신 빈출 4종", types: ["topic", "blank", "grammar", "ordering"] },
  { label: "🧠 킬러 추론 4종", types: ["blank", "implication", "ordering", "insertion"] },
  { label: "📖 대의·요약 3종", types: ["topic", "title", "summary"] },
  { label: "🔍 어법·어휘·무관 3종", types: ["grammar", "vocabulary", "irrelevant"] },
];

const TYPE_META = {
  topic: { emoji: "📋", color: "#3b82f6" },
  title: { emoji: "🏷️", color: "#8b5cf6" },
  main_point: { emoji: "💡", color: "#f59e0b" },
  claim: { emoji: "📢", color: "#ef4444" },
  purpose: { emoji: "🎯", color: "#10b981" },
  mood: { emoji: "🎭", color: "#ec4899" },
  atmosphere: { emoji: "🌫️", color: "#6366f1" },
  blank: { emoji: "🔲", color: "#a855f7" },
  implication: { emoji: "🔍", color: "#14b8a6" },
  grammar: { emoji: "📐", color: "#f97316" },
  vocabulary: { emoji: "📖", color: "#06b6d4" },
  ordering: { emoji: "🔀", color: "#84cc16" },
  insertion: { emoji: "📌", color: "#e11d48" },
  irrelevant: { emoji: "✂️", color: "#a8a29e" },
  summary: { emoji: "📝", color: "#7c3aed" },
  content_match: { emoji: "✅", color: "#059669" },
  custom: { emoji: "⚙️", color: "#94a3b8" },
};

const ANALYSIS_LABELS = {
  genre: "담화 장르",
  topic: "중심 소재",
  main_idea: "핵심 논지 (Main Idea)",
  key_vocabulary: "핵심 평가 어휘",
  structure: "논리 전개 구조",
  grammar_points: "주요 구문·어법",
  cohesion_devices: "응집·결속 장치",
};

/* ═══════════════════════════════════════════════════════════════════════════
   3-B. EMPIRICAL GRADE BENCHMARKS (2026 9월 고1·고2 학평 & 2027 대수능 실측 기준)
   ═══════════════════════════════════════════════════════════════════════════ */
const GRADE_BENCHMARKS = {
  1: {
    code: "G1",
    label: "고1 학평 수준",
    examRef: "2026학년도 9월 고1 전국연합학력평가",
    cefr: "CEFR B1 ~ 초급 B2",
    wordRange: { min: 140, idealMin: 150, idealMax: 175, max: 190, practical: "115~135", summary: "165~185" },
    sentenceWords: "평균 14~18단어 (명확한 주절 + 종속절/분사구문 1~2개 결합)",
    vocabPolicy:
      "교육부 기본 1,800~2,200어휘 중심. 추상적·전문적 B2 이상 어휘(예: prerequisite, catastrophe, captive, manifest, affirm, surmise, harness, tribute, fungus 수준)는 지문 우측 하단에 반드시 '* 단어: 한국어 뜻' 각주(1~3개)로 제시.",
    syntaxAndThemes:
      "일상적 경험·심리·진화 생물·기초 과학·미디어 습관 등 친숙한 소재에서 출발해 명확한 교훈/논지로 귀결. 과도한 이중 부정이나 난해한 철학적 명사화 지양.",
    optionStyle:
      "영문 선택지는 5~10단어 이내의 평이하고 직관적인 어휘로 구성하며, 현학적 명사구 대신 명확한 동명사구/명사구/평서문 사용.",
    grammarTargets:
      "고1 기출 핵심 어법: ① 전치사구 수식을 받는 주어-동사 수일치(예: the first few minutes of an intense workout is → are), ② 분사(현재분사 vs 과거분사), ③ 관계대명사(which/that/what), ④ 형용사 vs 부사 보어.",
  },
  2: {
    code: "G2",
    label: "고2 학평 수준",
    examRef: "2026학년도 9월 고2 전국연합학력평가",
    cefr: "CEFR B2 (중상급 학술)",
    wordRange: { min: 145, idealMin: 155, idealMax: 185, max: 200, practical: "120~150", summary: "170~195" },
    sentenceWords: "평균 17~22단어 (부정어/부사구 도치, It ~ that 강조구문, 대시(―) 부연절 적극 활용)",
    vocabPolicy:
      "고교 심화 2,500~3,000어휘(curate, credibility, fragmentation, compensate, inconsistency, manifestation, explicit/implicit, autonomy 등)는 주석 없이 사용. C1급 저빈도·학술 용어(예: ingest, prelude, modulation, cash nexus, flux, niche, transience, accentuate, defuse, perpetuate, nudge 수준)만 지문 하단에 '* 단어: 한국어 뜻' 각주(1~3개)로 제시.",
    syntaxAndThemes:
      "행동경제학(선택 설계·도덕적 면허), 미디어 리터러시, 조직심리학, 문화언어학, 디지털 트윈 등 사회과학·융합 학술 소재 및 실험·대조 구조 활용.",
    optionStyle:
      "영문 선택지는 6~12단어의 학술적 패러프레이징(예: 'a fluid process that adapts to shifting focuses', 'accumulate over time but are not apparent day to day')으로 설계.",
    grammarTargets:
      "고2 기출 핵심 어법: ① 관계대명사 which vs 관계부사 where / 전치사+which 완전·불완전 절 판별(예: places which → where/in which), ② 지각·사역·준사역 구문 보어, ③ 복합 수일치 및 동명사 주어, ④ 원급·비교급 대동사 및 부사 수식.",
  },
  3: {
    code: "G3",
    label: "고3 수능 수준",
    examRef: "2027학년도 대학수학능력시험(KICE)",
    cefr: "CEFR B2+ ~ C1 (최상위 학술·추상)",
    wordRange: { min: 150, idealMin: 158, idealMax: 185, max: 205, practical: "118~140", summary: "170~195" },
    sentenceWords: "평균 19~25단어 (고밀도 추상 명사화, 부정어 도치 'Nor are...', 삽입 양보절 '― not, be it noted, ... ―', 복합 관계사절)",
    vocabPolicy:
      "수능 3,000+ 어휘 및 고급 학술 파생어(proprietary, deliberate, retentive, underlying, reflectively, objectify, additive, transgenerational, sustainment, predominantly, conformity, proprietor, mediate 등)는 주석 없이 사용. 오직 초저빈도 전문어(예: anthropologist, corollary, luminosity, recess, epistemic, innately, antitrust, terracentric 수준)만 '* 단어: 한국어 뜻' 각주(0~3개)로 제시.",
    syntaxAndThemes:
      "인식론·박물관학, 공간예술의 구도와 시간예술의 리듬, 문화인류학적 규범 순응, 집단지성의 한계, VR과 영화 미학 비교 등 고도의 철학·미학·인문·과학 담화.",
    optionStyle:
      "영문 선택지는 7~13단어의 고밀도 추상 명사구·동사구 패러프레이징(예: 'a significant degree of conformity to norm', 'patterns of lines and colors successively perceived in time')으로 통사적 평행성을 완벽히 유지.",
    grammarTargets:
      "고3 수능 기출 핵심 어법: ① 길어진 수식어구 속 동명사/to부정사 주어 vs 동사원형 함정(예: think reflectively ... helps → thinking), ② 대동사(do/does vs be) 및 생략 구문(those who do not), ③ 선행사 포함 관계대명사 what vs 접속사 that, ④ 분사구문 태(능·수동)와 의미상 주어.",
  },
};

/* ═══════════════════════════════════════════════════════════════════════════
   4. DEEP KICE PROMPT ARCHITECTURE & STRUCTURED SCHEMA
   ═══════════════════════════════════════════════════════════════════════════ */
const BASE_SYSTEM_PROMPT = `당신은 한국교육과정평가원(KICE) 대학수학능력시험(2027학년도 대수능 기준) 및 전국연합학력평가(2026학년도 9월 고1·고2 학평 기준) 영어 출제 매뉴얼을 완벽히 체화한 [수석 출제위원 AI]입니다.

<1단계: 글감 적합성 엄격 심사 ( 최우선 수행 )>
입력된 영어 지문이 요청된 [문항 유형]을 출제하기에 논리적·담화적·분량적으로 타당한지 심사하십시오.
- 부적합 기준:
  1) '심경 변화(mood)' 요청이나 인물·사건·감정 전환이 없는 학술/설명문인 경우
  2) '글의 순서(ordering)'·'문장 삽입(insertion)' 요청이나 지시사(this, such, these), 대명사, 역접/인과 연결어 등 명시적 응집 장치(Cohesion)가 전무한 단순 나열문인 경우
  3) 지문이 3문장 미만이거나 의미가 성립하지 않는 파편화된 텍스트인 경우
- 부적합 판정 시:
  - "is_suitable": false 로 설정
  - "unsuitable_reason": 평가원 출제 원리에 입각한 구체적 부적합 사유(한국어)
  - "recommended_type": 해당 지문에 가장 적합한 대체 유형 한글명 (예: "주제 (Topic)")
  - "recommended_type_code": [topic, title, main_point, claim, purpose, mood, atmosphere, blank, implication, grammar, vocabulary, ordering, insertion, irrelevant, summary, content_match] 중 정확히 1개 코드

<2단계: 지문 심층 담화 분석>
- 장르, 중심 소재, 핵심 논지(Main Idea), 논리 전개 방식(통념-반박, 문제-해결, 실험-결론, 비유-적용, 시간/공간 대조 등)을 한국어로 명쾌하게 정리하십시오.
- 평가 가치가 높은 학술 어휘(뜻 포함), 핵심 구문/어법 포인트, 문장 간 결속 장치를 도출하십시오.

<3단계: 실제 기출 기반 KICE 표준 문항·교란지(Distractor) 설계 원칙>
1. 텍스트 근거 주의(Strict Textual Evidence): 외부 상식이나 비약 없이 오직 지문 내 단서의 정교한 재진술(Paraphrasing)만으로 유일한 정답이 도출되어야 합니다.
2. 매력적 오답 4원칙 (2027 대수능 및 9월 학평 실제 교란 설계):
  - [인과·주객 역전]: 지문의 핵심 어휘를 그대로 쓰되 원인과 결과 또는 비교 대상을 뒤바꾼 선지
  - [지엽적 사례 확대]: 본문 후반의 단일 예시만 부각해 글 전체 논지를 대체하려는 선지
  - [과잉 일반화·극단적 단정]: 지문의 범위를 넘어 always, only, completely, any 등으로 부당하게 단정하는 선지
3. 통사적·분량적 균형 및 단일 문단·각주 보존:
  - [단일 문단 원칙]: 수능·학평 단문 독해(19~40번) 표준 조판 원칙에 따라 지문(modified_passage)과 순서 배열의 각 단락(intro, A, B, C)은 내부 줄바꿈 없이 반드시 '하나의 단일 문단(Single Paragraph)'으로 작성하십시오.
  - 5개 선택지의 문법 구조(명사구, 동명사구, 동사구, 한국어 종결어미 등)와 단어 수 편차를 ±2~3단어 이내로 균일하게 맞추고, 정답 번호(1~5번)가 특정 번호에 편중되지 않도록 배치하십시오.
  - 지문을 변형할 때 목표 학년 어휘 수준을 초과하는 저빈도 어휘가 포함되거나 원문에 '* 단어: 뜻' 각주가 있다면 지문 맨 마지막 줄에 '* word: 뜻' 형식의 각주를 실제 시험지처럼 유지·보완하십시오.
4. 구체적 피드백(explanation & distractor_logic): ① 해설에는 '지문 내 핵심 단서 문장 인용 + 선택지 패러프레이징 연결 논리 + 우리말 요약'을 포함하고, ② distractor_logic(1~5번)에는 각 선지의 정오 근거와 함정 유형([지엽적 선지], [인과 역전], [방향성 반대], [키워드 꼬리물기] 등)을 명확히 명시하십시오.

<4단계: 평가원 실전 난이도 분석 및 배점(2점 / 3점) 책정 원칙>
- 실제 수능·모의고사 배점 기준에 맞추어 문항의 추론 깊이·통사 복잡도·오답 매력도를 평가해 "points"(2 또는 3)와 "difficulty_reason"(한 줄 배점 근거)을 산출하십시오.
- [2점 배정]: 목적(18번), 심경·분위기(19번), 주장(20번), 요지(22번), 내용 일치/불일치(26번), 무관한 문장(35번) 및 단서가 명시적인 평이한 대의 파악·단일어 추론 문항.
- [3점 배정]: 함축의미 추론(21번), 고밀도 구·절 빈칸추론(33~34번 수준), 문맥 대립 추론이 까다로운 어휘(30·42번) 및 복합 통사 어법(29번 고난도), 다중 응집 단서 결합이 필요한 고난도 순서(37번)·문장 삽입(39번).
- 주의: 발문(question) 문자열 끝에는 "[3점]"을 직접 붙이지 마십시오(배점 표기는 시스템이 points 필드를 읽어 자동 조판합니다).`;

const TYPE_PROMPT_MODULES = {
  topic: `<유형 매뉴얼: 주제 (Topic) - 기출 23번 표준>
- 선택지 5개는 모두 관사로 시작하지 않는 압축적·학술적 영문 명사구(Noun Phrase, 7~12단어)로 통일하십시오 (예: "impact of the environment on plants' adaptation across generations", "roles of tension in musical progression").
- modified_passage는 원문(하단 각주 포함) 그대로 반환하십시오.`,

  title: `<유형 매뉴얼: 제목 (Title) - 기출 24·41번 표준>
- 선택지 5개는 콜론(:) 대조 구조, 의문문, 또는 비유·핵심 논지 결합형 영문 제목(7~12단어, 주요 단어 대문자 표기 Title Case)으로 구성하십시오 (예: "Within or Beyond Earth's Rules: The Search for Alien Life", "Raising Media Awareness: Noticing Intended Manipulations").
- modified_passage는 원문 그대로 반환하십시오.`,

  main_point: `<유형 매뉴얼: 요지 (Main Point) - 기출 22번 표준>
- 평가원 22번 표준에 따라 선택지 5개를 자연스러운 한국어 평서문("~한다.", "~이다.", 22~35자 내외)으로 통일하십시오.
- modified_passage는 원문 그대로 반환하십시오.`,

  claim: `<유형 매뉴얼: 주장 (Claim) - 기출 20번 표준>
- 평가원 20번 표준에 따라 선택지 5개를 당위적 한국어 문장("~해야 한다.")으로 통일하십시오.`,

  purpose: `<유형 매뉴얼: 목적 (Purpose) - 기출 18번 표준>
- 실용문(서신·공지문, 115~140단어 기준)의 목적을 묻는 18번 표준에 따라 선택지 5개를 한국어("~하려고") 형태로 통일하십시오.`,

  mood: `<유형 매뉴얼: 심경 변화 (Mood) - 기출 19번 표준>
- 서사·일화 지문(125~155단어 기준)의 인물 감정 전환을 묻는 19번 표준에 따라 선택지 5개를 영문 감정 형용사 변화 쌍("adjective A → adjective B")으로 작성하십시오 (예: frustrated → excited, disappointed → delighted, nervous → relieved).`,

  atmosphere: `<유형 매뉴얼: 분위기 (Atmosphere)>
- 선택지 5개를 영문 분위기 형용사 쌍("adjective A and adjective B")으로 작성하십시오.`,

  blank: `<유형 매뉴얼: 빈칸추론 (Blank) - 기출 31~34번 표준> ★고난도 변별 기준
- 지문의 논지 집약도 및 타겟 위치에 따라 ① 핵심 개념어 단독 빈칸(31번형: 동사/형용사/명사 1어절, 예: reconsider, settle, social) 또는 ② 주제문·결론부 핵심 논리 귀결 어구/절 빈칸(32~34번형: 6~12단어 구·절, 예: "control exactly when and how we see those things", "a significant degree of conformity to norm") 중 가장 변별력이 높은 형태를 선택해 출제하십시오.
- [필수 마커]: modified_passage에서 빈칸으로 뚫은 정확한 구간을 반드시 "[BLANK]" 문자열 하나로 치환하십시오.
- 선택지 5개는 빈칸 앞뒤 문맥과 문법적·통사적으로 완벽히 호응하며 단어 길이가 균등한 영문으로 설계하십시오.`,

  implication: `<유형 매뉴얼: 함축의미 추론 (Implication) - 기출 21번 표준> ★3점 고난도 기준
- 지문 내 핵심 논지를 비유적·상징적으로 압축한 어구(예: "dragging an anchor", "an evergreen tree", "getting further and further away from our design") 1개를 선정하십시오.
- [필수 마커]: modified_passage에서 밑줄 칠 타겟 표현을 반드시 "[TARGET:원문표현]" 형식으로 감싸십시오.
- 선택지 5개는 비유의 표면적(문자적) 단어를 배제하고 글의 중심 소재와 결합된 문맥적 함의를 영문 동명사구 또는 명사구(8~13단어)로 진술하되, 오답 중 최소 1~2개는 표면적 이미지나 반대 방향 해석을 활용한 함정 선지로 설계하십시오.`,

  grammar: `<유형 매뉴얼: 어법 (Grammar) - 기출 29번 표준>
- 목표 학년(고1/고2/고3 수능) 기출 어법 수준에 맞추어 문장 구조 분석이 필요한 핵심 통사 포인트(길어진 주어부의 동명사 주어 vs 동사원형, 핵명사 수일치, 관계대명사 which vs 관계부사/전치사+which, 분사 능·수동, 선행사 포함 what vs that, 대동사 do/be) 5곳을 지문 전반에 고르게 분산 선정하십시오.
- 원문에 마커가 없다면 정답이 될 1곳만 문맥상 그럴듯해 보이지만 통사적으로 틀린 형태로 변형하고, 나머지 4곳은 어법상 완벽히 올바르게 유지하십시오.
- [필수 마커 - 누락 엄금]: modified_passage에 반드시 ①부터 ⑤까지 5개 모두 빠짐없이 "[①단어]", "[②단어]", "[③단어]", "[④단어]", "[⑤단어]" 형식으로 정확히 5곳을 표기하십시오 (4개 이하 생성 절대 금지).
- options는 반드시 ["①", "②", "③", "④", "⑤"] 5개 원문자 배열로만 출력하고, answer는 정답 원문자 1개(예: "③"), answer_detail에 '틀린 형태 → 올바른 형태 및 문장 주어·본동사·절 구조 분석'을 명시하십시오.`,

  vocabulary: `<유형 매뉴얼: 어휘 (Vocabulary) - 기출 30·42번 표준>
- 글 전체의 논리적 대조·인과 흐름을 결정짓는 핵심 서술어·형용사·명사 5곳을 지문 전반에 고르게 선정하고, 정답 1곳만 앞뒤 문맥의 논리 방향과 정면으로 충돌하는 반의어·대립 개념어(예: additive ↔ non-additive, reluctant ↔ eager, contradicts ↔ supports, easier ↔ harder)로 정교하게 변형하십시오(기존 마커가 없을 시).
- [필수 마커 - 누락 엄금]: modified_passage에 반드시 ①부터 ⑤까지 5개 모두 빠짐없이 "[①단어]", "[②단어]", "[③단어]", "[④단어]", "[⑤단어]" 형식으로 정확히 5곳을 표기하십시오 (어느 한 번호도 누락 금지, (a)~(e) 표기 금지).
- options는 반드시 ["①", "②", "③", "④", "⑤"] 5개 원문자 배열로만 출력하고, answer는 정답 원문자 1개, answer_detail에 '부적절 어휘 → 원래 문맥상 적절 어휘 및 전후 대조 단서'를 명시하십시오.`,

  ordering: `<유형 매뉴얼: 글의 순서 (Ordering) - 기출 36~37번 표준>
- 실제 기출 분량 비율에 맞추어 주어진 도입부(intro: 1~2문장, 18~35단어)와 이어질 (A), (B), (C) 세 단락(각 2~3문장, 균형 잡힌 분량)이 대명사(It, They, Such), 정관사+명사(The collection, These options), 역접/전환 연결어(However, Globally, By contrast, Later)를 통해 단 하나의 필연적 순서로만 맞물리도록 분할·재배치하십시오.
- passage_structure 객체의 intro, A, B, C 필드에 순수 단락 텍스트만 넣고 modified_passage는 null로 두십시오.
- options는 ["(A) - (C) - (B)", "(B) - (A) - (C)", "(B) - (C) - (A)", "(C) - (A) - (B)", "(C) - (B) - (A)"] 표준 배열을 사용하십시오.`,

  insertion: `<유형 매뉴얼: 문장 삽입 (Insertion) - 기출 38~39번 표준>
- 명시적 응집 장치(However, Instead, All these mechanisms, So if..., As these communities...)나 논리적 단절(Gap)을 발생시키는 핵심 전환 문장 1개(15~28단어)를 추출해 insertion_sentence에 담으십시오.
- [주어진 문장 순수성 원칙]: insertion_sentence에는 추출한 순수 영어 문장만 넣으십시오. 앞에 ①~⑤, (1)~(5), [주어진 문장] 같은 보기 번호나 라벨을 절대 붙이지 마십시오.
- [필수 마커 - 중복·누락 엄금]: 추출한 문장은 modified_passage 본문에서 완전히 제거하고, 나머지 본문 문장 사이사이에 오직 "{①}", "{②}", "{③}", "{④}", "{⑤}" 5개 위치 마커만 정확히 1회씩 삽입하십시오 ("( ① ) {①}" 같은 중복 표기 금지).
- options는 반드시 ["①", "②", "③", "④", "⑤"] 5개 원문자 배열로만 출력하고, answer는 정답 원문자 1개로 기재하십시오.`,

  irrelevant: `<유형 매뉴얼: 무관한 문장 (Irrelevant) - 기출 35번 표준> ★꼬리물기 함정 필수
- 도입 1~2문장(중심 소재와 통제 논지 설정) 이후 ①~⑤ 문장을 배치하되, 원문에 무관한 문장이 없다면 실제 수능 35번의 대표 기법인 [키워드 꼬리물기 함정(Keyword-Chaining Trap)]을 적용하십시오: 직전 문장에 등장한 핵심 단어나 하위 소재(예: social media, pet health, digital twin)를 그대로 받아 자연스럽게 이어지는 듯 보이지만 글 전체의 통제 논지(Controlling Idea)에서는 완전히 이탈한 정교한 영문 교란 문장 1개를 창작해 ②~④ 중 한 곳에 배치하십시오.
- [필수 마커 - 누락 엄금]: modified_passage에 도입문 + "{①} 문장1 {②} 문장2 {③} 문장3 {④} 문장4 {⑤} 문장5" 형식으로 ①~⑤ 5개 마커를 빠짐없이 작성하십시오.
- options는 반드시 ["①", "②", "③", "④", "⑤"] 5개 원문자 배열로만 출력하고, answer는 무관한 문장의 원문자 번호로 기재하십시오.`,

  summary: `<유형 매뉴얼: 요약문 완성 (Summary) - 기출 40번 표준>
- modified_passage는 원문 그대로 반환하십시오.
- [필수 마커]: 본문(165~195단어 권장)의 핵심 실험 결과나 대조 논지를 한 문장(22~32단어)으로 정교하게 패러프레이징한 영문 요약문을 summary_sentence에 담되, 본문 어휘를 그대로 복사하기보다 상위·추상 개념어로 치환한 두 핵심 빈칸을 정확히 "[BLANK_A]", "[BLANK_B]"로 표기하십시오.
- options는 ["(A) word1 …… (B) word2", ...] 형식의 단일 어휘 쌍 5개로 구성하고(품사 일치 필수), answer도 동일 문자열로 기재하십시오.`,

  content_match: `<유형 매뉴얼: 내용 일치/불일치 - 기출 26번 표준>
- 발문 조건(일치 vs 불일치)을 엄격히 준수하고, 선택지 5개는 지문의 등장 순서에 맞춰 세부 사실과 1:1 대조 가능한 한국어 문장(예: 단독 집필 vs 공동 집필, 생전 수상 vs 사후 수상, 입학 예정 vs 입학 완료 등 정밀 대조)으로 작성하십시오.`,

  custom: `<유형 매뉴얼: 교사 직접 입력 발문>
- 입력된 [단서 (발문)]의 지시 사항을 최우선으로 분석하여 수능 표준 5지선다 문항과 정밀 해설을 생성하십시오.`,
};

function buildGradeCalibrationBlock(grade = 3) {
  const g = GRADE_BENCHMARKS[grade] || GRADE_BENCHMARKS[3];
  return `<목표 학년·시험 수준 기준: ${g.label} (${g.examRef} 기준 / ${g.cefr})>
- [지문·문항 적정 분량]: 일반 독해 ${g.wordRange.idealMin}~${g.wordRange.idealMax}단어 (실용문·심경 ${g.wordRange.practical}단어, 요약문 본문 ${g.wordRange.summary}단어)
- [통사·문장 복잡도]: ${g.sentenceWords}
- [어휘 천장 및 각주(* 단어: 뜻) 원칙]: ${g.vocabPolicy}
- [선택지(Options) 난이도·길이]: ${g.optionStyle}
- [어법·구문 출제 기준]: ${g.grammarTargets}`;
}

function buildSystemPrompt(type, grade = 3) {
  const mod = TYPE_PROMPT_MODULES[type] || TYPE_PROMPT_MODULES.custom;
  const gradeBlock = buildGradeCalibrationBlock(grade);
  return `${BASE_SYSTEM_PROMPT}\n\n${gradeBlock}\n\n${mod}`;
}

const CSAT_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    is_suitable: { type: "BOOLEAN" },
    unsuitable_reason: { type: "STRING", nullable: true },
    recommended_type: { type: "STRING", nullable: true },
    recommended_type_code: { type: "STRING", nullable: true },
    analysis: {
      type: "OBJECT",
      nullable: true,
      properties: {
        genre: { type: "STRING" },
        topic: { type: "STRING" },
        main_idea: { type: "STRING" },
        key_vocabulary: { type: "ARRAY", items: { type: "STRING" } },
        structure: { type: "STRING" },
        grammar_points: { type: "ARRAY", items: { type: "STRING" } },
        cohesion_devices: { type: "ARRAY", items: { type: "STRING" } },
      },
      required: ["genre", "topic", "main_idea", "key_vocabulary", "structure"],
    },
    question: { type: "STRING", nullable: true },
    modified_passage: { type: "STRING", nullable: true },
    summary_sentence: { type: "STRING", nullable: true },
    passage_structure: {
      type: "OBJECT",
      nullable: true,
      properties: {
        intro: { type: "STRING", nullable: true },
        A: { type: "STRING", nullable: true },
        B: { type: "STRING", nullable: true },
        C: { type: "STRING", nullable: true },
      },
    },
    insertion_sentence: { type: "STRING", nullable: true },
    options: { type: "ARRAY", nullable: true, items: { type: "STRING" } },
    answer: { type: "STRING", nullable: true },
    answer_detail: { type: "STRING", nullable: true },
    explanation: { type: "STRING", nullable: true },
    points: { type: "INTEGER", nullable: true },
    difficulty_reason: { type: "STRING", nullable: true },
    distractor_logic: {
      type: "OBJECT",
      nullable: true,
      properties: {
        "1": { type: "STRING" },
        "2": { type: "STRING" },
        "3": { type: "STRING" },
        "4": { type: "STRING" },
        "5": { type: "STRING" },
      },
    },
  },
  required: ["is_suitable"],
};

/* ═══════════════════════════════════════════════════════════════════════════
   4-B. AGENTIC AI MULTI-AGENT SCHEMAS & PROMPTS (Drafter → Blind Solver → Critic)
   ═══════════════════════════════════════════════════════════════════════════ */
const BLIND_SOLVER_SYSTEM_PROMPT = `당신은 수능 영어 영역 만점 수준의 최상위권 수험생이자 논리 검증 테스트 솔버(Blind Solver Agent)입니다.
당신에게는 출제자의 의도된 정답과 해설이 일절 제공되지 않습니다. 오직 시험지에 인쇄된 [발문], [지문], [선택지 ①~⑤]만 보고 독립적으로 문제를 푸십시오.

<수행 원칙>
1. 외부 배경지식을 배제하고 지문 내 명시적 근거와 패러프레이징만으로 각 선택지(1~5번)의 정오를 엄격히 소거하십시오.
2. 가장 적절한 최종 답안 번호(selected_option_number: 1~5 중 정수)와 정답 확신도(confidence_score: 0~100)를 산출하십시오.
3. 만약 ① 두 개 이상의 선택지가 모두 정답으로 해석될 여지(복수 정답 위험)가 있거나, ② 지문 내 근거가 부족해 비약이 필요하거나, ③ 어법/어휘/빈칸/삽입 위치 마커가 비문법적이거나 어색하다면 반드시 has_ambiguity를 true로 설정하고 ambiguity_report에 구체적 결함을 지적하십시오.`;

const BLIND_SOLVER_SCHEMA = {
  type: "OBJECT",
  properties: {
    selected_option_number: { type: "INTEGER" },
    confidence_score: { type: "INTEGER" },
    reasoning_trace: { type: "STRING" },
    option_evaluations: {
      type: "OBJECT",
      properties: {
        "1": { type: "STRING" },
        "2": { type: "STRING" },
        "3": { type: "STRING" },
        "4": { type: "STRING" },
        "5": { type: "STRING" },
      },
      required: ["1", "2", "3", "4", "5"],
    },
    has_ambiguity: { type: "BOOLEAN" },
    ambiguity_report: { type: "STRING" },
  },
  required: [
    "selected_option_number",
    "confidence_score",
    "reasoning_trace",
    "option_evaluations",
    "has_ambiguity",
    "ambiguity_report",
  ],
};

const CRITIC_AUDIT_SYSTEM_PROMPT = `당신은 한국교육과정평가원(KICE) 수능 영어 출제 본부의 [수석 검토위원장(Chief Critic Agent)]입니다.
[출제위원 초안]과 정답을 가린 채 문제를 푼 [블라인드 수험생의 풀이 로그]를 대조 감수하십시오.

<감수 기준>
1. 정답 유일성 및 학년 수준 적합성: 수험생이 도출한 답안과 출제자 의도 정답이 일치하더라도, 오답 선지 중 논란 소지가 있거나 목표 학년 대비 선택지 어휘·길이·통사 구조 불균형이 심각하면 needs_rewrite를 true로 판정하십시오.
2. 무결성이 입증되면 needs_rewrite를 false로 두고, 통과 근거(audit_summary), 최종 신뢰도 점수(final_confidence: 88~99), 검증 체크리스트(quality_checklist 3~4개 항목)를 작성하십시오.`;

const CRITIC_AUDIT_SCHEMA = {
  type: "OBJECT",
  properties: {
    needs_rewrite: { type: "BOOLEAN" },
    audit_summary: { type: "STRING" },
    final_confidence: { type: "INTEGER" },
    quality_checklist: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["needs_rewrite", "audit_summary", "final_confidence", "quality_checklist"],
};

function buildCriticRefinerPrompt(type, grade = 3) {
  const typeManual = TYPE_PROMPT_MODULES[type] || TYPE_PROMPT_MODULES.custom;
  const gradeBlock = buildGradeCalibrationBlock(grade);
  return `당신은 한국교육과정평가원(KICE) 수능 영어 출제 본부의 [수석 검토·교정 에이전트(Critic & Self-Correction Refiner)]입니다.
출제위원이 작성한 초안 문항에 대해 블라인드 수험생 에이전트가 문제를 푼 결과, [정답 불일치], [복수 정답/모호성 지적], 또는 [교란지·학년 수준 결함]이 발견되었습니다.

<교정 임무>
1. defect_analysis에 왜 정답 불일치나 모호성이 발생했는지 원인을 정확히 진단하십시오.
2. 결함이 있는 오답 선택지, 정답 단서, 또는 지문 마커를 정밀하게 수정하여 논란의 여지가 없는 유일한 정답이 도출되도록 문항을 재설계하십시오. 목표 학년(${GRADE_BENCHMARKS[grade]?.label || "고3 수능 수준"})의 선택지 어휘 난이도와 통사적 균형을 엄격히 맞추십시오.
3. 유형별 필수 지문 마커 규칙([BLANK], [TARGET:표현], [①단어]~[⑤단어], {①}~{⑤}, [BLANK_A]/[BLANK_B], passage_structure 등)을 절대 깨뜨리지 말고 그대로 준수하십시오.
4. 수정된 선지에 맞춰 answer, answer_detail, explanation, distractor_logic(1~5번 전체)을 완벽히 동기화하고, refinement_summary에 무엇을 어떻게 고쳤는지 교사에게 보고하십시오.

${gradeBlock}

${typeManual}`;
}

const CRITIC_REFINER_SCHEMA = {
  type: "OBJECT",
  properties: {
    defect_analysis: { type: "STRING" },
    refinement_summary: { type: "STRING" },
    quality_checklist: { type: "ARRAY", items: { type: "STRING" } },
    question: { type: "STRING" },
    modified_passage: { type: "STRING", nullable: true },
    summary_sentence: { type: "STRING", nullable: true },
    passage_structure: {
      type: "OBJECT",
      nullable: true,
      properties: {
        intro: { type: "STRING", nullable: true },
        A: { type: "STRING", nullable: true },
        B: { type: "STRING", nullable: true },
        C: { type: "STRING", nullable: true },
      },
    },
    insertion_sentence: { type: "STRING", nullable: true },
    options: { type: "ARRAY", items: { type: "STRING" } },
    answer: { type: "STRING" },
    answer_detail: { type: "STRING", nullable: true },
    explanation: { type: "STRING" },
    points: { type: "INTEGER", nullable: true },
    difficulty_reason: { type: "STRING", nullable: true },
    distractor_logic: {
      type: "OBJECT",
      properties: {
        "1": { type: "STRING" },
        "2": { type: "STRING" },
        "3": { type: "STRING" },
        "4": { type: "STRING" },
        "5": { type: "STRING" },
      },
      required: ["1", "2", "3", "4", "5"],
    },
  },
  required: [
    "defect_analysis",
    "refinement_summary",
    "quality_checklist",
    "question",
    "options",
    "answer",
    "explanation",
    "distractor_logic",
  ],
};

function buildBlindTestSheet(targetType, rawPassage, draft) {
  let sheet = `[문항 유형]: ${targetType}\n[발문]: ${draft.question || ""}\n\n`;
  if (draft.insertion_sentence) {
    sheet += `[주어진 문장]:\n${draft.insertion_sentence}\n\n`;
  }
  if (targetType === "ordering" && draft.passage_structure) {
    sheet += `[주어진 도입 글]:\n${draft.passage_structure.intro || ""}\n\n`;
    ["A", "B", "C"].forEach((k) => {
      if (draft.passage_structure[k]) {
        sheet += `(${k}) ${draft.passage_structure[k]}\n\n`;
      }
    });
  } else {
    sheet += `[지문]:\n${draft.modified_passage || rawPassage}\n\n`;
  }
  if (draft.summary_sentence) {
    sheet += `[요약문]:\n${draft.summary_sentence}\n\n`;
  }
  sheet += `[선택지]:\n`;
  (draft.options || []).forEach((opt, idx) => {
    sheet += `${idx + 1}번 (${String.fromCharCode(9312 + idx)}): ${opt}\n`;
  });
  return sheet;
}

/* ═══════════════════════════════════════════════════════════════════════════
   4-C. AUTONOMOUS BLUEPRINT PLANNER & SHARED MEMORY ORCHESTRATOR
   ═══════════════════════════════════════════════════════════════════════════ */
const BLUEPRINT_PLANNER_SYSTEM_PROMPT = `당신은 한국교육과정평가원(KICE) 수능 영어 출제 본부의 [자율 지문 진단 및 N제 설계 기획자(Autonomous Blueprint Planner Agent)]입니다.
사용자가 유형을 일일이 고민해 고르기 전에, 입력된 영어 지문의 담화 DNA(논리 전개 패턴, 응집·결속 장치 밀도, 추론·비유 깊이, 어법·어휘 변형 잠재력)를 정밀 스캔하여 최적의 출제 포트폴리오(3~4개 유형 조합)를 역제안하고, N제 세트 동시 출제 시 문항 간 타겟 구간이 절대 겹치지 않도록 [타겟 분산 설계도(Target Dispersion Blueprint)]를 수립하십시오.

<설계 원칙>
1. recommended_portfolio의 type_code는 반드시 [topic, title, main_point, claim, purpose, mood, atmosphere, blank, implication, grammar, vocabulary, ordering, insertion, irrelevant, summary, content_match] 중에서 지문에 가장 변별력이 높은 3~4개 유형만 엄선하여 적합도(fit_score: 75~99) 내림차순으로 제시하십시오.
2. [핵심: N제 타겟 분산 배정(assigned_target)]: 추천된 유형들을 한 시험지 세트로 동시 출제할 때 모든 문항이 똑같은 결론 문장 하나만 중복 타겟팅하지 않도록, 각 유형마다 서로 다른 타겟 문장 위치·전환 구간·구문 포인트를 구체적으로 배정하십시오.
3. 지문 특성상 출제가 부적합하거나 변별력이 떨어지는 유형(예: 학술 설명문에서의 심경 변화, 실용문 목적 등)은 unsuitable_types 배열에 한글 유형명과 사유를 짧게 명시하여 사전 경고하십시오.`;

const BLUEPRINT_PLANNER_SCHEMA = {
  type: "OBJECT",
  properties: {
    structure_pattern: { type: "STRING" },
    cohesion_score: { type: "INTEGER" },
    inference_score: { type: "INTEGER" },
    linguistic_score: { type: "INTEGER" },
    executive_briefing: { type: "STRING" },
    recommended_portfolio: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          type_code: { type: "STRING" },
          fit_score: { type: "INTEGER" },
          rationale: { type: "STRING" },
          assigned_target: { type: "STRING" },
        },
        required: ["type_code", "fit_score", "rationale", "assigned_target"],
      },
    },
    unsuitable_types: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
  },
  required: [
    "structure_pattern",
    "cohesion_score",
    "inference_score",
    "linguistic_score",
    "executive_briefing",
    "recommended_portfolio",
    "unsuitable_types",
  ],
};

function extractQuestionFootprint(type, label, resultObj) {
  if (!resultObj || resultObj.is_suitable === false) return null;
  let targetSummary = "";
  if (type === "blank" && resultObj.modified_passage) {
    const sentences = resultObj.modified_passage.split(/(?<=[.!?])\s+/);
    const blankSent = sentences.find((s) => s.includes("[BLANK]")) || "[BLANK] 포함 문장";
    targetSummary = `빈칸 타겟 문장: "${blankSent.slice(0, 110)}" (정답: ${resultObj.answer || ""})`;
  } else if (type === "implication" && resultObj.modified_passage) {
    const m = resultObj.modified_passage.match(/\[TARGET:([^\]]+)\]/);
    targetSummary = `함축 밑줄 표현: "${m ? m[1] : "비유 표현"}"`;
  } else if (type === "insertion" && resultObj.insertion_sentence) {
    targetSummary = `문장 삽입 추출문: "${resultObj.insertion_sentence.slice(0, 110)}"`;
  } else if ((type === "grammar" || type === "vocabulary") && resultObj.modified_passage) {
    const markers = [...resultObj.modified_passage.matchAll(/\[([①②③④⑤][^\]]+)\]/g)]
      .map((m) => m[1])
      .join(", ");
    targetSummary = `밑줄 포인트: [${markers}] / 정답 단서: ${resultObj.answer_detail || resultObj.answer || ""}`;
  } else if (type === "irrelevant" && resultObj.answer) {
    targetSummary = `무관한 문장 배치 번호: ${resultObj.answer}`;
  } else if (type === "summary" && resultObj.summary_sentence) {
    targetSummary = `요약문 구조: "${resultObj.summary_sentence.slice(0, 100)}"`;
  } else {
    targetSummary = `발문 초점: "${resultObj.question || label}" / 정답 핵심: "${(resultObj.answer || "").slice(0, 80)}"`;
  }
  return `- [${label}] ${targetSummary}`;
}

/* ═══════════════════════════════════════════════════════════════════════════
   5. AUTHENTIC PAST-EXAM SAMPLE PASSAGES (2026 9월 고1·고2 학평 & 2027 대수능)
   ═══════════════════════════════════════════════════════════════════════════ */
const SAMPLES_BY_GRADE = {
  1: {
    default: `It’s important for humans to have many kinds of minds, because variation is critical for the survival of a species. One of Charles Darwin’s greatest insights was that variation is a prerequisite for natural selection to work. Think about it: If there’s a huge change in the environment, like a catastrophic drop in the food supply or a big increase in temperature, a species without much variation might be completely wiped out. A species with great variation will more likely have some survivors after any catastrophe ― the members who are well suited for the new environment. Darwin observed variation in the bodies of animals, and the same principle applies to human minds. If we all had the same kind of mind ― if there were only one human nature ― then when disaster struck, we might become extinct. Thankfully, our species has many kinds of minds, both within a single culture and across cultures, so we’re less likely to be wiped out. This variation preserves the evolvability of our species.\n* prerequisite: 선행 조건 ** catastrophe: 재앙`,
    blank: `One of the most fascinating and empowering insights in Stoic philosophy is that our emotions are not random; they arise from our judgments. This may sound surprising, especially if you’ve ever felt overwhelmed by anger, fear, or sadness. But the Stoics taught that emotions aren’t just automatic reactions. They’re shaped by how we interpret events. Here’s how it works: something happens, you interpret what it means, and that interpretation triggers an emotional response. For example: If someone criticizes you, you may feel angry not due to the words themselves but because you perceive the comment as unfair or threatening. If you lose a job, you might feel devastated not simply because of the job loss but because you believe it defines your worth or future. Change the judgment, and you change the emotion. This doesn’t mean suppressing how you feel; it means examining the story you tell yourself and choosing one that serves you better.\n* devastate: 망연자실하게 하다 ** suppress: 억누르다`,
    grammar: `To understand how breathing affects athletic performance, we first need to understand how the body makes energy from air and food. There are two options: with oxygen, a process known as aerobic respiration, and without it, [①which] is called anaerobic respiration. Anaerobic energy is generated only with glucose (a simple sugar), and it’s quicker and easier for our bodies [②to access]. It’s a kind of backup system and turbo boost when the body doesn’t have enough oxygen. But anaerobic energy is inefficient and can be toxic, [③creating] too much lactic acid. The sickness, muscle weakness, and sweating you experience after you’ve pushed it too hard at the gym is the feeling of anaerobic overload. This process explains why the first few minutes of an intense workout [④is] often so miserable. Our lungs and respiratory system haven’t caught up to supply the oxygen our bodies need, and so the body has to use anaerobic respiration. This also explains why, after we’re [⑤warmed] up, exercise feels easier. The body has switched from anaerobic to aerobic respiration.\n* aerobic respiration: 유산소 호흡 ** lactic acid: 젖산`,
    vocabulary: `Keep your paragraphs short. Writing is [①visual] ― it catches the eye before it has a chance to catch the brain. Short paragraphs put air around what you write and make it look [②inviting], whereas a long chunk of type can discourage a reader from even starting to read. Newspaper paragraphs should be only two or three sentences long; newspaper type is set in a narrow width, and the inches quickly add up. You may think such frequent paragraphing will [③damage] the development of your point. Obviously The New Yorker is obsessed by this fear ― a reader can go for miles without relief. Don’t worry; the gains far outweigh the hazards. But don’t go too far. A succession of tiny paragraphs is as [④annoying] as a paragraph that’s too long. I’m thinking of all those tiny paragraphs ― verbless wonders ― written by modern journalists trying to make their articles quick ’n’ easy. Actually they make the reader’s job [⑤easier] by chopping up a natural train of thought.\n* type: 활자 ** hazard: 위험성`,
    ordering: `The central concerns of mathematics are not numbers, but patterns, structures, symmetries and connections. Take, for example, the Sudoku puzzles that appear daily in newspapers. The objective is to complete a 9 × 9 grid, starting from a few given numbers or clues, while ensuring that each row, each column and each 3 × 3 block contains all the digits from 1 to 9 once and only once. But the numerical values of the digits are irrelevant; what is important is that there are nine distinct symbols. They could be nine letters or nine shapes. It’s the pattern that matters. One Irish daily paper publishes these puzzles with the statement ‘There’s no maths involved, simply use reasoning and logic!’ It seems that even the idea that something might be spoiled by mathematics is enough to scare off potential solvers! Could you imagine the promotion of an exhibition in the National Gallery with the slogan ‘No art involved, just painting and sculpture’? If you can do Sudoku, you can do maths!\n* symmetry: 대칭 ** grid: 격자`,
    insertion: `To harness the full potential of units of measurement, we need some degree of consistency. Subjective measures contain useful knowledge, but this can be difficult to share, based as it is on an individual’s experience. The historian of science Theodore M. Porter describes measurement as a ‘technology of distance’: a tool that uses shared rules to bridge differences of culture and geography, allowing for the exchange of information. Following this logic, if measurement is another sort of language, then just as with words, individual units need reliable definitions in order to communicate. In the earliest societies, these definitions might need to be shared no more widely than a single settlement, meaning that the definition can be no more complex than knowing that a unit was equal to a certain body part. As these communities grew in size, though, the inadequacies of this system would become evident. Imagine a disagreement over trade or tribute: it is a moment of conflict that demands greater consistency in measurement.\n* harness: 이용하다 ** tribute: 조공`,
  },
  2: {
    default: `Progressive educators and librarians are developing curricula to teach what we might call attention literacy. This means helping students recognize, for example, how the architecture of a social media feed or a news site is deliberately designed to distract or provoke them. Classes in media literacy traditionally cover how to evaluate the credibility of sources ― now they also include recognizing clickbait, understanding the role of algorithms in what content is served up, and observing one’s own patterns of distraction. A student might be tasked with tracking how many times they switch tasks or check their phone in an hour of homework, to raise self-awareness about fragmentation. Another lesson might involve unpacking the design of popular apps: Why does an app use infinite scrolling instead of pages? Why do notifications appear with specific colors and sounds? By treating these as deliberate design choices (often rooted in psychology and profit motives), young people become more critical users rather than passive consumers.`,
    blank: `When we focus on the obvious aspects of media, we miss the changes that accumulate over time but are not apparent day to day. Most of us notice the obvious aspects of a new medium or technology while missing the more subtle aspects. Take, for example, the microwave oven. It was introduced in the early 1980s and revolutionized food preparation. Traditionally, one person spent the better part of an afternoon fixing an evening meal for a family. Now, it was possible to prepare foods very quickly, and this shortening of preparation time was liberating for the cooks in the family, most of whom tended to be women. But the short-term, obvious implications of greater convenience made it easy to overlook the long-term implications of no longer having one person fix food for the family to eat together at an evening meal. As time went on, fewer and fewer families sat down together to eat dinner. Meals that took a long time to prepare became a luxury of the past, except perhaps for special occasions. The effects of the microwave oven on family life were not anticipated and would have been difficult to foresee.`,
    grammar: `Capitalism is not a system where cash is everywhere but rather [①one] in which islands of cash exchange exist within oceans of cheap ― or potentially cheap ― natures. [②Reproducing] life within the cash nexus is expensive, and it grows more expensive over time. Workers’ wages can be frozen, even rolled back, but in the end inequality leads to crises of the kind we’ve recently seen [③bring] about populist protests in the United States and the United Kingdom. Workers demand dignity, and their labor becomes expensive. Production processes burn through an island, and energy is no longer cheap. The climate changes, and crops can no longer grow as [④abundantly] as they once did. Frontiers are so important in these processes because they offer places [⑤which] the new cheap things can be seized ― and the cheap work of humans and other natures can be forcefully taken.\n* cash nexus: 현금 거래 관계`,
    vocabulary: `Some people are more likely to cheat and steal after purchasing “eco-friendly” products, probably because they feel licensed to do so since they morally account the “eco-friendly” choice as a “good” deed. Moral licensing has also been [①observed] in the context of cooperation for the good of the environment. When people are reminded of deeds they have done that they know were harmful to the environment, they might be left with a feeling of “eco-guilt.” People who experience eco-guilt seek pro-environmental actions to compensate for this guilt and [②restore] balance. In their search for such a balance, people are [③reluctant] to believe in “quick-fixes,” because they want to re-establish the moral balance and escape the guilt as quickly and easily as possible. In the same way that people may change their attitudes to reduce inconsistencies between attitudes and behavior, people may also change their [④evaluation] of past environmentally burdening behaviors and future environmentally friendly behaviors. For instance, people are [⑤more] likely to sign a petition addressing environmental damage after viewing evidence of human-caused environmental damage.\n* petition: 청원서`,
    ordering: `The ability to select a set of surroundings suitable for foraging, shelter from predators, and the availability of mates is one of the most important determinants of biological success ― measured as survival to reproductive age and the production of offspring. Many studies have shown that not only do animals have a remarkable ability to seek out the best available locations for the necessities of life, but that they are able to anticipate how a setting will serve their future needs. For example, the black-throated green warbler, a small songbird that nests in spruce forests of eastern North America, establishes territories preferentially among the red spruce trees early in the summer months, even though these trees offer less food than the neighboring white spruce trees. Later, though, when nests are built and hungry baby birds need nourishment, it is the red spruce forest that offers the easier pickings. Somehow, the warbler has been guided to settle in locations that will suit its future parenting needs better than its present ones.\n* forage: 먹이를 찾아다니다 ** spruce: 가문비나무`,
    insertion: `Environmental psychologists make a distinction between the physical measurement of density (how many people are in a particular space) and crowding (the psychological feeling of not having enough space). Usually, high density is needed for the phenomenon of crowding, which makes people experience sensory overload, a lack of control, and rising stress and anxiety. However, some psychologists see crowding as neutral rather than invariably negative, and believe that people’s moods and behaviors intensify as density increases. So if an individual is looking forward to a concert, say, the feeling of crowding enhances their enjoyment of the performance. But if they are dreading an event, crowding will make the person’s experience of it even worse. Put into a community setting, crowding may accentuate the dominant behavior ― an aggressive group may turn violent as density rises. Conversely, creating positive social spaces such as parks and pedestrian areas in high-density urban environments may help to lift the general mood and defuse tension.\n* accentuate: 두드러지게 하다 ** defuse: 완화하다`,
  },
  3: {
    default: `For decades, companies have treated data like a sealed box ― valuable, private, and tightly protected. That instinct made sense. What was inside the box ― customer histories, operational insights, proprietary knowledge ― represented control and competitive advantage. In an industrial economy, owning data was power. But in the Intelligence Age, that logic is becoming an obstacle. Value no longer comes primarily from keeping information but from connecting it ― across functions, partners, and ecosystems ― to enable learning and action in real time. Holding on to the sealed box today is less like safeguarding an asset and more like dragging an anchor. The companies moving fastest are not just opening the box. They are doing something more deliberate: opening it just enough to allow data to move, combine, and learn ― securely, selectively, and with purpose. The objective is not openness for its own sake but smart connection to gain an edge.`,
    blank: `The obvious answer to the question of what a man should learn has already been taught to us by anthropologists. Evidently, what is needful to learn in one society is not necessarily needful in another. Cultural differences demonstrate that there is no absolute set of things to be learned; what a man should learn is a function of his culture. But concealed behind this principle lies a corollary: in order that noticeable cultural differences shall exist at all, there must be a significant degree of conformity to norm within each society. And this prevents us from going on to assert that what a man should learn is a matter for him alone to decide. There is, in fact, no human society on the face of the earth which grants to any individual the right to learn anything he chooses. And furthermore, it is the school which is established by the community ― not, be it noted, by the family ― to ensure that the individual learns what he must know.\n* anthropologist: 인류학자 ** corollary: 논리적 귀결`,
    grammar: `People show a tendency to trust ideas that correspond to their beliefs, even though there is little or no objective evidence to support them. Such ideas may eventually turn out to be false, if the assumptions underlying them [①largely] rely on subjective observations. Careful thinkers thus try to test their existing beliefs, rather than simply maintaining them. When new evidence does not support the idea that they have entertained, they reexamine [②it] from alternative viewpoints. This inspires them to go about challenging the problematic belief. Therefore, [③think] reflectively about the existing beliefs helps people adjust them according to available evidence. Furthermore, it enables people to become less likely to accept new ideas just because they are tempting or consistent with [④what] they have long believed. Although individuals differ considerably in their belief systems, those who objectify and test their own beliefs tend to think more critically than those who [⑤do] not.`,
    vocabulary: `Some authors believe that collectives of individuals can be more intelligent than individuals taken singly, sometimes pointing to the example of ants, bees, and other social animals. It is certainly true that, by addressing a question to a collective (crowd intelligence), you may get a good answer more [①easily] than by, say, researching the literature or asking a philosopher. But this works in a [②reliable] fashion only where some genuine expert happens to be in the crowd. This is because human intelligence is an individual capability that is [③additive]. Collectives can, certainly, carry out plans that individuals cannot ― such as building Cologne Cathedral. Collectives can also evolve new social patterns over very long periods of time through trial-and-error or through the sort of transgenerational [④collaboration] that is involved, for example, in the creation and sustainment of scientific disciplines. But collectives do not write poetry or novels, discover new aspects of nature, or solve difficult mathematical problems. This is done predominantly by [⑤individuals] or by very small groups.`,
    ordering: `Museums have their origins, both materially and conceptually, in the collections of the wealthy and the privileged. Historically, they displayed the wealth of the collector, but also his cognitive power. The acquisition and display of beautiful, curious, or rare objects in the Renaissance confirmed the collector’s access to the secrets of the universe contained in those objects, which mediated between the visible and the invisible, the material world and the order that underlay it. The collection indexed its proprietor’s access to this domain of hidden meaning and placed outsiders who were granted access to the collections in an inferior position. Paying their respects to the collection, they acknowledged the status of the collector. Although the evolution of the collection into the museum during the early modern period occurs along with a series of epistemic shifts in the structure of knowledge, museums remain fundamentally concerned with expressing the relationship of knowledge and ownership to identity, power, and status.\n* epistemic: 인식론의`,
    insertion: `Trends toward a marked increase in competition have forced companies to adopt much more aggressive innovation strategies. Innovation provides one way of getting out of the competition, which is to say situations in which activities are not very profitable. Innovation indeed provides an opportunity to set oneself apart and temporarily to assume a monopoly position; this provides an opportunity to make a profit either by increasing prices or by reducing costs. There are, of course, other means that can be relied upon to survive and prosper in a market economy. These conventional means rely mainly on geographical distances and transportation costs, the limited capacity of consumers to compare prices and qualities fully, and the existence of regulated activities. All these mechanisms reduce the degree of competition and allow companies to survive even if they do not have the best product or the cheapest price. However, globalization, deregulation, and some antitrust policies are all trends which dramatically weaken the effectiveness of those conventional means. Innovative strategies, therefore, appear as the only way to survive and prosper in the new competitive environment.\n* monopoly: 독점 ** antitrust: 반(反)독점의`,
  },
};

function getSamplePassage(grade = 3, type = "default") {
  const gradePack = SAMPLES_BY_GRADE[grade] || SAMPLES_BY_GRADE[3];
  return gradePack[type] || gradePack.default;
}

function splitPassageAndFootnotes(rawText) {
  if (!rawText) return { bodyText: "", footnoteLines: [] };
  const lines = String(rawText).split(/\r?\n/);
  const bodyLines = [];
  const footnoteLines = [];
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (/^\*+\s*[A-Za-z]/.test(trimmed)) {
      footnoteLines.push(trimmed);
    } else {
      bodyLines.push(line);
    }
  });
  return {
    bodyText: bodyLines.join("\n").trim(),
    footnoteLines,
  };
}

function collapseToSingleParagraph(rawText) {
  if (!rawText) return "";
  const { bodyText, footnoteLines } = splitPassageAndFootnotes(rawText);
  const singleBody = bodyText
    .replace(/-\r?\n\s*([a-z])/g, "$1")
    .replace(/\r?\n+/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  const normalizedFootnotes = footnoteLines
    .map((fn) => fn.replace(/\s{2,}/g, " ").trim())
    .filter(Boolean);
  return normalizedFootnotes.length > 0
    ? `${singleBody}\n${normalizedFootnotes.join(" ")}`
    : singleBody;
}

const MULTI_PASSAGE_SAMPLE = `[26년 9월 고2 21번]
A meeting in a flexible-time culture like those found in South America, parts of Europe, Africa, and the Middle East is more like an evergreen tree. An agenda with a meeting start time and a topic will probably be circulated before the meeting. This will serve as the trunk of the tree. But there’s no expectation that the meeting will progress in a linear manner. What seemed like a priority last week when the agenda was crafted is not necessarily the priority right now ― so discussion may branch off in a new direction. Other branches may sprout as some members have urgent phone calls that take them in and out of the meeting. Or sub-groups may form within the room to discuss timely subjects linked in some way to the main meeting trunk. In flexible-time cultures, it seems clear that the most productive meetings grow in unpredictable ways, and the effective manager is flexible and professional enough to capitalize on priorities and changing needs as they arise. Interruptions, agenda changes, and frequent shifts in direction are seen as natural and necessary.

[26년 9월 고2 22번]
When we are ‘always on’ we are constantly ingesting content ― reading alerts and texts, liking, checking emails, downloading, uploading, upgrading, updating, deleting, submitting responses, and posting. If we do it while we are eating, our multi-tasking is overloading us. As our will attempts to digest the virtual content its forces are diverted from the physical content, our food. It’s easy to eat a sandwich in a minute while talking on the phone. Some people are skilled at doing both at the same time. Others write a half-hearted, shorthand text while they hurriedly eat their sandwich at the same time. The result can be a misunderstood text with the need for further clarifying texts and the beginnings of nervous indigestion. Eat your sandwich. Taste it. Let it go down. Then text.
* ingest: 섭취하다

[2027 대수능 23번]
The environment in which a plant lives is inseparable from the plant itself. The environment informs what kind of plant the offspring will become; the kind that survives and thrives in a challenging scenario or doesn’t. It changes plants’ body plan and possibly directs their development. And those changes can be passed down to their offspring, whose body will develop differently from the start, and be better able to handle the harsh conditions its parents experienced. In other words, parent plants can pass on skills for surviving in a tough world. In some cases this involves whole new body parts and coats of armor. For example, wild radishes that have lived through an attack of destructive caterpillars will make baby radishes with extra-scratchy leaves, and they’ll be preloaded with defensive chemicals to better keep away threats. If these plant-children end up facing the same challenges their parents did, they’ll be much better prepared to handle them.
* offspring: 자식 ** caterpillar: 나비 나방 등의 유충`;

function parseMultiPassagesFromText(rawBulkText, startIndex = 1) {
  if (!rawBulkText || typeof rawBulkText !== "string") return [];
  const normalized = sanitizeInputText(rawBulkText, 120000).replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const sections = [];
  let currentTitle = "";
  let currentLines = [];

  const flushSection = () => {
    const rawJoined = currentLines.join("\n").trim();
    if (rawJoined) {
      const collapsed = collapseToSingleParagraph(rawJoined);
      const { bodyText } = splitPassageAndFootnotes(collapsed);
      const wc = bodyText.split(/\s+/).filter(Boolean).length;
      if (wc >= 18) {
        sections.push({
          title: currentTitle || `지문 ${startIndex + sections.length}`,
          passage: collapsed,
          wordCount: wc,
        });
      }
    }
    currentTitle = "";
    currentLines = [];
  };

  let detectedExplicitDelimiter = false;
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (/^(?:={3,}|-{3,})\s*$/.test(trimmed)) {
      detectedExplicitDelimiter = true;
      flushSection();
      return;
    }
    const bracketHeader = trimmed.match(
      /^(?:\[([^①②③④⑤\]]{2,45})\]|#{1,3}\s*(.{2,45})|(?:지문|Passage|문항)\s*#?\s*(\d+[^\n]{0,30}))$/i
    );
    if (bracketHeader && !/^\*+\s*[A-Za-z]/.test(trimmed)) {
      detectedExplicitDelimiter = true;
      flushSection();
      currentTitle = (bracketHeader[1] || bracketHeader[2] || `지문 ${bracketHeader[3]}`).trim();
      return;
    }
    currentLines.push(line);
  });
  flushSection();

  if (detectedExplicitDelimiter && sections.length >= 1) {
    return sections;
  }

  // 명시적 구분선이 없는 경우: 빈 줄(이중 개행) 단위로 지문을 분리하되 각주(* word: 뜻)나 짧은 번호 줄은 본문과 결합
  const rawBlocks = normalized.split(/\n\s*\n+/);
  const fallbackSections = [];
  let pendingHeader = "";

  for (let i = 0; i < rawBlocks.length; i++) {
    const blk = rawBlocks[i].trim();
    if (!blk) continue;

    // 직전 지문의 각주 블록인 경우 직전 지문에 병합
    if (/^\*+\s*[A-Za-z]/.test(blk) && fallbackSections.length > 0) {
      const prev = fallbackSections[fallbackSections.length - 1];
      prev.passage = `${prev.passage}\n${blk.replace(/\s{2,}/g, " ")}`;
      continue;
    }

    const words = blk.split(/\s+/).filter(Boolean);
    if (words.length < 10 && blk.length <= 45) {
      pendingHeader = blk.replace(/^[\[#\-\s]+|[\]\s]+$/g, "").trim();
      continue;
    }

    let bodyCandidate = blk;
    let extractedTitle = pendingHeader;
    pendingHeader = "";

    const firstLineBreak = blk.indexOf("\n");
    if (firstLineBreak !== -1 && !extractedTitle) {
      const firstLine = blk.slice(0, firstLineBreak).trim();
      const restLines = blk.slice(firstLineBreak + 1).trim();
      if (
        firstLine.length <= 42 &&
        firstLine.split(/\s+/).length <= 7 &&
        !/[.!?]$/.test(firstLine)
      ) {
        extractedTitle = firstLine.replace(/^[\[#\-\s]+|[\]\s]+$/g, "").trim();
        bodyCandidate = restLines;
      }
    }

    const collapsed = collapseToSingleParagraph(bodyCandidate);
    const { bodyText } = splitPassageAndFootnotes(collapsed);
    const wc = bodyText.split(/\s+/).filter(Boolean).length;
    if (wc >= 18) {
      fallbackSections.push({
        title: extractedTitle || `지문 ${startIndex + fallbackSections.length}`,
        passage: collapsed,
        wordCount: wc,
      });
    }
  }

  return fallbackSections;
}

function getTypeHint(type) {
  const hints = {
    blank: "💡 빈칸추론: 일반 원문을 넣으면 기출 31~34번 기준에 맞춰 핵심 개념어 또는 결론부 재진술 구간을 자동으로 [BLANK] 처리하여 출제합니다.",
    implication: "💡 함축의미: 기출 21번 기준에 맞춰 비유적·상징적 어구에 밑줄([TARGET:...])을 생성하고 문맥적 함의를 묻습니다.",
    grammar: "💡 어법: [①was] 밑줄 표기 지문 또는 일반 지문(선택 학년 기출 29번 핵심 통사 포인트 5곳 자동 설계) 모두 지원합니다.",
    vocabulary: "💡 어휘: [①word] 표기 지문 또는 일반 지문(기출 30·42번 기준 문맥 대립 어휘 자동 변형) 모두 지원합니다.",
    ordering: "💡 글의 순서: 일반 원문을 입력하면 응집 장치를 기준으로 도입부 + (A)(B)(C) 단락을 기출 36~37번 분량 비율로 자동 분할합니다.",
    insertion: "💡 문장 삽입: 일반 원문 입력 시 핵심 전환 문장을 자동 추출하고 {①}~{⑤} 위치를 구성합니다.",
    irrelevant: "💡 무관한 문장: 기출 35번의 '직전 문장 키워드 꼬리물기 함정'을 적용한 교란 문장을 자동 생성해 배치합니다.",
    summary: "💡 요약문완성: 기출 40번 기준에 맞춰 본문 아래 화살표(↓)와 함께 (A), (B) 추상화 요약문 박스가 자동 생성됩니다.",
  };
  return hints[type] || null;
}

function getRegenQuickChips(type) {
  const common = [
    "오답 선지의 매력도(교란 변별력) 강화",
    "선택지 어휘·구문을 조금 더 평이하게 조정",
    "기존과 다른 번호가 정답이 되도록 재배치",
  ];
  const byType = {
    blank: [
      "기존과 다른 문장을 빈칸 타겟으로 변경",
      "빈칸을 1단어가 아닌 핵심 구·절(6~10단어)로 출제",
      "빈칸을 핵심 추상 개념어 1단어로 출제",
    ],
    implication: [
      "기존과 다른 비유적·함축적 어구를 밑줄 타겟으로 선정",
      "표면적(문자적) 의미를 활용한 매력적 함정 선지 추가",
    ],
    grammar: [
      "관계사 vs 접속사(또는 전치사+관계대명사)를 정답 포인트로 출제",
      "길어진 주어부의 수일치 또는 동명사 주어를 정답 포인트로 출제",
      "분사(능동 -ing vs 수동 -ed) 구문을 정답 포인트로 출제",
    ],
    vocabulary: [
      "기존과 다른 문장의 핵심 어휘를 문맥 반의어로 변형",
      "단순 반의어 대신 문맥 대립 학술 어휘로 난이도 상향",
    ],
    insertion: [
      "기존과 다른 논리 전환·지시사 포함 문장을 주어진 문장으로 추출",
      "정답 위치를 후반부(③~⑤) 구간으로 설계",
    ],
    ordering: [
      "단락 (A)·(B)·(C) 분할 지점을 기존과 다르게 재구성",
      "지시사·연결어 단서가 더 명확히 드러나도록 분할",
    ],
    irrelevant: [
      "직전 문장 키워드를 이어받는 꼬리물기 함정을 더 정교하게 설계",
      "무관한 문장의 위치를 기존과 다른 번호(②~④)로 변경",
    ],
    summary: [
      "요약문 빈칸 어휘를 본문 단어 복사 없이 상위 추상어로 치환",
      "대조·인과 관계가 더 선명하게 드러나도록 요약문 재작성",
    ],
    topic: ["지엽적 예시 단어를 활용한 매력적 오답 선지 보강"],
    title: ["콜론(:) 또는 대조 구도를 활용한 상징적 영문 제목으로 구성"],
  };
  return [...(byType[type] || []), ...common];
}

function buildTeacherRegenDirective(conditionText, prevResult = null) {
  const cleanCond = sanitizeInputText(conditionText, 600).trim();
  if (!cleanCond) return "";

  let prevContext = "";
  if (prevResult && prevResult.is_suitable !== false) {
    const prevParts = [];
    if (prevResult.question) prevParts.push(`- 직전 발문: ${prevResult.question}`);
    if (prevResult.insertion_sentence) {
      prevParts.push(`- 직전 추출 문장: ${prevResult.insertion_sentence}`);
    }
    if (prevResult.answer) prevParts.push(`- 직전 정답: ${prevResult.answer}`);
    if (prevResult.answer_detail) {
      prevParts.push(`- 직전 정답 포인트: ${prevResult.answer_detail}`);
    }
    if (Array.isArray(prevResult.options) && prevResult.options.length > 0) {
      prevParts.push(`- 직전 선택지: ${prevResult.options.join(" | ")}`);
    }
    if (prevParts.length > 0) {
      prevContext = `\n[참고용 직전 생성 문항 요약 (교사의 변경 지시 대조용)]:\n${prevParts.join("\n")}`;
    }
  }

  return `<교사 재생성 특별 요구 조건 (최우선 절대 준수)>
교사가 직전 문항을 검토한 뒤 다음 조건을 반영하여 재생성할 것을 지시했습니다:
👉 "${cleanCond}"
- 위 교사의 요구 조건을 다른 일반 지침이나 기존 타겟 배정보다 최우선으로 반영하여 문항·지문 마커·선택지·해설을 새롭게 설계하십시오.
- 단, 해당 유형의 필수 마커 규격([BLANK], [TARGET:...], [①단어]~[⑤단어], {①}~{⑤}, [BLANK_A]/[BLANK_B])과 유일 정답 무결성은 반드시 유지하십시오.${prevContext}`;
}

function getPassageLabel(type) {
  const labels = {
    blank: "빈칸 추론 지문",
    implication: "함축의미 밑줄 지문",
    grammar: "어법 판단 지문",
    vocabulary: "문맥 어휘 지문",
    insertion: "문장 삽입 위치 지문",
    irrelevant: "흐름 무관 문장 지문",
    summary: "본문 지문",
  };
  return labels[type] || "출제 지문";
}

function resolveAnswerIndex(options, answer) {
  if (!Array.isArray(options) || !answer) return -1;
  const trimmedAns = String(answer).trim();
  return options.findIndex((opt, idx) => {
    const circle = String.fromCharCode(9312 + idx);
    return (
      opt === answer ||
      opt.trim() === trimmedAns ||
      circle === trimmedAns ||
      String(idx + 1) === trimmedAns
    );
  });
}

const CIRCLE_NUMS = ["①", "②", "③", "④", "⑤"];
const CIRCLE_MARKER_TYPES = new Set(["grammar", "vocabulary", "insertion", "irrelevant"]);
const ALWAYS_TWO_POINT_TYPES = new Set([
  "purpose",
  "mood",
  "atmosphere",
  "claim",
  "main_point",
  "content_match",
  "irrelevant",
]);
const CANONICAL_ORDERING_SEQS = [
  ["A", "C", "B"],
  ["B", "A", "C"],
  ["B", "C", "A"],
  ["C", "A", "B"],
  ["C", "B", "A"],
];
const CANONICAL_ORDERING_OPTIONS = CANONICAL_ORDERING_SEQS.map(
  (seq) => `(${seq[0]}) - (${seq[1]}) - (${seq[2]})`
);

function evaluateQuestionDifficulty(targetType, res, fallbackPassage = "") {
  const baseByType = {
    purpose: 18,
    mood: 20,
    atmosphere: 22,
    content_match: 20,
    claim: 25,
    main_point: 28,
    irrelevant: 34,
    topic: 38,
    title: 42,
    summary: 46,
    custom: 46,
    grammar: 50,
    ordering: 52,
    insertion: 53,
    blank: 54,
    vocabulary: 56,
    implication: 64,
  };

  let score = baseByType[targetType] ?? 45;
  const reasons = [];

  const passageSource =
    targetType === "ordering" && res?.passage_structure
      ? [
          res.passage_structure.intro,
          res.passage_structure.A,
          res.passage_structure.B,
          res.passage_structure.C,
        ]
          .filter(Boolean)
          .join(" ")
      : res?.modified_passage || fallbackPassage || "";

  const { bodyText, footnoteLines } = splitPassageAndFootnotes(passageSource);
  const cleanBody = bodyText
    .replace(/\[BLANK\]|\[TARGET:([^\]]+)\]|\[[①②③④⑤]([^\]]*)\]|\{[①②③④⑤]\}/g, " $1 $2 ")
    .trim();
  const words = cleanBody.split(/\s+/).filter(Boolean);
  const sentences = cleanBody.split(/[.!?]+/).filter((s) => s.trim().length > 3);
  const avgSentLen = words.length / Math.max(1, sentences.length);
  const complexWordRatio =
    words.filter((w) => w.replace(/[^A-Za-z]/g, "").length >= 7).length /
    Math.max(1, words.length);

  if (avgSentLen >= 21.5) {
    score += 9;
    reasons.push("장문 복합 구문");
  } else if (avgSentLen >= 18.5) {
    score += 5;
    reasons.push("중상급 문장 밀도");
  }

  if (complexWordRatio >= 0.27) {
    score += 8;
    reasons.push("고밀도 학술 어휘");
  } else if (complexWordRatio >= 0.22) {
    score += 4;
  }

  if (footnoteLines.length >= 2) {
    score += 3;
  }

  if (targetType === "blank") {
    const ansWordCount = String(res?.answer || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    if (ansWordCount >= 5) {
      score += 14;
      reasons.push("핵심 구·절 빈칸 추론(33~34번형)");
    } else if (ansWordCount >= 2) {
      score += 7;
      reasons.push("어구 빈칸 추론");
    } else {
      score -= 2;
      reasons.push("단일 개념어 빈칸(31번형)");
    }
  } else if (targetType === "implication") {
    score += 6;
    reasons.push("비유·함축 의미 추론(21번형)");
  } else if (targetType === "vocabulary") {
    score += 6;
    reasons.push("문맥 논리 대립 어휘(30번형)");
  } else if (targetType === "insertion") {
    const ins = String(res?.insertion_sentence || "").trim();
    const hasExplicitStarter =
      /^(However|For example|For instance|Therefore|Thus|Instead|In other words|Moreover|Furthermore)\b/i.test(
        ins
      );
    if (ins && !hasExplicitStarter) {
      score += 8;
      reasons.push("비명시적 논리 단절 삽입(39번형)");
    } else {
      reasons.push("응집 단서 문장 삽입");
    }
  } else if (targetType === "ordering") {
    if (words.length >= 165) {
      score += 7;
      reasons.push("고밀도 3단락 논리 배열(37번형)");
    }
  } else if (targetType === "grammar") {
    if (
      /관계부사|전치사\s*\+\s*관계|동명사\s*주어|도치|대동사|복합|삽입절/.test(
        String(res?.answer_detail || "") + " " + String(res?.explanation || "")
      )
    ) {
      score += 7;
      reasons.push("복합 통사 구조 분석");
    }
  }

  if (res?.agent_audit?.verdict === "SELF_CORRECTED") {
    score += 4;
  }

  const clampedScore = Math.max(15, Math.min(98, Math.round(score)));

  let recommendedPoints = 2;
  if (!ALWAYS_TWO_POINT_TYPES.has(targetType)) {
    if (res?.points === 3 && clampedScore >= 52) {
      recommendedPoints = 3;
    } else if (clampedScore >= 58) {
      recommendedPoints = 3;
    }
  }

  const defaultReason =
    recommendedPoints === 3
      ? "고난도 추론 및 구문·선지 변별력 요구"
      : ALWAYS_TWO_POINT_TYPES.has(targetType)
      ? "수능·학평 표준 2점 고정 유형"
      : "명시적 단서 중심의 표준 2점 난이도";

  return {
    score: clampedScore,
    recommendedPoints,
    reason:
      (typeof res?.difficulty_reason === "string" && res.difficulty_reason.trim()) ||
      (reasons.length > 0 ? reasons.join(" · ") : defaultReason),
  };
}

function getEffectivePoints(itemOrResult, fallbackType = "custom", fallbackPassage = "") {
  const res = itemOrResult?.result ? itemOrResult.result : itemOrResult;
  const type = itemOrResult?.type || fallbackType;
  const passage = itemOrResult?.passage || fallbackPassage;
  if (!res) return 2;
  if (res.points === 2 || res.points === 3) return res.points;
  return evaluateQuestionDifficulty(type, res, passage).recommendedPoints;
}

function formatStemWithPoints(questionText, points) {
  const cleanQ = String(questionText || "")
    .replace(/\s*\[[23]점\]\s*$/g, "")
    .trim();
  return points === 3 ? `${cleanQ} [3점]` : cleanQ;
}

function isItemAnswerRelocatable(item) {
  const res = item?.result;
  if (!res || res.is_suitable === false || !Array.isArray(res.options) || res.options.length !== 5) {
    return false;
  }
  const ansIdx = resolveAnswerIndex(res.options, res.answer);
  if (ansIdx === -1) return false;
  if (CIRCLE_MARKER_TYPES.has(item.type)) return false;

  if (item.type === "ordering") {
    const ps = res.passage_structure;
    const normAns = res.options[ansIdx].replace(/\s+/g, "");
    const canonicalMatch = CANONICAL_ORDERING_OPTIONS.some(
      (opt) => opt.replace(/\s+/g, "") === normAns
    );
    return Boolean(ps && ps.A && ps.B && ps.C && canonicalMatch);
  }

  const hasBareCircles = res.options.every((o) => CIRCLE_NUMS.includes(String(o).trim()));
  return !hasBareCircles;
}

function swapAbcTokens(text, labelMap) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(/\(([ABC])\)/g, (_, ch) => `(${labelMap[ch] || ch})`);
}

function relocateItemAnswer(item, targetIdx) {
  if (!item?.result || targetIdx < 0 || targetIdx > 4) return item;
  const res = item.result;
  const oldAnsIdx = resolveAnswerIndex(res.options, res.answer);
  if (oldAnsIdx === -1 || oldAnsIdx === targetIdx) return item;

  if (item.type === "ordering" && res.passage_structure) {
    const normOldOpt = res.options[oldAnsIdx].replace(/\s+/g, "");
    const canonicalOldIdx = CANONICAL_ORDERING_OPTIONS.findIndex(
      (o) => o.replace(/\s+/g, "") === normOldOpt
    );
    if (canonicalOldIdx === -1) return item;

    const oldSeq = CANONICAL_ORDERING_SEQS[canonicalOldIdx];
    const newSeq = CANONICAL_ORDERING_SEQS[targetIdx];
    const labelMap = {
      [oldSeq[0]]: newSeq[0],
      [oldSeq[1]]: newSeq[1],
      [oldSeq[2]]: newSeq[2],
    };
    const invMap = {
      [newSeq[0]]: oldSeq[0],
      [newSeq[1]]: oldSeq[1],
      [newSeq[2]]: oldSeq[2],
    };

    const ps = res.passage_structure;
    const newPassageStructure = {
      ...ps,
      A: ps[invMap.A],
      B: ps[invMap.B],
      C: ps[invMap.C],
    };

    let newDistractorLogic = res.distractor_logic ? { ...res.distractor_logic } : null;
    if (res.distractor_logic) {
      const rebuilt = {};
      CANONICAL_ORDERING_SEQS.forEach((seq, idx) => {
        const origTripleStr = `(${invMap[seq[0]]})-(${invMap[seq[1]]})-(${invMap[seq[2]]})`;
        const prevOptIdx = res.options.findIndex(
          (o) => o.replace(/\s+/g, "") === origTripleStr
        );
        if (prevOptIdx !== -1 && res.distractor_logic[String(prevOptIdx + 1)]) {
          rebuilt[String(idx + 1)] = swapAbcTokens(
            res.distractor_logic[String(prevOptIdx + 1)],
            labelMap
          );
        } else {
          rebuilt[String(idx + 1)] = `[오답] (${seq.join(
            ") - ("
          )}) 배열은 단락 간 지시사 및 응집 연결 순서와 일치하지 않습니다.`;
        }
      });
      newDistractorLogic = rebuilt;
    }

    return {
      ...item,
      result: {
        ...res,
        passage_structure: newPassageStructure,
        options: [...CANONICAL_ORDERING_OPTIONS],
        answer: CANONICAL_ORDERING_OPTIONS[targetIdx],
        answer_detail: swapAbcTokens(res.answer_detail, labelMap),
        explanation: swapAbcTokens(res.explanation, labelMap),
        distractor_logic: newDistractorLogic,
      },
    };
  }

  // 일반 5지선다 텍스트 선택지 문항: 정답 선지와 목표 번호 선지를 안전하게 교차 재배열
  const perm = [0, 1, 2, 3, 4];
  perm[oldAnsIdx] = targetIdx;
  perm[targetIdx] = oldAnsIdx;

  const newOptions = perm.map((oldIdx) => res.options[oldIdx]);
  const newAnswer = newOptions[targetIdx];

  let newDistractorLogic = res.distractor_logic ? { ...res.distractor_logic } : null;
  if (res.distractor_logic) {
    const remapped = {};
    perm.forEach((oldIdx, newIdx) => {
      const rawEntry = res.distractor_logic[String(oldIdx + 1)];
      if (rawEntry) {
        remapped[String(newIdx + 1)] = rawEntry.replace(/^\s*[①②③④⑤]\s*/, "");
      }
    });
    newDistractorLogic = remapped;
  }

  const oldCircle = CIRCLE_NUMS[oldAnsIdx];
  const newCircle = CIRCLE_NUMS[targetIdx];
  let newExplanation = res.explanation;
  if (typeof newExplanation === "string") {
    newExplanation = newExplanation.replace(
      new RegExp(`(정답은|답은|선택지는)\\s*${oldCircle}`, "g"),
      `$1 ${newCircle}`
    );
  }

  return {
    ...item,
    result: {
      ...res,
      options: newOptions,
      answer: newAnswer,
      explanation: newExplanation,
      distractor_logic: newDistractorLogic,
    },
  };
}

function buildDifficultyCalibratedCartPoints(cartItems) {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    return { updatedMap: {}, threePointCount: 0, totalPoints: 0 };
  }

  const evaluated = cartItems.map((item) => {
    const diff = evaluateQuestionDifficulty(item.type, item.result, item.passage);
    const eligibleForThree = !ALWAYS_TWO_POINT_TYPES.has(item.type) && diff.score >= 53;
    return { item, diff, eligibleForThree };
  });

  // 실제 수능 독해(28문항 중 약 9~10문항 = 약 35~40%) 비율과 절대 난이도(>=58)를 함께 고려
  const maxThreeCap =
    cartItems.length >= 5
      ? Math.max(1, Math.round(cartItems.length * 0.4))
      : cartItems.length;

  const rankedEligible = evaluated
    .filter((e) => e.eligibleForThree)
    .sort((a, b) => b.diff.score - a.diff.score);

  const selectedThreeIds = new Set();
  rankedEligible.forEach((entry, idx) => {
    if (idx < maxThreeCap && (entry.diff.score >= 56 || idx < Math.floor(cartItems.length * 0.3))) {
      selectedThreeIds.add(entry.item.id);
    }
  });

  const updatedMap = {};
  let threePointCount = 0;
  let totalPoints = 0;

  evaluated.forEach(({ item, diff }) => {
    const nextPoints = selectedThreeIds.has(item.id) ? 3 : 2;
    if (nextPoints === 3) threePointCount += 1;
    totalPoints += nextPoints;

    if (
      item.result?.points !== nextPoints ||
      item.result?.difficulty_score !== diff.score ||
      !item.result?.difficulty_reason
    ) {
      updatedMap[item.id] = {
        ...item,
        result: {
          ...item.result,
          points: nextPoints,
          difficulty_score: diff.score,
          difficulty_reason: diff.reason,
        },
      };
    }
  });

  return { updatedMap, threePointCount, totalPoints };
}

function cleanPassageForTargetType(rawPassage, targetType) {
  if (!rawPassage) return "";
  const { bodyText, footnoteLines } = splitPassageAndFootnotes(rawPassage);
  let cleaned = bodyText
    .replace(/-\r?\n\s*([a-z])/g, "$1")
    .replace(/\r?\n+/g, " ");

  // 다른 유형 샘플에 남아 있던 밑줄/위치 마커가 현재 출제 유형에 오염되지 않도록 사전 정화
  if (targetType !== "grammar" && targetType !== "vocabulary") {
    cleaned = cleaned.replace(/\[[①②③④⑤]([^\]]+)\]/g, "$1");
  }
  if (targetType !== "insertion" && targetType !== "irrelevant") {
    cleaned = cleaned
      .replace(/\{\s*[①②③④⑤]\s*\}|\(\s*[①②③④⑤]\s*\)/g, " ")
      .replace(/\[(?:삽입할?\s*문장|주어진\s*문장)\]\s*/gi, "");
  }
  cleaned = cleaned.replace(/[ \t]{2,}/g, " ").trim();
  return footnoteLines.length > 0 ? `${cleaned}\n${footnoteLines.join(" ")}` : cleaned;
}

function cleanInsertionSentence(sent) {
  if (!sent || typeof sent !== "string") return "";
  return sent
    .replace(/^\s*(?:\[?(?:주어진\s*문장|삽입할?\s*문장|Given\s*Sentence)\]?\s*:?\s*)+/i, "")
    .replace(
      /^\s*(?:[①②③④⑤]|\(\s*[①②③④⑤1-5A-Ca-c]\s*\)|\[\s*[①②③④⑤1-5]\s*\]|\{\s*[①②③④⑤1-5]\s*\}|[1-5][.)])\s*/,
      ""
    )
    .replace(/\{\s*[①②③④⑤]\s*\}|\(\s*[①②③④⑤]\s*\)|\[\s*[①②③④⑤]\s*\]/g, " ")
    .replace(/\[[①②③④⑤]([^\]]+)\]/g, "$1")
    .replace(/[①②③④⑤]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function stripLeadingChoicePrefix(str) {
  if (typeof str !== "string") return "";
  return str
    .trim()
    .replace(/^(?:[①②③④⑤]|\(\s*[1-5]\s*\)|\[\s*[1-5]\s*\]|[1-5][.)])\s*/, "")
    .trim();
}

function extractCircleAnswer(rawAns, options = []) {
  if (!rawAns) return "";
  const s = String(rawAns).trim();
  for (let i = 0; i < 5; i++) {
    if (s.includes(CIRCLE_NUMS[i])) return CIRCLE_NUMS[i];
  }
  const numMatch = s.match(/^[(\[]?([1-5])[)\].번]?$/);
  if (numMatch) return CIRCLE_NUMS[Number(numMatch[1]) - 1];
  const letterMatch = s.match(/^\(?([a-e])\)?$/i);
  if (letterMatch) {
    const idx = "abcde".indexOf(letterMatch[1].toLowerCase());
    if (idx !== -1) return CIRCLE_NUMS[idx];
  }
  const resolved = resolveAnswerIndex(options, s);
  return resolved !== -1 ? CIRCLE_NUMS[resolved] : s;
}

function normalizeQuestionResult(rawParsed, targetType) {
  if (!rawParsed || typeof rawParsed !== "object" || rawParsed.is_suitable === false) {
    return rawParsed;
  }

  const next = { ...rawParsed };

  // 발문 앞 불필요한 문항 번호("38. " 등) 및 발문 끝에 중복 부착된 "[3점]"/"[2점]" 추출·정화
  if (typeof next.question === "string") {
    const ptMatch = next.question.match(/\[([23])점\]\s*$/);
    if (ptMatch && next.points !== 2 && next.points !== 3) {
      next.points = Number(ptMatch[1]);
    }
    next.question = next.question
      .trim()
      .replace(/^\d{1,2}\.\s*/, "")
      .replace(/\s*\[[23]점\]\s*$/g, "")
      .trim();
  }

  // 타 유형 스키마 잔여 필드 강제 초기화 (유형 간 오염 방지)
  if (targetType !== "insertion") next.insertion_sentence = null;
  if (targetType !== "summary") next.summary_sentence = null;
  if (targetType !== "ordering") next.passage_structure = null;

  if (targetType === "insertion" && next.insertion_sentence) {
    next.insertion_sentence = cleanInsertionSentence(next.insertion_sentence);
  }

  if (targetType === "ordering" && next.passage_structure && typeof next.passage_structure === "object") {
    const cleanedStruct = { ...next.passage_structure };
    ["intro", "A", "B", "C"].forEach((k) => {
      if (typeof cleanedStruct[k] === "string") {
        cleanedStruct[k] = cleanedStruct[k]
          .replace(/\r?\n+/g, " ")
          .replace(/[ \t]{2,}/g, " ")
          .trim();
      }
    });
    next.passage_structure = cleanedStruct;
  }

  if (typeof next.summary_sentence === "string") {
    next.summary_sentence = next.summary_sentence
      .replace(/\r?\n+/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  // 지문 내 마커 정규화, 단일 문단 병합 및 누락 마커 복구
  if (typeof next.modified_passage === "string" && next.modified_passage.trim()) {
    const { bodyText, footnoteLines } = splitPassageAndFootnotes(next.modified_passage);
    let mp = bodyText.replace(/\r?\n+/g, " ").replace(/[ \t]{2,}/g, " ").trim();

    if (targetType === "insertion" || targetType === "irrelevant") {
      // 이전 어법/어휘 밑줄 마커 해제
      mp = mp.replace(/\[([①②③④⑤])([A-Za-z][^\]]*)\]/g, "$2");

      // 문장 삽입에서 추출된 주어진 문장이 본문에 중복 잔류한 경우 제거
      if (
        targetType === "insertion" &&
        next.insertion_sentence &&
        next.insertion_sentence.length > 24 &&
        mp.includes(next.insertion_sentence)
      ) {
        mp = mp.replace(next.insertion_sentence, " ");
      }

      // ( ① ), [ ① ], { ① }, ① 등을 단일 {①} 마커로 통합하고 중복 제거
      CIRCLE_NUMS.forEach((c) => {
        const anyMarkerRe = new RegExp(
          `(?:\\(\\s*${c}\\s*\\)|\\[\\s*${c}\\s*\\]|\\{\\s*${c}\\s*\\}|${c})`,
          "g"
        );
        mp = mp.replace(anyMarkerRe, `{${c}}`);
        const dupMarkerRe = new RegExp(`\\{${c}\\}(?:\\s*\\{${c}\\})+`, "g");
        mp = mp.replace(dupMarkerRe, `{${c}}`);
      });
      mp = mp.replace(/[ \t]{2,}/g, " ").trim();
    } else if (targetType === "grammar" || targetType === "vocabulary") {
      mp = mp.replace(/\{\s*([①②③④⑤])\s*\}/g, "$1");
      const letters = ["a", "b", "c", "d", "e"];

      CIRCLE_NUMS.forEach((c, idx) => {
        const ltr = letters[idx];
        // 중복 번호 "[① ①word]" 또는 "① [①word]" 정리
        mp = mp.replace(new RegExp(`(?:\\(\\s*${c}\\s*\\)|${c})\\s*\\[${c}`, "g"), `[${c}`);
        mp = mp.replace(new RegExp(`\\[${c}\\s*${c}\\s*`, "g"), `[${c}`);
        mp = mp.replace(new RegExp(`\\[${c}\\s+([^\\]]+)\\]`, "g"), `[${c}$1]`);
        // "① [word]" -> "[①word]"
        mp = mp.replace(
          new RegExp(`(?:\\(\\s*${c}\\s*\\)|${c})\\s*\\[([^①②③④⑤\\]]+)\\]`, "g"),
          `[${c}$1]`
        );

        // [①단어] 마커가 누락되었으나 "(a) word" 또는 "① word" 형태로 존재하는 경우 자동 복구
        if (!new RegExp(`\\[${c}[^\\]]+\\]`).test(mp)) {
          mp = mp.replace(
            new RegExp(`\\[\\s*\\(${ltr}\\)\\s*([A-Za-z][A-Za-z'\\-]*)\\s*\\]`, "i"),
            `[${c}$1]`
          );
        }
        if (!new RegExp(`\\[${c}[^\\]]+\\]`).test(mp)) {
          mp = mp.replace(
            new RegExp(`\\(${ltr}\\)\\s*\\[?([A-Za-z][A-Za-z'\\-]*)\\]?`, "i"),
            `[${c}$1]`
          );
        }
        if (!new RegExp(`\\[${c}[^\\]]+\\]`).test(mp)) {
          mp = mp.replace(
            new RegExp(`(?:\\(\\s*${c}\\s*\\)|${c})\\s*([A-Za-z][A-Za-z'\\-]*)`),
            `[${c}$1]`
          );
        }
      });
    } else {
      // 일반 독해/빈칸/함축/요약 유형에 불필요하게 섞인 위치 마커 제거
      mp = mp
        .replace(/\{\s*[①②③④⑤]\s*\}/g, "")
        .replace(/\[[①②③④⑤]([^\]]+)\]/g, "$1")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
    }

    mp = mp.replace(/\r?\n+/g, " ").replace(/[ \t]{2,}/g, " ").trim();
    next.modified_passage =
      footnoteLines.length > 0 ? `${mp}\n${footnoteLines.join(" ")}` : mp;
  }

  // 선택지 및 정답 정규화
  if (CIRCLE_MARKER_TYPES.has(targetType)) {
    const prevOptions = Array.isArray(next.options) ? next.options : [];
    next.answer = extractCircleAnswer(next.answer, prevOptions);
    next.options = [...CIRCLE_NUMS];
  } else if (Array.isArray(next.options)) {
    const prevAnsIdx = resolveAnswerIndex(next.options, next.answer);
    const cleanedOpts = next.options
      .map((o) => stripLeadingChoicePrefix(String(o ?? "")))
      .filter((o) => o.length > 0);
    next.options = cleanedOpts;

    if (prevAnsIdx !== -1 && cleanedOpts[prevAnsIdx]) {
      next.answer = cleanedOpts[prevAnsIdx];
    } else if (typeof next.answer === "string") {
      const strippedAns = stripLeadingChoicePrefix(next.answer);
      const matchedIdx = resolveAnswerIndex(cleanedOpts, strippedAns);
      next.answer = matchedIdx !== -1 ? cleanedOpts[matchedIdx] : strippedAns;
    }
  }

  // 난이도 기반 배점(2점 / 3점) 산출 및 보정 (실용문·심경·일치·무관 등 2점 고정 유형 가드레일 포함)
  const diffEval = evaluateQuestionDifficulty(targetType, next);
  next.difficulty_score = diffEval.score;
  next.difficulty_reason = diffEval.reason;
  if (ALWAYS_TWO_POINT_TYPES.has(targetType)) {
    next.points = 2;
  } else if (next.points === 2 || next.points === 3) {
    next.points = next.points === 3 && diffEval.score < 48 ? 2 : next.points;
  } else {
    next.points = diffEval.recommendedPoints;
  }

  return next;
}

function validateQuestionStructure(res, targetType) {
  if (!res || res.is_suitable === false) return [];
  const issues = [];

  if (!Array.isArray(res.options) || res.options.length !== 5) {
    issues.push(
      `선택지(보기)가 5개여야 하나 현재 ${Array.isArray(res.options) ? res.options.length : 0}개입니다.`
    );
  } else {
    const emptyIdx = res.options.findIndex((o) => !String(o || "").trim());
    if (emptyIdx !== -1) {
      issues.push(`${emptyIdx + 1}번 선택지 내용이 비어 있습니다.`);
    }
    const uniqueCount = new Set(res.options.map((o) => String(o).trim().toLowerCase())).size;
    if (uniqueCount < 5) {
      issues.push("중복된 선택지(보기)가 존재합니다.");
    }
  }

  if (resolveAnswerIndex(res.options, res.answer) === -1) {
    issues.push("정답이 ①~⑤ 선택지와 정확히 매칭되지 않습니다.");
  }

  const mp = String(res.modified_passage || "");

  if (targetType === "grammar" || targetType === "vocabulary") {
    const missing = CIRCLE_NUMS.filter((c) => !new RegExp(`\\[${c}[^\\]]+\\]`).test(mp));
    if (missing.length > 0) {
      issues.push(`지문 내 밑줄 보기 마커(${missing.join(", ")})가 누락되었습니다.`);
    }
  } else if (targetType === "insertion") {
    if (!res.insertion_sentence || res.insertion_sentence.trim().split(/\s+/).length < 4) {
      issues.push("문장 삽입용 [주어진 문장]이 누락되었거나 너무 짧습니다.");
    }
    const missing = CIRCLE_NUMS.filter((c) => !mp.includes(`{${c}}`));
    if (missing.length > 0) {
      issues.push(`지문 내 삽입 위치 마커(${missing.join(", ")})가 누락되었습니다.`);
    }
  } else if (targetType === "irrelevant") {
    const missing = CIRCLE_NUMS.filter((c) => !mp.includes(`{${c}}`));
    if (missing.length > 0) {
      issues.push(`지문 내 문장 번호 마커(${missing.join(", ")})가 누락되었습니다.`);
    }
  } else if (targetType === "blank") {
    if (!mp.includes("[BLANK]")) {
      issues.push("지문 내 빈칸([BLANK]) 표시가 누락되었습니다.");
    }
  } else if (targetType === "implication") {
    if (!/\[TARGET:[^\]]+\]/.test(mp)) {
      issues.push("지문 내 함축의미 밑줄([TARGET:...]) 표시가 누락되었습니다.");
    }
  } else if (targetType === "ordering") {
    const ps = res.passage_structure;
    if (!ps || !ps.intro || !ps.A || !ps.B || !ps.C) {
      issues.push("글의 순서 단락(주어진 글, A, B, C) 중 일부가 누락되었습니다.");
    }
  } else if (targetType === "summary") {
    const ss = String(res.summary_sentence || "");
    if (!ss.includes("[BLANK_A]") || !ss.includes("[BLANK_B]")) {
      issues.push("요약문 내 (A) 또는 (B) 빈칸 마커가 누락되었습니다.");
    }
  }

  return issues;
}

function formatItemToText(item, qNumber = null, includeSolution = true) {
  if (!item || !item.result) return "";
  const { result, type, typeLabel, passage } = item;
  const points = getEffectivePoints(item);
  const numPrefix = qNumber !== null ? `${qNumber}. ` : "";
  let out = "";

  if (qNumber === null) {
    out += `[수능·학평 표준 영어 문항 - ${typeLabel || type} (${points}점)]\n\n`;
  }
  out += `${numPrefix}${formatStemWithPoints(result.question || "", points)}`;
  if (qNumber !== null && typeLabel) {
    out += ` [${typeLabel.split(" ")[0]}]`;
  }
  out += `\n\n`;

  if (result.insertion_sentence) {
    out += `[주어진 문장]\n${result.insertion_sentence}\n\n`;
  }

  if (type === "ordering" && result.passage_structure) {
    if (result.passage_structure.intro) out += `${result.passage_structure.intro}\n\n`;
    ["A", "B", "C"].forEach((k) => {
      if (result.passage_structure[k]) out += `(${k}) ${result.passage_structure[k]}\n\n`;
    });
  } else {
    const singleParaPassage = collapseToSingleParagraph(result.modified_passage || passage || "");
    const cleanPassage = singleParaPassage
      .replace(/\[BLANK\]/g, "____________________")
      .replace(/\[TARGET:([^\]]+)\]/g, "_$1_");
    out += `${cleanPassage}\n\n`;
  }

  if (result.summary_sentence) {
    const cleanSummary = result.summary_sentence
      .replace(/\[BLANK_A\]/g, "(A) ________")
      .replace(/\[BLANK_B\]/g, "(B) ________");
    out += `↓\n[요약문] ${cleanSummary}\n\n`;
  }

  if (result.options) {
    const nums = ["①", "②", "③", "④", "⑤"];
    const isAllBare =
      result.options.length === 5 &&
      result.options.every((opt) => nums.includes(String(opt).trim()));
    if (isAllBare) {
      out += `${nums.join("   ")}\n\n`;
    } else {
      result.options.forEach((opt, idx) => {
        const trimmed = opt.trim();
        out += nums.includes(trimmed) ? `${trimmed}\n` : `${nums[idx]} ${opt}\n`;
      });
      out += `\n`;
    }
  }

  if (includeSolution) {
    out += `----------------------------------------\n`;
    out += `[정답] ${result.answer || ""}\n`;
    if (result.answer_detail) out += `[핵심 포인트] ${result.answer_detail}\n`;
    if (result.explanation) out += `[해설]\n${result.explanation}\n`;
    if (result.distractor_logic) {
      out += `[선택지별 정오답 분석]\n`;
      const nums = ["①", "②", "③", "④", "⑤"];
      ["1", "2", "3", "4", "5"].forEach((k, idx) => {
        if (result.distractor_logic[k]) out += `  ${nums[idx]} ${result.distractor_logic[k]}\n`;
      });
    }
    out += `\n`;
  }
  return out;
}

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
  const [showRegenPanel, setShowRegenPanel] = useState(false);
  const [regenCondition, setRegenCondition] = useState("");

  useEffect(() => {
    if (result) {
      setDraftQuestion(result.question || "");
      setDraftOptions(Array.isArray(result.options) ? [...result.options] : []);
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
                result.agent_audit.verdict === "SELF_CORRECTED"
                  ? "bg-amber-500/20 text-amber-200 border-amber-400/45 hover:bg-amber-500/30"
                  : "bg-cyan-500/15 text-cyan-200 border-cyan-400/40 hover:bg-cyan-500/25"
              }`}
            >
              <span>
                {result.agent_audit.verdict === "SELF_CORRECTED"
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

/* ═══════════════════════════════════════════════════════════════════════════
   9. PRINTABLE 2-COLUMN EXAM ITEM, A4 PAGINATOR & LOCAL QUESTION BANK MODAL
   ═══════════════════════════════════════════════════════════════════════════ */
const loadedScriptCache = {};

function loadExternalScript(src) {
  if (loadedScriptCache[src]) return loadedScriptCache[src];
  loadedScriptCache[src] = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing && existing.getAttribute("data-loaded") === "true") {
      resolve();
      return;
    }
    const script = existing || document.createElement("script");
    if (!existing) {
      script.src = src;
      script.async = true;
      document.head.appendChild(script);
    }
    script.onload = () => {
      script.setAttribute("data-loaded", "true");
      resolve();
    };
    script.onerror = () => {
      delete loadedScriptCache[src];
      reject(new Error(`스크립트 로드 실패: ${src}`));
    };
  });
  return loadedScriptCache[src];
}

function estimateMixedTextLines(text, enPerLine = 52, koPerLine = 26) {
  if (!text) return 1;
  const clean = String(text)
    .replace(/\[BLANK\]/g, "______________")
    .replace(/\[TARGET:([^\]]+)\]/g, "$1")
    .replace(/\[([①②③④⑤])([^\]]*)\]/g, "$1$2")
    .replace(/\{([①②③④⑤])\}/g, "( $1 )")
    .trim();
  if (!clean) return 1;

  let lineUnits = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    lineUnits += code > 0x00ff ? 1 / koPerLine : 1 / enPerLine;
  }
  return Math.max(1, Math.ceil(lineUnits * 1.07));
}

function splitIntoSafeSentences(bodyText) {
  if (!bodyText) return [];
  const s = String(bodyText).trim();
  if (!s) return [];

  const sentences = [];
  let start = 0;
  let sqDepth = 0;
  let cuDepth = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "[") sqDepth++;
    else if (ch === "]" && sqDepth > 0) sqDepth--;
    else if (ch === "{") cuDepth++;
    else if (ch === "}" && cuDepth > 0) cuDepth--;

    if (sqDepth === 0 && cuDepth === 0 && (ch === "." || ch === "!" || ch === "?")) {
      let endIdx = i + 1;
      while (endIdx < s.length && /["'”’)]/.test(s[endIdx])) {
        endIdx++;
      }
      if (endIdx < s.length && /\s/.test(s[endIdx])) {
        const tailSnippet = s.slice(Math.max(0, i - 6), i + 1);
        const isAbbrev =
          /\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|Jr|Sr|No|Fig|e\.g|i\.e|U\.S|U\.K|D\.C)\.$/.test(
            tailSnippet
          ) || /\b[A-Z]\.$/.test(tailSnippet);

        if (!isAbbrev) {
          const chunk = s.slice(start, endIdx).trim();
          if (chunk) sentences.push(chunk);
          while (endIdx < s.length && /\s/.test(s[endIdx])) {
            endIdx++;
          }
          start = endIdx;
          i = endIdx - 1;
        }
      }
    }
  }

  if (start < s.length) {
    const rest = s.slice(start).trim();
    if (rest) sentences.push(rest);
  }
  return sentences.length > 0 ? sentences : [s];
}

function buildQuestionFlowBlocks(item, number, includeSolution) {
  const res = item?.result || {};
  const type = item?.type || "custom";
  const itemPoints = getEffectivePoints(item);
  const blocks = [];

  const stemStr = `${number}. ${formatStemWithPoints(res.question, itemPoints)}`;
  blocks.push({
    id: `${item.id}_stem`,
    qNumber: number,
    kind: "stem",
    text: stemStr,
    keepWithNext: true,
    height: estimateMixedTextLines(stemStr, 48, 25) * 18 + 5,
  });

  if (res.insertion_sentence) {
    blocks.push({
      id: `${item.id}_ins`,
      qNumber: number,
      kind: "insertion_box",
      text: res.insertion_sentence,
      height: estimateMixedTextLines(res.insertion_sentence, 48, 24) * 17.5 + 19,
    });
  }

  if (type === "ordering" && res.passage_structure) {
    const ps = res.passage_structure;
    if (ps.intro) {
      blocks.push({
        id: `${item.id}_ord_intro`,
        qNumber: number,
        kind: "ordering_intro",
        text: ps.intro,
        height: estimateMixedTextLines(ps.intro, 48, 24) * 17.5 + 18,
      });
    }
    ["A", "B", "C"].forEach((k) => {
      if (ps[k]) {
        blocks.push({
          id: `${item.id}_ord_${k}`,
          qNumber: number,
          kind: "ordering_para",
          label: k,
          text: ps[k],
          height: estimateMixedTextLines(`(${k}) ${ps[k]}`, 51, 26) * 17.6 + 5,
        });
      }
    });
  } else {
    const { bodyText: rawPaperBody, footnoteLines } = splitPassageAndFootnotes(
      res.modified_passage || item?.passage || ""
    );
    const paperBodyText = rawPaperBody
      .replace(/-\r?\n\s*([a-z])/g, "$1")
      .replace(/\r?\n+/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();

    const footnoteH = footnoteLines.length > 0 ? 18 : 0;
    blocks.push({
      id: `${item.id}_passage`,
      qNumber: number,
      kind: "passage",
      itemType: type,
      text: paperBodyText,
      footnotes: footnoteLines,
      indent: true,
      hasMore: false,
      splittable: true,
      height: estimateMixedTextLines(paperBodyText, 51, 26) * 17.8 + 7 + footnoteH,
    });
  }

  if (type === "summary" && res.summary_sentence) {
    const cleanSum = res.summary_sentence
      .replace(/\[BLANK_A\]/g, "(A) __________")
      .replace(/\[BLANK_B\]/g, "(B) __________");
    blocks.push({
      id: `${item.id}_summary`,
      qNumber: number,
      kind: "summary_box",
      text: cleanSum,
      height: estimateMixedTextLines(cleanSum, 47, 24) * 17.5 + 38,
    });
  }

  const opts = Array.isArray(res.options) ? res.options : [];
  if (opts.length > 0) {
    const isBare =
      opts.length === 5 && opts.every((o) => CIRCLE_NUMS.includes(String(o).trim()));
    if (isBare) {
      blocks.push({
        id: `${item.id}_opts_bare`,
        qNumber: number,
        kind: "options_bare",
        height: 23,
      });
    } else {
      opts.forEach((opt, idx) => {
        const cNum = String.fromCharCode(9312 + idx);
        const cleanedOpt = stripLeadingChoicePrefix(opt) || opt;
        blocks.push({
          id: `${item.id}_opt_${idx}`,
          qNumber: number,
          kind: "option_item",
          circleNum: cNum,
          text: cleanedOpt,
          height: estimateMixedTextLines(`${cNum} ${cleanedOpt}`, 50, 25) * 17 + 2.5,
        });
      });
    }
  }

  if (includeSolution) {
    const solCombined = `[정답] ${res.answer || ""} ${res.answer_detail || ""} ${
      res.explanation || ""
    }`;
    blocks.push({
      id: `${item.id}_sol`,
      qNumber: number,
      kind: "solution_box",
      answer: res.answer,
      answerDetail: res.answer_detail,
      explanation: res.explanation,
      height: estimateMixedTextLines(solCombined, 53, 27) * 15.8 + 26,
    });
  }

  blocks.push({
    id: `${item.id}_spacer`,
    qNumber: number,
    kind: "spacer",
    height: 15,
  });

  return blocks;
}

function trySplitPassageBlock(block, availableHeight) {
  if (!block?.splittable || block.kind !== "passage" || availableHeight < 64) {
    return null;
  }
  const sentences = splitIntoSafeSentences(block.text);
  if (sentences.length < 2) return null;

  const maxLines = Math.floor((availableHeight - 4) / 17.8);
  if (maxLines < 3) return null;

  let chosenCount = 0;
  for (let k = 1; k < sentences.length; k++) {
    const candidateText = sentences.slice(0, k).join(" ");
    const lines = estimateMixedTextLines(candidateText, 51, 26);
    if (lines <= maxLines) {
      chosenCount = k;
    } else {
      break;
    }
  }

  if (chosenCount === 0) return null;

  const headText = sentences.slice(0, chosenCount).join(" ").trim();
  const tailText = sentences.slice(chosenCount).join(" ").trim();
  if (headText.length < 85 || tailText.length < 60) return null;

  const footnoteH = block.footnotes?.length > 0 ? 18 : 0;
  const headBlock = {
    ...block,
    id: `${block.id}_head`,
    text: headText,
    footnotes: [],
    hasMore: true,
    splittable: false,
    height: estimateMixedTextLines(headText, 51, 26) * 17.8 + 3,
  };
  const tailBlock = {
    ...block,
    id: `${block.id}_tail`,
    text: tailText,
    indent: false,
    hasMore: false,
    splittable: true,
    height: estimateMixedTextLines(tailText, 51, 26) * 17.8 + 7 + footnoteH,
  };

  return [headBlock, tailBlock];
}

function paginateExamItems(items, includeSolution, continuousFlow = true) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const getColBudget = (pageNum) => (pageNum === 1 ? 885 : 935);

  if (!continuousFlow) {
    // 문항 단위 고정 모드 (실제 수능 타이포그래피 비율 반영으로 한 단에 최대 2문항 배치)
    const pages = [];
    let currentPage = { pageNumber: 1, leftBlocks: [], rightBlocks: [] };
    let side = "left";
    let usedHeight = 0;

    items.forEach((item, idx) => {
      const qBlocks = buildQuestionFlowBlocks(item, idx + 1, includeSolution);
      const totalH = qBlocks.reduce((acc, b) => acc + b.height, 0);
      const colBudget = getColBudget(currentPage.pageNumber);
      const targetArr = side === "left" ? currentPage.leftBlocks : currentPage.rightBlocks;

      if (targetArr.length === 0 || usedHeight + totalH <= colBudget) {
        targetArr.push(...qBlocks);
        usedHeight += totalH;
      } else if (side === "left") {
        side = "right";
        currentPage.rightBlocks.push(...qBlocks);
        usedHeight = totalH;
      } else {
        pages.push(currentPage);
        currentPage = {
          pageNumber: currentPage.pageNumber + 1,
          leftBlocks: [...qBlocks],
          rightBlocks: [],
        };
        side = "left";
        usedHeight = totalH;
      }
    });

    if (currentPage.leftBlocks.length > 0 || currentPage.rightBlocks.length > 0) {
      pages.push(currentPage);
    }
    return pages;
  }

  // 연속 다단 조판 모드 (지문·단락·보기가 단 경계를 넘어 자연스럽게 다음 단으로 이어짐)
  const queue = [];
  items.forEach((item, idx) => {
    queue.push(...buildQuestionFlowBlocks(item, idx + 1, includeSolution));
  });

  const pages = [];
  let currentPage = { pageNumber: 1, leftBlocks: [], rightBlocks: [] };
  let side = "left";
  let usedHeight = 0;

  const advanceColumn = () => {
    if (side === "left") {
      side = "right";
      usedHeight = 0;
    } else {
      pages.push(currentPage);
      currentPage = {
        pageNumber: currentPage.pageNumber + 1,
        leftBlocks: [],
        rightBlocks: [],
      };
      side = "left";
      usedHeight = 0;
    }
  };

  while (queue.length > 0) {
    const blk = queue.shift();
    const targetCol = side === "left" ? currentPage.leftBlocks : currentPage.rightBlocks;

    // 단의 맨 첫 줄에는 문항 간 여백(spacer)을 두지 않음
    if (blk.kind === "spacer") {
      if (targetCol.length === 0) continue;
      const rem = getColBudget(currentPage.pageNumber) - usedHeight;
      if (rem > blk.height) {
        targetCol.push(blk);
        usedHeight += blk.height;
      }
      continue;
    }

    const colBudget = getColBudget(currentPage.pageNumber);
    const remaining = colBudget - usedHeight;

    // 발문(stem)만 단 맨 끝에 홀로 남지 않도록 다음 블록 최소 높이(또는 분할 지문 3줄)까지 함께 확인
    if (blk.keepWithNext && queue.length > 0 && targetCol.length > 0) {
      const nextBlk = queue[0];
      const minCompanionH = nextBlk.splittable
        ? Math.min(nextBlk.height, 66)
        : Math.min(nextBlk.height, 110);
      if (blk.height + minCompanionH > remaining) {
        queue.unshift(blk);
        advanceColumn();
        continue;
      }
    }

    if (blk.height <= remaining) {
      targetCol.push(blk);
      usedHeight += blk.height;
      continue;
    }

    // 남은 공간에 지문의 앞부분(최소 3문장/3줄 이상)이 들어갈 수 있으면 문장 단위로 분할하여 단을 꽉 채우고 다음 단으로 연결
    if (blk.splittable) {
      const splitPair = trySplitPassageBlock(blk, remaining);
      if (splitPair) {
        targetCol.push(splitPair[0]);
        queue.unshift(splitPair[1]);
        advanceColumn();
        continue;
      }
    }

    if (targetCol.length === 0) {
      // 단일 블록 자체가 한 단 전체보다 큰 예외적인 경우 무한루프 방지
      targetCol.push(blk);
      usedHeight += blk.height;
    } else {
      queue.unshift(blk);
      advanceColumn();
    }
  }

  if (currentPage.leftBlocks.length > 0 || currentPage.rightBlocks.length > 0) {
    pages.push(currentPage);
  }
  return pages;
}

function renderPaperPassageInline(txt, type) {
  if (!txt) return null;
  const parts = [];
  const re = /\[BLANK\]|\[TARGET:([^\]]+)\]|\[([①②③④⑤])([^\]]*)\]|\{([①②③④⑤])\}/g;
  let last = 0;
  let m;
  while ((m = re.exec(txt)) !== null) {
    if (m.index > last) parts.push({ k: "t", v: txt.slice(last, m.index) });
    if (m[0] === "[BLANK]") parts.push({ k: "b" });
    else if (m[1] !== undefined) parts.push({ k: "tg", v: m[1] });
    else if (m[2]) parts.push({ k: "u", n: m[2], w: m[3] });
    else if (m[4]) parts.push({ k: "m", n: m[4] });
    last = re.lastIndex;
  }
  if (last < txt.length) parts.push({ k: "t", v: txt.slice(last) });

  return parts.map((p, idx) => {
    if (p.k === "b") {
      return (
        <span
          key={idx}
          style={{
            display: "inline-block",
            minWidth: 100,
            borderBottom: "1.5px solid #111827",
            margin: "0 4px",
            height: "0.95em",
          }}
        />
      );
    }
    if (p.k === "tg") {
      return (
        <span key={idx} style={{ textDecoration: "underline", fontWeight: 700 }}>
          {p.v}
        </span>
      );
    }
    if (p.k === "u") {
      return (
        <span key={idx}>
          <span style={{ fontSize: 10, marginRight: 1 }}>{p.n}</span>
          <span style={{ textDecoration: "underline" }}>{p.w}</span>
        </span>
      );
    }
    if (p.k === "m") {
      return (
        <span key={idx} style={{ fontWeight: 700, margin: "0 2.5px" }}>
          {type === "irrelevant" ? p.n : `( ${p.n} )`}
        </span>
      );
    }
    return <span key={idx}>{p.v}</span>;
  });
}

function PaperFlowBlock({ block }) {
  if (!block) return null;

  switch (block.kind) {
    case "stem":
      return (
        <div
          style={{
            fontWeight: 700,
            fontSize: 12,
            lineHeight: 1.5,
            marginBottom: 5,
            color: "#111827",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          {block.text}
        </div>
      );

    case "insertion_box":
      return (
        <div
          style={{
            border: "1px solid #374151",
            padding: "6px 8px",
            marginBottom: 6,
            fontSize: 11,
            lineHeight: 1.6,
            color: "#111827",
            textAlign: "justify",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          {block.text}
        </div>
      );

    case "ordering_intro":
      return (
        <div
          style={{
            border: "1px solid #374151",
            padding: "6px 8px",
            marginBottom: 5,
            fontSize: 11,
            lineHeight: 1.62,
            color: "#111827",
            textAlign: "justify",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          {block.text}
        </div>
      );

    case "ordering_para":
      return (
        <div
          style={{
            fontSize: 11,
            lineHeight: 1.62,
            marginBottom: 4.5,
            color: "#111827",
            textAlign: "justify",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          <strong>({block.label})</strong> {block.text}
        </div>
      );

    case "passage":
      return (
        <div
          style={{
            fontSize: 11,
            lineHeight: 1.63,
            marginBottom: block.hasMore ? 2 : 6,
            textAlign: "justify",
            textIndent: block.indent ? "0.65em" : 0,
            color: "#111827",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          {renderPaperPassageInline(block.text, block.itemType)}
          {Array.isArray(block.footnotes) && block.footnotes.length > 0 && (
            <div
              style={{
                textAlign: "right",
                textIndent: 0,
                fontSize: 9.8,
                color: "#374151",
                marginTop: 3,
                fontFamily: "'Noto Sans KR', sans-serif",
              }}
            >
              {block.footnotes.join("   ")}
            </div>
          )}
        </div>
      );

    case "summary_box":
      return (
        <div
          style={{
            marginBottom: 6,
            color: "#111827",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          <div style={{ textAlign: "center", fontSize: 12, fontWeight: 700, margin: "1px 0" }}>
            ↓
          </div>
          <div
            style={{
              border: "1px solid #374151",
              padding: "6px 8px",
              fontSize: 11,
              lineHeight: 1.6,
              textAlign: "justify",
            }}
          >
            {block.text}
          </div>
        </div>
      );

    case "options_bare":
      return (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            maxWidth: "88%",
            fontSize: 11,
            lineHeight: 1.55,
            paddingLeft: 2,
            paddingTop: 1,
            marginBottom: 4,
            color: "#111827",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          {CIRCLE_NUMS.map((cNum, idx) => (
            <span key={idx}>{cNum}</span>
          ))}
        </div>
      );

    case "option_item":
      return (
        <div
          style={{
            fontSize: 11,
            lineHeight: 1.54,
            paddingLeft: 2,
            marginBottom: 2,
            color: "#111827",
            fontFamily: "'Noto Serif KR', Georgia, serif",
          }}
        >
          {`${block.circleNum} ${block.text}`}
        </div>
      );

    case "solution_box":
      return (
        <div
          style={{
            marginTop: 5,
            marginBottom: 4,
            padding: "6px 8px",
            backgroundColor: "#f3f4f6",
            borderLeft: "3px solid #4f46e5",
            fontSize: 10.2,
            lineHeight: 1.54,
            color: "#1f2937",
            fontFamily: "'Noto Sans KR', sans-serif",
          }}
        >
          <div>
            <strong>[{block.qNumber}번 정답]</strong> {block.answer}
          </div>
          {block.answerDetail && (
            <div>
              <strong>[핵심]</strong> {block.answerDetail}
            </div>
          )}
          {block.explanation && <div style={{ marginTop: 2.5 }}>{block.explanation}</div>}
        </div>
      );

    case "spacer":
      return <div aria-hidden="true" style={{ height: block.height || 14 }} />;

    default:
      return null;
  }
}

function ExamA4PagesView({
  pages,
  examTitle,
  includeSolution,
  allItems,
  fixedA4Width = false,
}) {
  if (!pages || pages.length === 0) return null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: fixedA4Width ? 0 : 24,
        alignItems: "center",
        width: "100%",
      }}
    >
      {pages.map((page, pIdx) => {
        const isFirstPage = page.pageNumber === 1;
        const isLastPage = pIdx === pages.length - 1;

        return (
          <div
            key={page.pageNumber}
            className="csat-a4-page csat-print-page"
            style={{
              width: fixedA4Width ? "794px" : "100%",
              maxWidth: "794px",
              minHeight: fixedA4Width ? "1123px" : "980px",
              backgroundColor: "#ffffff",
              color: "#111827",
              padding: fixedA4Width ? "38px 42px 32px" : "30px 26px 26px",
              boxSizing: "border-box",
              borderRadius: fixedA4Width ? 0 : 12,
              boxShadow: fixedA4Width ? "none" : "0 10px 30px rgba(0,0,0,0.22)",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              fontFamily: "'Noto Serif KR', Georgia, serif",
            }}
          >
            <div>
              {isFirstPage ? (
                <div
                  style={{
                    borderBottom: "2.5px double #111827",
                    paddingBottom: 10,
                    marginBottom: 16,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: "#374151",
                      marginBottom: 5,
                    }}
                  >
                    <span>제 3 교시</span>
                    <span>{examTitle}</span>
                    <span
                      style={{
                        border: "1px solid #111827",
                        padding: "1px 8px",
                        borderRadius: 999,
                        fontSize: 11,
                      }}
                    >
                      {includeSolution ? "교사용 해설본" : "홀수형"}
                    </span>
                  </div>
                  <div
                    style={{
                      textAlign: "center",
                      fontSize: 25,
                      fontWeight: 900,
                      letterSpacing: "0.18em",
                      color: "#111827",
                    }}
                  >
                    영 어 영 역
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    borderBottom: "1.5px solid #111827",
                    paddingBottom: 5,
                    marginBottom: 14,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: 11,
                    fontWeight: 700,
                    color: "#374151",
                  }}
                >
                  <span>{page.pageNumber}쪽</span>
                  <span>영 어 영 역</span>
                  <span>{examTitle.slice(0, 24)}</span>
                </div>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1fr) 1px minmax(0, 1fr)",
                  columnGap: "18px",
                  alignItems: "stretch",
                  minHeight: isFirstPage ? "860px" : "925px",
                }}
              >
                <div>
                  {(page.leftBlocks || []).map((blk) => (
                    <PaperFlowBlock key={blk.id} block={blk} />
                  ))}
                </div>

                <div
                  aria-hidden="true"
                  style={{
                    width: "1px",
                    backgroundColor: "#9ca3af",
                    alignSelf: "stretch",
                  }}
                />

                <div>
                  {(page.rightBlocks || []).map((blk) => (
                    <PaperFlowBlock key={blk.id} block={blk} />
                  ))}
                </div>
              </div>
            </div>

            <div>
              {isLastPage && !includeSolution && Array.isArray(allItems) && allItems.length > 0 && (
                <div
                  style={{
                    marginTop: 12,
                    paddingTop: 7,
                    borderTop: "1px dashed #6b7280",
                    fontSize: 10.5,
                    color: "#1f2937",
                    fontFamily: "'Noto Sans KR', sans-serif",
                    lineHeight: 1.55,
                  }}
                >
                  <strong>
                    [빠른 정답표 · 총{" "}
                    {allItems.reduce((acc, it) => acc + getEffectivePoints(it), 0)}점]
                  </strong>{" "}
                  {allItems.map((it, idx) => {
                    const pts = getEffectivePoints(it);
                    return (
                      <span key={it.id} style={{ marginRight: 9 }}>
                        {idx + 1}번: <strong>{it.result?.answer || "-"}</strong>
                        {pts === 3 ? " [3점]" : ""}
                      </span>
                    );
                  })}
                </div>
              )}

              <div
                style={{
                  marginTop: 8,
                  paddingTop: 5,
                  borderTop: "1px solid #d1d5db",
                  textAlign: "center",
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: "#4b5563",
                  fontFamily: "'Noto Sans KR', sans-serif",
                }}
              >
                {page.pageNumber} / {pages.length}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function buildStandalonePrintHtml(examTitle, stageInnerHtml) {
  const safeTitle = String(examTitle || "영어 실전 모의고사")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <title>${safeTitle}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;700;900&family=Noto+Serif+KR:wght@400;600;700;900&display=swap" rel="stylesheet" />
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body {
      margin: 0;
      padding: 64px 0 32px;
      background: #e2e8f0;
      color: #111827;
      font-family: 'Noto Serif KR', Georgia, serif;
    }
    .print-toolbar {
      position: fixed;
      top: 0; left: 0; right: 0;
      z-index: 9999;
      background: #0f172a;
      color: #f8fafc;
      padding: 10px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-family: 'Noto Sans KR', sans-serif;
      box-shadow: 0 4px 12px rgba(0,0,0,0.25);
    }
    .print-toolbar button {
      border: none;
      border-radius: 8px;
      padding: 8px 16px;
      font-size: 13px;
      font-weight: 800;
      cursor: pointer;
    }
    .btn-print { background: #fbbf24; color: #0f172a; }
    .btn-close { background: #334155; color: #f8fafc; margin-left: 8px; }
    .csat-a4-page {
      margin: 0 auto 24px !important;
      box-shadow: 0 8px 24px rgba(0,0,0,0.18) !important;
    }
    @media print {
      body { background: #ffffff !important; padding: 0 !important; }
      .print-toolbar { display: none !important; }
      .csat-a4-page {
        margin: 0 !important;
        box-shadow: none !important;
        page-break-after: always;
        break-after: page;
      }
      .csat-a4-page:last-child {
        page-break-after: auto;
        break-after: auto;
      }
    }
  </style>
</head>
<body>
  <div class="print-toolbar">
    <div style="font-size:13px;font-weight:700;">📰 ${safeTitle} — 인쇄 대상에서 [PDF로 저장] 또는 프린터를 선택하세요.</div>
    <div>
      <button class="btn-print" onclick="window.print()">🖨️ 인쇄 / PDF로 저장</button>
      <button class="btn-close" onclick="window.close()">닫기</button>
    </div>
  </div>
  ${stageInnerHtml}
  <script>
    window.addEventListener('load', function() {
      setTimeout(function() { window.print(); }, 400);
    });
  </script>
</body>
</html>`;
}

/* ═══════════════════════════════════════════════════════════════════════════
   9-B. HWPX 2단 시험지 내보내기 (한글 2014+ · 외부 라이브러리 없음)
   - 한글에서 저장한 실제 양식의 header.xml을 gzip+base64로 내장 → 아래 문자열은 수정 금지
   ═══════════════════════════════════════════════════════════════════════════ */
const HWPX_HEADER_GZ_B64 =
  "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";

const HWPX_STYLE = {
  char: { body: 10, bodyU: 11, bodyB: 12, stem: 13, note: 14, sol: 15, solB: 16, head: 17, headS: 18 },
  para: { bodyInd: 22, body: 23, stem: 24, opt: 25, box: 26, sol: 27, right: 28, center: 29, head: 30, foot: 31 },
};

const HWPX_PAPERS = {
  A4: { label: "A4", width: 59528, height: 84186, left: 3402, right: 3402, top: 2834, bottom: 2834, header: 2834, footer: 1984 },
  B4: { label: "B4 (원안지)", width: 72852, height: 103180, left: 2834, right: 2834, top: 5669, bottom: 3401, header: 3401, footer: 1417 },
};

const HWPX_NS =
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';

function escapeHwpxText(str) {
  return String(str ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildHwpxRun(charId, text) {
  return `<hp:run charPrIDRef="${charId}"><hp:t>${escapeHwpxText(text)}</hp:t></hp:run>`;
}

function buildHwpxPara(paraId, runs, { pageBreak = false, id = "2147483648", leadRuns = "" } = {}) {
  const runXml = (Array.isArray(runs) ? runs : [runs]).filter(Boolean).join("");
  return `<hp:p id="${id}" paraPrIDRef="${paraId}" styleIDRef="0" pageBreak="${pageBreak ? 1 : 0}" columnBreak="0" merged="0">${leadRuns}${runXml || `<hp:run charPrIDRef="${HWPX_STYLE.char.body}"/>`}</hp:p>`;
}

function buildHwpxMarkedRuns(text, itemType) {
  const { char } = HWPX_STYLE;
  const runs = [];
  const re = /\[BLANK\]|\[TARGET:([^\]]+)\]|\[([①②③④⑤])([^\]]*)\]|\{([①②③④⑤])\}/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) runs.push(buildHwpxRun(char.body, text.slice(last, m.index)));
    if (m[0] === "[BLANK]") runs.push(buildHwpxRun(char.bodyU, " ".repeat(30)));
    else if (m[1] !== undefined) runs.push(buildHwpxRun(char.bodyU, m[1]));
    else if (m[2]) runs.push(buildHwpxRun(char.body, m[2]), buildHwpxRun(char.bodyU, m[3]));
    else if (m[4]) runs.push(buildHwpxRun(char.bodyB, itemType === "irrelevant" ? m[4] : `( ${m[4]} )`));
    last = re.lastIndex;
  }
  if (last < text.length) runs.push(buildHwpxRun(char.body, text.slice(last)));
  return runs;
}

function buildHwpxSummaryRuns(summary) {
  const { char } = HWPX_STYLE;
  return String(summary)
    .split(/(\[BLANK_[AB]\])/)
    .filter(Boolean)
    .flatMap((part) =>
      /^\[BLANK_[AB]\]$/.test(part)
        ? [buildHwpxRun(char.bodyB, `(${part.slice(7, 8)}) `), buildHwpxRun(char.bodyU, " ".repeat(16))]
        : [buildHwpxRun(char.body, part)]
    );
}

function flattenPassageBody(text) {
  return String(text || "")
    .replace(/-\r?\n\s*([a-z])/g, "$1")
    .replace(/\s*\r?\n+\s*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function buildHwpxItemParas(item, number, includeSolution) {
  const { char, para } = HWPX_STYLE;
  const res = item?.result || {};
  const type = item?.type || "custom";
  const paras = [];
  const stem = `${number}. ${formatStemWithPoints(res.question, getEffectivePoints(item))}`;
  paras.push({ para: para.stem, runs: [buildHwpxRun(char.stem, stem)] });

  if (res.insertion_sentence) {
    paras.push({ para: para.box, runs: [buildHwpxRun(char.body, res.insertion_sentence)] });
  }

  if (type === "ordering" && res.passage_structure) {
    const ps = res.passage_structure;
    if (ps.intro) paras.push({ para: para.box, runs: [buildHwpxRun(char.body, ps.intro)] });
    ["A", "B", "C"].forEach((k) => {
      if (ps[k]) {
        paras.push({ para: para.body, runs: [buildHwpxRun(char.bodyB, `(${k}) `), buildHwpxRun(char.body, ps[k])] });
      }
    });
  } else {
    const { bodyText, footnoteLines } = splitPassageAndFootnotes(res.modified_passage || item?.passage || "");
    paras.push({ para: para.bodyInd, runs: buildHwpxMarkedRuns(flattenPassageBody(bodyText), type) });
    if (footnoteLines.length > 0) {
      paras.push({ para: para.right, runs: [buildHwpxRun(char.note, footnoteLines.join("   "))] });
    }
  }

  if (type === "summary" && res.summary_sentence) {
    paras.push({ para: para.center, runs: [buildHwpxRun(char.bodyB, "↓")] });
    paras.push({ para: para.box, runs: buildHwpxSummaryRuns(res.summary_sentence) });
  }

  const opts = Array.isArray(res.options) ? res.options : [];
  const isBare = opts.length === 5 && opts.every((o) => CIRCLE_NUMS.includes(String(o).trim()));
  if (isBare) {
    paras.push({ para: para.opt, runs: [buildHwpxRun(char.body, CIRCLE_NUMS.join("          "))] });
  } else {
    opts.forEach((opt, idx) => {
      const clean = stripLeadingChoicePrefix(String(opt)) || String(opt);
      paras.push({ para: para.opt, runs: [buildHwpxRun(char.body, `${CIRCLE_NUMS[idx] || ""} ${clean}`)] });
    });
  }

  if (includeSolution) {
    const ansIdx = resolveAnswerIndex(res.options, res.answer);
    const ansLabel = ansIdx !== -1 ? CIRCLE_NUMS[ansIdx] : res.answer || "-";
    paras.push({
      para: para.sol,
      runs: [
        buildHwpxRun(char.solB, `[${number}번 정답] ${ansLabel}`),
        res.answer_detail ? buildHwpxRun(char.sol, `  ${res.answer_detail}`) : "",
      ],
    });
    String(res.explanation || "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line) => paras.push({ para: para.sol, runs: [buildHwpxRun(char.sol, line)] }));
  }
  return paras;
}

function buildHwpxAnswerKeyParas(items) {
  const { char, para } = HWPX_STYLE;
  const total = items.reduce((acc, it) => acc + getEffectivePoints(it), 0);
  const keyText = items
    .map((it, idx) => {
      const ansIdx = resolveAnswerIndex(it.result?.options, it.result?.answer);
      const pts = getEffectivePoints(it) === 3 ? "[3점]" : "";
      return `${idx + 1}번 ${ansIdx !== -1 ? CIRCLE_NUMS[ansIdx] : "-"}${pts}`;
    })
    .join("    ");
  return [
    { para: para.body, runs: [buildHwpxRun(char.stem, `[빠른 정답표 · 총 ${total}점]`)], pageBreak: true },
    { para: para.body, runs: [buildHwpxRun(char.body, keyText)] },
  ];
}

function buildHwpxSecPr(paper) {
  return `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="1" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/><hp:pagePr landscape="WIDELY" width="${paper.width}" height="${paper.height}" gutterType="LEFT_ONLY"><hp:margin header="${paper.header}" footer="${paper.footer}" gutter="0" left="${paper.left}" right="${paper.right}" top="${paper.top}" bottom="${paper.bottom}"/></hp:pagePr><hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr><hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr><hp:pageBorderFill type="BOTH" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill><hp:pageBorderFill type="EVEN" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill><hp:pageBorderFill type="ODD" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill></hp:secPr>`;
}

function buildHwpxPageFrameRuns(paper, headerText) {
  const { char, para } = HWPX_STYLE;
  const textWidth = paper.width - paper.left - paper.right;
  const subList = (vAlign, height, body) =>
    `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${vAlign}" linkListIDRef="0" linkListNextIDRef="0" textWidth="${textWidth}" textHeight="${height}" hasTextRef="0" hasNumRef="0">${body}</hp:subList>`;
  const headPara = buildHwpxPara(para.head, buildHwpxRun(char.head, headerText), { id: "0" });
  const pageNum =
    '<hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>';
  const footPara = `<hp:p id="0" paraPrIDRef="${para.foot}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${char.headS}"><hp:t>- </hp:t>${pageNum}<hp:t> -</hp:t></hp:run></hp:p>`;
  const colPr =
    '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1984"><hp:colLine type="SOLID" width="0.12 mm" color="#000000"/></hp:colPr></hp:ctrl>';
  return (
    `<hp:run charPrIDRef="${char.body}">${buildHwpxSecPr(paper)}${colPr}</hp:run>` +
    `<hp:run charPrIDRef="${char.body}"><hp:ctrl><hp:header id="1" applyPageType="BOTH">${subList("TOP", paper.header, headPara)}</hp:header></hp:ctrl>` +
    `<hp:ctrl><hp:footer id="2" applyPageType="BOTH">${subList("BOTTOM", paper.footer, footPara)}</hp:footer></hp:ctrl></hp:run>`
  );
}

function buildHwpxSectionXml({ items, examTitle, includeSolution, paper }) {
  const descriptors = items.flatMap((item, idx) => buildHwpxItemParas(item, idx + 1, includeSolution));
  if (!includeSolution && items.length > 0) descriptors.push(...buildHwpxAnswerKeyParas(items));
  const headerText = `${examTitle || "영어 영역"}  ·  ${includeSolution ? "교사용 해설본" : "문제지"}`;
  const body = descriptors
    .map((d, idx) =>
      buildHwpxPara(d.para, d.runs, {
        pageBreak: d.pageBreak,
        id: idx === 0 ? "3121190098" : "2147483648",
        leadRuns: idx === 0 ? buildHwpxPageFrameRuns(paper, headerText) : "",
      })
    )
    .join("");
  return `<?xml version='1.0' encoding='UTF-8' standalone='yes'?><hs:sec ${HWPX_NS}>${body}</hs:sec>`;
}

function buildHwpxContentHpf(title) {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><opf:package ${HWPX_NS} version="" unique-identifier="" id=""><opf:metadata><opf:title>${escapeHwpxText(title)}</opf:title><opf:language>ko</opf:language><opf:meta name="creator" content="text">CSAT Engine</opf:meta><opf:meta name="subject" content="text"/><opf:meta name="description" content="text"/><opf:meta name="lastsaveby" content="text">CSAT Engine</opf:meta><opf:meta name="CreatedDate" content="text">${now}</opf:meta><opf:meta name="ModifiedDate" content="text">${now}</opf:meta><opf:meta name="date" content="text"/><opf:meta name="keyword" content="text"/></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`;
}

const HWPX_STATIC_FILES = {
  "version.xml":
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="Hancom Office Hangul" appVersion="13, 0, 0, 1408 WIN32LEWindows_10"/>',
  "settings.xml":
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>',
  "META-INF/container.xml":
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/><ocf:rootfile full-path="META-INF/container.rdf" media-type="application/rdf+xml"/></ocf:rootfiles></ocf:container>',
  "META-INF/manifest.xml":
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
  "META-INF/container.rdf":
    '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/header.xml"/></rdf:Description><rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile"/></rdf:Description><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/section0.xml"/></rdf:Description><rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile"/></rdf:Description><rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description></rdf:RDF>',
};

async function inflateGzipBase64(b64) {
  const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function packZipStored(entries, mimeType, utf8Names = false) {
  const gpFlag = utf8Names ? 0x0800 : 0;
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  entries.forEach(({ name, data }) => {
    const nameBytes = enc.encode(name);
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    const crc = computeCrc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, gpFlag, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, bytes);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, gpFlag, true);
    cen.setUint16(12, dosTime, true);
    cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, bytes.length, true);
    cen.setUint32(24, bytes.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + bytes.length;
  });
  const centralSize = central.reduce((acc, c) => acc + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: mimeType });
}

async function wrapHwpxInZip(hwpxBlob, hwpxFileName) {
  const hwpxBytes = new Uint8Array(await hwpxBlob.arrayBuffer());
  const guide = [
    "[한글 시험지 열기 방법]",
    "",
    `1. 이 압축 파일 안의 '${hwpxFileName}' 파일을 꺼내 주세요.`,
    "   - Windows: 압축 파일을 마우스 오른쪽 클릭 > [압축 풀기] (또는 반디집·알집 등으로 풀기)",
    "   - Mac: 압축 파일을 더블클릭",
    "2. 꺼낸 .hwpx 파일을 한글(한컴오피스 2014 이상)에서 엽니다.",
    "",
    "※ Claude 아티팩트는 보안상 .hwpx 파일을 직접 저장할 수 없어 압축 파일로 내려받습니다.",
    "※ 한글이 없으면 한컴독스(웹)나 한글 뷰어로도 열 수 있습니다.",
    "",
  ].join("\r\n");
  return packZipStored(
    [
      { name: hwpxFileName, data: hwpxBytes },
      { name: "열기_방법_안내.txt", data: "\uFEFF" + guide },
    ],
    "application/zip",
    true
  );
}

async function buildExamHwpxBlob({ items, examTitle, includeSolution = false, paperKey = "A4" }) {
  if (!Array.isArray(items) || items.length === 0) throw new Error("장바구니에 문항이 없습니다.");
  if (typeof DecompressionStream === "undefined") {
    throw new Error("이 브라우저는 HWPX 생성을 지원하지 않습니다. 최신 Chrome/Edge에서 실행해 주세요.");
  }
  const paper = HWPX_PAPERS[paperKey] || HWPX_PAPERS.A4;
  const title = examTitle || "영어 실전 모의고사";
  const headerXml = await inflateGzipBase64(HWPX_HEADER_GZ_B64);
  const sectionXml = buildHwpxSectionXml({ items, examTitle: title, includeSolution, paper });
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(sectionXml, "application/xml");
    if (doc.getElementsByTagName("parsererror").length > 0) {
      throw new Error("시험지 XML 조립 중 오류가 발생했습니다. 특수문자가 포함된 문항을 확인해 주세요.");
    }
  }
  const previewText = items.map((it, idx) => `${idx + 1}. ${it.result?.question || ""}`).join("\r\n").slice(0, 1000);
  return packZipStored(
    [
      { name: "mimetype", data: "application/hwp+zip" },
      { name: "version.xml", data: HWPX_STATIC_FILES["version.xml"] },
      { name: "Contents/header.xml", data: headerXml },
      { name: "Contents/section0.xml", data: sectionXml },
      { name: "Preview/PrvText.txt", data: previewText },
      { name: "settings.xml", data: HWPX_STATIC_FILES["settings.xml"] },
      { name: "META-INF/container.rdf", data: HWPX_STATIC_FILES["META-INF/container.rdf"] },
      { name: "Contents/content.hpf", data: buildHwpxContentHpf(title) },
      { name: "META-INF/container.xml", data: HWPX_STATIC_FILES["META-INF/container.xml"] },
      { name: "META-INF/manifest.xml", data: HWPX_STATIC_FILES["META-INF/manifest.xml"] },
    ],
    "application/hwp+zip"
  );
}

/* ═══ 원안지 양식 키트 (exam-paper-generator 스킬의 실제 원안지에서 추출) — 손으로 수정하지 마세요 ═══ */
const HWPX_WONANJI_KITS = {"영어II": {"label": "원안지 양식 · 영어II(2학년)", "original": {"school": "심인고", "school_full": "심인고등학교", "grade": "2학년", "semester": "2학기", "exam_name": "중간고사", "subject": "영어II", "total_pages": "7"}, "anchors": {"plain_choice5": {"stem": 5, "passage": 6, "gloss": 7, "spacer_before": 8, "choices": [9, 10, 11, 12, 13], "spacer_after": 14}, "embedded_underline": {"stem": 41, "passage": 42}, "marker_passage": {"stem": 116, "passage": 117, "gloss": 118}, "ab_table": {"stem": 112, "passage": 113, "gloss": 114, "table_para": 115}, "order_choices": {"stem": 121, "boxed_passage": 123, "abc_paras": [124, 125, 126], "choice_lines": [128, 129, 130]}, "insertion": {"stem": 145, "given_box": 147, "passage": 148, "gloss": 149}}, "introIdx": [0, 1, 2, 3, 4], "footerIdx": [271, 272], "boxed1x1": 147, "paraIdx": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 41, 42, 112, 113, 114, 115, 116, 117, 118, 121, 123, 124, 125, 126, 128, 129, 130, 145, 147, 148, 149, 271, 272], "headerGz": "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", "sectionGz": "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", "static": {"version.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><hv:HCFVersion xmlns:hv=\"http://www.hancom.co.kr/hwpml/2011/version\" tagetApplication=\"WORDPROCESSOR\" major=\"5\" minor=\"1\" micro=\"1\" buildNumber=\"0\" os=\"1\" xmlVersion=\"1.5\" application=\"Hancom Office Hangul\" appVersion=\"13, 0, 0, 564 WIN32LEWindows_10\"/>", "settings.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><ha:HWPApplicationSetting xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\"><ha:CaretPosition listIDRef=\"0\" paraIDRef=\"25\" pos=\"23\"/><config:config-item-set name=\"PrintInfo\"><config:config-item name=\"PrintAutoFootNote\" type=\"boolean\">false</config:config-item><config:config-item name=\"PrintAutoHeadNote\" type=\"boolean\">false</config:config-item><config:config-item name=\"PrintMethod\" type=\"short\">1</config:config-item><config:config-item name=\"OverlapSize\" type=\"short\">0</config:config-item><config:config-item name=\"PrintCropMark\" type=\"short\">0</config:config-item><config:config-item name=\"BinderHoleType\" type=\"short\">0</config:config-item><config:config-item name=\"ZoomX\" type=\"short\">100</config:config-item><config:config-item name=\"ZoomY\" type=\"short\">100</config:config-item></config:config-item-set></ha:HWPApplicationSetting>", "META-INF/container.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><ocf:container xmlns:ocf=\"urn:oasis:names:tc:opendocument:xmlns:container\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\"><ocf:rootfiles><ocf:rootfile full-path=\"Contents/content.hpf\" media-type=\"application/hwpml-package+xml\"/><ocf:rootfile full-path=\"Preview/PrvText.txt\" media-type=\"text/plain\"/><ocf:rootfile full-path=\"META-INF/container.rdf\" media-type=\"application/rdf+xml\"/></ocf:rootfiles></ocf:container>", "META-INF/container.rdf": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\"><ns0:hasPart xmlns:ns0=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#\" rdf:resource=\"Contents/header.xml\"/></rdf:Description><rdf:Description rdf:about=\"Contents/header.xml\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile\"/></rdf:Description><rdf:Description rdf:about=\"\"><ns0:hasPart xmlns:ns0=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#\" rdf:resource=\"Contents/section0.xml\"/></rdf:Description><rdf:Description rdf:about=\"Contents/section0.xml\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile\"/></rdf:Description><rdf:Description rdf:about=\"\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document\"/></rdf:Description></rdf:RDF>", "META-INF/manifest.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><odf:manifest xmlns:odf=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\"/>", "Contents/masterpage0.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><masterPage xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:hp=\"http://www.hancom.co.kr/hwpml/2011/paragraph\" xmlns:hp10=\"http://www.hancom.co.kr/hwpml/2016/paragraph\" xmlns:hs=\"http://www.hancom.co.kr/hwpml/2011/section\" xmlns:hc=\"http://www.hancom.co.kr/hwpml/2011/core\" xmlns:hh=\"http://www.hancom.co.kr/hwpml/2011/head\" xmlns:hhs=\"http://www.hancom.co.kr/hwpml/2011/history\" xmlns:hm=\"http://www.hancom.co.kr/hwpml/2011/master-page\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf/\" xmlns:ooxmlchart=\"http://www.hancom.co.kr/hwpml/2016/ooxmlchart\" xmlns:hwpunitchar=\"http://www.hancom.co.kr/hwpml/2016/HwpUnitChar\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\" id=\"masterpage0\" type=\"LAST_PAGE\" pageNumber=\"0\" pageDuplicate=\"0\" pageFront=\"0\"><hp:subList id=\"\" textDirection=\"HORIZONTAL\" lineWrap=\"BREAK\" vertAlign=\"TOP\" linkListIDRef=\"0\" linkListNextIDRef=\"0\" textWidth=\"67184\" textHeight=\"89292\" hasTextRef=\"0\" hasNumRef=\"0\"><hp:p id=\"0\" paraPrIDRef=\"17\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\"><hp:run charPrIDRef=\"6\"/><hp:linesegarray><hp:lineseg textpos=\"0\" vertpos=\"0\" vertsize=\"1100\" textheight=\"1100\" baseline=\"935\" spacing=\"552\" horzpos=\"500\" horzsize=\"66184\" flags=\"393216\"/></hp:linesegarray></hp:p></hp:subList></masterPage>", "Contents/content.hpf": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><opf:package xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:hp=\"http://www.hancom.co.kr/hwpml/2011/paragraph\" xmlns:hp10=\"http://www.hancom.co.kr/hwpml/2016/paragraph\" xmlns:hs=\"http://www.hancom.co.kr/hwpml/2011/section\" xmlns:hc=\"http://www.hancom.co.kr/hwpml/2011/core\" xmlns:hh=\"http://www.hancom.co.kr/hwpml/2011/head\" xmlns:hhs=\"http://www.hancom.co.kr/hwpml/2011/history\" xmlns:hm=\"http://www.hancom.co.kr/hwpml/2011/master-page\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf/\" xmlns:ooxmlchart=\"http://www.hancom.co.kr/hwpml/2016/ooxmlchart\" xmlns:hwpunitchar=\"http://www.hancom.co.kr/hwpml/2016/HwpUnitChar\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\" version=\"\" unique-identifier=\"\" id=\"\"><opf:metadata><opf:title>1</opf:title><opf:language>ko</opf:language><opf:meta name=\"creator\" content=\"text\"/><opf:meta name=\"subject\" content=\"text\"/><opf:meta name=\"description\" content=\"text\"/><opf:meta name=\"lastsaveby\" content=\"text\">user</opf:meta><opf:meta name=\"CreatedDate\" content=\"text\">2004-05-02T16:11:39Z</opf:meta><opf:meta name=\"ModifiedDate\" content=\"text\">2026-08-28T00:41:45Z</opf:meta><opf:meta name=\"date\" content=\"text\">2004년 5월 3일 월요일 오전 1:11:39</opf:meta><opf:meta name=\"keyword\" content=\"text\"/></opf:metadata><opf:manifest><opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/><opf:item id=\"masterpage0\" href=\"Contents/masterpage0.xml\" media-type=\"application/xml\"/><opf:item id=\"image2\" href=\"BinData/image2.bmp\" media-type=\"image/bmp\" isEmbeded=\"1\"/><opf:item id=\"section0\" href=\"Contents/section0.xml\" media-type=\"application/xml\"/><opf:item id=\"settings\" href=\"settings.xml\" media-type=\"application/xml\"/></opf:manifest><opf:spine><opf:itemref idref=\"header\" linear=\"yes\"/><opf:itemref idref=\"section0\" linear=\"yes\"/></opf:spine></opf:package>", "Preview/PrvText.txt": "CSAT 문항 제작 엔진 원안지"}, "binGz": {"BinData/image2.bmp": "H4sIAAAAAAAC/+1c51aqy5a9/Q79AP2jf/QT9AP0/36HfhMToiiKAiKoGMActjnnnDbmLJhFFLNIEHTeWYWi6D7hdotyexzGqHH2cW+wqG/WWnPNNav+67+9//M3+fpPjv/gqOf4d45/+du//e3lNfqv4fHywie+np6e5Pjr9dcrnl8Coz5/AGfuC7hOTnBzfQ3v/T0eAgE8PT7+k30XIBB44LxD8Tk/jmAohPt7L+7u7uDxeBDw+/DInyGOY8Uj5xYgHl5GKBT8ltgmfuP59R3GJm2orq1HZUU5mht/YHCgDwu2Wezt7uDCfQa/7/6fAq9+PvbF5XW4j3eev1187aUbjxfrWw709A2hpaUVXZ0dmJmegH1rA2cuJ+OEJ65ixCPnfHvvw+7BMX7a5jAzMwPb7Cw219fgPD7E9dUl45r/y/ba5a0Xrb2jyMzKRWJSMhITE5GclIT0tDTkarJRWGDCj7pqLMxO4MF7F/d49QSB8tpWdDdVIeC9jiusXt3eY5hxwVhYgtS0dCQlJ0OhSEF2lhqmfANqq8oxPtyP89OjuMgPIn6KWDY08RPmUis0mhxkZ2dDw5Gfp4eltBhtLY2Ym5nknI/xGOM5B7mGfePzSM/MRmqqAlptDtJUmRKzCQkJciRyKFKSUV5sxMWxPe7x+sDvVFbfC61GjZ3VGS56fMQqr/8Bk3Or0BoKkcS48LK+b9c5JTkJWZkqjPY2weu5+vY53/sCGPu5hFy96ZdzTkpKhJK4ydVkobm2HLcXzpjmNNeNDzqTlWuViGKjDlurNqxubKG1sw86QwGSUxThtUxMgKUoD1eu3fjnrxyWlhGkKlLR9aMSId/354QQk6r90IViay33vgLmgjxYKqqhVmchVZnG9U2KwsGPciOuL06+fc5bBycoLKtiHkhBcnJyVBx7v9eUjGkHq5Mxiw+CPw/+3GBeykQS8dhUXQb/7bnMAaHQI+NBAI6dfSwtLWN1ZQmnx/t8U/zXXg8cxTVdMh6UcA9+d04Q++fi5h6NHQNc6wwokxJgG+2Gn9zKzzV2uS8xM7eI2oYmFBYWocxsxurcJEIPvm+d963Xj47BSaSqsuScB3vbsUIczC8soq13GHqDEUpVBvEaxnBGajKc9sVPj68PwSD2j11o6upHulqDBO4ZET+Nuhz093RidGQEy4tzODo8gMvlwtXlBW5ubsL1VpzVr4FAELe3t3y2D6/8lVuqsKxBxixddia2Fie/bd7it17fedE9NIW0TI18tuLZz433fsBjPGmJQcarNcchDIUW4iMJOekJ2F6di8JiMBiC++IaiysbGB8bw4FjE6Hgw6fXenvHZ7DUNEq+L2K8GO9ju6i3FAoF0pRKFBcaUV1Vgdnxfjz47uIq7zuYr1rbOnG0s4kn6iuyfvQ9wlBULvdhZpoCU4MdeAz6vy1GdQ9PIz0jJ7K+Ig4tzw5FzemRD+bm1oPLi3MEHwLfXmOdXt6ivr0PKanpcs5qRQI2lqbFTL9cQzs6vUBn7xAqq6pRWVkJi7UCurw86HQ65OTkIiNTDSU5VVLSK6dKTUlCS105+cJZXMVXBzlhkaUaEwMd8HnCWoDr2o/c/GKJVyVr797WeuoaV1+2viHqqDJW8v/X911QZefJuJrE+aSnKVFZWgDn3mZU/f/AeLawvoPB/j64Tw74/u/jXdceH3pHZzhv7WuuZ05YWxgnmEPvcnVIashCP45VDguQD1xcXePgyIm1jQ0sLS6Roy5idXUF8/zzyOg4Orq6YSoqQzJrFsEVDLmZMh88fXGcEksg+hjX1zfU+D6uyZ7TDVNpNeoqiuF27srnvH92hyydSa6zqLdbuc/ur1xfo6X5/LCT8x/t7ZKb3mPr8AxVNQ0yLtTWVKOvuwM7W6sIvNOyBV5nVuwoNpdgfnKIMfZ7uGsg+IjRn6tQ5+TJ/f4Sr3LTFbCv2aLiq3gSZ4zDE5MzsK8vIxiIzZwDDyHJX4fHZ1D/oxF11dXo7e7EzOQ4HI4tuJzHrAHc6BqcIJ9WS34g8Op0rHy5/i541OrWPrq7e7G/tRzFj8RMtvdPkGUoIffWYGtphpwwgG3nFTJz8iN4bSCWr10HXxOb7v3oGhhHhcWCkf5uHOxuw31+hvPzc1xcXMBzd/v8HZ4+1OLL9gPo881oqirD9fnxt+D1lHqRwVwZwaqIVWlKBVpqrbg8O/qoL5G/1jd3ob2xRv79Z/NvH/uU86tbKCmvhiozCykpKXymydTQUpGlzoDRaIC1rAQNDQ0oMDO+pqTKeSsVyehrqcOj//ZL1+/OG2AvYwyZ1Ic7flRR3zt9fcZcmoXNXShUuchSpWKivx3++zus7Z8jI0sv5y14eHVZAdxHji/bX9NL29BoDVClK1FRWogj+8ofajzifXPru8jWGaHPUsEhYtlT6FvwWkTNLYk1VjbxUG4pwdhQr9SGflVLXbGWbGGvyaDXYsU2Ri4U+NT6xHl+DWtNM/tYil/raFIrSJTc9X3PoIbP3X/1tZrgsfsG5opGyaNy1WmsU8b46MN1lZ/NjmHmrqRkJVKTE9DZWIm7m3Os7J4Rr7pnvCbCWmSQfPGrXofuO+QXWaU+kcI1bKWOHri//IOcF8TQ9JLUaxTkiuPsFzx4b/E9vVcvzk7PcH15CR95S5Day2/Fzes7n4wnaemZqDHrcHvl/pR674X3ifi6d3hEHW2VYyUylpdXMEjeWlFdi9IyC/KorakyMiVuhTarz1ZjYWaQQe1z9Qo/9aib2zuplwmPzT29H6Hgq49ic88JTX5JJMZPsq56evDKv7v3B9E2OIuEJGrZ/Pv6ihJq7EdY2nERr9pI/6WsQIcjx9rX1Su+J5RWN8netpiDUavG7vpcRLsW2vbVjQcr23Y0NraSN3TRo+GgPtuPlDRVuF9gNeHm3Bn3WvcFe7W1rb1IUaZDwXk7lkb+V3XXI9dGeJQ8Xh9cYq9QJ/H5fPyZ/xkPj7+bm86vbqkZTso+rehbDLSxxvZ97n4XGo5934n27n7U1jWgpLQU9TVVmP85idOTQ9ZZPvxc2YIiI4y9dOJ1eqiTNV+Y19/eB1DbMSz1QRH/K0pNuHA6MLd5FNaVn/FaasrFoX01djGJ3yPINQ0yXwqPlYdxv7KhU/aEIlyqrQHe2wtZO2zuHKG8polaUVpkjnqtBppcLRKf32PKUeFkbyPu/Dof+KvI13VtSFIo5bxbK4xcg8A/tHYeemn2Do8xOWNDZ08vrNZK+lVq0NvTg2nWVJtrq+wF7LMGcMu45vHcyZgv1vzFI3ZBD4zoxyiUKskLTLpsXBxtRuK18MO9jYP/F63ilB7G9U07Wtm/yM7Rk/eloYq8aWpiDC38WUJimEOrUlMwPdwldXYxV+HDKG/qiWguFub9U+b993gtNubIWi0W2oWIB0JnWWJ+WlpcwK5jmzXIOSrrBF4VrzG+UI/j3Q1ZT9czHon8KWsHjsSkpA+8TJ2WDPvKbIT7fIW/0UPfmOi9iHHH4Wd8+724Jt53SG20uJy9maTwPsvLUuL++oT7krHScx/5POE5C4WCH+Kik+8fHp9GqbWKfiuN9P+8rEEya2V1hgoG+mpKiovQUFeL9vY2DPR1Y37Ohvn5eaytLGOX/sEp2xL0xmLJwUTs0mZnsP6ewgG5hGNnl89nGSvLi2FPTij4KbxJ4K9/ZAZqjU72UrMyM6DO1kTq1CyVEmMDXdi227GwuIipmVkYy6oj36+0QA/nzhoW7U6o6DWTWOH7igzZ2NtY/NRnHCJYD6il9Y9MoMRSQZ+QDtrcXJiLTGhq/sFepZlzTn7DSfKwu7HEftAVxqdtaG5uIRdoRAP1mbLyCuTq9EhRpEb2npLvWSb/CgUDMcbpI9yX11hZ30T/wDA6Ojrk6O7qknrR4b6DfWPPL+OSqHcd7D0VlFTKHBfW6RMxNdyNmZ8/0TcwFPm8yZEBXJw5+TmhyF4XPerO/jFkabSRXPRbQ3qBmOdTqQuIeCb8YRqNBnq9DkVFhbI3rHjOV2JkstatrrSiuKQMBexx52q10Glz0dNcg9vLs0+LV5f023UMTEod7eXZiblmiN9fUYamJvbYi0uRQ2yI+SoZp97jdVnyV90rXvM+H69H54zt1Y1SY0l841sSuUj43MI+ocQIXg3M963NDex1D2F4eBiz01M4pNZ1cXGJI6cL0/QP6E3k6S8Y57x/jrTHTNN80fq3947R2NaNvHwT0ukFULKfKUYavaQaehwrLMWYnxmD5+byA2YFXrcOXDAWWaL0L6EzZRFP6SpV5PMMuVnYXJqN7D/xUaeXd2ho64OacVWtVkdGpcUs9/LbYa2olHv67b8TI5NDzDv5Hd5Fb0bkLqkbvMlfhTlpcB3aP41nie/hZpytbuyJaGkv+6WsxEy9x/DO15b4LXhdpWam1RvkmmWwLlWkKqP09fdD5DYZG1TpUGdmIo9xoZ36nJ+eQdETc1/fwkLPbkLSqx9uvKeBNYMndv4A+yFzea3sy7/3h70MEdMM2mzYJgbpJY6eS5BJcX3XSY9B6SteRZ2Rlhb1jMTP8jQq8htbVC4OscbyUIu4ZO/qklrEy7gnP/V6vVFDnMEQPaPLq6uof3vBsU/uu0hPls1mQ0NLJ73FxawNlB++i0qZiuGuH6wjrj5dU9k5drOnWvrGZ0nMqtJgMubDTP9SQWEhfXjpUfP5SryKPtDV8zq72QvYtO/ANjcv16xvcAzW8koUcZ6aXH3Unnobh3Mz0+E535Ofd3l3j/L69ii8DrZWSQ9XTHTCs2tqGM1ISnnVNVOSE2HM08JUwLVNU7+JVVxDfRYOHavRfhcG2FXHEfIKSiJ4TRV927kR9AzPIitHJ/VvfY4ak+QIdzeXfyquif3bP7sOk8kkR15ePkrNBejtasPhzlZYQwr9WmMT7/XQs7Ht2ENr9wAKiopRZMrHUF8XTo52WfcEPt1rIfad8DL2Tswzxr7uEx3111XbuORAoq7cOzqFvqT2W/D6e7qMX9YaHllnnLrPsUO+P7+0yvMvg+zN1pFL6WRcHu2g5hLwfjlehW49NLOM5LTM51iQBJM+B5uLM5J/BPkdtveP6cuofa0ZOSZ6GhF6nu/v4dVlt8nnKGrRS/b0vOzh/CPnDuT5LOp9a2sbMm4K/UhvLJI5LIVzLSk0YHZiGKfOA9aEXlkTCszcUWfY2jlkbm7nflMhn3lhW/Q8qYl9dt9NfJzA6N6hU/or5+bmMDw6gQyN8TnHpKK1vhLnb7wg59ceGCua4wKvcv704tv3jrivB2UNkZwS9jiLnKrjWYfB7hb2iQ7kWSfpiXnjJf5KvArtp6K599mDkwCzIRc76wtyr73N1evU3Qzse7zUUvWlevLYiz+F18+sCcUZhxX2MasbmqmvZsncJM+7lBTg5+Qoz5AdwLF/gL7hCejyCyP1RCo52GhPC4K+25icFZld3oTJbOEzVki+rKKXSSF9YsxT1NMmR/qxvbUJt+uIXryHuMHrk+wb+2Fb3kBhaYX0CP2qvs2gt7GrpZZ99uMPOtFX4tXFOqewquX5mSaivaESnuvzD9/JzfWtbuyiJhz+PhZDRlT/6oF4Xdo6gM5ojhle3/qBjlxutNMnnkXNM0H2YBORw5rQailDUUkpPZvqKB6uId9amh5mjff5Nev51R2qmruhJPcXvtu39Z7YTxmMrwZDnuQzrXVWeK7O4wavonZZp7dZ+BqFLiB6wNqcLJSUlHCUksPqpD4pMKjXZJDfibMD/j/Ea39TBf0Qnx8bzq48KKnriHDWGmsRTg93ouK94IEHrnOUVjUSr+E51Zhzo+KrwOvi5j60+UURjh4rvL7M6ZI8YWR6gf67/De1TZKMbzlZmSjj+Uer1coz3hUY7utkj/AkJp5dGZ+WNtDb14fe3l40t7bLvnBmds4HPb1El4ErtxNuYjy/vOn15yYdjlkTfDVePYJr0y8qzo2IdTPnazE3xTxFn5vTeYLxn4uRZ6pUJGG8v+2D7/0DXjl6Gizw3X/++d4b9gUbu0fDe0j0JqhrdzTV4YC1zC174nd3HhzQvydiWcazB1b4IIY76zjv+6iac2FjD7k8PxkrvAreKbCxsb2LsfEJDA0N8ez7FNq7+ujP1UXlr7pyM3a31+WZmLNTF71wNzE7F/8k72J4iOgX1ze31CVPYFtcQc2PZuI2l+cHFTAZtFJb8fs92HNdQG141RCKjVocbi9j2XHypXi9Zl+osXMICfTdKBivelvrcCfzZpjjn7CnZalrlc9UIThVbwu9LDffhldRT80ubz37yMO/S8X8VVxoQm11FeobfqC41MIeYXakX1Sg5xpuLkbxmAD127lVB3LyCmKC1yD3wxbrgcr6ZtYDucy9aVLLzWQfKTsrO6whPj/7NPY+6yrLMDE2gunpaTlmZ6ZxuGfn5/i/7FyG6Lvecr+fnJ7i+PCQPZIz4ton+W5z7wTr11euWMg13V2f/4BXkzYL9lVbzM5y3NLz2tIzgkRFmvx9BXp6cZdn6bn30l8UxMTcGtKzw/7GbPqe5ycHPvixvxKvePYBNnUO0qeiitLYRW5NftbZBQbFPHLpb7RNDHzQX2OJV1G/Ci++6F8mPnsFf2v8Xl+szKSFk33w7zx3GCBf7JlYoCb8utZC56uxFEmf68o7PmDKjS1e/fQCjttWqGXoo9bKkMueob4gSscsNxvoY9n8cBfGV+P1SXqrPGjuGmCdki31/fc4kD4c8nDbpOgV3P1Cgw7BxjMROXpTTPB64r6S8yuj972srCwySumLMhcXo7CoCAXUinX6PPa5eC6e/VhR97zMX+gyVfRAnR5sf9sdFD7miMGpBajoZ5H9ZHKEnGze1VBXxfOZa9J/Nja/9dzPDWPEyDUX8Y4qTczqgMOzS9Q2d/KuEXWUdzjxpUfLc2RFRj3140k8+L0fsOO6umFtQy7+rMWI93XUlETOpMVMg2Oe2nLso4PauuhxvGDCarWgq61ZnnkNPvh/iXdxr1LPCM9SZmpez/kRr86t2c/jiIwFPr9fegvF8Aq/ITXtn/NL9CcMSm9CjfD2sa4V9W0x/5ufn48CoxGN9TVYX/wZsx7hn3ndB3i+aGpO+g/r6NfpaG/F0sIc+SLPlbLXJ/xCFvZtXnx5shdIvG4u8mzn0wNiqRHsH5/Kc5xm+ht0eQbyLLW8z6mAPbnmhhreRbL4rE89RT13L3n71PyaPFvw1jPRVl0M793VF92N8SjvQnjBhZ9ezrCf6uk3fctLGzswmsuj/BPpPJd6sm2LmZf85PwGXX0jvG8mn7qhMqIfpbPXajToWTfWY3V5ATv0RF1fumPqF/qzeUz4JYVPRJyH8rLX/HK/xzGxKvJHGuv0yPrxezRWW8MehxjnBBFnb8gL9w4O5R05ExOT8r68HYcdV+env/Sx3TO+zdHjm2+2Mi6H91iy6NXy3oSpoQ6eS/Qg3l5CF1i376O0sj6CmYTnnk6dtZhnO2NzBuXK40cr6wTBX15wKnLZiy9TjBryrZsY34n0GXnt7OKW32VY6ggJz/xFq8lEd1sje86bMfU5/VYs8DOPvb3H40NME2e21nZgYH9I9D1fdOaKUjNmJ0d45tAVd3eZirV2OOl5tdTQ/xj27wmuY6LvoLerBc59e8zuqds/vUEZ90gOvV/VlRa00Ks3OjyIqampyNhkbI3HPf4eG0LbrmLfOJv3JxQV5KOd3r215XnckCd8hj8XMfHzPaJ7dJ73/dHHyXv26qorME095vhgV96l8/T0GJd3k63vn5IHWKHXaVFVYcVQfw+2N1ap3V7G9H5CH7ns2ZmbmraTd3heSE95gDEhfLYj+HzeIL7v0H17Xs9NjuA8Zh/BfSq14lDc3/8r7tf04PiY5+d57+sNvXIPXP94vx9a4MZF3Mi7qogbP/VyGRP+upf9r9f/w9ffAU4jH7v2YAAA"}}, "공통영어2": {"label": "원안지 양식 · 공통영어2(1학년)", "original": {"school": "심인고", "school_full": "심인고등학교", "grade": "1학년", "semester": "2학기", "exam_name": "기말고사", "subject": "공통영어2", "total_pages": "8"}, "anchors": {"plain_choice5": {"stem": 156, "passage": 157, "gloss": 158, "spacer_before": 160, "choices": [161, 162, 163, 164, 165], "spacer_after": 166}, "embedded_underline": {"stem": 32, "passage": 33}, "marker_passage": {"stem": 53, "passage": 54, "gloss": 55}, "ab_table": {"stem": 62, "passage": 63, "gloss": 63, "table_para": 64}, "abc_table": {"stem": 34, "passage": 35, "table_para": 36}, "order_choices": {"stem": 100, "boxed_passage": 102, "abc_paras": [104, 105, 106], "choice_lines": [110, 111, 112]}, "insertion": {"stem": 128, "given_box": 129, "passage": 130, "gloss": 131}}, "introIdx": [0, 1, 2, 3, 4], "footerIdx": [361, 362], "boxed1x1": 129, "paraIdx": [0, 1, 2, 3, 4, 32, 33, 34, 35, 36, 53, 54, 55, 62, 63, 64, 100, 102, 104, 105, 106, 110, 111, 112, 128, 129, 130, 131, 156, 157, 158, 160, 161, 162, 163, 164, 165, 166, 361, 362], "headerGz": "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", "sectionGz": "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", "static": {"version.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><hv:HCFVersion xmlns:hv=\"http://www.hancom.co.kr/hwpml/2011/version\" tagetApplication=\"WORDPROCESSOR\" major=\"5\" minor=\"1\" micro=\"1\" buildNumber=\"0\" os=\"1\" xmlVersion=\"1.5\" application=\"Hancom Office Hangul\" appVersion=\"13, 0, 0, 564 WIN32LEWindows_10\"/>", "settings.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><ha:HWPApplicationSetting xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\"><ha:CaretPosition listIDRef=\"0\" paraIDRef=\"170\" pos=\"0\"/><config:config-item-set name=\"PrintInfo\"><config:config-item name=\"PrintAutoFootNote\" type=\"boolean\">false</config:config-item><config:config-item name=\"PrintAutoHeadNote\" type=\"boolean\">false</config:config-item><config:config-item name=\"PrintMethod\" type=\"short\">1</config:config-item><config:config-item name=\"OverlapSize\" type=\"short\">0</config:config-item><config:config-item name=\"PrintCropMark\" type=\"short\">0</config:config-item><config:config-item name=\"BinderHoleType\" type=\"short\">0</config:config-item><config:config-item name=\"ZoomX\" type=\"short\">100</config:config-item><config:config-item name=\"ZoomY\" type=\"short\">100</config:config-item></config:config-item-set></ha:HWPApplicationSetting>", "META-INF/container.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><ocf:container xmlns:ocf=\"urn:oasis:names:tc:opendocument:xmlns:container\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\"><ocf:rootfiles><ocf:rootfile full-path=\"Contents/content.hpf\" media-type=\"application/hwpml-package+xml\"/><ocf:rootfile full-path=\"Preview/PrvText.txt\" media-type=\"text/plain\"/><ocf:rootfile full-path=\"META-INF/container.rdf\" media-type=\"application/rdf+xml\"/></ocf:rootfiles></ocf:container>", "META-INF/container.rdf": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\"><ns0:hasPart xmlns:ns0=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#\" rdf:resource=\"Contents/header.xml\"/></rdf:Description><rdf:Description rdf:about=\"Contents/header.xml\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile\"/></rdf:Description><rdf:Description rdf:about=\"\"><ns0:hasPart xmlns:ns0=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#\" rdf:resource=\"Contents/section0.xml\"/></rdf:Description><rdf:Description rdf:about=\"Contents/section0.xml\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile\"/></rdf:Description><rdf:Description rdf:about=\"\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document\"/></rdf:Description></rdf:RDF>", "META-INF/manifest.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><odf:manifest xmlns:odf=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\"/>", "Contents/masterpage0.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><masterPage xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:hp=\"http://www.hancom.co.kr/hwpml/2011/paragraph\" xmlns:hp10=\"http://www.hancom.co.kr/hwpml/2016/paragraph\" xmlns:hs=\"http://www.hancom.co.kr/hwpml/2011/section\" xmlns:hc=\"http://www.hancom.co.kr/hwpml/2011/core\" xmlns:hh=\"http://www.hancom.co.kr/hwpml/2011/head\" xmlns:hhs=\"http://www.hancom.co.kr/hwpml/2011/history\" xmlns:hm=\"http://www.hancom.co.kr/hwpml/2011/master-page\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf/\" xmlns:ooxmlchart=\"http://www.hancom.co.kr/hwpml/2016/ooxmlchart\" xmlns:hwpunitchar=\"http://www.hancom.co.kr/hwpml/2016/HwpUnitChar\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\" id=\"masterpage0\" type=\"LAST_PAGE\" pageNumber=\"0\" pageDuplicate=\"0\" pageFront=\"0\"><hp:subList id=\"\" textDirection=\"HORIZONTAL\" lineWrap=\"BREAK\" vertAlign=\"TOP\" linkListIDRef=\"0\" linkListNextIDRef=\"0\" textWidth=\"67184\" textHeight=\"89292\" hasTextRef=\"0\" hasNumRef=\"0\"><hp:p id=\"0\" paraPrIDRef=\"17\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\"><hp:run charPrIDRef=\"9\"/><hp:linesegarray><hp:lineseg textpos=\"0\" vertpos=\"0\" vertsize=\"1100\" textheight=\"1100\" baseline=\"935\" spacing=\"552\" horzpos=\"500\" horzsize=\"66184\" flags=\"393216\"/></hp:linesegarray></hp:p></hp:subList></masterPage>", "Contents/content.hpf": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><opf:package xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:hp=\"http://www.hancom.co.kr/hwpml/2011/paragraph\" xmlns:hp10=\"http://www.hancom.co.kr/hwpml/2016/paragraph\" xmlns:hs=\"http://www.hancom.co.kr/hwpml/2011/section\" xmlns:hc=\"http://www.hancom.co.kr/hwpml/2011/core\" xmlns:hh=\"http://www.hancom.co.kr/hwpml/2011/head\" xmlns:hhs=\"http://www.hancom.co.kr/hwpml/2011/history\" xmlns:hm=\"http://www.hancom.co.kr/hwpml/2011/master-page\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf/\" xmlns:ooxmlchart=\"http://www.hancom.co.kr/hwpml/2016/ooxmlchart\" xmlns:hwpunitchar=\"http://www.hancom.co.kr/hwpml/2016/HwpUnitChar\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\" version=\"\" unique-identifier=\"\" id=\"\"><opf:metadata><opf:title>1</opf:title><opf:language>ko</opf:language><opf:meta name=\"creator\" content=\"text\"/><opf:meta name=\"subject\" content=\"text\"/><opf:meta name=\"description\" content=\"text\"/><opf:meta name=\"lastsaveby\" content=\"text\">user</opf:meta><opf:meta name=\"CreatedDate\" content=\"text\">2004-05-02T16:11:39Z</opf:meta><opf:meta name=\"ModifiedDate\" content=\"text\">2026-08-28T05:41:20Z</opf:meta><opf:meta name=\"date\" content=\"text\">2004년 5월 3일 월요일 오전 1:11:39</opf:meta><opf:meta name=\"keyword\" content=\"text\"/></opf:metadata><opf:manifest><opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/><opf:item id=\"masterpage0\" href=\"Contents/masterpage0.xml\" media-type=\"application/xml\"/><opf:item id=\"image1\" href=\"BinData/image1.bmp\" media-type=\"image/bmp\" isEmbeded=\"1\"/><opf:item id=\"section0\" href=\"Contents/section0.xml\" media-type=\"application/xml\"/><opf:item id=\"settings\" href=\"settings.xml\" media-type=\"application/xml\"/></opf:manifest><opf:spine><opf:itemref idref=\"header\" linear=\"yes\"/><opf:itemref idref=\"section0\" linear=\"yes\"/></opf:spine></opf:package>", "Preview/PrvText.txt": "CSAT 문항 제작 엔진 원안지"}, "binGz": {"BinData/image1.bmp": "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"}}};

/* ═══════════════════════════════════════════════════════════════════════════
   5-C. 원안지 양식 HWPX 생성기 (v5.5)
   exam-paper-generator 스킬의 방식 그대로: 실제 원안지의 검증된 문단·표를 복제하고
   텍스트만 갈아 끼운다(글꼴·표·선택지 자동번호·정답 형광펜 재현).
   ═══════════════════════════════════════════════════════════════════════════ */
const WJ_HP = "http://www.hancom.co.kr/hwpml/2011/paragraph";
const WJ_CIRCLES = ["①", "②", "③", "④", "⑤"];
const WJ_ORDER_COMBOS = ["(A) - (B) - (C)", "(B) - (A) - (C)", "(B) - (C) - (A)", "(C) - (A) - (B)", "(C) - (B) - (A)"];
const WONANJI_PREF_STORAGE_KEY = "csat_engine_wonanji_prefs_v55";
const WONANJI_META_FIELDS = [
  { key: "school", label: "학교명", placeholder: "예: 심인고" },
  { key: "grade", label: "학년", placeholder: "예: 2학년" },
  { key: "semester", label: "학기", placeholder: "예: 1학기" },
  { key: "exam_name", label: "시험명", placeholder: "예: 중간고사" },
  { key: "subject", label: "과목명", placeholder: "예: 영어I" },
  { key: "total_pages", label: "총 쪽수(선택)", placeholder: "예: 6" },
];

async function wjGunzipBytes(b64) {
  const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function wjCleanText(str) {
  return String(str ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[\t\r\n]+/g, " ");
}

function wjKids(el, local) {
  return Array.from(el.childNodes).filter((n) => n.nodeType === 1 && n.namespaceURI === WJ_HP && n.localName === local);
}
function wjFirst(el, local) {
  return el.getElementsByTagNameNS(WJ_HP, local)[0] || null;
}
function wjEl(doc, local) {
  return doc.createElementNS(WJ_HP, `hp:${local}`);
}

function wjRenumberIds(el) {
  const nodes = [el, ...Array.from(el.getElementsByTagNameNS(WJ_HP, "*"))];
  nodes.forEach((n) => {
    if ((n.localName === "p" || n.localName === "tbl") && n.hasAttribute("id")) {
      n.setAttribute("id", String(1000000000 + Math.floor(Math.random() * 1147483647)));
    }
  });
  return el;
}

function wjClone(ctx, idx) {
  const src = ctx.paraMap.get(idx);
  if (!src) throw new Error(`원안지 키트에 ${idx}번 문단이 없습니다.`);
  return wjRenumberIds(src.cloneNode(true));
}

function wjMakeRun(doc, charPr, text, { markOpen = false, markClose = false, fwSpace = false } = {}) {
  const run = wjEl(doc, "run");
  run.setAttribute("charPrIDRef", charPr);
  const t = wjEl(doc, "t");
  if (markOpen) {
    const mb = wjEl(doc, "markpenBegin");
    mb.setAttribute("color", "#FFFF00");
    t.appendChild(mb);
  }
  if (text) t.appendChild(doc.createTextNode(wjCleanText(text)));
  if (fwSpace) t.appendChild(wjEl(doc, "fwSpace"));
  if (markClose) t.appendChild(wjEl(doc, "markpenEnd"));
  run.appendChild(t);
  return run;
}

function wjRunCharPrs(p) {
  const out = [];
  wjKids(p, "run").forEach((r) => {
    const cp = r.getAttribute("charPrIDRef");
    if (cp && !out.includes(cp)) out.push(cp);
  });
  return out;
}

function wjClearRuns(p) {
  const cps = wjRunCharPrs(p);
  wjKids(p, "run").forEach((r) => p.removeChild(r));
  return cps;
}

/** 문단 전체를 run 하나로 바꾼다(첫 run의 글자 서식 유지). */
function wjSetText(p, text) {
  const cp = wjClearRuns(p)[0] || "4";
  p.appendChild(wjMakeRun(p.ownerDocument, cp, text));
  return p;
}

/** [{text, u}] 구간을 일반/밑줄 서식으로 나눠 넣는다(밑줄 서식은 키트의 어법 지문에서 읽어 옴). */
function wjSetMixed(ctx, p, segments) {
  const cp = wjClearRuns(p)[0] || "4";
  const ucp = ctx.underlineCharPr || cp;
  segments
    .filter((s) => s.text)
    .forEach((s) => p.appendChild(wjMakeRun(p.ownerDocument, s.u ? ucp : cp, s.text)));
  return p;
}

function wjMarkAnswer(p) {
  const run = wjKids(p, "run")[0];
  const t = run && wjFirst(run, "t");
  if (!t) return p;
  const doc = p.ownerDocument;
  const mb = wjEl(doc, "markpenBegin");
  mb.setAttribute("color", "#FFFF00");
  t.insertBefore(mb, t.firstChild);
  t.appendChild(wjEl(doc, "markpenEnd"));
  return p;
}

/** 어법·어휘: ①~⑤ 뒤 후보어는 밑줄 서식, 정답 후보는 형광펜. segments: [[원형숫자 앞까지는 앞 구간, 후보어 뒤 텍스트], ...] */
function wjSetCandidates(p, lead, candidates, answerIdx) {
  const cps = wjClearRuns(p);
  const normal = cps[0] || "4";
  const under = cps[1] || normal;
  const doc = p.ownerDocument;
  let cur = lead;
  candidates.forEach(([word, after], i) => {
    const isAns = i === answerIdx;
    p.appendChild(wjMakeRun(doc, normal, cur + WJ_CIRCLES[i], { markOpen: isAns, fwSpace: true }));
    p.appendChild(wjMakeRun(doc, under, word, { markClose: isAns }));
    cur = after;
  });
  if (cur) p.appendChild(wjMakeRun(doc, normal, cur));
  return p;
}

function wjHighlightSubstring(p, needle) {
  if (!needle) return p;
  const run = wjKids(p, "run")[0];
  const t = run && wjFirst(run, "t");
  const full = t?.textContent || "";
  const at = full.indexOf(needle);
  if (at === -1) return p;
  const cp = run.getAttribute("charPrIDRef");
  const doc = p.ownerDocument;
  p.removeChild(run);
  const before = full.slice(0, at);
  const after = full.slice(at + needle.length);
  if (before) p.appendChild(wjMakeRun(doc, cp, before));
  p.appendChild(wjMakeRun(doc, cp, needle, { markOpen: true, markClose: true }));
  if (after) p.appendChild(wjMakeRun(doc, cp, after));
  return p;
}

function wjCellP(tbl, row, col) {
  const tr = wjKids(tbl, "tr")[row];
  const tc = tr && wjKids(tr, "tc")[col];
  return tc ? wjFirst(tc, "p") : null;
}
function wjSetCell(tbl, row, col, text) {
  const p = wjCellP(tbl, row, col);
  if (p) wjSetText(p, text);
}

function wjReplaceTexts(el, pairs) {
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((n) => {
    let v = n.nodeValue;
    pairs.forEach(([from, to]) => {
      if (from && v.includes(from)) v = v.split(from).join(to);
    });
    if (v !== n.nodeValue) n.nodeValue = v;
  });
}

/* ───────────── 문항 → 원안지 블록 ───────────── */
function wjPassageSegments(text) {
  const segs = [];
  const re = /\[BLANK(?:_([AB]))?\]|\[TARGET:([^\]]+)\]|\[([①②③④⑤])([^\]]*)\]|\{([①②③④⑤])\}/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segs.push({ text: text.slice(last, m.index) });
    if (m[0].startsWith("[BLANK")) {
      if (m[1]) segs.push({ text: `(${m[1]}) ` });
      segs.push({ text: " ".repeat(m[1] ? 14 : 24), u: true });
    } else if (m[2] !== undefined) segs.push({ text: m[2], u: true });
    else if (m[3]) segs.push({ text: m[3] }, { text: m[4], u: true });
    else if (m[5]) segs.push({ text: m[5] });
    last = re.lastIndex;
  }
  if (last < text.length) segs.push({ text: text.slice(last) });
  return segs;
}

function wjParseAbPairs(options) {
  if (!Array.isArray(options) || options.length !== 5) return null;
  const rows = options.map((o) => {
    const s = stripLeadingChoicePrefix(String(o));
    const m = s.match(/\(A\)\s*(.+?)\s*(?:…+|\.{2,}|-{2,}|–|—|\/)\s*\(B\)\s*(.+)$/);
    return m ? [m[1].trim(), m[2].trim()] : null;
  });
  return rows.every(Boolean) ? rows : null;
}

function wjSplitByCircleBraces(body) {
  const parts = body.split(/\{([①②③④⑤])\}/);
  if (parts.length !== 11) return null;
  const lead = parts[0].trim();
  const chunks = [];
  for (let i = 2; i < parts.length; i += 2) chunks.push(parts[i].trim());
  return { lead, chunks };
}

function wjParseUnderlineCandidates(body) {
  const re = /\[([①②③④⑤])([^\]]*)\]/g;
  const hits = [];
  let m;
  while ((m = re.exec(body)) !== null) hits.push({ start: m.index, end: re.lastIndex, word: m[2] });
  if (hits.length !== 5) return null;
  const lead = body.slice(0, hits[0].start);
  const candidates = hits.map((h, i) => [h.word, body.slice(h.end, i < 4 ? hits[i + 1].start : body.length)]);
  return { lead, candidates };
}

function wjPlainStemAndGloss(item) {
  const res = item?.result || {};
  const pts = getEffectivePoints(item);
  const cleanQ = String(res.question || "").replace(/\s*\[\d+(?:\.\d+)?점\]\s*$/, "").trim();
  const stem = `${cleanQ} [${pts}점]`;
  const { bodyText, footnoteLines } = splitPassageAndFootnotes(res.modified_passage || item?.passage || "");
  return { stem, body: flattenPassageBody(bodyText), gloss: footnoteLines.join("   ") || "" };
}

const WJ_INDENT = "    ";

function wjBuildItemBlock(ctx, item, markAnswers) {
  const A = ctx.kit.anchors;
  const res = item?.result || {};
  const type = item?.type || "";
  const opts = Array.isArray(res.options) ? res.options : [];
  const ansRaw = resolveAnswerIndex(opts, res.answer);
  const ans = markAnswers ? ansRaw : -1;
  const { stem, body, gloss } = wjPlainStemAndGloss(item);
  const out = [];
  const pushStem = (anchorKey) => out.push(wjSetText(wjClone(ctx, A[anchorKey].stem), stem));
  const pushGloss = (idx) => {
    if (gloss && idx !== undefined) out.push(wjSetText(wjClone(ctx, idx), gloss));
  };

  // 어법·어휘: 지문 속 ①~⑤ 밑줄 후보
  const cands = /\[[①②③④⑤][^\]]*\]/.test(body) ? wjParseUnderlineCandidates(body) : null;
  if (cands && A.embedded_underline) {
    pushStem("embedded_underline");
    out.push(wjSetCandidates(wjClone(ctx, A.embedded_underline.passage), WJ_INDENT + cands.lead, cands.candidates, ans));
    pushGloss(A.marker_passage?.gloss);
    return { block: out, kind: "embedded_underline" };
  }

  // 문장 삽입
  const braces = /\{[①②③④⑤]\}/.test(body) ? wjSplitByCircleBraces(body) : null;
  if (braces && type === "insertion" && A.insertion) {
    const a = A.insertion;
    pushStem("insertion");
    const box = wjClone(ctx, a.given_box);
    const cell = wjFirst(wjFirst(box, "tbl"), "p");
    if (cell) wjSetText(cell, res.insertion_sentence || "");
    out.push(box);
    const markers = WJ_CIRCLES.map((c) => `( ${c} )`);
    const text = WJ_INDENT + braces.lead + braces.chunks.map((c, i) => ` ${markers[i]} ${c}`).join("");
    const pp = wjSetText(wjClone(ctx, a.passage), text.trimEnd());
    if (ans >= 0) wjHighlightSubstring(pp, markers[ans]);
    out.push(pp);
    pushGloss(a.gloss);
    return { block: out, kind: "insertion" };
  }

  // 무관한 문장
  if (braces && A.marker_passage) {
    const a = A.marker_passage;
    pushStem("marker_passage");
    const sentences = braces.chunks;
    const text = WJ_INDENT + braces.lead + sentences.map((s, i) => ` ${WJ_CIRCLES[i]}${s}`).join("");
    const pp = wjSetText(wjClone(ctx, a.passage), text);
    if (ans >= 0) wjHighlightSubstring(pp, `${WJ_CIRCLES[ans]}${sentences[ans]}`);
    out.push(pp);
    pushGloss(a.gloss);
    return { block: out, kind: "marker_passage" };
  }

  // 글의 순서
  const ps = res.passage_structure;
  if (ps && ps.A && ps.B && ps.C && A.order_choices) {
    const a = A.order_choices;
    pushStem("order_choices");
    const boxed = wjClone(ctx, a.boxed_passage);
    const cell = wjFirst(wjFirst(boxed, "tbl"), "p");
    if (cell) wjSetText(cell, ps.intro || "");
    out.push(boxed);
    ["A", "B", "C"].forEach((k, i) => out.push(wjSetText(wjClone(ctx, a.abc_paras[i]), ` (${k}) ${ps[k]}`)));
    const combos =
      opts.length === 5 ? opts.map((o) => stripLeadingChoicePrefix(String(o)) || String(o)) : WJ_ORDER_COMBOS;
    [[0, 1], [2, 3], [4, null]].forEach(([i1, i2], line) => {
      const p = wjClone(ctx, a.choice_lines[line]);
      const cps = wjClearRuns(p);
      const cpNum = cps[0] || "4";
      const cpVal = cps[1] || cpNum;
      [i1, i2].forEach((idx, j) => {
        if (idx === null) return;
        const isAns = idx === ans;
        const lastOnLine = i2 === null || j === 1;
        p.appendChild(wjMakeRun(ctx.doc, cpNum, `${WJ_CIRCLES[idx]} `, { markOpen: isAns }));
        p.appendChild(wjMakeRun(ctx.doc, cpVal, combos[idx] + (lastOnLine ? "" : "                 "), { markClose: isAns }));
      });
      out.push(p);
    });
    return { block: out, kind: "order_choices" };
  }

  // 빈칸 (A)(B)·요약문 (A)(B)
  const abRows = wjParseAbPairs(opts);
  if (abRows && A.ab_table) {
    const a = A.ab_table;
    pushStem("ab_table");
    out.push(wjSetMixed(ctx, wjClone(ctx, a.passage), wjPassageSegments(WJ_INDENT + body)));
    if (res.summary_sentence) {
      out.push(wjSetMixed(ctx, wjClone(ctx, a.passage), wjPassageSegments(`  → ${res.summary_sentence}`)));
    }
    if (a.gloss !== a.passage) pushGloss(a.gloss);
    const tp = wjClone(ctx, a.table_para);
    const tbl = wjFirst(tp, "tbl");
    wjSetCell(tbl, 0, 1, "(A)");
    wjSetCell(tbl, 0, 3, "(B)");
    abRows.forEach(([wa, wb], i) => {
      wjSetCell(tbl, i + 1, 0, WJ_CIRCLES[i]);
      wjSetCell(tbl, i + 1, 1, wa);
      wjSetCell(tbl, i + 1, 2, "……");
      wjSetCell(tbl, i + 1, 3, wb);
      if (i === ans) {
        const cp = wjCellP(tbl, i + 1, 0);
        if (cp) wjMarkAnswer(cp);
      }
    });
    out.push(tp);
    return { block: out, kind: "ab_table" };
  }

  // 그 밖의 유형: 지문 + 5지선다 한 줄씩(선택지 번호는 원안지 자동번호)
  const a = A.plain_choice5;
  pushStem("plain_choice5");
  out.push(wjSetMixed(ctx, wjClone(ctx, a.passage), wjPassageSegments(WJ_INDENT + body)));
  if (res.summary_sentence) {
    out.push(wjSetMixed(ctx, wjClone(ctx, a.passage), wjPassageSegments(`  → ${res.summary_sentence}`)));
  }
  pushGloss(a.gloss);
  out.push(wjClone(ctx, a.spacer_before));
  const bare = opts.length > 0 && opts.every((o) => WJ_CIRCLES.includes(String(o).trim()));
  if (!bare) {
    opts.slice(0, 5).forEach((o, i) => {
      const cp = wjSetText(wjClone(ctx, a.choices[i]), stripLeadingChoicePrefix(String(o)) || String(o));
      if (i === ans) wjMarkAnswer(cp);
      out.push(cp);
    });
  }
  out.push(wjClone(ctx, a.spacer_after));
  return { block: out, kind: bare ? "plain_no_choices" : "plain_choice5" };
}

function wjHeaderPairs(kit, meta, nObj) {
  const o = kit.original;
  const pairs = [];
  const school = String(meta.school || "").trim();
  if (school) {
    const full = /고등학교$/.test(school) ? school : /고$/.test(school) ? `${school}등학교` : school;
    pairs.push([o.school_full, full], [o.school, school]);
  }
  ["grade", "semester", "exam_name", "subject"].forEach((k) => {
    const v = String(meta[k] || "").trim();
    if (v) pairs.push([o[k], v]);
  });
  const tp = String(meta.total_pages || "").trim();
  pairs.push([`/${o.total_pages}`, tp ? `/${tp}` : "/  "]);
  pairs.push(["선택형(18문항), 서술형(5문항)이며 총 ", `선택형(${nObj}문항), 서술형(0문항)이며 총 `]);
  pairs.push(["23문항", `${nObj}문항`]);
  return pairs;
}

function wonanjiMissingMeta(meta) {
  return WONANJI_META_FIELDS.filter((f) => f.key !== "total_pages" && !String(meta?.[f.key] || "").trim()).map(
    (f) => f.label
  );
}

/**
 * 원안지 양식 HWPX. 반환: { blob, kinds } (kinds: 문항별로 쓰인 원안지 블록 종류)
 */
async function buildWonanjiHwpxBlob({ items, templateKey, meta = {}, markAnswers = false }) {
  if (!Array.isArray(items) || items.length === 0) throw new Error("장바구니에 문항이 없습니다.");
  const kit = HWPX_WONANJI_KITS[templateKey];
  if (!kit) throw new Error(`알 수 없는 원안지 양식: ${templateKey}`);
  if (typeof DecompressionStream === "undefined" || typeof DOMParser === "undefined") {
    throw new Error("이 브라우저는 HWPX 생성을 지원하지 않습니다. 최신 Chrome/Edge에서 실행해 주세요.");
  }

  const [secXml, headerXml] = await Promise.all([inflateGzipBase64(kit.sectionGz), inflateGzipBase64(kit.headerGz)]);
  const doc = new DOMParser().parseFromString(secXml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("원안지 키트를 읽지 못했습니다.");
  const root = doc.documentElement;
  const tops = wjKids(root, "p");
  if (tops.length !== kit.paraIdx.length) throw new Error("원안지 키트 문단 수가 맞지 않습니다.");
  const paraMap = new Map(kit.paraIdx.map((idx, i) => [idx, tops[i]]));
  const embPassage = kit.anchors.embedded_underline && paraMap.get(kit.anchors.embedded_underline.passage);
  const ctx = { doc, kit, paraMap, underlineCharPr: embPassage ? wjRunCharPrs(embPassage)[1] : null };

  const head = [paraMap.get(0), ...kit.introIdx.filter((i) => i !== 0).map((i) => wjClone(ctx, i))];
  const foot = kit.footerIdx.map((i) => wjClone(ctx, i));
  const blocks = items.map((it) => wjBuildItemBlock(ctx, it, markAnswers));

  Array.from(root.childNodes).forEach((n) => root.removeChild(n));
  const pairs = wjHeaderPairs(kit, meta, items.length);
  [...head, ...foot].forEach((p) => wjReplaceTexts(p, pairs));
  head.forEach((p) => root.appendChild(p));
  blocks.forEach(({ block }) => block.forEach((p) => root.appendChild(p)));
  foot.forEach((p) => root.appendChild(p));
  Array.from(root.getElementsByTagNameNS(WJ_HP, "linesegarray")).forEach((n) => n.parentNode.removeChild(n));

  const begins = root.getElementsByTagNameNS(WJ_HP, "markpenBegin").length;
  const ends = root.getElementsByTagNameNS(WJ_HP, "markpenEnd").length;
  if (begins !== ends) throw new Error("정답 표시(형광펜) 구조 오류가 발생했습니다.");

  let outXml = new XMLSerializer().serializeToString(doc);
  if (!outXml.startsWith("<?xml")) outXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>${outXml}`;
  if (new DOMParser().parseFromString(outXml, "application/xml").getElementsByTagName("parsererror").length) {
    throw new Error("생성한 원안지 본문 XML이 올바르지 않습니다.");
  }

  const st = kit.static;
  const binEntries = await Promise.all(
    Object.entries(kit.binGz).map(async ([name, b64]) => ({ name, data: await wjGunzipBytes(b64) }))
  );
  const blob = packZipStored(
    [
      { name: "mimetype", data: "application/hwp+zip" },
      { name: "version.xml", data: st["version.xml"] },
      { name: "Contents/header.xml", data: headerXml },
      { name: "Contents/masterpage0.xml", data: st["Contents/masterpage0.xml"] },
      ...binEntries,
      { name: "Contents/section0.xml", data: outXml },
      { name: "Preview/PrvText.txt", data: st["Preview/PrvText.txt"] },
      { name: "settings.xml", data: st["settings.xml"] },
      { name: "META-INF/container.rdf", data: st["META-INF/container.rdf"] },
      { name: "Contents/content.hpf", data: st["Contents/content.hpf"] },
      { name: "META-INF/container.xml", data: st["META-INF/container.xml"] },
      { name: "META-INF/manifest.xml", data: st["META-INF/manifest.xml"] },
    ],
    "application/hwp+zip"
  );
  return { blob, kinds: blocks.map((b) => b.kind) };
}

/* ═══ 문항정보표·서술형평가 채점기준표 양식 키트 (exam-infosheet-hwpx 스킬의 학교 양식에서 추출) — 손으로 수정하지 마세요 ═══ */
const HWPX_INFOSHEET_KIT = {"headerGz": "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", "sectionGz": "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", "static": {"version.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><hv:HCFVersion xmlns:hv=\"http://www.hancom.co.kr/hwpml/2011/version\" tagetApplication=\"WORDPROCESSOR\" major=\"5\" minor=\"1\" micro=\"2\" buildNumber=\"0\" os=\"1\" xmlVersion=\"1.5\" application=\"Hancom Office Hangul\" appVersion=\"13, 0, 0, 4288 WIN32LEWindows_10\"/>", "settings.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><ha:HWPApplicationSetting xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\"><ha:CaretPosition listIDRef=\"16\" paraIDRef=\"0\" pos=\"5\"/><config:config-item-set name=\"PrintInfo\"><config:config-item name=\"PrintAutoFootNote\" type=\"boolean\">false</config:config-item><config:config-item name=\"PrintAutoHeadNote\" type=\"boolean\">false</config:config-item><config:config-item name=\"PrintMethod\" type=\"short\">0</config:config-item><config:config-item name=\"PrintCropMark\" type=\"short\">0</config:config-item><config:config-item name=\"BinderHoleType\" type=\"short\">0</config:config-item><config:config-item name=\"ZoomX\" type=\"short\">100</config:config-item><config:config-item name=\"ZoomY\" type=\"short\">100</config:config-item></config:config-item-set></ha:HWPApplicationSetting>", "META-INF/container.rdf": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\"><ns0:hasPart xmlns:ns0=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#\" rdf:resource=\"Contents/header.xml\"/></rdf:Description><rdf:Description rdf:about=\"Contents/header.xml\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile\"/></rdf:Description><rdf:Description rdf:about=\"\"><ns0:hasPart xmlns:ns0=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#\" rdf:resource=\"Contents/section0.xml\"/></rdf:Description><rdf:Description rdf:about=\"Contents/section0.xml\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile\"/></rdf:Description><rdf:Description rdf:about=\"\"><rdf:type rdf:resource=\"http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document\"/></rdf:Description></rdf:RDF>", "Contents/content.hpf": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><opf:package xmlns:ha=\"http://www.hancom.co.kr/hwpml/2011/app\" xmlns:hp=\"http://www.hancom.co.kr/hwpml/2011/paragraph\" xmlns:hp10=\"http://www.hancom.co.kr/hwpml/2016/paragraph\" xmlns:hs=\"http://www.hancom.co.kr/hwpml/2011/section\" xmlns:hc=\"http://www.hancom.co.kr/hwpml/2011/core\" xmlns:hh=\"http://www.hancom.co.kr/hwpml/2011/head\" xmlns:hhs=\"http://www.hancom.co.kr/hwpml/2011/history\" xmlns:hm=\"http://www.hancom.co.kr/hwpml/2011/master-page\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opf=\"http://www.idpf.org/2007/opf/\" xmlns:ooxmlchart=\"http://www.hancom.co.kr/hwpml/2016/ooxmlchart\" xmlns:hwpunitchar=\"http://www.hancom.co.kr/hwpml/2016/HwpUnitChar\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\" version=\"\" unique-identifier=\"\" id=\"\"><opf:metadata><opf:title/><opf:language>ko</opf:language><opf:meta name=\"creator\" content=\"text\">USER1</opf:meta><opf:meta name=\"subject\" content=\"text\"/><opf:meta name=\"description\" content=\"text\"/><opf:meta name=\"lastsaveby\" content=\"text\">1</opf:meta><opf:meta name=\"CreatedDate\" content=\"text\">2014-02-27T01:47:29Z</opf:meta><opf:meta name=\"ModifiedDate\" content=\"text\">2026-12-19T12:10:04Z</opf:meta><opf:meta name=\"date\" content=\"text\">2014년 2월 27일 목요일 오전 10:47:29</opf:meta><opf:meta name=\"keyword\" content=\"text\"/></opf:metadata><opf:manifest><opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/><opf:item id=\"section0\" href=\"Contents/section0.xml\" media-type=\"application/xml\"/><opf:item id=\"settings\" href=\"settings.xml\" media-type=\"application/xml\"/></opf:manifest><opf:spine><opf:itemref idref=\"header\" linear=\"yes\"/><opf:itemref idref=\"section0\" linear=\"yes\"/></opf:spine></opf:package>", "META-INF/container.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><ocf:container xmlns:ocf=\"urn:oasis:names:tc:opendocument:xmlns:container\" xmlns:hpf=\"http://www.hancom.co.kr/schema/2011/hpf\"><ocf:rootfiles><ocf:rootfile full-path=\"Contents/content.hpf\" media-type=\"application/hwpml-package+xml\"/><ocf:rootfile full-path=\"Preview/PrvText.txt\" media-type=\"text/plain\"/><ocf:rootfile full-path=\"META-INF/container.rdf\" media-type=\"application/rdf+xml\"/></ocf:rootfiles></ocf:container>", "META-INF/manifest.xml": "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\" ?><odf:manifest xmlns:odf=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\"/>"}, "order": ["mimetype", "version.xml", "Contents/header.xml", "Contents/section0.xml", "Preview/PrvText.txt", "settings.xml", "META-INF/container.rdf", "Contents/content.hpf", "META-INF/container.xml", "META-INF/manifest.xml"]};
/* ═══════════════════════════════════════════════════════════════════════════
   B5. 문항정보표 · 서술형평가 채점기준표 (학교 양식 HWPX)
   exam-infosheet-hwpx 스킬(build_infosheet.py)과 같은 방식: 양식의 행·셀을 복제해 텍스트만 바꾼다.
   spec 형식도 스킬과 같다 → 스킬의 extract_spec.py 로 되읽어 검증할 수 있다.
   ═══════════════════════════════════════════════════════════════════════════ */
const IS_HP = "http://www.hancom.co.kr/hwpml/2011/paragraph";
const IS_OBJ_FIRST = 8;
const IS_OBJ_SUM = 26;
const IS_ESS_FIRST = 30;
const IS_ESS_SUM = 35;
const IS_BF = {
  elem_only: "44", elem_first: "35", elem_mid: "39", elem_last: "40",
  crit_first: "36", crit_mid: "6", crit_last: "41",
  score_first: "37", score_mid: "38", score_last: "42",
  note_mid: "38", note_last: "42",
};
const IS_LEVEL_COL = { 상: 3, 중: 4, 하: 5 };
const IS_LEVEL_ALIAS = { 상: "상", 어려움: "상", 중: "중", 보통: "중", 하: "하", 쉬움: "하" };

function isKids(el, local) {
  return Array.from(el.childNodes).filter((n) => n.nodeType === 1 && n.namespaceURI === IS_HP && n.localName === local);
}
function isDesc(el, local) {
  return Array.from(el.getElementsByTagNameNS(IS_HP, local));
}
function isNum(v) {
  if (v === null || v === undefined || v === "") return "";
  const f = Number(v);
  if (!Number.isFinite(f)) return String(v);
  return Number.isInteger(f) ? String(f) : String(Math.round(f * 100) / 100);
}
function isLevel(v) {
  return IS_LEVEL_ALIAS[String(v || "").trim()] || "";
}
function isInCtrl(t, stop) {
  for (let a = t.parentNode; a && a !== stop; a = a.parentNode) {
    if (a.localName === "ctrl" && a.namespaceURI === IS_HP) return true;
  }
  return false;
}
function isStripLineseg(el) {
  isDesc(el, "linesegarray").forEach((n) => n.parentNode.removeChild(n));
}
function isClean(str) {
  return String(str ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function isSetParaText(p, text) {
  const doc = p.ownerDocument;
  let ts = isDesc(p, "t").filter((t) => !isInCtrl(t, p));
  if (ts.length === 0) {
    let run = isKids(p, "run")[0];
    if (!run) {
      run = doc.createElementNS(IS_HP, "hp:run");
      run.setAttribute("charPrIDRef", "0");
      p.appendChild(run);
    }
    const t = doc.createElementNS(IS_HP, "hp:t");
    run.appendChild(t);
    ts = [t];
  }
  ts.forEach((t) => {
    while (t.firstChild) t.removeChild(t.firstChild);
  });
  ts[0].appendChild(doc.createTextNode(isClean(text)));
  ts.slice(1).forEach((t) => t.parentNode.removeChild(t));
  isDesc(p, "fieldBegin")
    .filter((fb) => fb.getAttribute("type") === "FORMULA")
    .forEach((fb) => {
      isDesc(fb, "stringParam").forEach((sp) => {
        const name = sp.getAttribute("name");
        if (name === "LastResult") sp.textContent = isClean(text);
        else if (name === "Command" && sp.textContent.includes(";;")) {
          const s = sp.textContent;
          sp.textContent = s.slice(0, s.lastIndexOf(";;")) + ";;" + isClean(text);
        }
      });
    });
  isStripLineseg(p);
}

function isCellParas(tc) {
  return isKids(isKids(tc, "subList")[0], "p");
}
function isSetCellText(tc, text) {
  const lines = String(text ?? "").split("\n");
  const sub = isKids(tc, "subList")[0];
  const paras = isKids(sub, "p");
  const proto = paras[0];
  paras.slice(1).forEach((p) => sub.removeChild(p));
  isSetParaText(proto, lines[0]);
  let anchor = proto;
  lines.slice(1).forEach((line) => {
    const np = proto.cloneNode(true);
    isDesc(np, "ctrl")
      .filter((c) => isDesc(c, "fieldBegin").some((fb) => fb.getAttribute("type") === "MEMO"))
      .forEach((c) => c.parentNode.removeChild(c));
    isSetParaText(np, line);
    anchor.parentNode.insertBefore(np, anchor.nextSibling);
    anchor = np;
  });
}
function isSetParasText(tc, texts) {
  isCellParas(tc).forEach((p, i) => {
    if (texts[i] !== null && texts[i] !== undefined) isSetParaText(p, texts[i]);
  });
}
function isCellText(tc) {
  return isCellParas(tc)
    .map((p) => isDesc(p, "t").filter((t) => !isInCtrl(t, p)).map((t) => t.textContent).join(""))
    .join("\n");
}
function isSpan(tc) {
  const s = isKids(tc, "cellSpan")[0];
  return [Number(s.getAttribute("colSpan")), Number(s.getAttribute("rowSpan"))];
}
function isSetRowSpan(tc, n) {
  isKids(tc, "cellSpan")[0].setAttribute("rowSpan", String(Math.max(1, n)));
}

function isRelayoutTable(tbl) {
  const trs = isKids(tbl, "tr");
  trs.forEach((tr, i) => isKids(tr, "tc").forEach((tc) => isKids(tc, "cellAddr")[0].setAttribute("rowAddr", String(i))));
  tbl.setAttribute("rowCnt", String(trs.length));
  const heights = trs.map((tr) => {
    const hs = isKids(tr, "tc")
      .filter((tc) => isSpan(tc)[1] === 1)
      .map((tc) => Number(isKids(tc, "cellSz")[0].getAttribute("height")));
    return hs.length ? Math.max(...hs) : 0;
  });
  trs.forEach((tr, i) =>
    isKids(tr, "tc").forEach((tc) => {
      const rs = isSpan(tc)[1];
      if (rs > 1) isKids(tc, "cellSz")[0].setAttribute("height", String(heights.slice(i, i + rs).reduce((a, b) => a + b, 0)));
    })
  );
  isKids(tbl, "sz")[0].setAttribute("height", String(heights.reduce((a, b) => a + b, 0)));
}

/** 병합 셀이 겹치거나 빈 칸이 생기지 않았는지 격자로 확인. 문제 목록(최대 10개) */
function isCheckGrid(tbl) {
  const rc = Number(tbl.getAttribute("rowCnt"));
  const cc = Number(tbl.getAttribute("colCnt"));
  const grid = Array.from({ length: rc }, () => Array(cc).fill(null));
  const errs = [];
  const trs = isKids(tbl, "tr");
  if (trs.length !== rc) errs.push(`rowCnt=${rc}인데 행이 ${trs.length}개`);
  trs.forEach((tr, i) =>
    isKids(tr, "tc").forEach((tc) => {
      const a = isKids(tc, "cellAddr")[0];
      const r = Number(a.getAttribute("rowAddr"));
      const c = Number(a.getAttribute("colAddr"));
      const [cs, rs] = isSpan(tc);
      if (r !== i) errs.push(`행 ${i}의 셀 rowAddr=${r}`);
      for (let rr = r; rr < r + rs; rr++)
        for (let k = c; k < c + cs; k++) {
          if (rr >= rc || k >= cc) errs.push(`셀(${r},${c}) 범위 밖`);
          else if (grid[rr][k]) errs.push(`셀(${r},${c}) 겹침`);
          else grid[rr][k] = true;
        }
    })
  );
  grid.forEach((row, rr) => row.forEach((v, k) => !v && errs.push(`빈 칸(${rr},${k})`)));
  return errs.slice(0, 10);
}

function isTopTables(p) {
  return isDesc(p, "tbl").filter((t) => {
    for (let a = t.parentNode; a && a !== p; a = a.parentNode) if (a.localName === "tc") return false;
    return true;
  });
}

/** 조립 전 점검 → { fatal: [], warn: [] } (스킬 validate()와 같은 규칙) */
function validateInfosheetSpec(spec) {
  const fatal = [];
  const warn = [];
  const meta = spec.meta || {};
  ["year", "semester", "exam", "grade", "subject"].forEach((k) => {
    if (!String(meta[k] ?? "").trim()) warn.push(`${{ year: "학년도", semester: "학기", exam: "시험명", grade: "학년", subject: "과목" }[k]}이 비어 있습니다.`);
  });
  const obj = spec.objective || [];
  const ess = spec.essay || [];
  if (!obj.length && !ess.length) fatal.push("문항이 없습니다.");
  [["선택형", obj], ["서술형", ess]].forEach(([label, items]) =>
    items.forEach((it, i) => {
      if (!Number.isFinite(Number(it.points)) || it.points === "") fatal.push(`${label} ${i + 1}번 배점이 숫자가 아닙니다.`);
      if (!isLevel(it.level)) warn.push(`${label} ${i + 1}번 문항 수준(상/중/하)이 비어 있습니다.`);
      if (!String(it.standard || "").trim()) warn.push(`${label} ${i + 1}번 성취기준이 비어 있습니다.`);
      if (label === "선택형" && !["1", "2", "3", "4", "5"].includes(String(it.answer))) warn.push(`선택형 ${i + 1}번 정답이 1~5가 아닙니다.`);
    })
  );
  const tot = [...obj, ...ess].reduce((s, it) => s + (Number(it.points) || 0), 0);
  const total = Number(meta.total) || 100;
  if (Math.abs(tot - total) > 1e-6) warn.push(`배점 합 ${isNum(tot)}점 ≠ 총점 ${isNum(total)}점`);
  const hard = obj.filter((it) => isLevel(it.level) === "상").map((it) => Number(it.points));
  const easy = obj.filter((it) => isLevel(it.level) === "하").map((it) => Number(it.points));
  if (hard.length && easy.length && Math.max(...easy) > Math.min(...hard)) warn.push("쉬움 문항 배점이 어려움 문항보다 높은 경우가 있습니다(기재 유의사항 4).");
  (spec.rubrics || []).forEach((r) => {
    (r.elements || []).forEach((el) => {
      if (!(el.criteria || []).length) fatal.push(`서술형 ${r.no}번 '${el.name}' 채점 기준 행이 없습니다.`);
    });
    const e = ess.find((x) => String(x.no) === String(r.no));
    if (e && !(r.elements || []).some((el) => (el.criteria || []).some((c) => String(c.score).includes("각")))) {
      const got = (r.elements || []).reduce((s, el) => s + Math.max(0, ...(el.criteria || []).map((c) => Number(c.score) || 0)), 0);
      if (got && Math.abs(got - Number(e.points)) > 1e-6) warn.push(`서술형 ${r.no}번 평가 요소 최고점 합 ${isNum(got)} ≠ 배점 ${isNum(e.points)}`);
    }
  });
  return { fatal, warn };
}

function isFillInfo(tbl, spec) {
  const trs = isKids(tbl, "tr");
  const meta = spec.meta || {};
  const obj = spec.objective || [];
  const ess = spec.essay || [];
  const mark = meta.mark || "○";
  const c = (tr) => isKids(tr, "tc");

  isSetParasText(c(trs[0])[0], [null, `${meta.year ?? ""}학년도  ${meta.semester ?? ""}학기  ${meta.exam ?? ""}`, `   ${meta.grade ?? ""}학년     ( ${meta.subject ?? ""} ) `]);
  const r2 = c(trs[2]);
  let dateText = meta.date_text;
  if (!dateText) {
    const d = meta.date || {};
    dateText = d.month ? `${d.year ?? meta.year ?? ""}년  ${d.month}월  ${d.day ?? ""}일  ${d.period ?? ""}교시` : "      년    월    일    교시";
  }
  isSetCellText(r2[1], dateText);
  isSetCellText(r2[3], (meta.authors || []).filter(Boolean).map((a) => `${a}(인)`).join("  "));
  const objPts = obj.reduce((s, it) => s + (Number(it.points) || 0), 0);
  const essPts = ess.reduce((s, it) => s + (Number(it.points) || 0), 0);
  const r3 = c(trs[3]);
  isSetCellText(r3[1], `선택형 ( ${obj.length} ),  서술형 ( ${ess.length} ) `);
  isSetCellText(r3[3], `${isNum(meta.total || objPts + essPts)}점`);
  isSetCellText(r3[4], `선택형 ( ${isNum(objPts)} ) 점,  서술형 ( ${isNum(essPts)} ) 점`);
  const pl = meta.prior_learning || {};
  const r4 = c(trs[4]);
  isSetCellText(r4[1], pl.included ? "출  제 ( ○ )\n미출제 (    )" : "출  제 (    )\n미출제 ( ○ )");
  isSetCellText(r4[3], pl.included ? pl.reason || "·" : "·");

  const protoObj = trs[IS_OBJ_FIRST].cloneNode(true);
  const protoEssFirst = trs[IS_ESS_FIRST].cloneNode(true);
  const protoEss = trs[IS_ESS_FIRST + 1].cloneNode(true);
  const head = trs.slice(0, IS_OBJ_FIRST);
  const objSum = trs[IS_OBJ_SUM];
  const essHead = trs.slice(IS_OBJ_SUM + 1, IS_ESS_FIRST);
  const essSum = trs[IS_ESS_SUM];

  const itemRow = (proto, it, n, withAnswer) => {
    const tr = proto.cloneNode(true);
    const cs = c(tr);
    const lv = isLevel(it.level);
    isSetCellText(cs[0], String(it.no ?? n));
    isSetCellText(cs[1], it.area || "");
    isSetCellText(cs[2], it.standard || "");
    Object.entries(IS_LEVEL_COL).forEach(([name, idx]) => isSetCellText(cs[idx], lv === name ? mark : ""));
    isSetCellText(cs[6], isNum(it.points));
    if (withAnswer) isSetCellText(cs[7], String(it.answer ?? ""));
    return tr;
  };
  let objRows = obj.map((it, i) => itemRow(protoObj, it, i + 1, true));
  if (!objRows.length) objRows = [itemRow(protoObj, { no: "", points: "" }, "", true)];
  let essRows = ess.map((it, i) => itemRow(i === 0 ? protoEssFirst : protoEss, it, i + 1, false));
  if (essRows.length) {
    isSetRowSpan(c(essRows[0])[7], essRows.length);
    isSetCellText(c(essRows[0])[7], meta.essay_answer_note || "채점 기준\n별도 작성");
  } else {
    const tr = itemRow(protoEssFirst, { no: "", points: "" }, "", false);
    isSetCellText(c(tr)[7], "-");
    essRows = [tr];
  }
  const fillSum = (tr, items, decimals) => {
    const cs = c(tr);
    const pts = items.reduce((s, it) => s + (Number(it.points) || 0), 0);
    isSetCellText(cs[0], `합계(${items.length}문항/${isNum(pts)}점)`);
    [["상", 1], ["중", 2], ["하", 3]].forEach(([name, idx]) => isSetCellText(cs[idx], String(items.filter((it) => isLevel(it.level) === name).length)));
    isSetCellText(cs[4], decimals ? pts.toFixed(1) : isNum(pts));
  };
  fillSum(objSum, obj, true);
  fillSum(essSum, ess, false);

  trs.forEach((tr) => tbl.removeChild(tr));
  [...head, ...objRows, objSum, ...essHead, ...essRows, essSum].forEach((tr) => tbl.appendChild(tr));
  isRelayoutTable(tbl);
  isStripLineseg(tbl);
}

function isRubricProtos(tbl) {
  const trs = isKids(tbl, "tr");
  const c = (r, i) => isKids(trs[r], "tc")[i].cloneNode(true);
  return {
    num: c(0, 0), std_label: c(0, 1), std_text: c(0, 2),
    lvl_label: c(1, 0), lvl_name: c(1, 1), lvl_text: c(1, 2),
    ex_head: c(4, 0), ex_body: c(5, 0),
    el_h1: c(6, 0), el_h2: c(6, 1), el_h3: c(6, 2),
    elem: c(7, 0), crit: c(7, 1), score: c(7, 2),
    note: c(11, 0),
    tr: trs[0],
  };
}

function isRubricBlock(P, r) {
  const mkTr = (...tcs) => {
    const tr = P.tr.cloneNode(false);
    tcs.forEach((tc) => tr.appendChild(tc));
    return tr;
  };
  const cell = (key, text, bf, rowspan) => {
    const tc = P[key].cloneNode(true);
    isSetCellText(tc, text);
    if (bf) tc.setAttribute("borderFillIDRef", bf);
    if (rowspan) isSetRowSpan(tc, rowspan);
    return tc;
  };
  const levels = r.levels || {};
  const els = r.elements && r.elements.length ? r.elements : [{ name: "", criteria: [{ text: "", score: "" }] }];
  const elRows = els.map((el) => Math.max(1, (el.criteria || []).length) + (el.note ? 1 : 0));
  const total = 7 + elRows.reduce((a, b) => a + b, 0);
  const out = [];
  out.push(mkTr(cell("num", String(r.no ?? ""), null, total), cell("std_label", "성취기준"), cell("std_text", r.standard || "")));
  ["상", "중", "하"].forEach((name, i) => {
    const tcs = [];
    if (i === 0) tcs.push(cell("lvl_label", "평가기준", null, 3));
    tcs.push(cell("lvl_name", name), cell("lvl_text", levels[name] || ""));
    out.push(mkTr(...tcs));
  });
  out.push(mkTr(cell("ex_head", "예시 답안")));
  out.push(mkTr(cell("ex_body", r.model_answer || "")));
  out.push(mkTr(cell("el_h1", "평가 요소"), cell("el_h2", "채점 기준"), cell("el_h3", "점수")));
  const lastRow = elRows.reduce((a, b) => a + b, 0) - 1;
  let rowI = 0;
  els.forEach((el, ei) => {
    const crit = el.criteria && el.criteria.length ? el.criteria : [{ text: "", score: "" }];
    const ebf = els.length === 1 ? IS_BF.elem_only : ei === 0 ? IS_BF.elem_first : ei === els.length - 1 ? IS_BF.elem_last : IS_BF.elem_mid;
    crit.forEach((cr, ci) => {
      const pos = rowI === 0 ? "first" : rowI === lastRow ? "last" : "mid";
      const tcs = [];
      if (ci === 0) tcs.push(cell("elem", el.name || "", ebf, elRows[ei]));
      tcs.push(cell("crit", cr.text || "", IS_BF[`crit_${pos}`]));
      tcs.push(cell("score", typeof cr.score === "string" ? cr.score : isNum(cr.score), IS_BF[`score_${pos}`]));
      out.push(mkTr(...tcs));
      rowI += 1;
    });
    if (el.note) {
      out.push(mkTr(cell("note", el.note, IS_BF[rowI === lastRow ? "note_last" : "note_mid"])));
      rowI += 1;
    }
  });
  return out;
}

/**
 * spec(스킬과 같은 형식) → { blob, warn }. 치명 오류는 throw.
 */
async function buildInfosheetHwpxBlob(spec) {
  const { fatal, warn } = validateInfosheetSpec(spec);
  if (fatal.length) throw new Error(fatal.join(" / "));
  if (typeof DecompressionStream === "undefined" || typeof DOMParser === "undefined") {
    throw new Error("이 브라우저는 HWPX 생성을 지원하지 않습니다. 최신 Chrome/Edge에서 실행해 주세요.");
  }
  const kit = HWPX_INFOSHEET_KIT;
  const [secXml, headerXml] = await Promise.all([inflateGzipBase64(kit.sectionGz), inflateGzipBase64(kit.headerGz)]);
  const doc = new DOMParser().parseFromString(secXml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("문항정보표 양식 키트를 읽지 못했습니다.");
  const root = doc.documentElement;
  const tops = isKids(root, "p");
  const info = isTopTables(tops[1]).find((t) => t.getAttribute("rowCnt") !== "1");
  const titleTbl = isTopTables(tops[3])[0];
  const rubricTbl = isTopTables(tops[4])[0];
  isFillInfo(info, spec);

  const meta = spec.meta || {};
  const ess = spec.essay || [];
  const rubrics = spec.rubrics || [];
  const byNo = new Map(rubrics.map((r) => [String(r.no), r]));
  const blocks = ess.map((it) => ({ no: it.no, standard: it.standard || "", ...(byNo.get(String(it.no)) || {}) }));
  const essNos = new Set(ess.map((it) => String(it.no)));
  rubrics.filter((r) => !essNos.has(String(r.no))).forEach((r) => blocks.push(r));
  isSetCellText(isKids(isKids(titleTbl, "tr")[0], "tc")[0], meta.rubric_title || `${meta.year ?? ""}학년도 ${meta.semester ?? ""}학기 ${meta.exam ?? ""} 서술형평가 채점기준표`);
  isStripLineseg(titleTbl);
  const grids = [["문항정보표", info]];
  if (!blocks.length) {
    [tops[4], tops[3], tops[2]].forEach((p) => root.removeChild(p));
  } else {
    const P = isRubricProtos(rubricTbl);
    const newRows = blocks.flatMap((r) => isRubricBlock(P, r));
    isKids(rubricTbl, "tr").forEach((tr) => rubricTbl.removeChild(tr));
    newRows.forEach((tr) => rubricTbl.appendChild(tr));
    isRelayoutTable(rubricTbl);
    isStripLineseg(rubricTbl);
    grids.push(["채점기준표", rubricTbl]);
  }
  const gridErrs = grids.flatMap(([name, t]) => isCheckGrid(t).map((e) => `${name}: ${e}`));
  if (gridErrs.length) throw new Error(`표 구조 오류: ${gridErrs.join(", ")}`);

  let outXml = new XMLSerializer().serializeToString(doc);
  if (!outXml.startsWith("<?xml")) outXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>${outXml}`;
  if (new DOMParser().parseFromString(outXml, "application/xml").getElementsByTagName("parsererror").length) {
    throw new Error("생성한 문항정보표 XML이 올바르지 않습니다.");
  }
  const prvText = Array.from(doc.getElementsByTagNameNS(IS_HP, "t"))
    .map((t) => t.textContent)
    .filter(Boolean)
    .join(" ")
    .slice(0, 1000);
  const files = { "Contents/header.xml": headerXml, "Contents/section0.xml": outXml, "Preview/PrvText.txt": prvText, ...kit.static };
  const entries = [{ name: "mimetype", data: "application/hwp+zip" }, ...kit.order.filter((n) => n !== "mimetype" && files[n] !== undefined).map((n) => ({ name: n, data: files[n] }))];
  return { blob: packZipStored(entries, "application/hwp+zip"), warn };
}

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

/* ═══════════════════════════════════════════════════════════════════════════
   C3. 중복·유사 문항 검출 (같은 지문 + 같은 유형 / 같은 출제 포인트)
   ═══════════════════════════════════════════════════════════════════════════ */
const SIMILAR_PASSAGE_THRESHOLD = 0.6;
const SIMILAR_TARGET_THRESHOLD = 0.6;
const simFingerprintCache = new WeakMap();

function normalizeForSimilarity(text) {
  return String(text || "")
    .replace(/\[([①②③④⑤])([^\]]*)\]/g, "$2")
    .replace(/\[TARGET:([^\]]+)\]/g, "$1")
    .replace(/\[BLANK(?:_[AB])?\]|\{[①②③④⑤]\}|\(\s*[①②③④⑤]\s*\)|[①②③④⑤]/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9가-힣\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function shingleSet(words, k = 3) {
  const out = new Set();
  if (words.length < k) {
    if (words.length) out.add(words.join(" "));
    return out;
  }
  for (let i = 0; i <= words.length - k; i++) out.add(words.slice(i, i + k).join(" "));
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size / big.size < 0.3) return 0;
  let inter = 0;
  small.forEach((x) => {
    if (big.has(x)) inter += 1;
  });
  return inter / (a.size + b.size - inter);
}

function itemTargetText(item) {
  const r = item?.result || {};
  const opts = Array.isArray(r.options) ? r.options : [];
  const bare = opts.length > 0 && opts.every((o) => CIRCLE_NUMS.includes(String(o).trim()));
  if (bare) return String(r.answer_detail || "");
  const idx = resolveAnswerIndex(opts, r.answer);
  return idx >= 0 ? String(opts[idx]) : String(r.answer || "");
}

function similarityFingerprint(item) {
  if (item && typeof item === "object" && simFingerprintCache.has(item)) return simFingerprintCache.get(item);
  const fp = {
    passage: shingleSet(normalizeForSimilarity(item?.passage || item?.result?.modified_passage || "")),
    target: new Set(normalizeForSimilarity(itemTargetText(item))),
  };
  if (item && typeof item === "object") simFingerprintCache.set(item, fp);
  return fp;
}

/** 두 문항 비교. 반환: null 또는 { kind: "dup"|"target"|"passage", label, score } */
function compareItemsForSimilarity(a, b) {
  if (!a || !b || a.id === b.id) return null;
  const fa = similarityFingerprint(a);
  const fb = similarityFingerprint(b);
  const ps = jaccard(fa.passage, fb.passage);
  if (ps < SIMILAR_PASSAGE_THRESHOLD) return null;
  if (a.type === b.type) return { kind: "dup", label: "같은 지문·같은 유형", score: ps };
  const ts = fa.target.size && fb.target.size ? jaccard(fa.target, fb.target) : 0;
  if (ts >= SIMILAR_TARGET_THRESHOLD) return { kind: "target", label: "같은 지문·같은 출제 포인트", score: ps };
  return { kind: "passage", label: "같은 지문(다른 유형)", score: ps };
}

/** 문제 은행 전체의 중복·유사 색인: Map<id, [{ otherId, kind, label }]> ('같은 지문(다른 유형)'은 제외) */
function buildSimilarityIndex(items) {
  const index = new Map();
  const list = Array.isArray(items) ? items : [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const hit = compareItemsForSimilarity(list[i], list[j]);
      if (!hit || hit.kind === "passage") continue;
      [
        [list[i].id, list[j].id],
        [list[j].id, list[i].id],
      ].forEach(([x, y]) => {
        if (!index.has(x)) index.set(x, []);
        index.get(x).push({ otherId: y, kind: hit.kind, label: hit.label });
      });
    }
  }
  return index;
}

/** 시험지(장바구니) 안 쌍: [{ a: 번호, b: 번호, kind, label }] — 같은 지문 재사용도 포함 */
function findCartSimilarities(cartItems) {
  const out = [];
  for (let i = 0; i < cartItems.length; i++) {
    for (let j = i + 1; j < cartItems.length; j++) {
      const hit = compareItemsForSimilarity(cartItems[i], cartItems[j]);
      if (hit) out.push({ a: i + 1, b: j + 1, kind: hit.kind, label: hit.label });
    }
  }
  return out;
}

function CartSimilarityNotice({ cartItems }) {
  const pairs = useMemo(() => findCartSimilarities(cartItems), [cartItems]);
  if (pairs.length === 0) return null;
  const serious = pairs.filter((p) => p.kind !== "passage");
  return (
    <div className={`rounded-xl border p-3 text-[11px] ${serious.length ? "border-rose-400/40 bg-rose-500/10 text-rose-100" : "border-amber-400/35 bg-amber-500/10 text-amber-100"}`} role="status">
      <div className="font-extrabold">
        {serious.length ? `⚠️ 시험지 안에 중복·유사 문항 ${serious.length}쌍` : "ℹ️ 같은 지문을 쓴 문항이 있습니다"}
      </div>
      <ul className="m-0 mt-1 pl-4 space-y-0.5">
        {pairs.slice(0, 8).map((p) => (
          <li key={`${p.a}-${p.b}`}>
            {p.a}번 ↔ {p.b}번: {p.label}
          </li>
        ))}
      </ul>
      {pairs.length > 8 && <div className="mt-1 text-[10px] opacity-80">외 {pairs.length - 8}쌍</div>}
    </div>
  );
}

function SimilarityBadge({ hits }) {
  if (!hits || hits.length === 0) return null;
  const dup = hits.filter((h) => h.kind === "dup").length;
  const tgt = hits.filter((h) => h.kind === "target").length;
  return (
    <span
      title={hits.map((h) => h.label).join(" / ")}
      className="text-[11px] px-2 py-0.5 rounded font-extrabold border bg-rose-500/15 text-rose-200 border-rose-400/40"
    >
      ⚠️ {dup ? `중복 의심 ${dup}` : ""}
      {dup && tgt ? " · " : ""}
      {tgt ? `포인트 겹침 ${tgt}` : ""}
    </span>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   B1-D. 2022 개정 교육과정 고등학교 영어과 성취기준 (자동 생성 — 손으로 고치지 마세요)
   출처: kr-curriculum-2022 데이터셋(교육부 고시 별책·성취수준 문서 교차검증). 진술문은 원문 그대로.
   verified=true: 두 출처 글자 일치 / false·null: 원문 대조 필요 / statement=null: 진술문 미수록
   2015 개정 과목(예: 2026년 고3 영어 과목)은 포함되지 않는다.
   ═══════════════════════════════════════════════════════════════════════════ */
const ENGLISH_STANDARDS_2022 = {"공통영어1": [{"code": "10공영1-01-01", "statement": "말이나 글에 포함된 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "10공영1-01-02", "statement": "말이나 글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "10공영1-01-03", "statement": "말이나 글의 분위기나 화자나 인물의 심정 및 의도 등을 추론한다.", "verified": true, "review": false}, {"code": "10공영1-01-04", "statement": "말이나 글에 나타난 일이나 사건의 논리적 관계를 파악한다.", "verified": true, "review": false}, {"code": "10공영1-01-05", "statement": "말이나 글에 포함된 표현의 함축적 의미를 추론한다.", "verified": true, "review": false}, {"code": "10공영1-01-06", "statement": "말이나 글의 전개 방식이나 구조를 파악한다.", "verified": true, "review": false}, {"code": "10공영1-01-07", "statement": "말이나 글의 이해를 위한 적절한 전략을 적용한다.", "verified": true, "review": false}, {"code": "10공영1-01-08", "statement": "말이나 글에 나타난 다양한 관점이나 의견을 포용적인 태도로 분석한다.", "verified": true, "review": false}, {"code": "10공영1-02-01", "statement": "실물, 그림, 사진, 도표 등을 활용하여 내용을 설명한다.", "verified": true, "review": false}, {"code": "10공영1-02-02", "statement": "사실적 정보나 지식을 말이나 글로 전달한다.", "verified": true, "review": false}, {"code": "10공영1-02-03", "statement": "경험이나 계획 등을 말하거나 기술한다.", "verified": true, "review": false}, {"code": "10공영1-02-04", "statement": "자신의 생각이나 의견, 감정, 감상 등을 표현한다.", "verified": true, "review": false}, {"code": "10공영1-02-05", "statement": "듣거나 읽은 내용을 요약하여 말하거나 기술한다.", "verified": true, "review": false}, {"code": "10공영1-02-06", "statement": "어휘나 표현을 점검하여 내용을 명확하게 전달한다.", "verified": true, "review": false}, {"code": "10공영1-02-07", "statement": "적절한 전략과 다양한 매체를 활용하여 상황과 목적에 맞게 말하거나 쓴다.", "verified": true, "review": false}, {"code": "10공영1-02-08", "statement": "상대방의 생각이나 관점을 존중하고 언어 예절을 갖추어 표현한다.", "verified": true, "review": false}], "공통영어2": [{"code": "10공영2-01-01", "statement": "말이나 글에 포함된 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "10공영2-01-02", "statement": "말이나 글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "10공영2-01-03", "statement": "말이나 글의 분위기나 등장인물의 심정 및 의도 등을 추론한다.", "verified": true, "review": false}, {"code": "10공영2-01-04", "statement": "말이나 글에 나타난 일이나 사건의 논리적 관계를 파악한다.", "verified": true, "review": false}, {"code": "10공영2-01-05", "statement": "말이나 글에 포함된 표현의 함축적 의미를 추론한다.", "verified": true, "review": false}, {"code": "10공영2-01-06", "statement": "말이나 글의 전개 방식이나 구조를 파악한다.", "verified": true, "review": false}, {"code": "10공영2-01-07", "statement": "다양한 매체의 말이나 글을 비판적으로 이해한다.", "verified": true, "review": false}, {"code": "10공영2-01-08", "statement": "말이나 글의 이해를 위한 적절한 전략을 적용한다.", "verified": true, "review": false}, {"code": "10공영2-02-01", "statement": "실물, 그림, 사진, 도표 등을 활용하여 내용을 설명한다.", "verified": true, "review": false}, {"code": "10공영2-02-02", "statement": "사실적 정보나 지식을 말이나 글로 전달한다.", "verified": true, "review": false}, {"code": "10공영2-02-03", "statement": "경험이나 계획 등을 말하거나 기술한다.", "verified": true, "review": false}, {"code": "10공영2-02-04", "statement": "자신의 생각이나 의견, 감정, 감상 등을 표현한다.", "verified": true, "review": false}, {"code": "10공영2-02-05", "statement": "듣거나 읽은 내용을 요약하여 말하거나 기술한다.", "verified": false, "review": true}, {"code": "10공영2-02-06", "statement": "다양한 소통의 목적에 맞게 말하거나 글로 표현한다.", "verified": true, "review": false}, {"code": "10공영2-02-07", "statement": "어휘나 표현을 점검하여 내용을 명확하게 전달한다.", "verified": true, "review": false}, {"code": "10공영2-02-08", "statement": "적절한 전략과 다양한 매체를 활용하여 상황과 목적에 맞게 말하거나 쓴다.", "verified": true, "review": false}, {"code": "10공영2-02-09", "statement": "다른 사람과 의견을 조율하며 문제 해결을 위해 협력한다.", "verified": true, "review": false}], "기본영어1": [{"code": "10기영1-01-01", "statement": "말이나 글의 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "10기영1-01-02", "statement": "말이나 글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "10기영1-01-03", "statement": "화자나 필자 또는 인물의 의도 및 목적을 파악한다.", "verified": true, "review": false}, {"code": "10기영1-01-04", "statement": "화자나 필자 또는 인물의 심정이나 태도를 파악한다.", "verified": true, "review": false}, {"code": "10기영1-01-05", "statement": "말이나 글에 나타난 일이나 사건의 절차나 순서를 파악한다.", "verified": true, "review": false}, {"code": "10기영1-01-06", "statement": "말이나 글의 전개 방식이나 구조를 파악한다.", "verified": true, "review": false}, {"code": "10기영1-01-07", "statement": "적절한 듣기 또는 읽기 전략을 적용하고 성찰한다.", "verified": true, "review": false}, {"code": "10기영1-01-08", "statement": "다양한 매체로 듣거나 읽으며 학습 동기를 형성한다.", "verified": true, "review": false}, {"code": "10기영1-02-01", "statement": "실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 설명한다.", "verified": true, "review": false}, {"code": "10기영1-02-02", "statement": "경험이나 사건을 묘사한다.", "verified": null, "review": false}, {"code": "10기영1-02-03", "statement": "자신의 의견이나 감정을 표현한다.", "verified": true, "review": false}, {"code": "10기영1-02-04", "statement": "목적에 적합한 매체를 활용하여 정보를 전달한다.", "verified": true, "review": false}, {"code": "10기영1-02-05", "statement": "주어진 서식에 맞게 말하거나 글을 쓸 수 있다.", "verified": true, "review": false}, {"code": "10기영1-02-06", "statement": "말이나 글의 목적에 맞게 내용이나 표현을 점검하여 고쳐 쓴다.", "verified": true, "review": false}, {"code": "10기영1-02-07", "statement": "적절한 말하기 또는 쓰기 전략을 적용하고 성찰한다.", "verified": true, "review": false}, {"code": "10기영1-02-08", "statement": "의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여한다.", "verified": true, "review": false}], "기본영어2": [{"code": "10기영2-01-01", "statement": "말이나 글의 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "10기영2-01-02", "statement": "말이나 글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "10기영2-01-03", "statement": "화자나 필자 또는 인물의 의도 및 목적을 근거를 찾아 파악한다.", "verified": true, "review": false}, {"code": "10기영2-01-04", "statement": "화자나 필자 또는 인물의 심정이나 태도를 근거를 찾아 파악한다.", "verified": true, "review": false}, {"code": "10기영2-01-05", "statement": "말이나 글에 나타난 일이나 사건의 절차나 순서를 파악한다.", "verified": true, "review": false}, {"code": "10기영2-01-06", "statement": "말이나 글의 전개 구조 및 논리적 관계를 파악한다.", "verified": true, "review": false}, {"code": "10기영2-01-07", "statement": "적절한 듣기 또는 읽기 전략을 적용하고 성찰한다.", "verified": true, "review": false}, {"code": "10기영2-01-08", "statement": "다양한 매체로 듣거나 읽으며 학습 동기를 형성한다.", "verified": true, "review": false}, {"code": "10기영2-02-01", "statement": "실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 설명한다.", "verified": true, "review": false}, {"code": "10기영2-02-02", "statement": "경험이나 사건을 묘사한다.", "verified": null, "review": false}, {"code": "10기영2-02-03", "statement": "의견이나 감정을 근거를 들어 표현한다.", "verified": false, "review": true}, {"code": "10기영2-02-04", "statement": "목적에 적합한 매체를 활용하여 정보를 전달한다.", "verified": true, "review": false}, {"code": "10기영2-02-05", "statement": "주어진 서식을 활용하여 말하거나 글을 쓴다.", "verified": true, "review": false}, {"code": "10기영2-02-06", "statement": "말이나 글의 목적에 맞게 내용이나 표현을 점검하여 고쳐 쓴다.", "verified": true, "review": false}, {"code": "10기영2-02-07", "statement": "적절한 말하기 또는 쓰기 전략을 적용하고 성찰한다.", "verified": true, "review": false}, {"code": "10기영2-02-08", "statement": "의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여한다.", "verified": true, "review": false}], "영어Ⅰ": [{"code": "12영Ⅰ-01-01", "statement": "말이나 글의 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-02", "statement": "말이나 글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-03", "statement": "화자나 필자의 심정이나 의도를 추론한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-04", "statement": "말이나 글에서 일이나 사건의 논리적 관계를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-05", "statement": "말이나 글의 맥락을 바탕으로 어구나 문장의 함축적 의미를 추론한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-06", "statement": "말이나 글의 전개 방식이나 구조를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-07", "statement": "적절한 전략을 활용하여 다양한 매체로 된 말이나 글의 의미를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-01-08", "statement": "우리 문화 및 타 문화의 다양한 관점에 대해 포용하고 공감하는 태도를 가진다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-01", "statement": "사실적 정보를 말이나 글로 설명한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-02", "statement": "경험이나 계획 또는 일이나 사건을 말이나 글로 설명한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-03", "statement": "상대방을 배려하고 존중하는 태도로 자신의 의견이나 감정을 표현한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-04", "statement": "듣거나 읽은 내용을 말이나 글로 요약한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-05", "statement": "서신, 신청서, 지원서 등의 서식을 목적에 맞게 작성한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-06", "statement": "글의 구조나 내용 및 표현을 점검하고 쓰기 윤리를 준수하여 고쳐 쓴다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-07", "statement": "다양한 매체와 적절한 전략을 활용하여 정보를 창의적으로 전달한다.", "verified": true, "review": false}, {"code": "12영Ⅰ-02-08", "statement": "협력적이고 능동적으로 말하기나 쓰기 과업을 수행한다.", "verified": true, "review": false}], "영어Ⅱ": [{"code": "12영Ⅱ-01-01", "statement": "다양한 주제에 대한 말이나 글의 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-02", "statement": "말이나 글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-03", "statement": "말이나 글에 나타난 화자, 필자, 인물 등의 심정이나 의도를 추론한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-04", "statement": "말이나 글에서 일이나 사건의 논리적 관계를 추론한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-05", "statement": "말이나 글의 맥락을 바탕으로 함축된 의미를 추론한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-06", "statement": "다양한 유형의 말이나 글의 전개 방식이나 구조를 파악한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-07", "statement": "적절한 전략을 적용하여 다양한 매체 자료의 말이나 글을 이해한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-01-08", "statement": "다양한 문화와 관점에 대해 포용하고 공감하는 태도를 가진다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-01", "statement": "다양한 주제에 대한 사실적 정보를 말이나 글로 설명한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-02", "statement": "지식과 경험을 활용하여 자신의 감상이나 느낌을 표현한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-03", "statement": "상대방을 배려하고 존중하는 태도로 자신의 의견이나 주장을 제시한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-04", "statement": "다양한 주제에 대해 듣거나 읽은 내용을 재구성하여 요약한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-05", "statement": "적절한 전략을 활용하여 논리적으로 대상을 설득한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-06", "statement": "자기소개서, 이력서, 보고서 등의 서식을 목적에 맞게 작성한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-07", "statement": "글을 쓰는 과정에서 글의 내용과 형식을 점검하고 쓰기 윤리를 준수하여 고쳐 쓴다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-08", "statement": "다양한 매체를 활용하여 정보를 창의적이고 효과적으로 전달한다.", "verified": true, "review": false}, {"code": "12영Ⅱ-02-09", "statement": "원활한 의견 교환을 위해 협력적이고 능동적으로 의사소통 활동에 참여한다.", "verified": true, "review": false}], "영어 독해와 작문": [{"code": "12영독01-01", "statement": "글의 세부 정보를 파악한다.", "verified": true, "review": false}, {"code": "12영독01-02", "statement": "글의 주제나 요지를 파악한다.", "verified": true, "review": false}, {"code": "12영독01-03", "statement": "화자나 필자의 심정이나 의도를 추론한다.", "verified": true, "review": false}, {"code": "12영독01-04", "statement": "글의 구조를 고려하여 내용의 논리적 관계를 파악한다.", "verified": true, "review": false}, {"code": "12영독01-05", "statement": "글의 맥락과 배경지식을 활용하여 함축적 의미를 추론한다.", "verified": true, "review": false}, {"code": "12영독01-06", "statement": "글의 전개 방식이나 구조를 파악한다.", "verified": true, "review": false}, {"code": "12영독01-07", "statement": "다양한 매체로 표현된 정보를 파악한다.", "verified": true, "review": false}, {"code": "12영독01-08", "statement": "다양한 의견과 문화에 대한 공감적 이해와 포용적 태도를 가진다.", "verified": true, "review": false}, {"code": "12영독01-09", "statement": "적절한 읽기 전략을 적용하여 자기주도적으로 읽기 활동에 참여한다.", "verified": true, "review": false}, {"code": "12영독02-01", "statement": "다양한 주제에 대한 사실적 정보를 글로 설명한다.", "verified": true, "review": false}, {"code": "12영독02-02", "statement": "자신의 경험이나 계획, 사건을 글로 설명한다.", "verified": true, "review": false}, {"code": "12영독02-03", "statement": "포용적 태도로 자신의 의견이나 감정을 제시한다.", "verified": true, "review": false}, {"code": "12영독02-04", "statement": "읽은 내용을 재구성하여 요약한다.", "verified": true, "review": false}, {"code": "12영독02-05", "statement": "자기소개서, 이력서, 이메일 등의 서식을 목적과 형식에 맞게 작성한다.", "verified": true, "review": false}, {"code": "12영독02-06", "statement": "내용이나 형식에 맞게 점검하고 쓰기 윤리를 준수하여 고쳐 쓴다.", "verified": true, "review": false}, {"code": "12영독02-07", "statement": "다양한 매체를 활용하여 형식 및 목적에 맞게 정보를 전달한다.", "verified": true, "review": false}, {"code": "12영독02-08", "statement": "적절한 쓰기 전략을 적용하여 자기주도적으로 쓰기 활동에 참여한다.", "verified": true, "review": false}], "심화 영어": [{"code": "12심영01-01", "statement": "다양한 주제나 기초 학문 분야 주제의 말이나 글의 주요 내용을 파악한다.", "verified": true, "review": false}, {"code": "12심영01-02", "statement": "다양한 장르의 말이나 글에서 화자, 필자, 등장인물 등의 심정이나 의도를 추론한다.", "verified": true, "review": false}, {"code": "12심영01-03", "statement": "다양한 장르의 말이나 글을 듣거나 읽고 이어질 내용을 예측한다.", "verified": true, "review": false}, {"code": "12심영01-04", "statement": "말이나 글의 구성 방식을 파악하여 내용의 논리적 관계를 추론한다.", "verified": true, "review": false}, {"code": "12심영01-05", "statement": "말이나 글로 표현된 어휘, 어구, 문장의 함축적 의미를 맥락에 맞게 추론한다.", "verified": true, "review": false}, {"code": "12심영01-06", "statement": "다양한 매체의 말이나 글에 표현된 의견이나 주장을 비판적으로 평가한다.", "verified": true, "review": false}, {"code": "12심영01-07", "statement": "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 말이나 글을 듣 거나 읽고 문화의 다양성에 대한 포용적인 태도를 기른다.", "verified": true, "review": false}, {"code": "12심영01-08", "statement": "적절한 전략을 적용하여 다양한 매체로 표현된 말이나 글을 이해한다.", "verified": true, "review": false}, {"code": "12심영02-01", "statement": "사실적 정보를 기술하거나 설명한다.", "verified": true, "review": false}, {"code": "12심영02-02", "statement": "다양한 장르의 글을 읽고 자신의 감상이나 느낌을 표현한다.", "verified": true, "review": false}, {"code": "12심영02-03", "statement": "상대방의 의사소통 방식을 고려하여 의견을 조정하며 토의한다.", "verified": true, "review": false}, {"code": "12심영02-04", "statement": "듣거나 읽은 내용을 자신의 말이나 글로 요약한다.", "verified": true, "review": false}, {"code": "12심영02-05", "statement": "말이나 글의 내용을 비교⋅대조한다.", "verified": true, "review": false}, {"code": "12심영02-06", "statement": "다양한 매체의 정보를 재구성하여 발표한다.", "verified": true, "review": false}, {"code": "12심영02-07", "statement": "글의 내용과 형식을 점검하여 정보 윤리에 맞게 고쳐 쓴다.", "verified": true, "review": false}, {"code": "12심영02-08", "statement": "적절한 전략을 적용하여 다양한 언어⋅문화적 배경을 가진 영어 사용자와 공감하며 소통하는 태도를 가진다.", "verified": true, "review": false}], "심화 영어 독해와 작문": [{"code": "12심독01-01", "statement": "다양한 분야의 기초 학문 주제에 관한 글을 읽고 주요 내용을 파악한다.", "verified": true, "review": false}, {"code": "12심독01-02", "statement": "이야기나 서사 및 운문을 읽고 필자나 등장인물의 심정이나 의도를 추론한다.", "verified": true, "review": false}, {"code": "12심독01-03", "statement": "글의 구성 방식을 고려하여 논리적 관계를 추론한다.", "verified": true, "review": false}, {"code": "12심독01-04", "statement": "글의 맥락과 배경지식을 활용하여 함축적 의미를 추론한다.", "verified": true, "review": false}, {"code": "12심독01-05", "statement": "다양한 문학 작품을 읽고 문학적 표현과 의미를 파악한다.", "verified": true, "review": false}, {"code": "12심독01-06", "statement": "다양한 유형의 글의 구조와 형식을 비교⋅분석한다.", "verified": true, "review": false}, {"code": "12심독01-07", "statement": "다양한 매체의 글의 내용 타당성을 평가하며 비판적으로 읽는다.", "verified": true, "review": false}, {"code": "12심독01-08", "statement": "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 글을 읽고 문화 간 차이에 대해 포용적인 태도를 갖춘다.", "verified": true, "review": false}, {"code": "12심독01-09", "statement": "적절한 읽기 전략을 적용하여 스스로 읽기 과정을 점검하며 읽는다.", "verified": true, "review": false}, {"code": "12심독02-01", "statement": "다양한 분야의 기초 학문 주제에 관하여 사실적 정보를 기술하거나 설명하는 글을 쓴다.", "verified": true, "review": false}, {"code": "12심독02-02", "statement": "이야기나 서사 및 운문에 대해 자신의 감상이나 느낌을 표현하는 글을 쓴다.", "verified": true, "review": false}, {"code": "12심독02-03", "statement": "다양한 주제에 관하여 상대방을 설득하는 글을 쓴다.", "verified": true, "review": false}, {"code": "12심독02-04", "statement": "다양한 기초 학문 분야의 주제에 관하여 듣거나 읽고 주요 정보를 요약한다.", "verified": true, "review": false}, {"code": "12심독02-05", "statement": "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 글을 읽고 문화 간 차이에 대해 비교⋅대조하는 글을 쓴다.", "verified": true, "review": false}, {"code": "12심독02-06", "statement": "다양한 매체 정보를 분석⋅종합⋅비평하여 재구성한다.", "verified": true, "review": false}, {"code": "12심독02-07", "statement": "사회적으로 이슈가 되는 주제에 관하여 정보 윤리를 준수하며 비판적이고 독창적인 글을 쓴다.", "verified": true, "review": false}, {"code": "12심독02-08", "statement": "다양한 분야의 주제에 관하여 적절한 쓰기 전략을 적용하여 글을 점검하고 고쳐 쓴다.", "verified": true, "review": false}], "영어 발표와 토론": [{"code": "12영발01-01", "statement": "발표의 목적과 맥락에 맞게 정보를 수집하고 발표 개요를 준비한다.", "verified": true, "review": false}, {"code": "12영발01-02", "statement": "자신이 경험한 일화나 듣거나 읽은 이야기를 이야기 구조에 맞게 소개한다.", "verified": true, "review": false}, {"code": "12영발01-03", "statement": "사물, 개념, 방법, 절차, 통계 자료 등에 대한 사실적 정보를 설명한다.", "verified": true, "review": false}, {"code": "12영발01-04", "statement": "사실, 가치, 정책 등에 대한 자신의 관점을 설득력 있게 전달한다.", "verified": true, "review": false}, {"code": "12영발01-05", "statement": "다양한 매체를 활용하여 정보 윤리를 준수하며 발표한다.", "verified": true, "review": false}, {"code": "12영발01-06", "statement": "문화 간 다양한 언어적⋅비언어적 의사소통 방식을 이해하고 적용한다.", "verified": true, "review": false}, {"code": "12영발01-07", "statement": "적절한 발표 기법 및 의사소통 전략을 적용한다.", "verified": true, "review": false}, {"code": "12영발01-08", "statement": "발표 과정 및 결과에 대해서 평가하고 비판적으로 성찰한다.", "verified": true, "review": false}, {"code": "12영발02-01", "statement": "토론의 목적과 맥락에 맞게 정보를 수집하고 토론 개요를 준비한다.", "verified": true, "review": false}, {"code": "12영발02-02", "statement": "학술 자료, 통계, 사례 등 주장에 대한 근거를 설명한다.", "verified": true, "review": false}, {"code": "12영발02-03", "statement": "토론 논제에 대한 자신의 관점을 설득력 있게 전달한다.", "verified": true, "review": false}, {"code": "12영발02-04", "statement": "상대방 주장의 논리를 분석하여 반대 심문하며 토론한다.", "verified": true, "review": false}, {"code": "12영발02-05", "statement": "다양한 매체를 활용하여 정보 윤리를 준수하며 토론한다.", "verified": true, "review": false}, {"code": "12영발02-06", "statement": "문화 간 다양한 언어적⋅비언어적 의사소통 방식을 이해하고 적용한다.", "verified": true, "review": false}, {"code": "12영발02-07", "statement": "적절한 토론 기법 및 의사소통 전략을 적용한다.", "verified": true, "review": false}, {"code": "12영발02-08", "statement": "토론 과정 및 결과에 대해서 평가하고 비판적으로 성찰한다.", "verified": true, "review": false}], "영미 문학 읽기": [{"code": "12영문01-01", "statement": "다양한 장르와 주제의 문학 작품을 읽고 주요 내용을 요약한다.", "verified": true, "review": false}, {"code": "12영문01-02", "statement": "문학 작품을 읽고 필자나 인물의 의도나 목적을 파악한다.", "verified": true, "review": false}, {"code": "12영문01-03", "statement": "문학 작품을 읽고 자신의 느낌이나 감상을 공유하고 표현한다.", "verified": true, "review": false}, {"code": "12영문01-04", "statement": "이야기나 희곡을 읽고 작품의 구조를 분석하여 구성 요소를 설명한다.", "verified": true, "review": false}, {"code": "12영문01-05", "statement": "시를 읽고 운율, 이미지, 은유, 상징 등의 문학적 비유 표현과 의미를 파악하고, 창의 적인 말이나 글의 형태로 표현한다.", "verified": true, "review": false}, {"code": "12영문01-06", "statement": "다양한 매체를 활용하여 문학 작품의 내용을 다양한 관점으로 분석⋅비평한다.", "verified": true, "review": false}, {"code": "12영문01-07", "statement": "문학 작품을 읽고 우리 문화와 타 문화의 생활 양식, 사고방식, 의사소통 방식의 차 이와 다양성에 대해 비교⋅분석한다.", "verified": true, "review": false}, {"code": "12영문01-08", "statement": "문학 작품을 읽고 표현이나 주제의 예술적 가치에 대한 심미적인 태도를 기른다.", "verified": true, "review": false}], "실생활 영어 회화": [{"code": "12실영01-01", "statement": "실생활에 관한 말이나 대화를 듣고 핵심 정보를 파악한다.", "verified": true, "review": false}, {"code": "12실영01-02", "statement": "실생활에 관한 말이나 대화를 듣고 화자의 의도나 목적을 추론한다.", "verified": true, "review": false}, {"code": "12실영01-03", "statement": "자신이나 주변 사람 또는 사물을 자신감 있게 소개한다.", "verified": true, "review": false}, {"code": "12실영01-04", "statement": "존중과 배려의 자세로 상대방의 말을 경청하고 자신의 의견이나 감정을 표현한다.", "verified": true, "review": false}, {"code": "12실영01-05", "statement": "실생활에 관한 경험이나 사건 또는 간단한 시각 자료를 묘사한다.", "verified": true, "review": false}, {"code": "12실영01-06", "statement": "실생활에 필요한 일의 방법이나 절차를 설명한다.", "verified": true, "review": false}, {"code": "12실영01-07", "statement": "실생활에서 상황이나 목적에 맞게 대화를 이어 간다.", "verified": true, "review": false}, {"code": "12실영01-08", "statement": "의사소통 상황이나 목적에 맞게 언어적⋅비언어적 표현을 사용하여 반응한다.", "verified": true, "review": false}, {"code": "12실영01-09", "statement": "의사소통 상황이나 목적에 맞게 적절한 전략을 적용하여 대화에 참여한다.", "verified": true, "review": false}], "미디어 영어": [{"code": "12미영01-01", "statement": "영어 검색 엔진을 활용하여 필요한 정보를 찾아낸다.", "verified": true, "review": false}, {"code": "12미영01-02", "statement": "다양한 주제에 대한 창의적 문제 해결을 위해 미디어를 활용하여 협업한다.", "verified": true, "review": false}, {"code": "12미영01-03", "statement": "미디어 정보에서 핵심어를 추출하여 내용을 요약하거나 재구성한다.", "verified": true, "review": false}, {"code": "12미영01-04", "statement": "미디어 정보를 비판적 태도로 검색, 선정, 비교 및 분석한다.", "verified": true, "review": false}, {"code": "12미영01-05", "statement": "목적이나 대상에 적합한 미디어를 활용하여 의견이나 정보를 공유한다.", "verified": true, "review": false}, {"code": "12미영01-06", "statement": "미디어 정보를 융합하고 적절한 도구를 활용하여 콘텐츠를 제작한다.", "verified": true, "review": false}, {"code": "12미영01-07", "statement": "미디어에서 접하는 다양한 시청각 단서를 이해하거나 적절하게 표현한다.", "verified": true, "review": false}, {"code": "12미영01-08", "statement": "미디어에 제시된 작품을 감상하고 다양한 관점에서 평가한다.", "verified": true, "review": false}, {"code": "12미영01-09", "statement": "미디어 정보를 창의적⋅비판적으로 처리하기 위해 정보의 출처를 확인하고 정보 보안을 준수한다.", "verified": true, "review": false}, {"code": "12미영01-10", "statement": "오류 수정을 위해 디지털 도구를 적절히 활용한다.", "verified": true, "review": false}], "세계 문화와 영어": [{"code": "12세영01-01", "statement": "적절한 전략을 사용하여 다양한 장르와 매체의 문화 정보나 문화적 산물의 핵심 내용을 파악한다.", "verified": true, "review": false}, {"code": "12세영01-02", "statement": "문화 관련 주요 개념을 적용하여 문화 현상을 분석하고 새로운 관점으로 설명한다.", "verified": true, "review": false}, {"code": "12세영01-03", "statement": "타 문화 및 언어에 대한 존중을 바탕으로 문화 정보를 수용하고 자신의 의견을 표현한다.", "verified": true, "review": false}, {"code": "12세영01-04", "statement": "문화 현상이나 문화적 산물을 비교⋅대조하여 문화의 보편성과 특수성을 파악한다.", "verified": true, "review": false}, {"code": "12세영01-05", "statement": "문화적 산물이나 문화 현상에 내재된 문화적 전제, 관점 또는 가치관을 추론한다.", "verified": true, "review": false}, {"code": "12세영01-06", "statement": "다른 문화권의 관습, 규범, 가치, 사고방식, 행동 양식 또는 의사소통 방식을 이해하고 자신의 문화 인식 및 관점을 비판적으로 성찰한다.", "verified": true, "review": false}, {"code": "12세영01-07", "statement": "자발적⋅지속적 관심과 흥미를 가지고 다양한 문화적 산물을 감상하고 표현한다.", "verified": true, "review": false}, {"code": "12세영01-08", "statement": "세계 영어에 대한 이해를 바탕으로 적절한 전략과 태도를 갖추어 의사소통에 참여한다.", "verified": true, "review": false}, {"code": "12세영01-09", "statement": "다양한 장르와 매체에서 검색⋅수집한 문화 정보를 요약하거나 목적에 맞게 재구성한다.", "verified": true, "review": false}, {"code": "12세영01-10", "statement": "정보 윤리를 준수하여 다양한 목적의 문화 콘텐츠를 제작하여 공유한다.", "verified": true, "review": false}], "직무 영어": [{"code": "12직영01-01", "statement": "진로 및 직무 관련 주제에 관하여 주요 내용을 파악한다.", "verified": true, "review": false}, {"code": "12직영01-02", "statement": "직무 수행과 관련된 말이나 대화를 듣고 상황 및 화자 간의 관계를 파악한다.", "verified": false, "review": true}, {"code": "12직영01-03", "statement": "진로 탐색 및 직무 수행과 관련된 일이나 사건의 절차나 순서를 파악한다.", "verified": true, "review": false}, {"code": "12직영01-04", "statement": "직무 수행과 관련된 정보에 대해 적절한 의사소통 전략을 적용하여 묻고 답한다.", "verified": true, "review": false}, {"code": "12직영01-05", "statement": "직무 수행과 관련된 사실적 정보를 다양한 매체를 활용하여 재구성하여 전달한다.", "verified": true, "review": false}, {"code": "12직영01-06", "statement": "진로 탐색 및 직무 수행 상황이나 목적에 맞는 서식의 글을 작성한다.", "verified": true, "review": false}, {"code": "12직영01-07", "statement": "직무와 관련된 문화의 다양성에 대해 공감하며 협력적으로 소통하는 태도를 가진다.", "verified": true, "review": false}, {"code": "12직영01-08", "statement": "직무 의사소통과 관련하여 개인의 권리와 정보 보안에 대한 책무성을 인식한다.", "verified": true, "review": false}]};
/* 2022 개정 영어과 성취수준 A·C·E — 학교 서술형 채점기준표의 평가기준 상·중·하에 글자 그대로 쓴다.
   출처: kr-curriculum-2022 데이터셋 levels 필드(성취수준 문서). 자동 생성 — 손으로 고치지 마세요. */
const ENGLISH_LEVELS_2022 = {"공통영어1|10공영1-01-01": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "공통영어1|10공영1-01-02": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "공통영어1|10공영1-01-03": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 말이나 글의 분위기나 화자나 인물의 심정 및 의도 등을 정확하게 추론할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 말이나 글의 분위기나 화자나 인물의 심정 및 의도 등을 대략적으로 추론할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 말이나 글의 분위기나 화자나 인물의 심정 및 의도 등을 제한적으로 추론할 수 있다."], "공통영어1|10공영1-01-04": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 일이나 사건의 논리적 관계를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 일이나 사건의 논리적 관계를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 일이나 사건의 논리적 관계를 제한적으로 파악할 수 있다."], "공통영어1|10공영1-01-05": ["다양한 유형의 길고 복잡한 말이나 글에 포함된 표현의 함축적 의미를 사실 정보와 맥락 정보를 활용하여 정확하게 추론할 수 있다.", "다양한 유형의 말이나 글에 포함된 표현의 함축적 의미를 사실 정보를 활용하여 대략적으로 추론할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에 포함된 표현의 함축적 의미를 단순한 사실 정보를 활용하여 제한적으로 추론할 수 있다."], "공통영어1|10공영1-01-06": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 내용의 전개 방식이나 구조를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 내용의 전개 방식이나 구조를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 내용의 전개 방식이나 구조를 제한적으로 파악할 수 있다."], "공통영어1|10공영1-01-07": ["말이나 글의 이해를 위한 적절한 전략을 다양하게 적용할 수 있다.", "말이나 글의 이해를 위한 적절한 전략을 대략적으로 적용할 수 있다.", "말이나 글의 이해를 위한 적절한 전략을 제한적으로 적용할 수 있다."], "공통영어1|10공영1-01-08": ["말이나 글을 분석할 때 화자나 필자의 다양한 관점이나 의견을 적극적으로 포용하는 태도를 보인다.", "말이나 글을 분석할 때 화자나 필자의 다양한 관점이나 의견을 비교적 적극적으로 포용하는 태도를 보인다.", "말이나 글을 분석할 때 화자나 필자의 다양한 관점이나 의견을 포용하려고 노력하는 태도를 보인다."], "공통영어1|10공영1-02-01": ["실물, 그림, 사진, 도표 등을 활용하여 다양하고 적절한 어휘와 언어 형식으로 내용을 정확하게 설명할 수 있다.", "실물, 그림, 사진, 도표 등을 활용하여 적절한 어휘와 언어 형식으로 내용을 대략적으로 설명할 수 있다.", "실물, 그림, 사진, 도표 등을 활용하여 주어진 어휘와 언어 형식으로 내용을 제한적으로 설명할 수 있다."], "공통영어1|10공영1-02-02": ["사실적 정보나 지식을 다양하고 적절한 어휘와 언어 형식을 활용하여 말이나 글로 정확하게 전달할 수 있다.", "사실적 정보나 지식을 적절한 어휘와 언어 형식을 활용하여 말이나 글로 대략적으로 전달할 수 있다.", "사실적 정보나 지식을 주어진 어휘와 언어 형식을 활용하여 말이나 글로 제한적으로 전달할 수 있다."], "공통영어1|10공영1-02-03": ["경험이나 계획 등을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 말하거나 기술할 수 있다.", "경험이나 계획 등을 적절한 어휘와 언어 형식을 활용하여 대략적으로 말하거나 기술할 수 있다.", "경험이나 계획 등을 주어진 어휘와 언어 형식을 활용하여 제한적으로 말하거나 기술할 수 있다."], "공통영어1|10공영1-02-04": ["자신의 생각이나 의견, 감정, 감상 등을 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 표현할 수 있다.", "자신의 생각이나 의견, 감정, 감상 등을 적절한 어휘와 언어 형식을 활용하여 대략적으로 표현할 수 있다.", "자신의 생각이나 의견, 감정, 감상 등을 주어진 어휘와 언어 형식을 활용하여 제한적으로 표현할 수 있다."], "공통영어1|10공영1-02-05": ["듣거나 읽은 내용을 다양하고 적절한 어휘와 언어 형식으로 요약하여 정확하게 말하거나 기술할 수 있다.", "듣거나 읽은 내용을 적절한 어휘와 언어 형식으로 요약하여 대략적으로 말하거나 기술할 수 있다.", "듣거나 읽은 내용을 주어진 어휘와 언어 형식으로 요약하여 제한적으로 말하거나 기술할 수 있다."], "공통영어1|10공영1-02-06": ["말이나 글의 어휘나 표현을 점검하여 다양하고 적절한 어휘와 언어 형식으로 내용을 명확하게 전달할 수 있다.", "말이나 글의 어휘나 표현을 점검하여 적절한 어휘와 언어 형식으로 내용을 대략적으로 전달할 수 있다.", "말이나 글의 어휘나 표현을 점검하여 주어진 어휘와 언어 형식으로 내용을 제한적으로 전달할 수 있다."], "공통영어1|10공영1-02-07": ["적절한 전략과 다양한 매체를 다양하게 활용하여 상황과 목적에 맞게 말하거나 쓸 수 있다.", "적절한 전략과 다양한 매체를 대략적으로 활용하여 상황과 목적에 맞게 말하거나 쓸 수 있다.", "적절한 전략과 다양한 매체를 제한적으로 활용하여 상황과 목적에 맞게 말하거나 쓸 수 있다."], "공통영어1|10공영1-02-08": ["말하거나 쓸 때 상대방의 생각이나 관점을 존중하고 언어 예절을 갖추어 적극적으로 표현하는 태도를 보인다.", "말하거나 쓸 때 상대방의 생각이나 관점을 존중하고 언어 예절을 갖추어 비교적 적극적으로 표현하는 태도를 보인다.", "말하거나 쓸 때 상대방의 생각이나 관점을 존중하고 언어 예절을 갖추어 표현하려고 노력하는 태도를 보인다."], "공통영어2|10공영2-01-01": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "공통영어2|10공영2-01-02": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "공통영어2|10공영2-01-03": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 말이나 글의 분위기나 등장인물의 심정 및 의도 등을 정확하게 추론할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 말이나 글의 분위기나 등장인물의 심정 및 의도 등을 대략적으로 추론할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 말이나 글의 분위기나 화자나 인물의 심정 및 의도 등을 제한적으로 추론할 수 있다."], "공통영어2|10공영2-01-04": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 일이나 사건의 논리적 관계를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 일이나 사건의 논리적 관계를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 일이나 사건의 논리적 관계를 제한적으로 파악할 수 있다."], "공통영어2|10공영2-01-05": ["다양한 유형의 길고 복잡한 말이나 글에 포함된 표현의 함축적 의미를 사실 정보와 맥락 정보를 활용하여 정확하게 추론할 수 있다.", "다양한 유형의 말이나 글에 포함된 표현의 함축적 의미를 사실 정보를 활용하여 대략적으로 추론할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에 포함된 표현의 함축적 의미를 단순한 사실 정보를 활용하여 제한적으로 추론할 수 있다."], "공통영어2|10공영2-01-06": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 내용의 전개 방식이나 구조를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 내용의 전개 방식이나 구조를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 내용의 전개 방식이나 구조를 제한적으로 파악할 수 있다."], "공통영어2|10공영2-01-07": ["다양한 매체의 길고 복잡한 말이나 글을 비판적 관점을 가지고 정확하게 이해할 수 있다.", "다양한 매체의 말이나 글을 비판적 관점을 가지고 대략적으로 이해할 수 있다.", "다양한 매체의 짧고 간단한 말이나 글을 비판적 관점을 가지고 제한적으로 이해할 수 있다."], "공통영어2|10공영2-01-08": ["말이나 글의 이해를 위한 적절한 전략을 다양하게 적용할 수 있다.", "말이나 글의 이해를 위한 적절한 전략을 대략적으로 적용할 수 있다.", "말이나 글의 이해를 위한 적절한 전략을 제한적으로 적용할 수 있다."], "공통영어2|10공영2-02-01": ["실물, 그림, 사진, 도표 등을 활용하여 다양하고 적절한 어휘와 언어 형식으로 내용을 정확하게 설명할 수 있다.", "실물, 그림, 사진, 도표 등을 활용하여 적절한 어휘와 언어 형식으로 내용을 대략적으로 설명할 수 있다.", "실물, 그림, 사진, 도표 등을 활용하여 주어진 어휘와 언어 형식으로 내용을 제한적으로 설명할 수 있다."], "공통영어2|10공영2-02-02": ["사실적 정보나 지식을 다양하고 적절한 어휘와 언어 형식을 활용하여 말이나 글로 정확하게 전달할 수 있다.", "사실적 정보나 지식을 적절한 어휘와 언어 형식을 활용하여 말이나 글로 대략적으로 전달할 수 있다.", "사실적 정보나 지식을 주어진 어휘와 언어 형식을 활용하여 말이나 글로 제한적으로 전달할 수 있다."], "공통영어2|10공영2-02-03": ["경험이나 계획 등을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 말하거나 기술할 수 있다.", "경험이나 계획 등을 적절한 어휘와 언어 형식을 활용하여 대략적으로 말하거나 기술할 수 있다.", "경험이나 계획 등을 주어진 어휘와 언어 형식을 활용하여 제한적으로 말하거나 기술할 수 있다."], "공통영어2|10공영2-02-04": ["자신의 생각이나 의견, 감정, 감상 등을 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 표현할 수 있다.", "자신의 생각이나 의견, 감정, 감상 등을 적절한 어휘와 언어 형식을 활용하여 대략적으로 표현할 수 있다.", "자신의 생각이나 의견, 감정, 감상 등을 주어진 어휘와 언어 형식을 활용하여 제한적으로 표현할 수 있다."], "공통영어2|10공영2-02-05": ["듣거나 읽은 내용을 다양하고 적절한 어휘와 언어 형식으로 요약하여 정확하게 말하거나 기술할 수 있다.", "듣거나 읽은 내용을 적절한 어휘와 언어 형식으로 요약하여 대략적으로 말하거나 기술할 수 있다.", "듣거나 읽은 내용을 주어진 어휘와 언어 형식으로 요약하여 제한적으로 말하거나 기술할 수 있다."], "공통영어2|10공영2-02-06": ["다양한 소통의 목적에 맞게 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 말하거나 글로 표현할 수 있다.", "다양한 소통의 목적에 맞게 적절한 어휘와 언어 형식을 활용하여 대략적으로 말하거나 글로 표현할 수 있다.", "다양한 소통의 목적에 맞게 주어진 어휘와 언어 형식을 활용하여 제한적으로 말하거나 글로 표현할 수 있다."], "공통영어2|10공영2-02-07": ["말이나 글의 어휘나 표현을 점검하여 다양하고 적절한 어휘와 언어 형식으로 내용을 명확하게 전달할 수 있다.", "말이나 글의 어휘나 표현을 점검하여 적절한 어휘와 언어 형식으로 내용을 대략적으로 전달할 수 있다.", "말이나 글의 어휘나 표현을 점검하여 주어진 어휘와 언어 형식으로 내용을 제한적으로 전달할 수 있다."], "공통영어2|10공영2-02-08": ["적절한 전략과 다양한 매체를 다양하게 활용하여 상황과 목적에 맞게 말하거나 쓸 수 있다.", "적절한 전략과 다양한 매체를 대략적으로 활용하여 상황과 목적에 맞게 말하거나 쓸 수 있다.", "적절한 전략과 다양한 매체를 제한적으로 활용하여 상황과 목적에 맞게 말하거나 쓸 수 있다."], "공통영어2|10공영2-02-09": ["말하거나 쓸 때 다른 사람과 의견을 조율하며 문제 해결을 위해 협력하는 태도를 적극적으로 보인다.", "말하거나 쓸 때 다른 사람과 의견을 조율하며 문제 해결을 위해 협력하는 태도를 비교적 적극적으로 보인다.", "말하거나 쓸 때 다른 사람과 의견을 조율하며 문제 해결을 위해 협력하려고 노력하는 태도를 보인다."], "기본영어1|10기영1-01-01": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "기본영어1|10기영1-01-02": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "기본영어1|10기영1-01-03": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 화자나 필자 또는 인물의 의도 및 목적을 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 화자나 필자 또는 인물의 의도 및 목적을 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 화자나 필자 또는 인물의 의도 및 목적을 제한적으로 파악할 수 있다."], "기본영어1|10기영1-01-04": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 화자나 필자 또는 인물의 심정이나 태도를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 화자나 필자 또는 인물의 심정이나 태도를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 화자나 필자 또는 인물의 심정이나 태도를 제한적으로 파악할 수 있다."], "기본영어1|10기영1-01-05": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 일이나 사건의 절차나 순서를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 일이나 사건의 절차나 순서를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 일이나 사건의 절차나 순서를 제한적으로 파악할 수 있다."], "기본영어1|10기영1-01-06": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 내용의 전개 방식이나 구조를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 내용의 전개 방식이나 구조를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 내용의 전개 방식이나 구조를 제한적으로 파악할 수 있다."], "기본영어1|10기영1-01-07": ["말이나 글을 듣거나 읽을 때 적절한 전략을 다양하게 적용하고 성찰할 수 있다.", "말이나 글을 듣거나 읽을 때 적절한 전략을 대략적으로 적용하고 성찰할 수 있다.", "말이나 글을 듣거나 읽을 때 적절한 전략을 제한적으로 적용하고 성찰할 수 있다."], "기본영어1|10기영1-01-08": ["다양한 매체로 듣거나 읽으며 학습 동기를 형성하려는 태도를 적극적으로 보인다.", "다양한 매체로 듣거나 읽으며 학습 동기를 형성하려는 태도를 비교적 적극적으로 보인다.", "다양한 매체로 듣거나 읽으며 학습 동기를 형성하려고 노력하는 태도를 보인다."], "기본영어1|10기영1-02-01": ["실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 설명할 수 있다.", "실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 대략적으로 설명할 수 있다.", "실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 주어진 어휘와 언어 형식을 활용하여 제한적으로 설명할 수 있다."], "기본영어1|10기영1-02-02": ["경험이나 사건을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 묘사할 수 있다.", "경험이나 사건을 적절한 어휘와 언어 형식을 활용하여 대략적으로 묘사할 수 있다.", "경험이나 사건을 주어진 어휘와 언어 형식을 활용하여 제한적으로 묘사할 수 있다."], "기본영어1|10기영1-02-03": ["자신의 의견이나 감정을 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 표현할 수 있다.", "자신의 의견이나 감정을 적절한 어휘와 언어 형식을 활용하여 대략적으로 표현할 수 있다.", "자신의 의견이나 감정을 주어진 어휘와 언어 형식을 활용하여 제한적으로 표현할 수 있다."], "기본영어1|10기영1-02-04": ["말하거나 쓰는 목적에 적합한 매체를 활용하여 다양하고 적절한 어휘와 언어 형식으로 정보를 정확하게 전달할 수 있다.", "말하거나 쓰는 목적에 적합한 매체를 활용하여 적절한 어휘와 언어 형식으로 정보를 대략적으로 전달할 수 있다.", "말하거나 쓰는 목적에 적합한 매체를 활용하여 주어진 어휘와 언어 형식으로 정보를 제한적으로 전달할 수 있다."], "기본영어1|10기영1-02-05": ["주어진 서식에 맞게 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 말하거나 쓸 수 있다.", "주어진 서식에 맞게 적절한 어휘와 언어 형식을 활용하여 대략적으로 말하거나 쓸 수 있다.", "주어진 서식에 맞게 주어진 어휘와 언어 형식을 활용하여 제한적으로 말하거나 쓸 수 있다."], "기본영어1|10기영1-02-06": ["말이나 글의 목적에 맞게 내용이나 표현을 점검하여 다양하고 적절한 어휘와 언어 형식으로 정확하게 고쳐 쓸 수 있다.", "말이나 글의 목적에 맞게 내용이나 표현을 점검하여 적절한 어휘와 언어 형식으로 대략적으로 고쳐 쓸 수 있다.", "말이나 글의 목적에 맞게 내용이나 표현을 점검하여 주어진 어휘와 언어 형식으로 제한적으로 고쳐 쓸 수 있다."], "기본영어1|10기영1-02-07": ["적절한 말하기 또는 쓰기 전략을 다양하게 적용하고 성찰할 수 있다.", "적절한 말하기 또는 쓰기 전략을 대략적으로 적용하고 성찰할 수 있다.", "적절한 말하기 또는 쓰기 전략을 제한적으로 적용하고 성찰할 수 있다."], "기본영어1|10기영1-02-08": ["의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여하는 태도를 적극적으로 보인다.", "의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여하는 태도를 비교적 적극적으로 보인다.", "의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여하려고 노력하는 태도를 보인다."], "기본영어2|10기영2-01-01": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "기본영어2|10기영2-01-02": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "기본영어2|10기영2-01-03": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 화자나 필자 또는 인물의 의도 및 목적을 근거를 찾아 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 화자나 필자 또는 인물의 의도 및 목적을 근거를 찾아 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 화자나 필자 또는 인물의 의도 및 목적을 근거를 찾아 제한적으로 파악할 수 있다."], "기본영어2|10기영2-01-04": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 화자나 필자 또는 인물의 심정이나 태도를 근거를 찾아 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 화자나 필자 또는 인물의 심정이나 태도를 근거를 찾아 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 화자나 필자 또는 인물의 심정이나 태도를 근거를 찾아 제한적으로 파악할 수 있다."], "기본영어2|10기영2-01-05": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 일이나 사건의 절차나 순서를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 일이나 사건의 절차나 순서를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 일이나 사건의 절차나 순서를 제한적으로 파악할 수 있다."], "기본영어2|10기영2-01-06": ["다양한 유형의 길고 복잡한 말이나 글에서 사실 정보와 맥락 정보를 활용하여 내용의 전개 구조 및 논리적 관계를 정확하게 파악할 수 있다.", "다양한 유형의 말이나 글에서 사실 정보를 활용하여 내용의 전개 구조 및 논리적 관계를 대략적으로 파악할 수 있다.", "다양한 유형의 짧고 간단한 말이나 글에서 단순한 사실 정보를 활용하여 내용의 전개 구조 및 논리적 관계를 제한적으로 파악할 수 있다."], "기본영어2|10기영2-01-07": ["말이나 글을 듣거나 읽을 때 적절한 전략을 다양하게 적용하고 성찰할 수 있다.", "말이나 글을 듣거나 읽을 때 적절한 전략을 대략적으로 적용하고 성찰할 수 있다.", "말이나 글을 듣거나 읽을 때 적절한 전략을 제한적으로 적용하고 성찰할 수 있다."], "기본영어2|10기영2-01-08": ["다양한 매체로 듣거나 읽으며 학습 동기를 형성하려는 태도를 적극적으로 보인다.", "다양한 매체로 듣거나 읽으며 학습 동기를 형성하려는 태도를 비교적 적극적으로 보인다.", "다양한 매체로 듣거나 읽으며 학습 동기를 형성하려고 노력하는 태도를 보인다."], "기본영어2|10기영2-02-01": ["실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 설명할 수 있다.", "실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 대략적으로 설명할 수 있다.", "실물, 그림, 사진, 도표 등에 포함된 사실적 정보를 주어진 어휘와 언어 형식을 활용하여 제한적으로 설명할 수 있다."], "기본영어2|10기영2-02-02": ["경험이나 사건을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 묘사할 수 있다.", "경험이나 사건을 적절한 어휘와 언어 형식을 활용하여 대략적으로 묘사할 수 있다.", "경험이나 사건을 주어진 어휘와 언어 형식을 활용하여 제한적으로 묘사할 수 있다."], "기본영어2|10기영2-02-03": ["자신의 의견이나 감정을 다양하고 적절한 어휘와 언어 형식을 활용하여 근거를 들어 명확하게 표현할 수 있다.", "자신의 의견이나 감정을 적절한 어휘와 언어 형식을 활용하여 근거를 들어 대략적으로 표현할 수 있다.", "자신의 의견이나 감정을 주어진 어휘와 언어 형식을 활용하여 근거를 들어 제한적으로 표현할 수 있다."], "기본영어2|10기영2-02-04": ["말하거나 쓰는 목적에 적합한 매체를 활용하여 다양하고 적절한 어휘와 언어 형식으로 정보를 정확하게 전달할 수 있다.", "말하거나 쓰는 목적에 적합한 매체를 활용하여 적절한 어휘와 언어 형식으로 정보를 대략적으로 전달할 수 있다.", "말하거나 쓰는 목적에 적합한 매체를 활용하여 주어진 어휘와 언어 형식으로 정보를 제한적으로 전달할 수 있다."], "기본영어2|10기영2-02-05": ["주어진 서식을 활용하여 다양하고 적절한 어휘와 언어 형식으로 정확하게 말하거나 쓸 수 있다.", "주어진 서식을 활용하여 적절한 어휘와 언어 형식으로 대략적으로 말하거나 쓸 수 있다.", "주어진 서식을 활용하여 주어진 어휘와 언어 형식으로 제한적으로 말하거나 쓸 수 있다."], "기본영어2|10기영2-02-06": ["말이나 글의 목적에 맞게 내용이나 표현을 점검하여 다양하고 적절한 어휘와 언어 형식으로 정확하게 고쳐 쓸 수 있다.", "말이나 글의 목적에 맞게 내용이나 표현을 점검하여 적절한 어휘와 언어 형식으로 대략적으로 고쳐 쓸 수 있다.", "말이나 글의 목적에 맞게 내용이나 표현을 점검하여 주어진 어휘와 언어 형식으로 제한적으로 고쳐 쓸 수 있다."], "기본영어2|10기영2-02-07": ["적절한 말하기 또는 쓰기 전략을 다양하게 적용하고 성찰할 수 있다.", "적절한 말하기 또는 쓰기 전략을 대략적으로 적용하고 성찰할 수 있다.", "적절한 말하기 또는 쓰기 전략을 제한적으로 적용하고 성찰할 수 있다."], "기본영어2|10기영2-02-08": ["의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여하는 태도를 적극적으로 보인다.", "의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여하는 태도를 비교적 적극적으로 보인다.", "의사소통 활동에 흥미와 자신감을 가지고 능동적으로 참여하려고 노력하는 태도를 보인다."], "영어Ⅰ|12영Ⅰ-01-01": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "영어Ⅰ|12영Ⅰ-01-02": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "영어Ⅰ|12영Ⅰ-01-03": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 화자나 필자의 심정이나 의도를 정확하게 추론할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 화자나 필자의 심정이나 의도를 대략적으로 추론할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 화자나 필자의 심정이나 의도를 제한적으로 추론할 수 있다."], "영어Ⅰ|12영Ⅰ-01-04": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 일이나 사건의 논리적 관계를 정확하게 파악할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 일이나 사건의 논리적 관계를 대략적으로 파악할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 일이나 사건의 논리적 관계를 제한적으로 파악할 수 있다."], "영어Ⅰ|12영Ⅰ-01-05": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글의 맥락을 바탕으로 어구나 문장의 함축적 의미를 정확하게 추론할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글의 맥락을 바탕으로 어구나 문장의 함축적 의미를 대략적으로 추론할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글의 맥락을 바탕으로 어구나 문장의 함축적 의미를 제한적으로 추론할 수 있다."], "영어Ⅰ|12영Ⅰ-01-06": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 말이나 글의 전개 방식이나 구조를 정확하게 파악할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 말이나 글의 전개 방식이나 구조를 대략적으로 파악할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 말이나 글의 전개 방식이나 구조를 제한적으로 파악할 수 있다."], "영어Ⅰ|12영Ⅰ-01-07": ["적절한 전략을 효과적으로 활용하여 다양한 매체로 된 말이나 글의 의미를 정확하게 파악할 수 있다.", "적절한 전략을 대략적으로 활용하여 다양한 매체로 된 말이나 글의 의미를 대략적으로 파악할 수 있다.", "적절한 전략을 제한적으로 활용하여 다양한 매체로 된 말이나 글의 의미를 제한적으로 파악할 수 있다."], "영어Ⅰ|12영Ⅰ-01-08": ["우리 문화 및 타 문화의 다양한 관점에 대해 적극적으로 포용하고 공감하는 태도를 보인다.", "우리 문화 및 타 문화의 다양한 관점에 대해 비교적 적극적으로 포용하고 공감하는 태도를 보인다.", "우리 문화 및 타 문화의 다양한 관점에 대해 포용하며 공감하려고 노력하는 태도를 보인다."], "영어Ⅰ|12영Ⅰ-02-01": ["다양한 유형과 일반적 주제에 대한 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 말이나 글로 정확하게 설명할 수 있다.", "다양한 유형과 일반적 주제에 대한 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 말이나 글로 대략적으로 설명할 수 있다.", "다양한 유형과 일반적 주제에 대한 사실적 정보를 주어진 어휘와 언어 형식을 활용하여 말이나 글로 제한적으로 설명할 수 있다."], "영어Ⅰ|12영Ⅰ-02-02": ["경험이나 계획 또는 일이나 사건을 다양하고 적절한 어휘와 언어 형식을 활용하여 말이나 글로 정확하게 설명할 수 있다.", "경험이나 계획 또는 일이나 사건을 적절한 어휘와 언어 형식을 활용하여 말이나 글로 대략적으로 설명할 수 있다.", "경험이나 계획 또는 일이나 사건을 주어진 어휘와 언어 형식을 활용하여 말이나 글로 제한적으로 설명할 수 있다."], "영어Ⅰ|12영Ⅰ-02-03": ["상대방을 배려하고 존중하는 태도를 적극적으로 보이며 다양하고 적절한 어휘와 언어 형식을 활용하여 자신의 의견이나 감정을 명확하게 표현할 수 있다.", "상대방을 배려하고 존중하는 태도를 비교적 적극적으로 보이며 적절한 어휘와 언어 형식을 활용하여 자신의 의견이나 감정을 대략적으로 표현할 수 있다.", "상대방을 배려하고 존중하려고 노력하는 태도를 보이며 주어진 어휘와 언어 형식을 활용하여 자신의 의견이나 감정을 제한적으로 표현할 수 있다."], "영어Ⅰ|12영Ⅰ-02-04": ["다양한 유형과 일반적 주제의 길고 복잡한 말이나 글에서 듣거나 읽은 내용을 다양하고 적절한 어휘와 언어 형식을 활용하여 말이나 글로 정확하게 요약할 수 있다.", "다양한 유형과 일반적 주제의 말이나 글에서 듣거나 읽은 내용을 적절한 어휘와 언어 형식을 활용하여 말이나 글로 대략적으로 요약할 수 있다.", "다양한 유형과 일반적 주제의 짧고 간단한 말이나 글에서 듣거나 읽은 내용을 주어진 어휘와 언어 형식을 활용하여 말이나 글로 제한적으로 요약할 수 있다."], "영어Ⅰ|12영Ⅰ-02-05": ["서신, 신청서, 지원서 등의 서식을 다양하고 적절한 어휘와 언어 형식을 활용하여 목적에 맞게 정확하게 작성할 수 있다.", "서신, 신청서, 지원서 등의 서식을 적절한 어휘와 언어 형식을 활용하여 목적에 맞게 대략적으로 작성할 수 있다.", "서신, 신청서, 지원서 등의 서식을 주어진 어휘와 언어 형식을 활용하여 목적에 맞게 제한적으로 작성할 수 있다."], "영어Ⅰ|12영Ⅰ-02-06": ["글의 구조나 내용 및 표현을 점검하고 쓰기 윤리를 엄격하게 준수하여 정확하게 고쳐 쓸 수 있다.", "글의 구조나 내용 및 표현을 점검하고 쓰기 윤리를 비교적 엄격하게 준수하여 대략적으로 고쳐 쓸 수 있다.", "글의 구조나 내용 및 표현을 점검하고 쓰기 윤리를 준수하려고 노력하며 제한적으로 고쳐 쓸 수 있다."], "영어Ⅰ|12영Ⅰ-02-07": ["다양한 매체와 적절한 전략을 효과적으로 활용하여 정보를 창의적으로 전달할 수 있다.", "다양한 매체와 적절한 전략을 대략적으로 활용하여 정보를 어느 정도 창의적으로 전달할 수 있다.", "다양한 매체와 적절한 전략을 제한적으로 활용하여 정보를 다소 창의적으로 전달할 수 있다."], "영어Ⅰ|12영Ⅰ-02-08": ["말하기나 쓰기 과업을 수행할 때 협력적이고 능동적인 태도를 보인다.", "말하기나 쓰기 과업을 수행할 때 비교적 협력적이고 능동적인 태도를 보인다.", "말하기나 쓰기 과업을 수행할 때 협력적이고 능동적이려고 노력하는 태도를 보인다."], "영어Ⅱ|12영Ⅱ-01-01": ["다양한 유형과 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "영어Ⅱ|12영Ⅱ-01-02": ["다양한 유형과 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "영어Ⅱ|12영Ⅱ-01-03": ["다양한 유형과 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 화자, 필자, 인물 등의 심정이나 의도를 정확하게 추론할 수 있다.", "다양한 유형과 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 화자, 필자, 인물 등의 심정이나 의도를 대략적으로 추론할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 화자, 필자, 인물 등의 심정이나 의도를 제한적으로 추론할 수 있다."], "영어Ⅱ|12영Ⅱ-01-04": ["다양한 유형과 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 일이나 사건의 논리적 관계를 정확하게 추론할 수 있다.", "다양한 유형과 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 일이나 사건의 논리적 관계를 대략적으로 추론할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 일이나 사건의 논리적 관계를 제한적으로 추론할 수 있다."], "영어Ⅱ|12영Ⅱ-01-05": ["다양한 유형과 주제의 길고 복잡한 말이나 글의 맥락을 바탕으로 함축된 의미를 정확하게 추론할 수 있다.", "다양한 유형과 주제의 말이나 글의 맥락을 바탕으로 함축된 의미를 대략적으로 추론할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글의 맥락을 바탕으로 함축된 의미를 제한적으로 추론할 수 있다."], "영어Ⅱ|12영Ⅱ-01-06": ["다양한 유형과 주제의 길고 복잡한 말이나 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 말이나 글의 전개 방식이나 구조를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 말이나 글에서 맥락 정보와 사실 정보를 활용하여 말이나 글의 전개 방식이나 구조를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글에서 사실 정보를 활용하여 말이나 글의 전개 방식이나 구조를 제한적으로 파악할 수 있다."], "영어Ⅱ|12영Ⅱ-01-07": ["적절한 전략을 효과적으로 적용하여 다양한 매체 자료의 말이나 글을 정확하게 이해할 수 있다.", "적절한 전략을 대략적으로 적용하여 다양한 매체 자료의 말이나 글을 대략적으로 이해할 수 있다.", "적절한 전략을 제한적으로 적용하여 다양한 매체 자료의 말이나 글을 제한적으로 이해할 수 있다."], "영어Ⅱ|12영Ⅱ-01-08": ["다양한 문화와 관점을 적극적으로 포용하고 공감하는 태도를 보인다.", "다양한 문화와 관점을 비교적 적극적으로 포용하고 공감하는 태도를 보인다.", "다양한 문화와 관점을 포용하며 공감하려고 노력하는 태도를 보인다."], "영어Ⅱ|12영Ⅱ-02-01": ["다양한 유형과 주제에 대한 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 말이나 글로 정확하게 설명할 수 있다.", "다양한 유형과 주제에 대한 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 말이나 글로 대략적으로 설명할 수 있다.", "다양한 유형과 주제에 대한 사실적 정보를 주어진 어휘와 언어 형식을 활용하여 말이나 글로 제한적으로 설명할 수 있다."], "영어Ⅱ|12영Ⅱ-02-02": ["지식과 경험을 바탕으로 자신의 감상이나 느낌을 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 표현할 수 있다.", "지식과 경험을 바탕으로 자신의 감상이나 느낌을 적절한 어휘와 언어 형식을 활용하여 대략적으로 표현할 수 있다.", "지식과 경험을 바탕으로 자신의 감상이나 느낌을 주어진 어휘와 언어 형식을 활용하여 제한적으로 표현할 수 있다."], "영어Ⅱ|12영Ⅱ-02-03": ["상대방을 배려하고 존중하는 태도를 적극적으로 보이며 다양하고 적절한 어휘와 언어 형식을 활용하여 자신의 의견이나 주장을 명확하게 제시할 수 있다.", "상대방을 배려하고 존중하는 태도를 비교적 적극적으로 보이며 적절한 어휘와 언어 형식을 활용하여 자신의 의견이나 주장을 대략적으로 제시할 수 있다.", "상대방을 배려하고 존중하려고 노력하는 태도를 보이며 주어진 어휘와 언어 형식을 활용하여 자신의 의견이나 주장을 제한적으로 제시할 수 있다."], "영어Ⅱ|12영Ⅱ-02-04": ["다양한 유형과 주제의 길고 복잡한 말이나 글에서 듣거나 읽은 내용을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 재구성하여 요약할 수 있다.", "다양한 유형과 주제의 말이나 글에서 듣거나 읽은 내용을 적절한 어휘와 언어 형식을 활용하여 대략적으로 재구성하여 요약할 수 있다.", "다양한 유형과 주제의 짧고 간단한 말이나 글에서 듣거나 읽은 내용을 주어진 어휘와 언어 형식을 활용하여 제한적으로 재구성하여 요약할 수 있다."], "영어Ⅱ|12영Ⅱ-02-05": ["적절한 전략을 효과적으로 활용하여 논리적으로 대상을 설득할 수 있다.", "적절한 전략을 대략적으로 활용하여 비교적 논리적으로 대상을 설득할 수 있다.", "적절한 전략을 제한적으로 활용하여 다소 논리적으로 대상을 설득할 수 있다."], "영어Ⅱ|12영Ⅱ-02-06": ["자기소개서, 이력서, 보고서 등의 서식을 다양하고 적절한 어휘와 언어 형식을 활용하여 목적에 맞게 정확하게 작성할 수 있다.", "자기소개서, 이력서, 보고서 등의 서식을 적절한 어휘와 언어 형식을 활용하여 목적에 맞게 대략적으로 작성할 수 있다.", "자기소개서, 이력서, 보고서 등의 서식을 주어진 어휘와 언어 형식을 활용하여 목적에 맞게 제한적으로 작성할 수 있다."], "영어Ⅱ|12영Ⅱ-02-07": ["글을 쓰는 과정에서 글의 내용과 형식을 점검하고 쓰기 윤리를 엄격하게 준수하여 정확하게 고쳐 쓸 수 있다.", "글을 쓰는 과정에서 글의 내용과 형식을 점검하고 쓰기 윤리를 비교적 엄격하게 준수하여 대략적으로 고쳐 쓸 수 있다.", "글을 쓰는 과정에서 글의 내용과 형식을 점검하고 쓰기 윤리를 준수하려고 노력하며 제한적으로 고쳐 쓸 수 있다."], "영어Ⅱ|12영Ⅱ-02-08": ["다양한 매체를 활용하여 다양하고 적절한 어휘와 언어 형식으로 정보를 창의적이고 효과적으로 전달할 수 있다.", "다양한 매체를 활용하여 적절한 어휘와 언어 형식으로 정보를 어느 정도 창의적이고 효과적으로 전달할 수 있다.", "다양한 매체를 활용하여 주어진 어휘와 언어 형식으로 정보를 다소 창의적이고 효과적으로 전달할 수 있다."], "영어Ⅱ|12영Ⅱ-02-09": ["원활한 의견 교환을 위해 의사소통 활동에 협력적이고 능동적으로 참여한다.", "원활한 의견 교환을 위해 의사소통 활동에 비교적 협력적이고 능동적으로 참여한다.", "원활한 의견 교환을 위해 의사소통 활동에 협력적이고 능동적으로 참여하려고 노력한다."], "영어 독해와 작문|12영독01-01": ["다양한 유형과 주제의 길고 복잡한 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 세부 정보를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 글에서 맥락 정보와 사실 정보를 활용하여 세부 정보를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 사실 정보를 활용하여 세부 정보를 제한적으로 파악할 수 있다."], "영어 독해와 작문|12영독01-02": ["다양한 유형과 주제의 길고 복잡한 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 주제나 요지를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 글에서 맥락 정보와 사실 정보를 활용하여 주제나 요지를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 사실 정보를 활용하여 주제나 요지를 제한적으로 파악할 수 있다."], "영어 독해와 작문|12영독01-03": ["다양한 유형과 주제의 길고 복잡한 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 화자나 필자의 심정이나 의도를 정확하게 추론할 수 있다.", "다양한 유형과 주제의 글에서 맥락 정보와 사실 정보를 활용하여 화자나 필자의 심정이나 의도를 대략적으로 추론할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 사실 정보를 활용하여 화자나 필자의 심정이나 의도를 제한적으로 추론할 수 있다."], "영어 독해와 작문|12영독01-04": ["다양한 유형과 주제의 길고 복잡한 글에서 배경지식, 맥락 정보, 사실 정보를 활용하고 글의 구조를 고려하여 내용의 논리적 관계를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 글에서 맥락 정보와 사실 정보를 활용하고 글의 구조를 고려하여 내용의 논리적 관계를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 사실 정보를 활용하고 글의 구조를 고려하여 내용의 논리적 관계를 제한적으로 파악할 수 있다."], "영어 독해와 작문|12영독01-05": ["다양한 유형과 주제의 길고 복잡한 글에서 글의 맥락과 배경지식을 활용하여 함축적 의미를 정확하게 추론할 수 있다.", "다양한 유형과 주제의 글에서 글의 맥락과 배경지식을 활용하여 함축적 의미를 대략적으로 추론할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 글의 맥락과 배경지식을 활용하여 함축적 의미를 제한적으로 추론할 수 있다."], "영어 독해와 작문|12영독01-06": ["다양한 유형과 주제의 길고 복잡한 글에서 배경지식, 맥락 정보, 사실 정보를 활용하여 글의 전개 방식이나 구조를 정확하게 파악할 수 있다.", "다양한 유형과 주제의 글에서 맥락 정보와 사실 정보를 활용하여 글의 전개 방식이나 구조를 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 사실 정보를 활용하여 글의 전개 방식이나 구조를 제한적으로 파악할 수 있다."], "영어 독해와 작문|12영독01-07": ["다양한 유형과 주제의 길고 복잡한 글에서 다양한 매체로 표현된 정보를 배경지식, 맥락 정보, 사실 정보를 활용하여 정확하게 파악할 수 있다.", "다양한 유형과 주제의 글에서 다양한 매체로 표현된 정보를 맥락 정보와 사실 정보를 활용하여 대략적으로 파악할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 다양한 매체로 표현된 정보를 사실 정보를 활용하여 제한적으로 파악할 수 있다."], "영어 독해와 작문|12영독01-08": ["다양한 의견과 문화에 대해 공감적 이해와 포용적 태도를 적극적으로 보인다.", "다양한 의견과 문화에 대해 공감적 이해와 포용적 태도를 비교적 적극적으로 보인다.", "다양한 의견과 문화에 대해 공감적으로 이해하고 포용하려고 노력하는 태도를 보인다."], "영어 독해와 작문|12영독01-09": ["적절한 읽기 전략을 효과적으로 적용하여 자기주도적으로 읽기 활동에 참여한다.", "적절한 읽기 전략을 대략적으로 적용하여 비교적 자기주도적으로 읽기 활동에 참여한다.", "적절한 읽기 전략을 제한적으로 적용하여 자기주도적으로 읽기 활동에 참여하려고 노력한다."], "영어 독해와 작문|12영독02-01": ["다양한 주제에 대한 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 글로 정확하게 설명할 수 있다.", "다양한 주제에 대한 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 글로 대략적으로 설명할 수 있다.", "다양한 주제에 대한 사실적 정보를 주어진 어휘와 언어 형식을 활용하여 글로 제한적으로 설명할 수 있다."], "영어 독해와 작문|12영독02-02": ["자신의 경험이나 계획, 사건을 다양하고 적절한 어휘와 언어 형식을 활용하여 글로 정확하게 설명할 수 있다.", "자신의 경험이나 계획, 사건을 적절한 어휘와 언어 형식을 활용하여 글로 대략적으로 설명할 수 있다.", "자신의 경험이나 계획, 사건을 주어진 어휘와 언어 형식을 활용하여 글로 제한적으로 설명할 수 있다."], "영어 독해와 작문|12영독02-03": ["적극적으로 포용하는 태도를 보이며 다양하고 적절한 어휘와 언어 형식을 활용하여 자신의 의견이나 감정을 명확하게 제시할 수 있다.", "비교적 적극적으로 포용하는 태도를 보이며 적절한 어휘와 언어 형식을 활용하여 자신의 의견이나 감정을 대략적으로 제시할 수 있다.", "포용하려고 노력하는 태도를 보이며 주어진 어휘와 언어 형식을 활용하여 자신의 의견이나 감정을 제한적으로 제시할 수 있다."], "영어 독해와 작문|12영독02-04": ["다양한 유형과 주제의 길고 복잡한 글에서 읽은 내용을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 재구성하여 요약할 수 있다.", "다양한 유형과 주제의 글에서 읽은 내용을 적절한 어휘와 언어 형식을 활용하여 대략적으로 재구성하여 요약할 수 있다.", "다양한 유형과 주제의 짧고 간단한 글에서 읽은 내용을 주어진 어휘와 언어 형식을 활용하여 제한적으로 재구성하여 요약할 수 있다."], "영어 독해와 작문|12영독02-05": ["다양하고 적절한 어휘와 언어 형식을 활용하여 자기소개서, 이력서, 이메일 등의 서식을 목적과 형식에 맞게 정확하게 작성할 수 있다.", "적절한 어휘와 언어 형식을 활용하여 자기소개서, 이력서, 이메일 등의 서식을 목적과 형식에 맞게 대략적으로 작성할 수 있다.", "주어진 어휘와 언어 형식을 활용하여 자기소개서, 이력서, 이메일 등의 서식을 목적과 형식에 맞게 제한적으로 작성할 수 있다."], "영어 독해와 작문|12영독02-06": ["내용이나 형식에 맞게 글을 점검하고 쓰기 윤리를 엄격하게 준수하여 정확하게 고쳐 쓸 수 있다.", "내용이나 형식에 맞게 글을 점검하고 쓰기 윤리를 비교적 엄격하게 준수하여 대략적으로 고쳐 쓸 수 있다.", "내용이나 형식에 맞게 글을 점검하고 쓰기 윤리를 준수하려고 노력하며 제한적으로 고쳐 쓸 수 있다."], "영어 독해와 작문|12영독02-07": ["다양한 매체를 활용하여 다양하고 적절한 어휘와 언어 형식으로 형식 및 목적에 맞게 정보를 정확하게 전달할 수 있다.", "다양한 매체를 활용하여 적절한 어휘와 언어 형식으로 형식 및 목적에 맞게 정보를 대략적으로 전달할 수 있다.", "다양한 매체를 활용하여 주어진 어휘와 언어 형식으로 형식 및 목적에 맞게 정보를 제한적으로 전달할 수 있다."], "영어 독해와 작문|12영독02-08": ["적절한 쓰기 전략을 효과적으로 적용하여 자기주도적으로 쓰기 활동에 참여한다.", "적절한 쓰기 전략을 대략적으로 적용하여 비교적 자기주도적으로 쓰기 활동에 참여한다.", "적절한 쓰기 전략을 제한적으로 적용하여 자기주도적으로 쓰기 활동에 참여하려고 노력한다."], "심화 영어|12심영01-01": ["기초 학문을 포함한 다양한 주제를 다루는 다양한 장르의 길고 복잡한 말이나 글에서 사실 정보, 장르적 특성, 맥락 정보를 활용하여 주요 내용을 정확하게 파악할 수 있다.", "기초 학문을 포함한 다양한 주제를 다루는 다양한 장르의 말이나 글에서 사실 정보와 맥락 정보를 활용하여 주요 내용을 대략적으로 파악할 수 있다.", "기초 학문을 포함한 다양한 주제를 다루는 다양한 장르의 짧고 간결한 말이나 글에서 사실 정보를 활용하여 주요 내용을 제한적으로 파악할 수 있다."], "심화 영어|12심영01-02": ["다양한 장르의 길고 복잡한 말이나 글에서 사실 정보, 장르적 특성, 맥락 정보를 활용하여 화자, 필자, 등장인물 등의 심정이나 의도를 정확하게 추론할 수 있다.", "다양한 장르의 말이나 글에서 사실 정보와 맥락 정보를 활용하여 화자, 필자, 등장인물 등의 심정이나 의도를 대략적으로 추론할 수 있다.", "다양한 장르의 짧고 간결한 말이나 글에서 사실 정보를 활용하여 화자, 필자, 등장인물 등의 심정이나 의도를 제한적으로 추론할 수 있다."], "심화 영어|12심영01-03": ["다양한 장르의 길고 복잡한 말이나 글을 듣거나 읽고 사실 정보, 장르적 특성, 맥락 정보를 활용하여 이어질 내용을 정확하게 예측할 수 있다.", "다양한 장르의 말이나 글을 듣거나 읽고 사실 정보와 맥락 정보를 활용하여 이어질 내용을 대략적으로 예측할 수 있다.", "다양한 장르의 짧고 간결한 말이나 글을 듣거나 읽고 사실 정보를 활용하여 이어질 내용을 제한적으로 예측할 수 있다."], "심화 영어|12심영01-04": ["다양한 장르의 길고 복잡한 말이나 글에서 사실 정보, 장르적 특성, 맥락 정보를 활용하여 말이나 글의 구성 방식을 정확하게 파악하여 내용의 논리적 관계를 정확히 추론할 수 있다.", "다양한 장르의 말이나 글에서 사실 정보와 맥락 정보를 활용하여 말이나 글의 구성 방식을 대략적으로 파악하여 내용의 논리적 관계를 어느 정도 추론할 수 있다.", "다양한 장르의 짧고 간결한 말이나 글에서 사실 정보를 활용하여 말이나 글의 구성 방식을 제한적으로 파악하여 내용의 논리적 관계를 제한적으로 추론할 수 있다."], "심화 영어|12심영01-05": ["다양한 장르의 길고 복잡한 말이나 글에서 어휘, 어구, 문장의 함축적 의미를 맥락에 맞게 정확하게 추론할 수 있다.", "다양한 장르의 말이나 글에서 어휘, 어구, 문장의 함축적 의미를 맥락에 맞게 대략적으로 추론할 수 있다.", "다양한 장르의 짧고 간결한 말이나 글에서 어휘, 어구, 문장의 함축적 의미를 맥락에 맞게 제한적으로 추론할 수 있다."], "심화 영어|12심영01-06": ["다양한 매체의 길고 복잡한 말이나 글에 표현된 의견이나 주장을 타당성, 신뢰성, 객관성을 고려하여 비판적으로 평가할 수 있다.", "다양한 매체의 말이나 글에 표현된 의견이나 주장을 타당성, 신뢰성, 객관성을 고려하여 어느 정도 비판적으로 평가할 수 있다.", "다양한 매체의 짧고 간단한 말이나 글에 표현된 의견이나 주장을 타당성, 신뢰성, 객관성을 제한적으로 고려하여 평가할 수 있다."], "심화 영어|12심영01-07": ["우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 길고 복잡한 말이나 글을 듣거나 읽고 문화의 다양성에 대해 적극적으로 포용하는 태도를 보인다.", "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 말이나 글을 듣거나 읽고 문화의 다양성에 대해 비교적 적극적으로 포용하는 태도를 보인다.", "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 짧고 간결한 말이나 글을 듣거나 읽고 문화의 다양성에 대해 포용하려고 노력하는 태도를 보인다."], "심화 영어|12심영01-08": ["다양한 매체의 특성에 맞게 적절한 전략을 효과적으로 적용하여 매체가 전달하는 내용을 정확하게 이해할 수 있다.", "다양한 매체의 특성에 맞게 적절한 전략을 대략적으로 적용하여 매체가 전달하는 내용을 대략적으로 이해할 수 있다.", "다양한 매체의 특성에 맞게 적절한 전략을 제한적으로 적용하여 매체가 전달하는 내용을 제한적으로 이해할 수 있다."], "심화 영어|12심영02-01": ["기초 학문을 포함한 다양한 주제의 길고 복잡한 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 기술하거나 설명할 수 있다.", "기초 학문을 포함한 다양한 주제의 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 대략적으로 기술하거나 설명할 수 있다.", "기초 학문을 포함한 다양한 주제의 짧고 간결한 사실적 정보를 기본적인 어휘와 간단한 언어 형식을 활용하여 제한적으로 기술하거나 설명할 수 있다."], "심화 영어|12심영02-02": ["다양한 장르의 길고 복잡한 글을 읽고 다양하고 적절한 어휘와 언어 형식을 활용하여 자신의 감상이나 느낌을 명확하게 표현할 수 있다.", "다양한 장르의 글을 읽고 적절한 어휘와 언어 형식을 활용하여 자신의 감상이나 느낌을 대략적으로 표현할 수 있다.", "다양한 장르의 짧고 간결한 글을 읽고 기본적인 어휘와 간단한 언어 형식을 활용하여 자신의 감상이나 느낌을 제한적으로 표현할 수 있다."], "심화 영어|12심영02-03": ["상대방의 의사소통 방식을 고려하여 자신의 의견을 협력적으로 조정하며 토의할 수 있다.", "상대방의 의사소통 방식을 고려하여 자신의 의견을 대략적으로 협력적으로 조정하며 토의할 수 있다.", "상대방의 의사소통 방식을 고려하여 자신의 의견을 제한적으로 조정하며 토의할 수 있다."], "심화 영어|12심영02-04": ["기초 학문을 포함한 다양한 주제의 길고 복잡한 말이나 글을 자신의 말이나 글로 명확하게 요약할 수 있다.", "기초 학문을 포함한 다양한 주제의 말이나 글을 자신의 말이나 글로 대략적으로 요약할 수 있다.", "기초 학문을 포함한 다양한 주제의 짧고 간결한 말이나 글을 자신의 말이나 글로 제한적으로 요약할 수 있다."], "심화 영어|12심영02-05": ["서로 다른 관점이나 주장이 담긴 길고 복잡한 말이나 글의 내용을 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 비교･대조할 수 있다.", "서로 다른 관점이나 주장이 담긴 말이나 글의 내용을 적절한 어휘와 언어 형식을 사용하여 대략적으로 비교･대조할 수 있다.", "서로 다른 관점이나 주장이 담긴 짧고 간결한 말이나 글의 내용을 기본적인 어휘와 간단한 언어 형식을 활용하여 제한적으로 비교･대조할 수 있다."], "심화 영어|12심영02-06": ["다양한 매체의 정보를 목적과 맥락에 맞게 체계적이고 논리적으로 재구성하여 말이나 글로 발표할 수 있다.", "다양한 매체의 정보를 목적과 맥락에 맞게 어느 정도 체계적이고 논리적으로 재구성하여 말이나 글로 발표할 수 있다.", "다양한 매체의 정보를 목적과 맥락에 맞게 제한적으로 재구성하여 말이나 글로 발표할 수 있다."], "심화 영어|12심영02-07": ["글의 내용과 형식을 면밀하게 점검하고, 정보 윤리를 엄격하게 준수하여 고쳐 쓸 수 있다.", "글의 내용과 형식을 대략적으로 점검하고, 정보 윤리를 대략적으로 준수하여 고쳐 쓸 수 있다.", "글의 내용과 형식을 제한적으로 점검하고, 정보 윤리를 제한적으로 준수하여 고쳐 쓸 수 있다."], "심화 영어|12심영02-08": ["주어진 상황이나 목적에 적절한 전략을 효과적으로 적용하여 다양한 언어･문화적 배경을 가진 영어 사용자와 적극적으로 공감하며 소통하는 태도를 보인다.", "주어진 상황이나 목적에 적절한 전략을 대략적으로 적용하여 다양한 언어･문화적 배경을 가진 영어 사용자와 비교적 적극적으로 공감하며 소통하는 태도를 보인다.", "주어진 상황이나 목적에 적절한 전략을 제한적으로 적용하여 다양한 언어･문화적 배경을 가진 영어 사용자와 공감하며 소통하는 태도를 보이려고 노력한다."], "심화 영어 독해와 작문|12심독01-01": ["다양한 분야의 기초 학문 주제에 관한 길고 복잡한 글을 읽고, 사실 정보, 장르적 특성, 맥락 정보를 활용하여 주요 내용을 정확하게 파악할 수 있다.", "다양한 분야의 기초 학문 주제에 관한 글을 읽고, 사실 정보와 맥락 정보를 활용하여 주요 내용을 대략적으로 파악할 수 있다.", "다양한 분야의 기초 학문 주제의 짧고 간결한 글을 읽고, 사실 정보를 활용하여 주요 내용을 제한적으로 파악할 수 있다."], "심화 영어 독해와 작문|12심독01-02": ["길고 복잡한 이야기나 서사 및 운문을 읽고, 사실 정보, 장르적 특성, 맥락 정보를 활용하여 필자나 등장인물의 심정이나 의도를 정확하게 추론할 수 있다.", "이야기나 서사 및 운문을 읽고, 사실 정보와 맥락 정보를 활용하여 필자나 등장인물의 심정이나 의도를 대략적으로 추론할 수 있다.", "짧고 간결한 이야기나 서사 및 운문을 읽고, 사실 정보를 활용하여 필자나 등장인물의 심정이나 의도를 제한적으로 추론할 수 있다."], "심화 영어 독해와 작문|12심독01-03": ["기초 학문 주제를 포함하는 다양한 주제와 장르의 길고 복잡한 글을 읽고, 사실 정보, 장르적 특성, 맥락 정보를 활용하여 글의 구성 방식에 따른 논리적 관계를 정확하게 추론할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 글을 읽고, 사실 정보와 맥락 정보를 활용하여 글의 구성 방식에 따른 논리적 관계를 대략적으로 추론할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 짧고 간결한 글을 읽고 사실 정보를 활용하여 글의 구성 방식에 따른 논리적 관계를 제한적으로 추론할 수 있다."], "심화 영어 독해와 작문|12심독01-04": ["기초 학문 주제를 포함하는 다양한 주제와 장르의 길고 복잡한 글을 읽고, 글의 맥락과 배경지식을 적극적으로 활용하여 함축적 의미를 정확하게 추론할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 글을 읽고, 글의 맥락과 배경지식을 활용하여 함축적 의미를 대략적으로 추론할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 짧고 간결한 글을 읽고, 글의 맥락과 배경지식을 일부 활용하여 함축적 의미를 제한적으로 추론할 수 있다."], "심화 영어 독해와 작문|12심독01-05": ["길고 복잡한 다양한 문학 작품을 읽고, 사실 정보, 장르적 특성, 맥락 정보를 활용하여 문학적 표현과 의미를 정확하게 파악할 수 있다.", "다양한 문학 작품을 읽고, 사실 정보와 맥락 정보를 활용하여 문학적 표현과 의미를 대략적으로 파악할 수 있다.", "짧고 간결한 문학 작품을 읽고, 사실 정보를 활용하여 문학적 표현과 의미를 제한적으로 파악할 수 있다."], "심화 영어 독해와 작문|12심독01-06": ["기초 학문 주제를 포함하는 다양한 주제와 장르의 길고 복잡한 글을 읽고, 사실 정보, 장르적 특성, 맥락 정보를 활용하여 다양한 유형의 글의 구조와 형식을 정확하게 비교하고 분석할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 글을 읽고, 사실 정보와 맥락 정보를 활용하여 다양한 유형의 글의 구조와 형식을 대략적으로 비교하고 분석할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 짧고 간결한 글을 읽고, 사실 정보를 활용하여 다양한 유형의 글의 구조와 형식을 제한적으로 비교할 수 있다."], "심화 영어 독해와 작문|12심독01-07": ["다양한 매체로 표현된 길고 복잡한 글의 타당성을 평가하며 비판적으로 읽을 수 있다.", "다양한 매체로 표현된 글의 타당성을 대략적으로 평가하며 읽을 수 있다.", "다양한 매체로 표현된 짧고 간결한 글의 타당성을 제한적으로 평가하며 읽을 수 있다."], "심화 영어 독해와 작문|12심독01-08": ["우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식의 차이에 대해 적극적으로 포용하는 태도를 보인다.", "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식의 차이에 대해 비교적 적극적으로 포용하는 태도를 보인다.", "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식의 차이를 포용하려고 노력하는 태도를 보인다."], "심화 영어 독해와 작문|12심독01-09": ["기초 학문 주제를 포함하는 다양한 주제와 장르의 길고 복잡한 글을 읽으며 적절한 읽기 전략을 효과적으로 적용하여 자신의 읽기 과정을 적극적으로 점검할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 글을 읽으며 적절한 읽기 전략을 대략적으로 적용하여 자신의 읽기 과정을 대략적으로 점검할 수 있다.", "기초 학문 주제를 포함하는 다양한 주제와 장르의 짧고 간결한 글을 읽으며 적절한 읽기 전략을 제한적으로 적용할 수 있다."], "심화 영어 독해와 작문|12심독02-01": ["다양한 분야의 기초 학문 주제에 관한 사실적 정보를 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 기술하거나 설명하는 글을 쓸 수 있다.", "다양한 분야의 기초 학문 주제에 관한 사실적 정보를 적절한 어휘와 언어 형식을 활용하여 대략적으로 기술하거나 설명하는 글을 쓸 수 있다.", "다양한 분야의 기초 학문 주제에 관한 사실적 정보를 기본적인 어휘와 간단한 언어 형식을 활용하여 제한적으로 기술하거나 설명하는 글을 쓸 수 있다."], "심화 영어 독해와 작문|12심독02-02": ["이야기나 서사 및 운문에 대해 다양하고 적절한 어휘와 언어 형식을 활용하여 자신의 감상이나 느낌을 명확하게 표현하는 글을 쓸 수 있다.", "이야기나 서사 및 운문에 대해 적절한 어휘와 언어 형식을 활용하여 자신의 감상이나 느낌을 대략적으로 표현하는 글을 쓸 수 있다.", "이야기나 서사 및 운문에 대해 기본적인 어휘와 간단한 언어 형식을 활용하여 자신의 감상이나 느낌을 제한적으로 표현하는 글을 쓸 수 있다."], "심화 영어 독해와 작문|12심독02-03": ["다양한 분야의 기초 학문 주제에 관해 다양하고 적절한 어휘와 언어 형식을 활용하여 상대방을 설득하는 글을 명확하게 쓸 수 있다.", "다양한 분야의 기초 학문 주제에 관해 적절한 어휘와 언어 형식을 활용하여 상대방을 설득하는 글을 대략적으로 쓸 수 있다.", "다양한 분야의 기초 학문 주제에 관해 기본적인 어휘와 간단한 언어 형식을 활용하여 상대방을 설득하는 글을 제한적으로 쓸 수 있다."], "심화 영어 독해와 작문|12심독02-04": ["다양한 기초 학문 분야의 주제에 관하여 듣거나 읽은 내용을 정확하게 이해하고 주요 정보를 명확하게 요약할 수 있다.", "다양한 기초 학문 분야의 주제에 관하여 듣거나 읽은 내용을 대략적으로 이해하고 주요 정보를 대략적으로 요약할 수 있다.", "다양한 기초 학문 분야의 주제에 관하여 듣거나 읽은 내용을 제한적으로 이해하고 주요 정보를 제한적으로 요약할 수 있다."], "심화 영어 독해와 작문|12심독02-05": ["우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 글을 읽고, 다양하고 적절한 어휘와 언어 형식을 활용하여 문화 간 차이에 대해 명확하게 비교･대조하는 글을 쓸 수 있다.", "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 글을 읽고, 적절한 어휘와 언어 형식을 활용하여 문화 간 차이에 대해 대략적으로 비교･대조하는 글을 쓸 수 있다.", "우리 문화 및 타 문화의 생활 양식, 사고방식, 의사소통 방식에 관한 글을 읽고, 기본적인 어휘와 간단한 언어 형식을 활용하여 문화 간 차이에 대해 제한적으로 비교･대조하는 글을 쓸 수 있다."], "심화 영어 독해와 작문|12심독02-06": ["다양한 매체에서 얻은 정보를 목적과 맥락에 맞도록 명확하게 분석･종합･비평하여 체계적이고 논리적으로 재구성할 수 있다.", "다양한 매체에서 얻은 정보를 목적과 맥락에 맞도록 대략적으로 분석･종합･비평하여 대략적으로 재구성할 수 있다.", "다양한 매체에서 얻은 정보를 목적과 맥락에 맞도록 제한적으로 분석하고 종합하여 제한적으로 재구성할 수 있다."], "심화 영어 독해와 작문|12심독02-07": ["사회적으로 이슈가 되는 주제에 관하여 정보 윤리를 엄격하게 준수하며 비판적이고 독창적인 글을 명확하게 쓸 수 있다.", "사회적으로 이슈가 되는 주제에 관하여 정보 윤리를 대략적으로 준수하며 비판적이고 독창적인 글을 대략적으로 쓸 수 있다.", "사회적으로 이슈가 되는 주제에 관하여 정보 윤리를 제한적으로 준수하며 비판적이고 독창적인 글을 제한적으로 쓸 수 있다."], "심화 영어 독해와 작문|12심독02-08": ["다양한 분야의 주제에 관하여 적절한 쓰기 전략을 효과적으로 적용하여 글을 면밀하게 점검하고 고쳐 쓸 수 있다.", "다양한 분야의 주제에 관하여 적절한 쓰기 전략을 대략적으로 적용하여 글을 대략적으로 점검하고 고쳐 쓸 수 있다.", "다양한 분야의 주제에 관하여 적절한 쓰기 전략을 제한적으로 적용하여 글을 제한적으로 점검할 수 있다."], "영어 발표와 토론|12영발01-01": ["기초학문 분야 및 사회 전반의 다양한 주제에 관하여 발표의 목적과 맥락에 맞게 주제 선정, 정보 수집, 개요 작성 등 발표 준비를 체계적으로 할 수 있다.", "사회 전반의 다양한 주제에 관하여 발표의 목적과 맥락에 맞게 주제 선정, 정보 수집, 개요 작성 등 발표 준비를 대략적으로 할 수 있다.", "사회 전반의 주제에 관하여 발표의 주제 선정, 정보 수집, 개요 작성 등 발표 준비를 제한적으로 할 수 있다."], "영어 발표와 토론|12영발01-02": ["자신이 경험한 일화나 듣거나 읽은 이야기를 이야기 구조에 정확히 맞추어 다양하고 적절한 어휘와 언어형식을 활용하여 구체적이고 생생하게 소개할 수 있다.", "자신이 경험한 일화나 듣거나 읽은 이야기를 이야기 구조에 대략적으로 맞추어 적절한 어휘와 언어형식을 활용하여 대체로 구체적이고 생생하게 소개할 수 있다.", "자신이 경험한 일화나 듣거나 읽은 이야기를 기본적인 어휘와 언어형식을 활용하여 간략하게 소개할 수 있다."], "영어 발표와 토론|12영발01-03": ["사물, 개념, 방법, 절차, 통계 자료 등에 대한 길고 복잡한 사실적 정보를 논리적으로 구성하여 정확하고 이해하기 쉽게 설명할 수 있다.", "사물, 개념, 방법, 절차, 통계 자료 등에 대한 사실적 정보를 대체로 논리적으로 구성하여 대략적으로 설명할 수 있다.", "사물, 개념, 방법, 절차, 통계 자료 등에 대한 간단한 사실적 정보를 제한적으로 설명할 수 있다."], "영어 발표와 토론|12영발01-04": ["사회 전반에 걸친 사실, 가치, 정책 등에 대한 자신의 관점을 적절하고 구체적인 근거를 들고 다양하고 적절한 설득 전략을 활용하여 설득력 있게 전달할 수 있다.", "사회 전반에 걸친 사실, 가치, 정책 등에 대한 자신의 관점을 근거를 들고 설득 전략을 활용하여 대체로 설득력 있게 전달할 수 있다.", "사회 전반에 걸친 사실, 가치, 정책 등에 대한 자신의 관점을 제한적으로 전달할 수 있다."], "영어 발표와 토론|12영발01-05": ["발표 유형과 목적에 적합한 매체를 선정하여 효과적으로 활용하고, 정보 윤리를 엄격하게 준수하며 발표할 수 있다.", "발표 유형에 대체로 적합한 매체를 선정하여 활용하고, 정보 윤리를 대략적으로 준수하며 발표할 수 있다.", "발표를 위해 매체를 제한적으로 활용하고, 정보 윤리를 제한적으로 준수하며 발표할 수 있다."], "영어 발표와 토론|12영발01-06": ["문화간 다양한 언어적･비언어적 의사소통 방식을 깊이 있게 이해하고, 발표 상황과 맥락에 맞춰 효과적으로 적용할 수 있다.", "문화간 다양한 언어적･비언어적 의사소통 방식을 대략적으로 이해하고, 발표 상황과 맥락에 맞춰 대략적으로 적용할 수 있다.", "문화간 다양한 언어적･비언어적 의사소통 방식을 제한적으로 이해하고 활용할 수 있다."], "영어 발표와 토론|12영발01-07": ["발표 유형과 목적에 맞게 다양하고 적절한 발표 기법 및 의사소통 전략을 효과적으로 적용하여 발표할 수 있다.", "발표 유형에 맞게 적절한 발표 기법 및 의사소통 전략을 대략적으로 적용하여 발표할 수 있다.", "발표 기법 및 의사소통 전략을 예시를 참고하여 제한적으로 적용하여 발표할 수 있다."], "영어 발표와 토론|12영발01-08": ["발표 과정을 적극적이고 지속적으로 점검할 수 있으며 개선할 점을 명확히 파악하고 분석하여 종합적으로 개선할 수 있다.", "발표 과정을 대략적으로 점검할 수 있으며 개선할 점을 대략적으로 파악하고 분석하여 개선할 수 있다.", "발표 과정을 제한적으로 점검할 수 있으며 자신의 발표 결과에 관심을 가진다."], "영어 발표와 토론|12영발02-01": ["기초학문 분야 및 사회 전반의 다양한 주제에 관하여 토론의 목적과 맥락에 맞게 정보 수집, 토론 개요 작성 등 토론 준비를 체계적으로 할 수 있다.", "사회 전반의 다양한 주제에 관하여 토론의 목적과 맥락에 맞게 정보 수집, 토론 개요 작성 등 토론 준비를 대략적으로 할 수 있다.", "사회 전반의 주제에 관하여 토론의 목적에 맞게 정보 수집, 토론 개요 작성 등 토론 준비를 제한적으로 할 수 있다."], "영어 발표와 토론|12영발02-02": ["토론 논제에 관한 자신의 주장에 대한 근거로서 구체적이고 적절한 학술자료, 통계, 사례 등을 선별하고, 다양하고 적절한 어휘와 언어형식을 활용하여 논리적으로 설명할 수 있다.", "토론 논제에 관한 자신의 주장에 대한 근거로서 학술자료, 통계, 사례 등을 선별하고, 적절한 어휘와 언어형식을 활용하여 대체로 논리적으로 설명할 수 있다.", "토론 논제에 대한 자신의 주장에 대한 근거를 기본적인 어휘와 언어형식을 활용하여 제한적으로 설명할 수 있다."], "영어 발표와 토론|12영발02-03": ["다양한 토론 논제를 체계적으로 분석하고, 다양하고 적절한 설득 전략을 활용하여 자신의 관점을 설득력 있게 전달할 수 있다.", "다양한 토론 논제를 분석하고, 설득 전략을 활용하여 자신의 관점을 대체로 설득력 있게 전달할 수 있다.", "토론 논제에 대한 자신의 관점을 제한적으로 전달할 수 있다."], "영어 발표와 토론|12영발02-04": ["상대방 주장의 논리를 정확히 분석하고 적극적으로 반대 심문하며 효과적으로 토론할 수 있다.", "상대방 주장의 논리를 대략적으로 분석하고 반대 심문하며 토론할 수 있다.", "상대방 주장의 논리를 제한적으로 파악하고 토론할 수 있다."], "영어 발표와 토론|12영발02-05": ["토론 유형과 목적에 적합한 매체를 선정하여 효과적으로 활용하고, 정보 윤리를 엄격하게 준수하며 토론할 수 있다.", "토론 유형에 대체로 적합한 매체를 선정하여 활용하고, 정보 윤리를 대략적으로 준수하며 토론할 수 있다.", "토론을 위해 매체를 제한적으로 활용하고, 정보 윤리를 제한적으로 준수하며 토론할 수 있다."], "영어 발표와 토론|12영발02-06": ["문화간 다양한 언어적･비언어적 의사소통 방식을 깊이 있게 이해하고, 토론 맥락과 상황에 맞춰 효과적으로 적용할 수 있다.", "문화간 다양한 언어적･비언어적 의사소통 방식을 대략적으로 이해하고, 토론 맥락과 상황에 맞춰 대략적으로 적용할 수 있다.", "문화간 다양한 언어적･비언어적 의사소통 방식을 제한적으로 이해하고, 적용할 수 있다."], "영어 발표와 토론|12영발02-07": ["토론 유형과 목적에 적합한 토론 절차에 따라 다양하고 적절한 토론 기법 및 의사소통 전략을 효과적으로 적용하여 토론할 수 있다.", "토론 유형과 목적에 적합한 토론 절차에 따라 토론 기법 및 의사소통 전략을 대략적으로 적용하여 토론할 수 있다.", "토론 기법 및 의사소통 전략을 예시를 참고하여 제한적으로 적용하여 토론할 수 있다."], "영어 발표와 토론|12영발02-08": ["토론 과정을 적극적이고 지속적으로 점검하여 개선할 점을 명확히 파악하고 분석하여 종합적으로 개선할 수 있다.", "토론 과정을 대략적으로 점검하여 개선할 점을 대략적으로 파악하고 분석하여 개선할 수 있다.", "토론 과정을 제한적으로 점검하여 토론 결과에 관심을 가진다."], "영미 문학 읽기|12영문01-01": ["다양한 장르와 주제의 길고 복잡한 문학 작품을 읽고, 장르적 특성, 맥락 정보 및 사실 정보를 활용하여 주요 내용을 명확하게 요약할 수 있다.", "다양한 장르와 주제의 문학 작품을 읽고, 맥락 정보 및 사실 정보를 활용하여 주요 내용을 대략적으로 요약할 수 있다.", "다양한 장르와 주제의 짧고 간결한 문학 작품을 읽고, 사실 정보를 활용하여 주요 내용을 제한적으로 요약할 수 있다."], "영미 문학 읽기|12영문01-02": ["다양한 장르와 주제의 길고 복잡한 문학 작품을 읽고, 장르적 특성, 맥락 정보 및 사실 정보를 활용하여 필자나 인물의 의도나 목적을 정확하게 파악할 수 있다.", "다양한 장르와 주제의 문학 작품을 읽고, 맥락 정보 및 사실 정보를 활용하여 필자나 인물의 의도나 목적을 대략적으로 파악할 수 있다.", "다양한 장르와 주제의 짧고 간결한 문학 작품을 읽고, 사실 정보를 활용하여 필자나 인물의 의도나 목적을 제한적으로 파악할 수 있다."], "영미 문학 읽기|12영문01-03": ["다양한 장르와 주제의 길고 복잡한 문학 작품을 읽고, 다양하고 적절한 어휘와 언어 형식을 활용하여 자신의 느낌이나 감상을 명확하게 표현하고 공유할 수 있다.", "다양한 장르와 주제의 문학 작품을 읽고, 적절한 어휘와 언어 형식을 활용하여 자신의 느낌이나 감상을 대략적으로 표현하고 공유할 수 있다.", "다양한 장르와 주제의 짧고 간결한 문학 작품을 읽고, 기본적인 어휘와 간단한 언어 형식을 활용하여 자신의 느낌이나 감상을 제한적으로 표현하고 공유할 수 있다."], "영미 문학 읽기|12영문01-04": ["다양한 주제의 길고 복잡한 이야기나 희곡을 읽고, 작품의 구조를 정확하게 분석한 후, 다양하고 적절한 어휘와 언어 형식을 활용하여 구성 요소를 명확하게 설명할 수 있다.", "다양한 주제의 이야기나 희곡을 읽고, 작품의 구조를 대략적으로 분석한 후, 적절한 어휘와 언어 형식을 활용하여 구성 요소를 대략적으로 설명할 수 있다.", "다양한 주제의 짧고 간결한 이야기나 희곡을 읽고, 작품의 구조를 제한적으로 분석한 후, 기본적인 어휘와 간단한 언어 형식을 활용하여 구성 요소를 제한적으로 설명할 수 있다."], "영미 문학 읽기|12영문01-05": ["다양한 주제의 길고 복잡한 시를 읽고, 운율, 이미지, 은유, 상징 등의 문학적 비유 표현과 의미를 정확하게 파악한 후, 다양하고 적절한 어휘와 언어 형식을 활용하여 창의적인 말이나 글의 형태로 명확하게 표현할 수 있다.", "다양한 주제의 시를 읽고, 운율, 이미지, 은유, 상징 등의 문학적 비유 표현과 의미를 대략적으로 파악한 후, 적절한 어휘와 언어 형식을 활용하여 대체로 창의적인 말이나 글의 형태로 표현할 수 있다.", "다양한 주제의 짧고 간결한 시를 읽고, 운율, 이미지, 은유, 상징 등의 문학적 비유 표현과 의미를 제한적으로 파악한 후, 기본적인 어휘와 간단한 언어 형식을 활용하여 창의적인 말이나 글의 형태로 표현하려고 노력한다."], "영미 문학 읽기|12영문01-06": ["다양한 매체로부터 얻을 수 있는 정보를 종합적으로 활용하여 길고 복잡한 문학 작품의 내용을 다양한 관점에서 체계적이고 논리적으로 분석･비평할 수 있다.", "다양한 매체로부터 얻을 수 있는 정보를 적절히 활용하여 문학 작품의 내용을 다양한 관점에서 대략적으로 분석･비평할 수 있다.", "다양한 매체로부터 얻을 수 있는 정보를 활용하여 짧고 간결한 문학 작품의 내용을 제한적으로 분석･비평할 수 있다."], "영미 문학 읽기|12영문01-07": ["다양한 장르와 주제의 길고 복잡한 문학 작품을 읽고, 우리 문화와 타 문화의 생활양식, 사고방식, 의사소통 방식의 차이와 다양성에 대해 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 비교･분석할 수 있다.", "다양한 장르와 주제의 문학 작품을 읽고, 우리 문화와 타 문화의 생활양식, 사고방식, 의사소통 방식의 차이와 다양성에 대해 적절한 어휘와 언어 형식을 활용하여 대략적으로 비교･분석할 수 있다.", "다양한 장르와 주제의 짧고 간결한 문학 작품을 읽고, 우리 문화와 타 문화의 생활양식, 사고방식, 의사소통 방식의 차이와 다양성에 대해 기본적인 어휘와 간단한 언어 형식을 활용하여 제한적으로 비교･분석할 수 있다."], "영미 문학 읽기|12영문01-08": ["다양한 장르와 주제의 길고 복잡한 문학 작품을 읽고 표현이나 주제의 예술적 가치에 대한 심미적인 태도를 적극적으로 보인다.", "다양한 장르와 주제의 문학 작품을 읽고 표현이나 주제의 예술적 가치에 대한 심미적인 태도를 보인다.", "다양한 장르와 주제의 짧고 간결한 문학 작품을 읽고 표현이나 주제의 예술적 가치에 대한 심미적인 태도를 기르고자 노력한다."], "실생활 영어 회화|12실영01-01": ["실생활과 관련된 다양한 유형의 길고 복잡한 말이나 대화를 듣고 배경지식, 맥락 정보와 사실 정보를 활용하여 핵심 정보를 명확하게 파악할 수 있다.", "실생활과 관련된 다양한 유형의 말이나 대화를 듣고 맥락 정보와 사실 정보를 활용하여 핵심 정보를 대략적으로 파악할 수 있다.", "실생활과 관련된 다양한 유형의 짧고 간단한 말이나 대화를 듣고 사실 정보를 활용하여 핵심 정보를 제한적으로 파악할 수 있다."], "실생활 영어 회화|12실영01-02": ["실생활과 관련된 다양한 유형의 길고 복잡한 말이나 대화를 듣고 배경지식, 맥락 정보와 사실 정보를 활용하여 화자의 의도나 목적을 명확하게 추론할 수 있다.", "실생활과 관련된 다양한 유형의 말이나 대화를 듣고 맥락 정보와 사실 정보를 활용하여 화자의 의도나 목적을 대략적으로 추론할 수 있다.", "실생활과 관련된 다양한 유형의 짧고 간단한 말이나 대화를 듣고 사실 정보를 활용하여 화자의 의도나 목적을 제한적으로 추론할 수 있다."], "실생활 영어 회화|12실영01-03": ["듣기･말하기에 대한 자신감을 적극적으로 보이며 다양하고 적절한 어휘나 언어 형식을 활용하여 자신이나 주변 사람 또는 사물을 명확하게 소개할 수 있다.", "듣기･말하기에 대한 자신감을 비교적 적극적으로 보이며 적절한 어휘나 언어 형식을 활용하여 자신이나 주변 사람 또는 사물을 대략적으로 소개할 수 있다.", "듣기･말하기에 대한 자신감을 가지려고 노력하는 태도를 보이며 주어진 어휘나 언어 형식 활용하여 자신이나 주변 사람 또는 사물을 제한적으로 소개할 수 있다."], "실생활 영어 회화|12실영01-04": ["존중과 배려의 자세로 상대방의 말을 적극적으로 경청하며 다양하고 적절한 어휘나 언어 형식을 활용하여 자신의 의견이나 감정을 명확하게 표현할 수 있다.", "존중과 배려의 자세로 상대방의 말을 비교적 적극적으로 경청하며 적절한 어휘나 언어 형식을 활용하여 자신의 의견이나 감정을 대략적으로 표현할 수 있다.", "존중과 배려의 자세로 상대방의 말을 경청하려고 노력하는 태도를 보이고 주어진 어휘나 언어 형식 활용하여 자신의 의견이나 감정을 제한적으로 표현할 수 있다."], "실생활 영어 회화|12실영01-05": ["실생활에 관한 경험이나 사건 또는 간단한 시각 자료를 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 묘사할 수 있다.", "실생활에 관한 경험이나 사건 또는 간단한 시각 자료를 적절한 어휘와 언어 형식을 활용하여 대략적으로 묘사할 수 있다.", "실생활에 관한 경험이나 사건 또는 간단한 시각 자료를 주어진 어휘와 언어 형식을 활용하여 제한적으로 묘사할 수 있다."], "실생활 영어 회화|12실영01-06": ["실생활에 필요한 일의 방법이나 절차를 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 설명할 수 있다.", "실생활에 필요한 일의 방법이나 절차를 적절한 어휘와 언어 형식을 활용하여 대략적으로 설명할 수 있다.", "실생활에 필요한 일의 방법이나 절차를 주어진 어휘와 언어 형식을 활용하여 제한적으로 설명할 수 있다."], "실생활 영어 회화|12실영01-07": ["적절한 전략을 효과적으로 활용하여 실생활에서 상황이나 목적에 맞게 대화를 명확하게 이어 갈 수 있다.", "적절한 전략을 대략적으로 활용하여 실생활에서 상황이나 목적에 맞게 대화를 대략적으로 이어 갈 수 있다.", "적절한 전략을 제한적으로 활용하여 실생활에서 상황이나 목적에 맞게 대화를 제한적으로 이어 갈 수 있다."], "실생활 영어 회화|12실영01-08": ["적절한 전략을 효과적으로 활용하여 의사소통 상황이나 목적에 맞게 언어적･비언어적 표현을 사용하여 명확하게 반응할 수 있다.", "적절한 전략을 대략적으로 활용하여 의사소통 상황이나 목적에 맞게 언어적･비언어적 표현을 사용하여 대략적으로 반응할 수 있다.", "적절한 전략을 제한적으로 활용하여 의사소통 상황이나 목적에 맞게 언어적･비언어적 표현을 사용하여 제한적으로 반응할 수 있다."], "실생활 영어 회화|12실영01-09": ["의사소통 상황이나 목적에 맞게 적절한 전략을 효과적으로 적용하여 대화에 적극적으로 참여할 수 있다.", "의사소통 상황이나 목적에 맞게 적절한 전략을 대략적으로 적용하여 대화에 비교적 적극적으로 참여할 수 있다.", "의사소통 상황이나 목적에 맞게 적절한 전략을 제한적으로 적용하여 대화에 참여하려고 노력하는 태도를 보인다."], "미디어 영어|12미영01-01": ["영어 검색 엔진을 효과적으로 활용하여 필요한 정보를 정확하게 찾아낼 수 있다.", "영어 검색 엔진을 대략적으로 활용하여 필요한 정보를 대략적으로 찾아낼 수 있다.", "영어 검색 엔진을 제한적으로 활용하고 예시를 참고하여 필요한 정보를 제한적으로 찾아낼 수 있다."], "미디어 영어|12미영01-02": ["다양한 주제에 대한 창의적 문제 해결을 위해 미디어를 효과적으로 활용하여 원활하게 협업할 수 있다.", "다양한 주제에 대한 창의적 문제 해결을 위해 미디어를 대략적으로 활용하여 대체로 원활하게 협업할 수 있다.", "다양한 주제에 대한 창의적 문제 해결을 위해 미디어를 제한적으로 활용하여 제한적으로 협업할 수 있다."], "미디어 영어|12미영01-03": ["미디어 정보에서 핵심어를 정확하게 추출하여 내용을 정확하게 요약하거나 재구성할 수 있다.", "미디어 정보에서 핵심어를 대략적으로 추출하여 내용을 대략적으로 요약하거나 재구성할 수 있다.", "미디어 정보에서 핵심어를 제한적으로 추출하여 내용을 제한적으로 요약하거나 재구성할 수 있다."], "미디어 영어|12미영01-04": ["다양한 유형의 미디어에 표현된 정보를 비판적 태도로 정확하게 검색, 선정, 비교 및 분석할 수 있다.", "다양한 유형의 미디어에 표현된 정보를 비판적 태도로 대략적으로 검색, 선정, 비교 및 분석할 수 있다.", "다양한 유형의 미디어에 표현된 정보를 비판적 태도를 갖기 위해 노력하며 제한적으로 검색하거나 비교할 수 있다."], "미디어 영어|12미영01-05": ["목적이나 대상에 적합한 미디어를 효과적으로 활용하여 다양하고 적절한 어휘와 언어 형식을 이용해 의견이나 정보를 명확하게 공유할 수 있다.", "목적이나 대상에 적합한 미디어를 대략적으로 활용하여 적절한 어휘와 언어 형식을 이용해 의견이나 정보를 대략적으로 공유할 수 있다.", "목적이나 대상에 적합한 미디어를 제한적으로 활용하여 주어진 어휘와 언어 형식을 이용해 의견이나 정보를 제한적으로 공유할 수 있다."], "미디어 영어|12미영01-06": ["다양한 유형의 미디어를 통해 표현된 정보를 효과적으로 융합하고, 적절한 도구를 활용하여 창의적인 콘텐츠를 제작할 수 있다.", "다양한 유형의 미디어를 통해 표현된 정보를 대략적으로 융합하고, 적절한 도구를 활용하여 콘텐츠를 대략적으로 제작할 수 있다.", "다양한 유형의 미디어를 통해 표현된 정보를 제한적으로 융합하고, 적절한 도구를 활용하여 예시를 참고하여 콘텐츠를 제한적으로 제작할 수 있다."], "미디어 영어|12미영01-07": ["미디어에서 접하는 다양한 시청각 단서를 배경지식, 맥락 정보와 사실 정보를 활용하여 정확하게 이해하거나, 다양하고 적절한 어휘와 언어 형식을 활용하여 명확하게 표현할 수 있다.", "미디어에서 접하는 다양한 시청각 단서를 맥락 정보와 사실 정보를 활용하여 이해하거나 적절한 어휘와 언어 형식을 활용하여 대략적으로 표현할 수 있다.", "미디어에서 접하는 다양한 시청각 단서를 사실 정보를 활용하여 제한적으로 이해하거나 주어진 어휘와 언어 형식을 활용하여 제한적으로 표현할 수 있다."], "미디어 영어|12미영01-08": ["미디어에 제시된 작품을 감상하고 다양하고 적절한 어휘와 언어 형식을 활용하여 다양한 관점에서 명확하게 평가할 수 있다.", "미디어에 제시된 작품을 감상하고 다양하고 적절한 어휘와 언어 형식을 활용하여 다양한 관점에서 대략적으로 평가할 수 있다.", "미디어에 제시된 작품을 감상하고 다양하고 적절한 어휘와 언어 형식을 활용하여 다양한 관점에서 제한적으로 평가할 수 있다."], "미디어 영어|12미영01-09": ["다양한 유형의 미디어를 통해 표현된 정보를 창의적･비판적으로 처리하기 위해 정보의 출처를 정확하게 확인하고 정보 보안을 엄격하게 준수하는 태도를 보인다.", "다양한 유형의 미디어를 통해 표현된 정보를 창의적･비판적으로 처리하기 위해 정보의 출처를 대략적으로 확인하고 정보 보안을 비교적 엄격하게 준수하는 태도를 보인다.", "다양한 유형의 미디어를 통해 표현된 정보를 창의적･비판적으로 처리하기 위해 정보의 출처를 제한적으로 확인하고 정보 보안을 준수하려고 노력하는 태도를 보인다."], "미디어 영어|12미영01-10": ["오류 수정을 위한 디지털 도구를 적절하게 활용하여 자신이 전달하고자 하는 바를 표현할 수 있다.", "오류 수정을 위한 디지털 도구를 대략적으로 활용하여 자신이 전달하고자 하는 바를 표현할 수 있다.", "오류 수정을 위한 디지털 도구를 제한적으로 활용하여 자신이 전달하고자 하는 바를 제한적으로 표현할 수 있다."], "세계 문화와 영어|12세영01-01": ["다양하고 적절한 전략을 효과적으로 활용하여 다양한 장르와 매체의 길고 복잡한 문화 정보나 문화적 산물의 핵심 내용을 정확하게 파악할 수 있다.", "적절한 전략을 대략적으로 활용하여 다양한 장르와 매체의 문화 정보나 문화적 산물의 핵심 내용을 대략적으로 파악할 수 있다.", "예시를 참고하며 적절한 전략을 제한적으로 활용하여 다양한 장르와 매체의 짧고 간단한 문화 정보나 문화적 산물의 핵심 내용을 제한적으로 파악할 수 있다."], "세계 문화와 영어|12세영01-02": ["문화 관련 주요 개념을 적용하여 문화 현상을 체계적으로 분석하고 새로운 관점에서 논리적으로 설명할 수 있다.", "문화 관련 주요 개념을 적용하여 문화 현상을 분석하고 새로운 관점에서 대략적으로 설명할 수 있다.", "문화 관련 주요 개념을 적용하여 문화 현상을 제한적으로 분석하고 새로운 관점에서 예시를 참고하여 제한적으로 설명할 수 있다."], "세계 문화와 영어|12세영01-03": ["타 문화 및 언어에 대한 존중을 바탕으로 문화 정보를 수용하고 자신의 의견을 명확하게 표현할 수 있다.", "타 문화 및 언어에 대한 존중을 바탕으로 문화 정보를 수용하고 자신의 의견을 대략적으로 표현할 수 있다.", "타 문화 및 언어에 대한 존중을 바탕으로 문화 정보를 수용하고 예시를 참고하여 자신의 의견을 제한적으로 표현할 수 있다."], "세계 문화와 영어|12세영01-04": ["말이나 글 속에 드러난 서로 다른 문화 현상이나 문화적 산물을 명확하게 비교ㆍ대조하여 문화의 보편성과 특수성을 정확하게 파악할 수 있다.", "말이나 글 속에 드러난 서로 다른 문화 현상이나 문화적 산물을 대략적으로 비교ㆍ대조하여 문화의 보편성과 특수성을 대략적으로 파악할 수 있다.", "말이나 글 속에 드러난 서로 다른 문화 현상이나 문화적 산물을 제한적으로 비교ㆍ대조하여 문화의 보편성과 특수성을 제한적으로 파악할 수 있다."], "세계 문화와 영어|12세영01-05": ["다양한 장르와 매체 속 문화 현상이나 문화적 산물에 내재된 문화적 전제, 관점, 또는 가치관을 배경지식, 사실 정보, 맥락 정보를 활용하여 정확하게 추론할 수 있다.", "다양한 장르와 매체 속 문화 현상이나 문화적 산물에 내재된 문화적 전제, 관점, 또는 가치관을 사실 정보와 맥락 정보를 활용하여 대략적으로 추론할 수 있다.", "다양한 장르와 매체 속 문화 현상이나 문화적 산물에 내재된 문화적 전제, 관점, 또는 가치관을 사실 정보를 활용하여 제한적으로 추론할 수 있다."], "세계 문화와 영어|12세영01-06": ["다른 문화권의 관습, 규범, 가치, 사고방식, 행동 양식 또는 의사소통 방식을 깊이 있게 이해하고, 적극적인 자세로 자신의 문화 인식 및 관점을 비판적으로 성찰한다.", "다른 문화권의 관습, 규범, 가치, 사고방식, 행동 양식 또는 의사소통 방식을 대략적으로 이해하고, 비교적 적극적인 자세로 자신의 문화 인식 및 관점을 비판적으로 성찰한다.", "다른 문화권의 관습, 규범, 가치, 사고방식, 행동 양식 또는 의사소통 방식을 제한적으로 이해하고, 자신의 문화 인식 및 관점을 비판적으로 성찰하고자 노력하는 자세를 보인다."], "세계 문화와 영어|12세영01-07": ["높은 수준의 자발적ㆍ지속적 관심과 흥미를 가지고 다양한 문화적 산물을 감상하고 자신의 소감을 명확하게 표현할 수 있다.", "보통 수준의 자발적ㆍ지속적 관심과 흥미를 가지고 다양한 문화적 산물을 감상하고 자신의 소감을 대략적으로 표현할 수 있다.", "제한적 수준의 자발적ㆍ지속적 관심과 흥미를 가지고 다양한 문화적 산물을 감상하고 자신의 소감을 예시를 참고하여 제한적으로 표현할 수 있다."], "세계 문화와 영어|12세영01-08": ["세계 영어에 대한 이해를 바탕으로 상황, 목적, 대상을 고려한 다양하고 적절한 전략과 포용적 태도를 갖추어 다양한 종류의 의사소통에 효과적으로 참여할 수 있다.", "세계 영어에 대한 이해를 바탕으로 상황, 목적, 대상을 고려한 적절한 전략과 포용적 태도를 일부 갖추어 의사소통에 대략적으로 참여할 수 있다.", "세계 영어에 대한 이해를 바탕으로 상황, 목적, 대상을 고려한 적절한 전략과 포용적 태도를 제한적으로 갖추어 의사소통에 제한적으로 참여할 수 있다."], "세계 문화와 영어|12세영01-09": ["다양한 장르와 매체에서 검색ㆍ수집한 길고 복잡한 문화 정보를 정확하게 요약하거나 목적에 맞게 효과적으로 재구성할 수 있다.", "다양한 장르와 매체에서 검색ㆍ수집한 문화 정보를 대략적으로 요약하거나 목적에 맞게 대략적으로 재구성할 수 있다.", "다양한 장르와 매체에서 검색ㆍ수집한 짧고 간단한 문화 정보를 제한적으로 요약하거나 목적에 맞게 예시를 참고하여 제한적으로 재구성할 수 있다."], "세계 문화와 영어|12세영01-10": ["정보 윤리를 엄격하게 준수하며 다양한 목적의 문화 콘텐츠를 적절하게 제작하여 효과적으로 공유할 수 있다.", "정보 윤리를 비교적 엄격하게 준수하며 다양한 목적의 문화 콘텐츠를 대략적으로 제작하여 공유할 수 있다.", "정보 윤리를 제한적으로 준수하며 다양한 목적의 문화 콘텐츠를 예시를 참고하여 제한적으로 제작하고 공유할 수 있다."], "직무 영어|12직영01-01": ["다양한 진로 및 직무에 관한 길고 복잡한 말이나 글을 듣거나 읽고, 배경지식, 사실 정보와 맥락 정보를 활용하여 주요 내용을 정확하게 파악할 수 있다.", "다양한 진로 및 직무에 관한 말이나 글을 듣거나 읽고, 사실 정보와 맥락 정보를 활용하여 주요 내용을 대략적으로 파악할 수 있다.", "다양한 진로 및 직무에 관한 짧고 간결한 말이나 글을 듣거나 읽고, 사실 정보를 활용하여 주요 내용을 제한적으로 파악할 수 있다."], "직무 영어|12직영01-02": ["다양한 직무 수행에 관련된 길고 복잡한 말이나 대화를 듣고, 배경지식, 사실 정보와 맥락 정보를 활용하여 화자 간의 관계를 정확하게 파악할 수 있다.", "다양한 직무 수행에 관련된 말이나 대화를 듣고, 사실 정보와 맥락 정보를 활용하여 화자 간의 관계를 대략적으로 파악할 수 있다.", "다양한 직무 수행에 관련된 짧고 간결한 말이나 대화를 듣고, 사실 정보를 활용하여 화자 간의 관계를 제한적으로 파악할 수 있다."], "직무 영어|12직영01-03": ["다양한 진로 탐색 및 직무 수행에 관련된 일이나 사건의 절차나 순서를 진로 및 직무 관련 배경지식, 사실 정보와 맥락 정보를 활용하여 정확하게 파악할 수 있다.", "다양한 진로 탐색 및 직무 수행에 관련된 일이나 사건의 절차나 순서를 사실 정보와 맥락 정보를 활용하여 대략적으로 파악할 수 있다.", "다양한 진로 탐색 및 직무 수행에 관련된 일이나 사건의 절차나 순서를 사실 정보를 활용하여 제한적으로 파악할 수 있다."], "직무 영어|12직영01-04": ["다양하고 적절한 의사소통 전략을 효과적으로 적용하여 다양한 직무 수행과 관련된 길고 복잡한 정보에 대해 정확하게 묻고 답할 수 있다.", "다양하고 적절한 의사소통 전략을 대략적으로 적용하여 직무 수행과 관련된 정보에 대해 대략적으로 묻고 답할 수 있다.", "다양하고 적절한 의사소통 전략을 제한적으로 적용하여 직무 수행과 관련된 짧고 간결한 정보에 대해 제한적으로 묻고 답할 수 있다."], "직무 영어|12직영01-05": ["다양한 매체를 정확하게 활용하여 다양한 직무 수행과 관련된 사실적 정보를 정확하게 재구성하여 전달할 수 있다.", "다양한 매체를 대략적으로 활용하여 직무 수행과 관련된 사실적 정보를 대략적으로 재구성하여 전달할 수 있다.", "다양한 매체를 제한적으로 활용하여 직무 수행과 관련된 사실적 정보를 제한적으로 재구성하여 전달할 수 있다."], "직무 영어|12직영01-06": ["다양한 진로 탐색 및 직무 수행의 상황이나 목적에 맞는 서식의 글을 다양하고 적절한 어휘와 언어 형식을 활용하여 정확하게 작성할 수 있다.", "다양한 진로 탐색 및 직무 수행의 상황이나 목적에 맞는 서식의 글을 적절한 어휘와 언어 형식을 활용하여 대략적으로 작성할 수 있다.", "다양한 진로 탐색 및 직무 수행의 상황이나 목적에 맞는 서식의 글을 기본적인 어휘와 언어 형식을 활용하여 제한적으로 작성할 수 있다."], "직무 영어|12직영01-07": ["다양한 직무와 관련된 문화의 다양성에 대해 적극적으로 공감하며 협력적으로 소통하는 태도를 보인다.", "다양한 직무와 관련된 문화의 다양성에 대해 공감하며 협력적으로 소통하는 태도를 보인다.", "다양한 직무와 관련된 문화의 다양성에 대해 공감하며 협력적으로 소통하려고 노력하는 태도를 보인다."], "직무 영어|12직영01-08": ["다양한 직무 상황에서의 의사소통과 관련하여 개인의 권리에 대한 존중과 정보 보안의 의무를 정확하게 인식한다.", "다양한 직무 상황에서의 의사소통과 관련하여 개인의 권리에 대한 존중과 정보 보안의 의무를 대략적으로 인식한다.", "다양한 직무 상황에서의 의사소통과 관련하여 개인의 권리에 대한 존중과 정보 보안의 의무를 제한적으로 인식한다."]};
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
      const { blob, warn: w } = await buildInfosheetHwpxBlob(spec);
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
function QuestionBankModal({
  isOpen,
  initialTab = "history",
  onClose,
  bank,
  folders = DEFAULT_FOLDERS,
  onCreateFolder,
  onDeleteFolder,
  onUpdateBankItemMeta,
  onRecordFieldStats,
  onAddMultipleToCart,
  cartIds,
  examTitle: examTitleBase,
  onChangeExamTitle,
  includeSolutionInExam,
  onToggleIncludeSolution,
  continuousColumnFlow = true,
  onToggleContinuousColumnFlow,
  gasWebhookUrl = "",
  onSaveGasWebhookUrl,
  gasAutoSync = false,
  onToggleGasAutoSync,
  isSyncingSheets = false,
  sheetSyncInfo = null,
  onPingGoogleSheets,
  onPushFolderToSheets,
  onPullFolderFromSheets,
  onToggleCart,
  onMoveCartItem,
  onClearCart,
  onDeleteBankItem,
  onClearBank,
  onImportBankJson,
  onLoadItemToEditor,
  onBatchUpdateBankItems,
  showToast,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [selectedFolder, setSelectedFolder] = useState("all");
  const [selectedTag, setSelectedTag] = useState("all");
  const [showFolderInput, setShowFolderInput] = useState(false);
  const [newFolderDraft, setNewFolderDraft] = useState("");
  const [editingMetaId, setEditingMetaId] = useState(null);
  const [editFolderDraft, setEditFolderDraft] = useState("기본 보관함");
  const [editTagsDraft, setEditTagsDraft] = useState("");
  const [confirmClearBank, setConfirmClearBank] = useState(false);
  const [cartSubView, setCartSubView] = useState("list");
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingHwpx, setIsExportingHwpx] = useState(false);
  const [hwpxPaper, setHwpxPaper] = useState("A4");
  const [hwpxTemplate, setHwpxTemplate] = useState(() => {
    const p = safeLoadStorage(WONANJI_PREF_STORAGE_KEY, {});
    return p && HWPX_WONANJI_KITS[p.template] ? p.template : "basic";
  });
  const [wonanjiMeta, setWonanjiMeta] = useState(() => {
    const p = safeLoadStorage(WONANJI_PREF_STORAGE_KEY, {});
    return p && typeof p.meta === "object" && p.meta ? { ...p.meta } : {};
  });
  useEffect(() => {
    safeSaveStorage(WONANJI_PREF_STORAGE_KEY, { template: hwpxTemplate, meta: wonanjiMeta });
  }, [hwpxTemplate, wonanjiMeta]);
  const similarityIndex = useMemo(() => (isOpen ? buildSimilarityIndex(bank || []) : null), [isOpen, bank]);
  const [pdfProgressText, setPdfProgressText] = useState("");
  const [urlDraft, setUrlDraft] = useState(gasWebhookUrl || "");
  const [sheetTargetFolder, setSheetTargetFolder] = useState("all");
  const [showGasCodeGuide, setShowGasCodeGuide] = useState(!gasWebhookUrl);
  const fileInputRef = useRef(null);
  const pdfStageRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setConfirmClearBank(false);
      setEditingMetaId(null);
      setUrlDraft(gasWebhookUrl || "");
    }
  }, [isOpen, initialTab, gasWebhookUrl]);

  const folderCounts = useMemo(() => {
    const counts = { all: bank.length };
    folders.forEach((f) => {
      counts[f] = 0;
    });
    bank.forEach((item) => {
      const f = item.folder || "기본 보관함";
      counts[f] = (counts[f] || 0) + 1;
    });
    return counts;
  }, [bank, folders]);

  const availableTags = useMemo(() => {
    const tagFreq = {};
    bank.forEach((item) => {
      if (selectedFolder !== "all" && (item.folder || "기본 보관함") !== selectedFolder) {
        return;
      }
      (item.tags || []).forEach((tg) => {
        tagFreq[tg] = (tagFreq[tg] || 0) + 1;
      });
    });
    return Object.entries(tagFreq)
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }));
  }, [bank, selectedFolder]);

  const baseCartItems = useMemo(
    () => cartIds.map((id) => bank.find((b) => b.id === id)).filter(Boolean),
    [cartIds, bank]
  );
  // B2: A형(문제 은행 원본) / B형(같은 문항, 선택지 순서만 다름 — 은행에는 저장하지 않음)
  const [examForm, setExamForm] = useState("A");
  const [formSeed, setFormSeed] = useState(() => {
    const s = safeLoadStorage(EXAM_FORM_STORAGE_KEY, {});
    return Number.isInteger(s?.seed) ? s.seed : 20261219;
  });
  const [balanceUndo, setBalanceUndo] = useState(null);
  useEffect(() => {
    safeSaveStorage(EXAM_FORM_STORAGE_KEY, { seed: formSeed });
  }, [formSeed]);
  const formBItems = useMemo(
    () => (examForm === "B" ? buildFormBItems(baseCartItems, formSeed) : null),
    [examForm, baseCartItems, formSeed]
  );
  const cartItems = examForm === "B" && formBItems ? formBItems : baseCartItems;
  const examTitle = examForm === "B" ? `${examTitleBase} (B형)` : examTitleBase;

  const paginatedPages = useMemo(
    () => paginateExamItems(cartItems, includeSolutionInExam, continuousColumnFlow),
    [cartItems, includeSolutionInExam, continuousColumnFlow]
  );

  const cartStats = useMemo(() => {
    const counts = [0, 0, 0, 0, 0];
    let maxStreak = 0;
    let curStreak = 0;
    let prevAns = -1;
    let threeCount = 0;
    let totalScore = 0;
    let movableCount = 0;

    cartItems.forEach((item) => {
      const pts = getEffectivePoints(item);
      if (pts === 3) threeCount += 1;
      totalScore += pts;

      if (isItemAnswerRelocatable(item)) movableCount += 1;

      const ansIdx = resolveAnswerIndex(item?.result?.options, item?.result?.answer);
      if (ansIdx >= 0 && ansIdx < 5) {
        counts[ansIdx] += 1;
        if (ansIdx === prevAns) {
          curStreak += 1;
        } else {
          curStreak = 1;
          prevAns = ansIdx;
        }
        if (curStreak > maxStreak) maxStreak = curStreak;
      }
    });

    const maxCount = Math.max(...counts);
    const minCount = Math.min(...counts);
    const isSkewed = cartItems.length >= 3 && (maxCount - minCount >= 2 || maxStreak >= 3);

    return {
      counts,
      maxStreak,
      isSkewed,
      threeCount,
      twoCount: cartItems.length - threeCount,
      totalScore,
      movableCount,
    };
  }, [cartItems]);

  if (!isOpen) return null;

  const handleBalanceAnswersClick = () => {
    if (!onBatchUpdateBankItems || baseCartItems.length === 0) return;
    if (examForm === "B") {
      showToast("균등 배분은 A형에서 합니다. B형은 A형을 바탕으로 자동으로 다시 섞입니다.");
      return;
    }
    const { updatedMap, movableTotal, counts, maxStreak } = buildBalancedLayout(baseCartItems);
    if (movableTotal === 0) {
      showToast(
        "장바구니 문항이 모두 지문 위치 고정형(어법·어휘·삽입·무관)이라 정답 번호를 이동할 수 없습니다."
      );
      return;
    }
    const changedIds = Object.keys(updatedMap);
    if (changedIds.length > 0) {
      const snapshot = {};
      changedIds.forEach((id) => {
        const orig = baseCartItems.find((it) => it.id === id);
        if (orig) snapshot[id] = orig;
      });
      setBalanceUndo(snapshot);
      onBatchUpdateBankItems(updatedMap);
    }
    const summaryStr = counts.map((c, i) => `${CIRCLE_NUMS[i]}${c}`).join(" · ");
    showToast(
      changedIds.length > 0
        ? `정답 번호 균등 배분 완료! (${changedIds.length}문항 조정 → ${summaryStr}, 최대 연속 ${maxStreak})`
        : `이미 균등 분포입니다 (${summaryStr}, 최대 연속 ${maxStreak})`
    );
  };

  const handleUndoBalance = () => {
    if (!balanceUndo || !onBatchUpdateBankItems) return;
    onBatchUpdateBankItems(balanceUndo);
    setBalanceUndo(null);
    showToast("균등 배분 전 배열로 되돌렸습니다.");
  };

  const handleAutoCalibratePointsClick = () => {
    if (!onBatchUpdateBankItems || cartItems.length === 0) return;
    const { updatedMap, threePointCount, totalPoints } =
      buildDifficultyCalibratedCartPoints(baseCartItems);
    if (Object.keys(updatedMap).length > 0) {
      onBatchUpdateBankItems(updatedMap);
    }
    showToast(
      `난이도 분석 배점 완료! 3점 ${threePointCount}문항 · 2점 ${
        cartItems.length - threePointCount
      }문항 (총 ${totalPoints}점)`
    );
  };

  const handleToggleCartItemPoint = (shownItem) => {
    const item = baseCartItems.find((it) => it.id === shownItem?.id) || shownItem;
    if (!onBatchUpdateBankItems || !item?.result) return;
    const curPts = getEffectivePoints(item);
    const nextPts = curPts === 3 ? 2 : 3;
    const diff = evaluateQuestionDifficulty(item.type, item.result, item.passage);
    onBatchUpdateBankItems({
      [item.id]: {
        ...item,
        result: {
          ...item.result,
          points: nextPts,
          difficulty_score: item.result.difficulty_score ?? diff.score,
          difficulty_reason: item.result.difficulty_reason ?? diff.reason,
        },
      },
    });
  };

  const filteredBank = bank.filter((item) => {
    const itemFolder = item.folder || "기본 보관함";
    if (selectedFolder !== "all" && itemFolder !== selectedFolder) return false;
    if (selectedTag !== "all" && !(item.tags || []).includes(selectedTag)) return false;
    if (filterType !== "all" && item.type !== filterType) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      item.result?.question?.toLowerCase().includes(q) ||
      item.result?.analysis?.topic?.toLowerCase().includes(q) ||
      (item.passage || "").toLowerCase().includes(q) ||
      itemFolder.toLowerCase().includes(q) ||
      (item.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  });

  const handleStartEditMeta = (item) => {
    if (editingMetaId === item.id) {
      setEditingMetaId(null);
      return;
    }
    setEditingMetaId(item.id);
    setEditFolderDraft(item.folder || "기본 보관함");
    setEditTagsDraft((item.tags || []).join(", "));
  };

  const handleSaveItemMeta = (itemId) => {
    if (onUpdateBankItemMeta) {
      onUpdateBankItemMeta(itemId, editFolderDraft || "기본 보관함", parseTagList(editTagsDraft));
    }
    setEditingMetaId(null);
  };

  const handleCreateNewFolderSubmit = () => {
    const clean = sanitizeInputText(newFolderDraft, 30).trim();
    if (!clean) return;
    if (onCreateFolder) onCreateFolder(clean);
    setSelectedFolder(clean);
    setNewFolderDraft("");
    setShowFolderInput(false);
  };

  const buildExamFullText = () => {
    if (cartItems.length === 0) return "";
    let txt = `==================================================\n`;
    txt += `  ${examTitle}\n`;
    txt += `  유형: ${includeSolutionInExam ? "교사용 해설지" : "학생용 문제지"} | 총 ${
      cartItems.length
    }문항 (총 ${cartStats.totalScore}점)\n`;
    txt += `==================================================\n\n`;
    cartItems.forEach((item, idx) => {
      txt += formatItemToText(item, idx + 1, includeSolutionInExam) + "\n";
    });
    if (!includeSolutionInExam) {
      txt += `\n==================================================\n[빠른 정답표 · 총 ${cartStats.totalScore}점]\n`;
      cartItems.forEach((item, idx) => {
        const pts = getEffectivePoints(item);
        txt += `${idx + 1}번: ${item.result?.answer || "-"}${pts === 3 ? " [3점]" : " (2점)"}\n`;
      });
    }
    return txt;
  };

  const downloadPrintableHtmlFallback = () => {
    const stageHtml = pdfStageRef.current?.innerHTML || "";
    if (!stageHtml) return;
    const fullHtml = buildStandalonePrintHtml(examTitle, stageHtml);
    saveBlobFile(
      new Blob([fullHtml], { type: "text/html;charset=utf-8" }),
      `${toSafeFileName(examTitle)}_2단시험지.html`,
      "인쇄용 2단 시험지(.html)를 저장했습니다. 파일을 열어 인쇄(PDF로 저장)하세요."
    );
  };

  const handleDownloadHwpx = async () => {
    if (cartItems.length === 0 || isExportingHwpx) return;
    const useWonanji = hwpxTemplate !== "basic";
    if (useWonanji) {
      const missing = wonanjiMissingMeta(wonanjiMeta);
      if (missing.length > 0) {
        showToast(`원안지에 들어갈 시험 정보를 입력해 주세요: ${missing.join(", ")}`);
        return;
      }
    }
    setIsExportingHwpx(true);
    try {
      let blob;
      let baseName;
      let label;
      let note = "";
      if (useWonanji) {
        const r = await buildWonanjiHwpxBlob({
          items: cartItems,
          templateKey: hwpxTemplate,
          meta: wonanjiMeta,
          markAnswers: includeSolutionInExam,
        });
        blob = r.blob;
        const suffix = includeSolutionInExam ? "원안지_정답표시" : "문제지";
        baseName = toSafeFileName(
          [wonanjiMeta.grade, wonanjiMeta.semester, wonanjiMeta.exam_name, wonanjiMeta.subject, examForm === "B" ? "B형" : "", suffix]
            .map((v) => String(v || "").trim())
            .filter(Boolean)
            .join("_")
        );
        label = includeSolutionInExam ? "원안지(정답 형광펜)" : "원안지 양식 문제지";
        const noChoice = r.kinds.filter((k) => k === "plain_no_choices").length;
        if (noChoice > 0) note = ` 선택지 줄이 없는 문항 ${noChoice}개는 한글에서 확인해 주세요.`;
      } else {
        blob = await buildExamHwpxBlob({
          items: cartItems,
          examTitle,
          includeSolution: includeSolutionInExam,
          paperKey: hwpxPaper,
        });
        const suffix = includeSolutionInExam ? "해설본" : "문제지";
        baseName = `${toSafeFileName(examTitle)}_${suffix}_${hwpxPaper}`;
        label = `2단 ${suffix}`;
      }
      await saveBlobFile(
        blob,
        `${baseName}.hwpx`,
        (r) =>
          (r.zipped
            ? `한글 ${label} ${cartItems.length}문항을 압축 파일(.zip)로 저장했습니다. 압축을 풀면 나오는 .hwpx 파일을 한글에서 여세요.`
            : `한글(.hwpx) ${label} ${cartItems.length}문항을 저장했습니다. 한글에서 열어 확인하세요.`) + note,
        {
          onRejectedExtension: async () => ({
            blob: await wrapHwpxInZip(blob, `${baseName}.hwpx`),
            fileName: `${baseName}_한글파일.zip`,
          }),
        }
      );
    } catch (err) {
      showToast(`HWPX 생성 실패: ${err.message || "다시 시도해 주세요."}`);
    } finally {
      setIsExportingHwpx(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (cartItems.length === 0 || isExportingPdf) return;
    setCartSubView("paper");
    setIsExportingPdf(true);
    setPdfProgressText("PDF 엔진 준비 중...");

    try {
      await Promise.all([
        loadExternalScript(
          "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"
        ),
        loadExternalScript(
          "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"
        ),
      ]);

      if (document.fonts?.ready) {
        await document.fonts.ready;
      }
      await new Promise((r) => setTimeout(r, 120));

      const stageEl = pdfStageRef.current;
      const pageNodes = stageEl ? Array.from(stageEl.querySelectorAll(".csat-a4-page")) : [];
      if (!pageNodes.length || !window.html2canvas || !window.jspdf?.jsPDF) {
        throw new Error("PDF 렌더링 요소를 초기화하지 못했습니다.");
      }

      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({
        orientation: "portrait",
        unit: "mm",
        format: "a4",
        compress: true,
      });

      const pageWidthMm = 210;
      const pageHeightMm = 297;

      for (let i = 0; i < pageNodes.length; i++) {
        setPdfProgressText(`PDF 생성 중 (${i + 1}/${pageNodes.length})`);
        const canvas = await window.html2canvas(pageNodes[i], {
          scale: 2,
          useCORS: true,
          backgroundColor: "#ffffff",
          logging: false,
          scrollX: 0,
          scrollY: 0,
          onclone: (clonedDoc) => {
            const clonedStage = clonedDoc.getElementById("csat-pdf-render-stage");
            if (clonedStage) {
              clonedStage.style.position = "static";
              clonedStage.style.left = "0";
              clonedStage.style.top = "0";
            }
          },
        });

        const imgData = canvas.toDataURL("image/jpeg", 0.95);
        if (i > 0) pdf.addPage("a4", "portrait");

        let renderW = pageWidthMm;
        let renderH = (canvas.height * renderW) / canvas.width;
        let offsetX = 0;
        if (renderH > pageHeightMm) {
          renderH = pageHeightMm;
          renderW = (canvas.width * renderH) / canvas.height;
          offsetX = (pageWidthMm - renderW) / 2;
        }

        pdf.addImage(imgData, "JPEG", offsetX, 0, renderW, renderH, undefined, "FAST");
      }

      await saveBlobFile(
        pdf.output("blob"),
        `${toSafeFileName(examTitle, "CSAT_영어_실전모의고사")}.pdf`,
        `A4 2단 시험지 PDF(${pageNodes.length}쪽)를 저장했습니다.`
      );
    } catch {
      downloadPrintableHtmlFallback();
    } finally {
      setIsExportingPdf(false);
      setPdfProgressText("");
    }
  };

  const handleOpenPrintSheet = () => {
    if (cartItems.length === 0) return;
    setCartSubView("paper");
    handleDownloadPdf();
  };

  const handleExportBackupJson = () => {
    if (bank.length === 0) {
      showToast("백업할 문항이 없습니다.");
      return;
    }
    saveBlobFile(
      new Blob([JSON.stringify(bank, null, 2)], { type: "application/json;charset=utf-8" }),
      `CSAT_문제은행백업_${new Date().toISOString().slice(0, 10)}.json`,
      "문제 은행 JSON 백업 파일이 저장되었습니다."
    );
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!Array.isArray(parsed)) throw new Error("잘못된 형식");
        onImportBankJson(parsed);
      } catch {
        showToast("올바른 문제 은행 백업(.json) 파일이 아닙니다.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bank-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/85 backdrop-blur-sm"
      onClick={onClose}
    >
      {cartItems.length > 0 && (
        <div
          id="csat-pdf-render-stage"
          ref={pdfStageRef}
          aria-hidden="true"
          style={{
            position: "fixed",
            left: "-10000px",
            top: 0,
            width: "794px",
            backgroundColor: "#ffffff",
            pointerEvents: "none",
            zIndex: -1,
          }}
        >
          <ExamA4PagesView
            pages={paginatedPages}
            examTitle={examTitle}
            includeSolution={includeSolutionInExam}
            allItems={cartItems}
            fixedA4Width={true}
          />
        </div>
      )}

      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl overflow-hidden bg-slate-900 border border-purple-500/35 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 bg-slate-950 border-b border-slate-800">
          <div>
            <h2 id="bank-modal-title" className="text-base sm:text-lg font-extrabold text-white m-0">
              🗄️ 로컬 문제 은행 · 구글 시트 폴더 연동 & 2단 시험지 빌더
            </h2>
            <p className="text-xs text-slate-400 m-0">
              보관 폴더 ↔ 구글 시트 탭 1:1 동기화 · JSON/CSV 백업 · 연속 다단 A4 2단 시험지 PDF 인쇄
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("history")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                activeTab === "history" ? "bg-purple-600 text-white" : "bg-slate-800 text-slate-300"
              }`}
            >
              📚 전체 보관함 ({bank.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("sheets")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer flex items-center gap-1.5 ${
                activeTab === "sheets"
                  ? "bg-emerald-500 text-slate-950"
                  : "bg-slate-800 text-emerald-300 border border-emerald-500/30"
              }`}
            >
              <span>📊 구글 시트 연동</span>
              {gasWebhookUrl && (
                <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("cart")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                activeTab === "cart" ? "bg-amber-400 text-slate-950" : "bg-slate-800 text-amber-300"
              }`}
            >
              🛒 시험지 장바구니 ({cartItems.length})
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="문제 은행 닫기"
              className="w-9 h-9 rounded-xl bg-slate-800 text-slate-300 hover:text-white font-bold cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === "sheets" ? (
            <div className="space-y-4">
              <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-emerald-950/40 via-slate-950 to-slate-900 border border-emerald-500/35 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-lg">📊</span>
                      <h3 className="m-0 text-sm sm:text-base font-black text-emerald-200">
                        보관 폴더 ↔ 구글 스프레드시트(시트 탭) 1:1 클라우드 연동
                      </h3>
                    </div>
                    <p className="text-xs text-slate-300 m-0 mt-1 leading-relaxed">
                      앱의 각 <strong>보관 폴더</strong>(예: <code>1학기 정기고사</code>, <code>모의고사 변형</code>)가 구글 스프레드시트 하단의 <strong>개별 시트 탭(Sheet Tab)</strong>으로 자동 생성되어 문항이 깔끔하게 정리됩니다. 구글 시트 셀에서 직접 발문·선지·배점·해설을 수정한 뒤 다시 앱으로 불러오는 양방향 협업을 지원합니다.
                    </p>
                    <p className="text-xs text-amber-300 m-0 mt-1 leading-relaxed">
                      ⚠️ Claude 아티팩트 버전에서는 외부 서버(Apps Script) 연결이 보안상 차단됩니다. 아래 <strong>'바로 쓰는 내보내기'(복사·CSV)</strong>만 사용할 수 있습니다.
                    </p>
                  </div>
                  {sheetSyncInfo?.spreadsheetName && (
                    <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40">
                      🟢 연결됨: {sheetSyncInfo.spreadsheetName}
                    </span>
                  )}
                </div>

                <div className="space-y-2 pt-2">
                  <label
                    htmlFor="gas-webhook-input"
                    className="block text-xs font-extrabold text-emerald-300"
                  >
                    Google Apps Script 웹 앱 URL (.../exec)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="gas-webhook-input"
                      type="url"
                      value={urlDraft}
                      onChange={(e) => setUrlDraft(e.target.value)}
                      placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                      className="flex-1 px-3.5 py-2.5 rounded-xl text-xs bg-slate-950 border border-slate-700 focus:border-emerald-400 text-white font-mono outline-none"
                    />
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isSyncingSheets}
                        onClick={() => {
                          if (onSaveGasWebhookUrl) onSaveGasWebhookUrl(urlDraft);
                          if (onPingGoogleSheets) onPingGoogleSheets(urlDraft);
                        }}
                        className="px-4 py-2.5 rounded-xl text-xs font-extrabold bg-emerald-500 hover:bg-emerald-400 text-slate-950 disabled:opacity-40 cursor-pointer shadow"
                      >
                        {isSyncingSheets ? "⏳ 확인 중..." : "🔌 URL 저장 & 연결 확인"}
                      </button>
                      {gasWebhookUrl && (
                        <button
                          type="button"
                          disabled={isSyncingSheets}
                          onClick={() => {
                            setUrlDraft("");
                            if (onSaveGasWebhookUrl) onSaveGasWebhookUrl("");
                            showToast("구글 시트 웹앱 URL 연결을 해제했습니다.");
                          }}
                          className="px-3 py-2.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 hover:text-rose-300 cursor-pointer"
                        >
                          연결 해제
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(gasAutoSync)}
                      onChange={() => onToggleGasAutoSync && onToggleGasAutoSync()}
                      className="accent-emerald-400 w-4 h-4"
                    />
                    <span>⚡ 새 문항 출제 완료 시 현재 보관 폴더의 구글 시트 탭에 자동 기록</span>
                  </label>

                  {sheetSyncInfo?.lastSyncedAt && (
                    <span className="text-[11px] text-slate-400 font-mono">
                      최근 동기화: {sheetSyncInfo.lastSyncedAt}
                    </span>
                  )}
                </div>

                {Array.isArray(sheetSyncInfo?.tabs) && sheetSyncInfo.tabs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] font-extrabold text-emerald-300">
                      구글 시트 내 폴더 탭 현황:
                    </span>
                    {sheetSyncInfo.tabs.map((tb) => (
                      <span
                        key={tb.name}
                        className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-900 text-emerald-200 border border-emerald-500/30"
                      >
                        📁 {tb.name} ({tb.count}문항)
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 양방향 폴더 동기화 실행 패널 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="text-xs font-extrabold text-cyan-300">
                    ☁️ 양방향 클라우드 폴더 동기화 (Apps Script 웹앱)
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400 shrink-0">대상 폴더:</span>
                    <select
                      value={sheetTargetFolder}
                      onChange={(e) => setSheetTargetFolder(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-xl text-xs font-bold bg-slate-900 border border-slate-700 text-white cursor-pointer"
                    >
                      <option value="all">
                        전체 보관 폴더 ({folders.length}개 폴더 → 각 시트 탭 자동 생성)
                      </option>
                      {folders.map((fname) => (
                        <option key={fname} value={fname}>
                          📁 {fname} ({folderCounts[fname] || 0}문항)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isSyncingSheets || !urlDraft.trim()}
                      onClick={() => {
                        if (urlDraft.trim() !== gasWebhookUrl && onSaveGasWebhookUrl) {
                          onSaveGasWebhookUrl(urlDraft);
                        }
                        if (onPushFolderToSheets) {
                          onPushFolderToSheets(sheetTargetFolder, urlDraft);
                        }
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
                    >
                      ☁️ 구글 시트로 내보내기 (앱 → 시트)
                    </button>
                    <button
                      type="button"
                      disabled={isSyncingSheets || !urlDraft.trim()}
                      onClick={() => {
                        if (urlDraft.trim() !== gasWebhookUrl && onSaveGasWebhookUrl) {
                          onSaveGasWebhookUrl(urlDraft);
                        }
                        if (onPullFolderFromSheets) {
                          onPullFolderFromSheets(sheetTargetFolder, urlDraft);
                        }
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                    >
                      📥 구글 시트에서 불러오기 (시트 → 앱)
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 m-0 leading-relaxed">
                    • <strong>내보내기</strong>: 문항ID 기준으로 기존 행은 업데이트하고 새 문항만 추가합니다(중복 방지).<br />
                    • <strong>불러오기</strong>: 시트의 모든 폴더 탭과 셀에서 직접 수정한 발문·선지·배점·해설을 앱 보관함에 즉시 반영합니다.
                  </p>
                </div>

                {/* 무설치 즉시 호환: TSV 복사 & UTF-8 CSV 다운로드 */}
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="text-xs font-extrabold text-amber-300">
                      ⚡ URL 설정 없이 바로 쓰는 구글 시트·엑셀 내보내기
                    </div>
                    <p className="text-[11px] text-slate-400 m-0 leading-relaxed">
                      웹앱 배포 전에도 선택한 폴더({sheetTargetFolder === "all" ? `전체 ${bank.length}문항` : `'${sheetTargetFolder}' ${folderCounts[sheetTargetFolder] || 0}문항`})를 클립보드로 복사해 빈 구글 시트(<code>sheets.new</code>)의 <strong>A1 셀에 그대로 붙여넣기(Ctrl+V)</strong> 하거나 CSV 파일로 내려받을 수 있습니다.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const targetItems =
                          sheetTargetFolder === "all"
                            ? bank
                            : bank.filter((b) => (b.folder || "기본 보관함") === sheetTargetFolder);
                        if (targetItems.length === 0) {
                          showToast("선택한 폴더에 내보낼 문항이 없습니다.");
                          return;
                        }
                        if (copyTextSafe(buildTsvFromBankItems(targetItems))) {
                          showToast(
                            `${targetItems.length}문항이 시트 표 형식으로 복사되었습니다! 구글 시트 A1 셀에 Ctrl+V 해보세요.`
                          );
                        }
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-slate-800 text-amber-200 border border-amber-400/35 hover:bg-slate-700 cursor-pointer"
                    >
                      📋 구글 시트 붙여넣기용 복사
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const targetItems =
                          sheetTargetFolder === "all"
                            ? bank
                            : bank.filter((b) => (b.folder || "기본 보관함") === sheetTargetFolder);
                        if (targetItems.length === 0) {
                          showToast("선택한 폴더에 내보낼 문항이 없습니다.");
                          return;
                        }
                        const label = sheetTargetFolder === "all" ? "전체폴더" : sheetTargetFolder;
                        saveBlobFile(
                          new Blob([buildCsvFromBankItems(targetItems)], { type: "text/csv;charset=utf-8" }),
                          `CSAT_폴더_${toSafeFileName(label)}_${new Date().toISOString().slice(0, 10)}.csv`,
                          `'${label}' 구글 시트·엑셀 호환 .CSV 파일이 저장되었습니다.`
                        );
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 cursor-pointer"
                    >
                      💾 폴더 .CSV 파일 다운로드
                    </button>
                  </div>
                </div>
              </div>

              {/* 1분 완성 Apps Script 코드 복사 도우미 */}
              <div className="p-4 rounded-2xl bg-slate-950 border border-indigo-500/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGasCodeGuide((v) => !v)}
                    className="text-xs sm:text-sm font-extrabold text-indigo-300 flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>📜 1분 완성! 내 구글 시트에 폴더 연동 스크립트 설치하는 법</span>
                    <span>{showGasCodeGuide ? "▴" : "▾"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (copyTextSafe(GAS_FOLDER_SYNC_CODE)) {
                        showToast("Google Apps Script 코드가 복사되었습니다! Apps Script 편집기에 붙여넣으세요.");
                      }
                    }}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                  >
                    📋 Apps Script 코드 원클릭 복사
                  </button>
                </div>

                {showGasCodeGuide && (
                  <div className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
                    <ol className="list-decimal list-inside space-y-1 m-0 pl-1">
                      <li>
                        연동할 새 구글 스프레드시트를 열고 상단 메뉴에서{" "}
                        <strong className="text-white">[확장 프로그램] → [Apps Script]</strong>를 클릭합니다.
                      </li>
                      <li>
                        열린 편집기의 기존 코드를 지우고 우측 상단{" "}
                        <strong className="text-indigo-300">[📋 Apps Script 코드 원클릭 복사]</strong>{" "}
                        버튼을 눌러 붙여넣은 뒤 저장(<code>Ctrl+S</code>)합니다.
                      </li>
                      <li>
                        우측 상단 <strong className="text-white">[배포] → [새 배포]</strong> 클릭 → 유형 선택(톱니바퀴):{" "}
                        <strong className="text-emerald-300">[웹 앱]</strong>, 액세스 권한:{" "}
                        <strong className="text-amber-300">[모든 사용자(Anyone)]</strong> 선택 후 배포합니다.
                      </li>
                      <li>
                        발급된 <code>https://script.google.com/macros/s/.../exec</code> 주소를 복사해 위 입력창에 넣고{" "}
                        <strong className="text-emerald-300">[🔌 URL 저장 & 연결 확인]</strong>을 누르면 보관 폴더가 시트 탭과 연결됩니다!
                      </li>
                    </ol>
                    <pre className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-300 font-mono max-h-48 overflow-y-auto whitespace-pre-wrap">
                      {GAS_FOLDER_SYNC_CODE}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === "history" ? (
            <div>
              {/* 폴더 관리 및 분류 탭 바 */}
              <div className="p-3.5 rounded-xl mb-3 bg-slate-950/90 border border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-purple-300">
                    📁 시험지·단원별 폴더 분류
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isSyncingSheets}
                      onClick={() => {
                        if (!gasWebhookUrl) {
                          setActiveTab("sheets");
                          showToast("구글 시트 웹앱 URL을 먼저 설정해 주세요.");
                          return;
                        }
                        if (onPushFolderToSheets) {
                          onPushFolderToSheets(selectedFolder);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/30 cursor-pointer"
                    >
                      {isSyncingSheets
                        ? "⏳ 시트 동기화 중..."
                        : selectedFolder === "all"
                        ? "☁️ 전체 폴더 구글시트 전송"
                        : `☁️ '${selectedFolder}' 시트 탭 전송`}
                    </button>
                    {selectedFolder !== "all" &&
                      selectedFolder !== "기본 보관함" &&
                      onDeleteFolder && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = selectedFolder;
                            setSelectedFolder("all");
                            onDeleteFolder(target);
                          }}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
                        >
                          🗑️ '{selectedFolder}' 폴더 삭제
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => setShowFolderInput((v) => !v)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 cursor-pointer"
                    >
                      + 새 폴더 만들기
                    </button>
                  </div>
                </div>

                {showFolderInput && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={newFolderDraft}
                      onChange={(e) => setNewFolderDraft(e.target.value)}
                      placeholder="예: 26년 1학기 기말고사, 수능특강 5강..."
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCreateNewFolderSubmit();
                      }}
                      className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-slate-900 border border-purple-400/50 text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleCreateNewFolderSubmit}
                      className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                    >
                      폴더 추가
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFolder("all");
                      setSelectedTag("all");
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-extrabold border transition cursor-pointer ${
                      selectedFolder === "all"
                        ? "bg-purple-600 text-white border-purple-400"
                        : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600"
                    }`}
                  >
                    전체 보관함 ({folderCounts.all || 0})
                  </button>
                  {folders.map((fname) => (
                    <button
                      key={fname}
                      type="button"
                      onClick={() => {
                        setSelectedFolder(fname);
                        setSelectedTag("all");
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                        selectedFolder === fname
                          ? "bg-purple-500/25 text-purple-200 border-purple-400"
                          : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600"
                      }`}
                    >
                      📁 {fname} ({folderCounts[fname] || 0})
                    </button>
                  ))}
                </div>

                {availableTags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/80">
                    <span className="text-[11px] font-extrabold text-cyan-300 mr-1">🏷️ 출처·태그:</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTag("all")}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold border cursor-pointer ${
                        selectedTag === "all"
                          ? "bg-cyan-500/25 text-cyan-200 border-cyan-400"
                          : "bg-slate-900 text-slate-400 border-slate-800"
                      }`}
                    >
                      전체 태그
                    </button>
                    {availableTags.slice(0, 18).map(({ tag, count }) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setSelectedTag((prev) => (prev === tag ? "all" : tag))}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold border cursor-pointer ${
                          selectedTag === tag
                            ? "bg-cyan-500/25 text-cyan-200 border-cyan-400"
                            : "bg-slate-900 text-slate-300 border-slate-800 hover:border-cyan-500/40"
                        }`}
                      >
                        #{tag} ({count})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="주제, 발문, 태그, 지문 영어 단어 검색..."
                    aria-label="보관함 문항 검색"
                    className="flex-1 px-3.5 py-2 rounded-xl text-xs bg-slate-950 border border-slate-700 text-white"
                  />
                  <select
                    value={filterType}
                    onChange={(e) => setFilterType(e.target.value)}
                    aria-label="유형별 필터"
                    className="px-3 py-2 rounded-xl text-xs bg-slate-950 border border-slate-700 text-white cursor-pointer"
                  >
                    <option value="all">전체 유형 ({filteredBank.length})</option>
                    {STEM_PRESETS.filter((p) => p.type !== "custom").map((p) => (
                      <option key={p.type} value={p.type}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap gap-2">
                  {filteredBank.length > 0 && onAddMultipleToCart && (
                    <button
                      type="button"
                      onClick={() => onAddMultipleToCart(filteredBank.map((x) => x.id))}
                      className="px-3 py-2 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 hover:bg-amber-500/30 cursor-pointer"
                    >
                      🛒 필터 문항 일괄 담기 ({filteredBank.length})
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                  >
                    📂 백업 불러오기
                  </button>
                  <button
                    type="button"
                    onClick={handleExportBackupJson}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-blue-500/20 text-blue-200 border border-blue-400/35 cursor-pointer"
                  >
                    💾 JSON 파일 백업
                  </button>
                  {bank.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!confirmClearBank) setConfirmClearBank(true);
                        else {
                          onClearBank();
                          setConfirmClearBank(false);
                        }
                      }}
                      className="px-3 py-2 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 cursor-pointer"
                    >
                      {confirmClearBank ? "⚠️ 확인: 전체 삭제" : "🗑️ 비우기"}
                    </button>
                  )}
                </div>
              </div>

              {filteredBank.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-sm">
                  {bank.length === 0
                    ? "저장된 문항이 없습니다. 문항을 출제하면 이곳에 자동으로 누적됩니다."
                    : "선택한 폴더·태그 또는 검색 조건과 일치하는 문항이 없습니다."}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredBank.map((item) => {
                    const meta = TYPE_META[item.type] || TYPE_META.custom;
                    const inCart = cartIds.includes(item.id);
                    const itemFolder = item.folder || "기본 보관함";
                    const itemTags = item.tags || [];
                    const isEditingMeta = editingMetaId === item.id;

                    return (
                      <div
                        key={item.id}
                        className={`p-4 rounded-xl border space-y-3 ${
                          inCart
                            ? "bg-slate-950 border-amber-400/50"
                            : "bg-slate-950/70 border-slate-800"
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-1">
                              <span
                                className="text-[11px] px-2 py-0.5 rounded font-bold"
                                style={{ background: meta.color + "22", color: meta.color }}
                              >
                                {meta.emoji} {item.typeLabel}
                              </span>
                              {getEffectivePoints(item) === 3 ? (
                                <span className="text-[11px] px-2 py-0.5 rounded font-extrabold bg-rose-500/20 text-rose-300 border border-rose-400/35">
                                  [3점]
                                </span>
                              ) : (
                                <span className="text-[11px] px-2 py-0.5 rounded font-bold bg-slate-800 text-slate-400">
                                  2점
                                </span>
                              )}
                              {item.gradeLabel && (
                                <span className="text-[11px] px-2 py-0.5 rounded font-bold bg-emerald-500/15 text-emerald-300">
                                  {item.gradeLabel}
                                </span>
                              )}
                              <FieldStatBadge item={item} />
                              <SimilarityBadge hits={similarityIndex?.get(item.id)} />
                              <span className="text-[11px] px-2 py-0.5 rounded font-bold bg-purple-500/15 text-purple-200 border border-purple-500/25">
                                📁 {itemFolder}
                              </span>
                              {itemTags.map((tg) => (
                                <button
                                  key={tg}
                                  type="button"
                                  onClick={() => setSelectedTag(tg)}
                                  className="text-[11px] px-2 py-0.5 rounded font-bold bg-cyan-500/15 text-cyan-200 border border-cyan-500/25 hover:bg-cyan-500/25 cursor-pointer"
                                >
                                  #{tg}
                                </button>
                              ))}
                              {item.result?.analysis?.topic && (
                                <span className="text-xs font-bold text-slate-400 truncate max-w-xs">
                                  · {item.result.analysis.topic}
                                </span>
                              )}
                            </div>
                            <div className="text-sm font-bold text-white truncate">
                              {item.result?.question}
                            </div>
                            <div className="text-xs text-slate-400 truncate mt-0.5">
                              {(item.passage || "").slice(0, 140)}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleStartEditMeta(item)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                isEditingMeta
                                  ? "bg-cyan-500 text-slate-950 border-cyan-300"
                                  : "bg-slate-800 text-cyan-200 border-slate-700 hover:border-cyan-400/50"
                              }`}
                            >
                              🏷️ 폴더·태그
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleCart(item.id)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold border cursor-pointer ${
                                inCart
                                  ? "bg-amber-500/20 text-amber-200 border-amber-400/40"
                                  : "bg-slate-800 text-slate-200 border-slate-700"
                              }`}
                            >
                              {inCart ? "🛒 담김 ✓" : "🛒 담기"}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onLoadItemToEditor(item);
                                onClose();
                              }}
                              className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-blue-500/20 text-blue-200 border border-blue-400/30 cursor-pointer"
                            >
                              📂 열기
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteBankItem(item.id)}
                              aria-label="문항 삭제"
                              className="px-2.5 py-1.5 rounded-lg text-xs bg-rose-500/15 text-rose-300 border border-rose-500/25 cursor-pointer"
                            >
                              🗑️
                            </button>
                          </div>
                        </div>

                        {isEditingMeta && (
                          <div className="p-3 rounded-xl bg-slate-900 border border-cyan-500/35 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <select
                              value={editFolderDraft}
                              onChange={(e) => setEditFolderDraft(e.target.value)}
                              aria-label="문항 보관 폴더 변경"
                              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-950 border border-slate-700 text-white cursor-pointer"
                            >
                              {folders.map((f) => (
                                <option key={f} value={f}>
                                  📁 {f}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={editTagsDraft}
                              onChange={(e) => setEditTagsDraft(e.target.value)}
                              placeholder="출처·태그 입력 (쉼표 구분, 예: 26년 9월 고2, 30번, 기말후보)"
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSaveItemMeta(item.id);
                              }}
                              className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-slate-950 border border-slate-700 text-white outline-none"
                            />
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleSaveItemMeta(item.id)}
                                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-cyan-500 text-slate-950 cursor-pointer"
                              >
                                저장
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMetaId(null)}
                                className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-800 text-slate-300 cursor-pointer"
                              >
                                취소
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div>
              {cartItems.length === 0 ? (
                <div className="py-16 text-center">
                  <p className="text-slate-300 text-sm mb-4">
                    장바구니에 담긴 문항이 없습니다. 결과 카드나 보관함에서 문항을 담아보세요!
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab("history")}
                    className="px-4 py-2.5 rounded-xl text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                  >
                    📚 보관함에서 문항 고르기
                  </button>
                </div>
              ) : (
                <>
                  <div className="p-4 rounded-xl mb-4 bg-slate-950 border border-amber-500/30 space-y-3">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div className="flex-1 min-w-[220px]">
                        <label
                          htmlFor="exam-title-input"
                          className="block text-[11px] font-extrabold text-amber-300 uppercase mb-1"
                        >
                          시험지 상단 제목
                        </label>
                        <input
                          id="exam-title-input"
                          type="text"
                          value={examTitleBase}
                          onChange={(e) => onChangeExamTitle(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg text-sm font-bold bg-slate-900 border border-slate-700 text-white"
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {onToggleContinuousColumnFlow && (
                          <button
                            type="button"
                            onClick={onToggleContinuousColumnFlow}
                            title="연속 다단: 지문이나 보기가 다음 단으로 자연스럽게 이어져 빈 여백을 없앱니다"
                            className={`px-3 py-2 rounded-xl text-xs font-extrabold border cursor-pointer transition ${
                              continuousColumnFlow
                                ? "bg-cyan-500/20 text-cyan-200 border-cyan-400/45"
                                : "bg-slate-800 text-slate-300 border-slate-700"
                            }`}
                          >
                            {continuousColumnFlow
                              ? "🌊 연속 다단 흐름 (지문·보기 단 넘김)"
                              : "📦 문항 단위 고정"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={onToggleIncludeSolution}
                          className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 cursor-pointer"
                        >
                          {includeSolutionInExam ? "📘 교사용(해설 포함)" : "📄 학생용(하단 정답표)"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCartSubView((v) => (v === "list" ? "paper" : "list"))
                          }
                          className="px-3 py-2 rounded-xl text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                        >
                          {cartSubView === "paper"
                            ? "📋 순서 편집으로"
                            : `📰 2단 시험지 미리보기 (${paginatedPages.length}쪽)`}
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                      <button
                        type="button"
                        onClick={onClearCart}
                        className="text-xs text-slate-400 hover:text-rose-400 cursor-pointer"
                      >
                        장바구니 전체 비우기
                      </button>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (copyTextSafe(buildExamFullText())) {
                              showToast(`시험지 ${cartItems.length}문항이 클립보드에 복사되었습니다.`);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-white border border-slate-700 cursor-pointer"
                        >
                          📋 통합 텍스트 복사
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            saveBlobFile(
                              new Blob([buildExamFullText()], { type: "text/plain;charset=utf-8" }),
                              `${toSafeFileName(examTitle)}.txt`,
                              "통합 시험지(.txt)가 저장되었습니다."
                            );
                          }}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white cursor-pointer"
                        >
                          💾 시험지 .TXT 저장
                        </button>
                        <button
                          type="button"
                          disabled={isExportingPdf}
                          onClick={handleOpenPrintSheet}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-indigo-500/25 text-indigo-200 border border-indigo-400/40 hover:bg-indigo-500/35 disabled:opacity-40 cursor-pointer"
                        >
                          🖨️ 2단 시험지 인쇄 창
                        </button>
                        <select
                          value={hwpxTemplate}
                          onChange={(e) => setHwpxTemplate(e.target.value)}
                          aria-label="한글 시험지 양식"
                          className="px-2 py-1.5 rounded-lg text-xs font-bold bg-slate-900 border border-sky-500/50 text-white cursor-pointer"
                        >
                          <option value="basic">기본 2단 양식</option>
                          {Object.entries(HWPX_WONANJI_KITS).map(([key, kit]) => (
                            <option key={key} value={key}>
                              {kit.label}
                            </option>
                          ))}
                        </select>
                        {hwpxTemplate === "basic" && (
                          <select
                            value={hwpxPaper}
                            onChange={(e) => setHwpxPaper(e.target.value)}
                            aria-label="한글 시험지 용지 크기"
                            className="px-2 py-1.5 rounded-lg text-xs font-bold bg-slate-900 border border-slate-700 text-white cursor-pointer"
                          >
                            {Object.entries(HWPX_PAPERS).map(([key, p]) => (
                              <option key={key} value={key}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={isExportingHwpx}
                          onClick={handleDownloadHwpx}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer shadow"
                        >
                          {isExportingHwpx
                            ? "⏳ HWPX 생성 중..."
                            : hwpxTemplate === "basic"
                            ? "📝 한글(.hwpx) 2단 시험지"
                            : "🏫 한글(.hwpx) 원안지"}
                        </button>
                        <button
                          type="button"
                          disabled={isExportingPdf}
                          onClick={handleDownloadPdf}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer shadow"
                        >
                          {isExportingPdf
                            ? `⏳ ${pdfProgressText || "PDF 생성 중..."}`
                            : "📄 2단 시험지 PDF 다운로드"}
                        </button>
                        <p className="basis-full m-0 text-[11px] leading-relaxed text-sky-300/90">
                          ℹ️ Claude 아티팩트에서는 .hwpx를 직접 저장할 수 없어 <strong>압축 파일(.zip)</strong>로 내려받습니다. <strong>압축을 풀면</strong> 나오는 .hwpx 파일을 한글에서 여세요.
                        </p>
                        {hwpxTemplate !== "basic" && (
                          <div className="basis-full grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 rounded-xl bg-slate-900 border border-sky-500/30">
                            <div className="col-span-full text-[11px] font-extrabold text-sky-200">
                              🏫 원안지 시험 정보 · {HWPX_WONANJI_KITS[hwpxTemplate]?.label} ·{" "}
                              {includeSolutionInExam ? "정답 형광펜 표시(교사용)" : "정답 표시 없음(학생용)"}
                            </div>
                            {WONANJI_META_FIELDS.map((f) => (
                              <label key={f.key} htmlFor={`wonanji-${f.key}`} className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
                                {f.label}
                                <input
                                  id={`wonanji-${f.key}`}
                                  type="text"
                                  value={wonanjiMeta[f.key] || ""}
                                  placeholder={f.placeholder}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    setWonanjiMeta((prev) => ({ ...prev, [f.key]: v }));
                                  }}
                                  className="px-2 py-1.5 rounded-lg text-xs bg-slate-950 border border-slate-700 text-white"
                                />
                              </label>
                            ))}
                            <p className="col-span-full m-0 text-[11px] leading-relaxed text-slate-400">
                              어법·어휘(밑줄 ①~⑤), 무관한 문장, 문장 삽입, 글의 순서, (A)(B) 빈칸·요약은 원안지의 해당 표·밑줄 서식으로,
                              나머지 유형은 '지문 + 5지선다' 서식으로 들어갑니다. 정답 형광펜은 위의 교사용/학생용 전환으로 켜고 끕니다.
                              서술형 문항과 정답·해설지는 포함되지 않습니다.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-slate-800">
                      <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-col justify-between gap-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-cyan-200">
                            ⚖️ 정답 번호(①~⑤) 분포
                          </span>
                          <span
                            className={`text-[11px] px-2 py-0.5 rounded font-extrabold ${
                              cartStats.isSkewed
                                ? "bg-amber-500/20 text-amber-300 border border-amber-400/40"
                                : "bg-emerald-500/20 text-emerald-300 border border-emerald-400/35"
                            }`}
                          >
                            {cartStats.maxStreak >= 3
                              ? `연속 ${cartStats.maxStreak}문항 동일 정답`
                              : cartStats.isSkewed
                              ? "번호 쏠림 감지"
                              : "균형 양호"}
                          </span>
                        </div>

                        <div className="grid grid-cols-5 gap-1.5">
                          {CIRCLE_NUMS.map((cNum, cIdx) => {
                            const cnt = cartStats.counts[cIdx];
                            const ideal = cartItems.length / 5;
                            const high = cartItems.length >= 5 && cnt > Math.ceil(ideal) + 1;
                            return (
                              <div
                                key={cNum}
                                className={`py-1.5 px-2 rounded-lg text-center border text-xs ${
                                  cnt === 0
                                    ? "bg-slate-950/60 border-slate-800 text-slate-500"
                                    : high
                                    ? "bg-amber-500/20 border-amber-400/50 text-amber-200 font-extrabold"
                                    : "bg-slate-950 border-slate-700 text-slate-200 font-bold"
                                }`}
                              >
                                <span>{cNum}</span>{" "}
                                <span className="font-mono font-black">{cnt}</span>
                              </div>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          onClick={handleBalanceAnswersClick}
                          disabled={examForm === "B"}
                          className="w-full py-2 px-3 rounded-lg text-xs font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/30 disabled:opacity-40 transition cursor-pointer"
                        >
                          ⚖️ 정답 번호 ①~⑤ 자동 균등 배분 (3연속 방지)
                        </button>
                        <AnswerLayoutControls
                          baseItems={baseCartItems}
                          examForm={examForm}
                          onChangeForm={setExamForm}
                          formSeed={formSeed}
                          onReshuffleB={() => setFormSeed((s) => (s * 7919 + 104729) % 2147483647)}
                          undoSnapshot={balanceUndo}
                          onUndo={handleUndoBalance}
                        />
                      </div>

                      <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-col justify-between gap-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-rose-200">
                            🎯 난이도 기반 2점 / [3점] 배점
                          </span>
                          <span className="text-xs font-black px-2.5 py-0.5 rounded bg-rose-500/20 text-rose-200 border border-rose-400/35">
                            총 {cartStats.totalScore}점
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-xs px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                          <span>
                            2점 문항: <strong className="text-white">{cartStats.twoCount}개</strong>
                          </span>
                          <span className="text-slate-600">|</span>
                          <span>
                            [3점] 고난도:{" "}
                            <strong className="text-rose-300">{cartStats.threeCount}개</strong>{" "}
                            <span className="text-[11px] text-slate-400">
                              ({Math.round((cartStats.threeCount / cartItems.length) * 100)}%)
                            </span>
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={handleAutoCalibratePointsClick}
                          disabled={examForm === "B"}
                          className="w-full py-2 px-3 rounded-lg text-xs font-extrabold bg-rose-500/20 text-rose-200 border border-rose-400/40 hover:bg-rose-500/30 transition cursor-pointer"
                        >
                          🎯 난이도 분석 기반 [3점] 자동 배정
                        </button>
                      </div>
                    </div>
                  </div>

                  {cartSubView === "list" ? (
                    <div className="space-y-2.5">
                      <CartSimilarityNotice cartItems={cartItems} />
                      <FieldStatsPanel
                        cartItems={cartItems}
                        examTitle={examTitle}
                        onSave={(entries, meta) => onRecordFieldStats?.(entries, meta)}
                        showToast={showToast}
                      />
                      <BlueprintPanel cartItems={cartItems} examTitle={examTitle} showToast={showToast} />
                      <AnswerSheetsPanel
                        cartItems={cartItems}
                        baseCartItems={baseCartItems}
                        formSeed={formSeed}
                        examForm={examForm}
                        examTitle={examTitle}
                        showToast={showToast}
                      />
                      {cartItems.map((item, idx) => {
                        const itemPts = getEffectivePoints(item);
                        const itemAnsIdx = resolveAnswerIndex(
                          item.result?.options,
                          item.result?.answer
                        );
                        const ansCircle =
                          itemAnsIdx !== -1 ? CIRCLE_NUMS[itemAnsIdx] : item.result?.answer;
                        const diff = evaluateQuestionDifficulty(
                          item.type,
                          item.result,
                          item.passage
                        );
                        const isAnchored = CIRCLE_MARKER_TYPES.has(item.type);

                        return (
                          <div
                            key={item.id}
                            className="p-3.5 rounded-xl flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 bg-slate-950 border border-slate-800"
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <span className="w-7 h-7 rounded-full bg-amber-500/20 text-amber-300 text-xs font-extrabold flex items-center justify-center shrink-0">
                                {idx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-emerald-300">
                                  <span>[{item.typeLabel}]</span>
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-200">
                                    정답 {ansCircle}
                                  </span>
                                  {isAnchored && (
                                    <span
                                      title="지문 내 위치 마커가 고정된 유형입니다"
                                      className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-normal"
                                    >
                                      위치 고정형
                                    </span>
                                  )}
                                  <span className="text-[11px] text-slate-400 font-normal truncate">
                                    · 난이도 {item.result?.difficulty_score ?? diff.score} (
                                    {item.result?.difficulty_reason ?? diff.reason})
                                  </span>
                                  <FieldStatBadge item={item} />
                                </div>
                                <div className="text-xs text-slate-200 truncate mt-0.5">
                                  {formatStemWithPoints(item.result?.question, itemPts)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleCartItemPoint(item)}
                                title="클릭하여 2점 / [3점] 배점을 전환합니다"
                                className={`px-2.5 py-1 rounded text-xs font-black border cursor-pointer transition ${
                                  itemPts === 3
                                    ? "bg-rose-500/25 text-rose-200 border-rose-400/50"
                                    : "bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500"
                                }`}
                              >
                                {itemPts === 3 ? "[3점]" : "2점"}
                              </button>
                              <button
                                type="button"
                                onClick={() => onMoveCartItem(idx, -1)}
                                disabled={idx === 0}
                                aria-label="위로 이동"
                                className="px-2.5 py-1 rounded bg-slate-800 text-xs text-white disabled:opacity-30 cursor-pointer"
                              >
                                ▲
                              </button>
                              <button
                                type="button"
                                onClick={() => onMoveCartItem(idx, 1)}
                                disabled={idx === cartItems.length - 1}
                                aria-label="아래로 이동"
                                className="px-2.5 py-1 rounded bg-slate-800 text-xs text-white disabled:opacity-30 cursor-pointer"
                              >
                                ▼
                              </button>
                              <button
                                type="button"
                                onClick={() => onToggleCart(item.id)}
                                className="px-2.5 py-1 rounded bg-rose-500/20 text-xs text-rose-300 cursor-pointer"
                              >
                                제외
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-2xl p-4 sm:p-6 bg-slate-800/70 border border-slate-700 overflow-x-auto">
                      <div className="text-xs text-slate-300 font-bold mb-3 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          📐 A4 수능형 2단 조판 미리보기 — 총 {paginatedPages.length}페이지 ({cartItems.length}문항)
                        </span>
                        <span className="text-amber-300">
                          상단 [📄 2단 시험지 PDF 다운로드]를 누르면 실제 A4 비율 PDF로 즉시 저장됩니다.
                        </span>
                      </div>
                      <ExamA4PagesView
                        pages={paginatedPages}
                        examTitle={examTitle}
                        includeSolution={includeSolutionInExam}
                        allItems={cartItems}
                        fixedA4Width={false}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   10. MAIN APPLICATION COMPONENT (교사 전용 Agentic AI + 고1·고2·수능 기출 보정)
   ═══════════════════════════════════════════════════════════════════════════ */
export default function App() {
  const initialDraft = useMemo(() => safeLoadStorage(DRAFT_STORAGE_KEY, null), []);
  const initialPrefs = useMemo(
    () =>
      safeLoadStorage(UI_PREF_STORAGE_KEY, {
        largeText: false,
        darkMode: true,
        agenticMode: true,
        targetGrade: 3,
        continuousColumnFlow: true,
      }),
    []
  );
  const initialGasPrefs = useMemo(
    () =>
      safeLoadStorage(GAS_SYNC_PREF_STORAGE_KEY, {
        autoSync: false,
        spreadsheetName: "",
        lastSyncedAt: "",
        tabs: [],
      }),
    []
  );

  const [generationMode, setGenerationMode] = useState(initialDraft?.generationMode || "single");
  const [presetIdx, setPresetIdx] = useState(initialDraft?.presetIdx ?? 0);
  const [stem, setStem] = useState(initialDraft?.stem ?? STEM_PRESETS[0].value);
  const [passage, setPassage] = useState(initialDraft?.passage ?? "");
  const [result, setResult] = useState(initialDraft?.result ?? null);
  const [currentBankId, setCurrentBankId] = useState(initialDraft?.currentBankId ?? null);
  const [selectedBatchTypes, setSelectedBatchTypes] = useState(
    initialDraft?.selectedBatchTypes || ["topic", "blank", "grammar", "ordering"]
  );
  const [batchResults, setBatchResults] = useState(initialDraft?.batchResults || []);
  const [batchViewMode, setBatchViewMode] = useState("all");
  const [blueprint, setBlueprint] = useState(initialDraft?.blueprint ?? null);
  const [isPlanningBlueprint, setIsPlanningBlueprint] = useState(false);

  // 폴더 및 출처 태그 관리 상태
  const [folders, setFolders] = useState(() => {
    const saved = safeLoadStorage(FOLDERS_STORAGE_KEY, DEFAULT_FOLDERS);
    return Array.isArray(saved) && saved.length > 0 ? saved : DEFAULT_FOLDERS;
  });
  const [activeFolder, setActiveFolder] = useState(
    initialDraft?.activeFolder || "기본 보관함"
  );
  const [activeTagsInput, setActiveTagsInput] = useState(
    initialDraft?.activeTagsInput || ""
  );
  const [showQuickFolderAdd, setShowQuickFolderAdd] = useState(false);
  const [quickFolderName, setQuickFolderName] = useState("");

  // 다지문 일괄 큐(Multi-Passage Queue) 상태
  const [passageQueue, setPassageQueue] = useState(() =>
    safeLoadStorage(QUEUE_STORAGE_KEY, [])
  );
  const [queueTargetTypes, setQueueTargetTypes] = useState(
    initialDraft?.queueTargetTypes || ["topic", "blank"]
  );
  const [bulkPasteText, setBulkPasteText] = useState("");
  const [showBulkPasteDrawer, setShowBulkPasteDrawer] = useState(true);
  const [isQueueRunning, setIsQueueRunning] = useState(false);
  const [autoAddQueueToCart, setAutoAddQueueToCart] = useState(false);
  const [expandedQueueItemId, setExpandedQueueItemId] = useState(null);
  const queueTxtInputRef = useRef(null);

  const [largeText, setLargeText] = useState(Boolean(initialPrefs.largeText));
  const [darkMode, setDarkMode] = useState(
    initialPrefs.darkMode !== undefined ? Boolean(initialPrefs.darkMode) : true
  );
  const [pipelineLevel, setPipelineLevel] = useState(() => {
    if (PIPELINE_LEVELS[initialPrefs.pipelineLevel]) return initialPrefs.pipelineLevel;
    return initialPrefs.agenticMode === false ? "fast" : "full";
  });
  const agenticMode = pipelineLevel !== "fast";
  const [fieldTargetBand, setFieldTargetBand] = useState(() =>
    FIELD_TARGET_BANDS[initialPrefs.fieldTargetBand] ? initialPrefs.fieldTargetBand : "mid"
  );
  const pipelineLevelRef = useRef(pipelineLevel);
  pipelineLevelRef.current = pipelineLevel;
  const [targetGrade, setTargetGrade] = useState(
    initialDraft?.targetGrade ?? initialPrefs?.targetGrade ?? 3
  );
  const [continuousColumnFlow, setContinuousColumnFlow] = useState(
    initialPrefs.continuousColumnFlow !== undefined
      ? Boolean(initialPrefs.continuousColumnFlow)
      : true
  );
  const [gasWebhookUrl, setGasWebhookUrl] = useState(() => loadGasWebhookUrl());
  const [gasAutoSync, setGasAutoSync] = useState(Boolean(initialGasPrefs.autoSync));
  const [isSyncingSheets, setIsSyncingSheets] = useState(false);
  const [sheetSyncInfo, setSheetSyncInfo] = useState({
    spreadsheetName: initialGasPrefs.spreadsheetName || "",
    lastSyncedAt: initialGasPrefs.lastSyncedAt || "",
    tabs: initialGasPrefs.tabs || [],
  });
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );

  const [status, setStatus] = useState(initialDraft?.result ? "done" : "idle");
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [regeneratingBatchIdx, setRegeneratingBatchIdx] = useState(null);
  const [batchErrorCondMap, setBatchErrorCondMap] = useState({});
  const [errorMsg, setErrorMsg] = useState("");
  const [activeStep, setActiveStep] = useState(initialDraft?.result ? 5 : 0);
  const [liveAgentLogs, setLiveAgentLogs] = useState(
    initialDraft?.result?.agent_audit?.logs || []
  );

  const [questionBank, setQuestionBank] = useState(() => safeLoadStorage(BANK_STORAGE_KEY, []));
  const [cartIds, setCartIds] = useState(() => safeLoadStorage(CART_STORAGE_KEY, []));

  // v5.4: API 키 없음. 호출은 Claude sample() 기능이 사용자 본인 계정으로 수행한다.
  const customApiKey = "";

  const [bankModalOpen, setBankModalOpen] = useState(false);
  const [evalModalOpen, setEvalModalOpen] = useState(false);
  const [bankModalTab, setBankModalTab] = useState("history");
  const [examTitle, setExamTitle] = useState("2027학년도 수능·학평 대비 영어 실전 모의고사");
  const [includeSolutionInExam, setIncludeSolutionInExam] = useState(false);

  const [isGeneratingPassage, setIsGeneratingPassage] = useState(false);
  const [isLevelingPassage, setIsLevelingPassage] = useState(false);
  const [showTopicInput, setShowTopicInput] = useState(false);
  const [topicKeyword, setTopicKeyword] = useState("");

  const [toastMsg, setToastMsg] = useState("");
  const resultRef = useRef(null);
  const abortControllerRef = useRef(null);
  const toastTimerRef = useRef(null);
  const stepTimersRef = useRef([]);

  useEffect(() => {
    safeSaveStorage(UI_PREF_STORAGE_KEY, {
      largeText,
      darkMode,
      agenticMode,
      pipelineLevel,
      fieldTargetBand,
      targetGrade,
      continuousColumnFlow,
    });
  }, [largeText, darkMode, agenticMode, pipelineLevel, fieldTargetBand, targetGrade, continuousColumnFlow]);

  useEffect(() => {
    safeSaveStorage(GAS_SYNC_PREF_STORAGE_KEY, {
      autoSync: gasAutoSync,
      spreadsheetName: sheetSyncInfo.spreadsheetName || "",
      lastSyncedAt: sheetSyncInfo.lastSyncedAt || "",
      tabs: sheetSyncInfo.tabs || [],
    });
  }, [gasAutoSync, sheetSyncInfo]);

  useEffect(() => {
    safeSaveStorage(DRAFT_STORAGE_KEY, {
      generationMode,
      presetIdx,
      stem,
      passage,
      targetGrade,
      activeFolder,
      activeTagsInput,
      queueTargetTypes,
      result,
      currentBankId,
      selectedBatchTypes,
      blueprint,
      batchResults: batchResults.filter((b) => b.status === "done" || b.status === "unsuitable"),
    });
  }, [
    generationMode,
    presetIdx,
    stem,
    passage,
    targetGrade,
    activeFolder,
    activeTagsInput,
    queueTargetTypes,
    result,
    currentBankId,
    selectedBatchTypes,
    blueprint,
    batchResults,
  ]);

  const showToast = useCallback((msg) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = setTimeout(() => setToastMsg(""), Math.min(10000, Math.max(3200, String(msg).length * 90)));
  }, []);

  const storageWarnedRef = useRef(false);
  useEffect(() => {
    const ok = safeSaveStorage(BANK_STORAGE_KEY, questionBank.map(compactBankItemForStorage));
    if (!ok && !storageWarnedRef.current) {
      storageWarnedRef.current = true;
      showToast("브라우저 저장 공간이 가득 차 문제 은행이 저장되지 않았습니다. [JSON 백업] 후 오래된 문항을 정리해 주세요.");
    }
    if (ok) storageWarnedRef.current = false;
  }, [questionBank, showToast]);

  useEffect(() => {
    safeSaveStorage(CART_STORAGE_KEY, cartIds);
  }, [cartIds]);

  useEffect(() => {
    safeSaveStorage(FOLDERS_STORAGE_KEY, folders);
  }, [folders]);

  useEffect(() => {
    safeSaveStorage(QUEUE_STORAGE_KEY, passageQueue.map(compactQueueItemForStorage));
  }, [passageQueue]);

  // v5.4: 파일 저장·계정 저장소 알림을 앱 토스트로 연결
  useEffect(() => {
    setArtifactToastHandler(showToast);
    return () => setArtifactToastHandler(null);
  }, [showToast]);

  // v5.4: 로그인한 사용자의 계정 저장소(db)에서 문제 은행·장바구니·폴더·큐를 한 번 불러온다.
  const artifactStateRef = useRef({});
  artifactStateRef.current = { questionBank, cartIds, folders, passageQueue };
  useEffect(() => {
    let cancelled = false;
    const initialIds = new Set((questionBank || []).map((it) => it?.id));
    hydrateArtifactDb().then((res) => {
      if (cancelled || !res) return;
      if (res.bankFound) {
        setQuestionBank((prev) => {
          const dbIds = new Set(res.bank.map((it) => it.id));
          const sessionNew = (prev || []).filter((it) => it && !initialIds.has(it.id) && !dbIds.has(it.id));
          return [...sessionNew, ...res.bank].slice(0, BANK_MAX_ITEMS);
        });
      }
      if (Array.isArray(res.cart)) setCartIds(res.cart);
      if (Array.isArray(res.folders) && res.folders.length > 0) setFolders(res.folders);
      if (Array.isArray(res.queue)) setPassageQueue(res.queue);

      // 계정에 아직 없는 항목은 이 브라우저에 있던 데이터를 계정으로 올린다(이관).
      const cur = artifactStateRef.current;
      res.missing.forEach((key) => {
        if (key === BANK_STORAGE_KEY) artifactDbPersist(key, (cur.questionBank || []).map(compactBankItemForStorage));
        else if (key === CART_STORAGE_KEY) artifactDbPersist(key, cur.cartIds);
        else if (key === FOLDERS_STORAGE_KEY) artifactDbPersist(key, cur.folders);
        else if (key === QUEUE_STORAGE_KEY)
          artifactDbPersist(key, (cur.passageQueue || []).map(compactQueueItemForStorage));
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const syncOnline = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    return () => {
      window.removeEventListener("online", syncOnline);
      window.removeEventListener("offline", syncOnline);
    };
  }, []);

  const currentType = STEM_PRESETS[presetIdx]?.type || "custom";
  const currentMeta = TYPE_META[currentType] || TYPE_META.custom;
  const currentFieldCal = useMemo(
    () => computeFieldCalibration(questionBank, currentType, (GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3]).label),
    [questionBank, currentType, targetGrade]
  );
  const activeBenchmark = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
  const wordCount = useMemo(() => {
    const { bodyText } = splitPassageAndFootnotes(passage);
    return bodyText.trim().split(/\s+/).filter(Boolean).length;
  }, [passage]);

  const PIPELINE_STEPS = agenticMode
    ? [
        "출제 에이전트 초안·교란지 설계",
        "블라인드 수험생 정답가림 풀이",
        "정답 대조 및 복수정답·모호성 탐지",
        "수석 검토위원 감수 및 자가 교정",
        "최종 무결성 확증 및 자동 보관",
      ]
    : [
        "글감 적합성 및 담화 분석",
        "핵심 논지 및 단서 추출",
        "매력적 교란지 설계",
        "JSON 스키마 무결성 검증",
        "문제 은행 자동 보관",
      ];

  const pushAgentLog = useCallback((agentRole, badgeColor, text) => {
    const timeStr = new Date().toLocaleTimeString("ko-KR", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const entry = { id: `${Date.now()}_${Math.random()}`, agentRole, badgeColor, text, timeStr };
    setLiveAgentLogs((prev) => [...prev, entry]);
    return entry;
  }, []);

  const saveItemToBank = useCallback(
    (itemType, itemLabel, rawPassage, parsedResult, extraMeta = {}) => {
      if (!parsedResult || parsedResult.is_suitable === false) return null;
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const folderToSave = extraMeta.folder || activeFolder || "기본 보관함";
      const mergedTags = parseTagList([
        ...parseTagList(activeTagsInput),
        ...(extraMeta.tags || []),
      ]);
      const newId = `q_${Date.now()}_${itemType}_${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id: newId,
        createdAt: Date.now(),
        type: itemType,
        typeLabel: itemLabel,
        grade: targetGrade,
        gradeLabel: bench.label,
        folder: folderToSave,
        tags: mergedTags,
        sourceTitle: extraMeta.sourceTitle || "",
        passage: rawPassage,
        result: parsedResult,
      };
      setQuestionBank((prev) => [entry, ...prev].slice(0, BANK_MAX_ITEMS));

      // 구글 시트 자동 기록(Auto-Sync)이 켜져 있으면 해당 보관 폴더 이름의 시트 탭에 백그라운드 업서트
      if (gasAutoSync && gasWebhookUrl && !validateGasWebhookUrl(gasWebhookUrl)) {
        callGasWebhook(gasWebhookUrl, {
          action: "push",
          folders: [folderToSave],
          items: [serializeItemForSheetSync(entry)],
        })
          .then((res) => {
            const nowStr = new Date().toLocaleTimeString("ko-KR", { hour12: false });
            setSheetSyncInfo((prev) => ({
              ...prev,
              spreadsheetName: res.spreadsheetName || prev.spreadsheetName,
              lastSyncedAt: nowStr,
            }));
          })
          .catch(() => {
            // 오프라인 또는 일시적 웹앱 오류 시 로컬 저장은 안전하게 유지
          });
      }

      return newId;
    },
    [targetGrade, activeFolder, activeTagsInput, gasAutoSync, gasWebhookUrl]
  );

  const handleSaveGasUrl = useCallback((nextUrl) => {
    const clean = (nextUrl || "").trim();
    setGasWebhookUrl(clean);
    saveGasWebhookUrl(clean);
  }, []);

  const handlePingGoogleSheets = useCallback(
    async (overrideUrl = null) => {
      const targetUrl = (overrideUrl !== null ? overrideUrl : gasWebhookUrl).trim();
      const err = validateGasWebhookUrl(targetUrl);
      if (err) {
        showToast(err);
        return;
      }
      setIsSyncingSheets(true);
      try {
        const res = await callGasWebhook(targetUrl, { action: "ping" });
        const nowStr = new Date().toLocaleString("ko-KR", { hour12: false });
        setSheetSyncInfo({
          spreadsheetName: res.spreadsheetName || "Google Spreadsheet",
          lastSyncedAt: nowStr,
          tabs: Array.isArray(res.tabs) ? res.tabs : [],
        });
        showToast(
          `구글 시트 '${res.spreadsheetName || "연동 시트"}' 연결 성공! (${
            res.tabs?.length || 0
          }개 폴더 탭 확인)`
        );
      } catch (e) {
        showToast(`시트 연결 실패: ${e.message}`);
      } finally {
        setIsSyncingSheets(false);
      }
    },
    [gasWebhookUrl, showToast]
  );

  const handlePushFolderToSheets = useCallback(
    async (targetFolder = "all", overrideUrl = null) => {
      const targetUrl = (overrideUrl !== null ? overrideUrl : gasWebhookUrl).trim();
      const err = validateGasWebhookUrl(targetUrl);
      if (err) {
        showToast(err);
        return;
      }

      const targetFoldersList =
        targetFolder === "all" ? folders : [targetFolder];
      const itemsToPush =
        targetFolder === "all"
          ? questionBank
          : questionBank.filter((it) => (it.folder || "기본 보관함") === targetFolder);

      setIsSyncingSheets(true);
      try {
        const res = await callGasWebhook(targetUrl, {
          action: "push",
          folders: targetFoldersList,
          items: itemsToPush.map(serializeItemForSheetSync),
        });
        const pingRes = await callGasWebhook(targetUrl, { action: "ping" }).catch(() => null);
        const nowStr = new Date().toLocaleString("ko-KR", { hour12: false });
        setSheetSyncInfo((prev) => ({
          spreadsheetName: res.spreadsheetName || prev.spreadsheetName,
          lastSyncedAt: nowStr,
          tabs: pingRes?.tabs || prev.tabs,
        }));
        showToast(
          `구글 시트 전송 완료! (신규 ${res.insertedCount || 0}건 추가 · 기존 ${
            res.updatedCount || 0
          }건 업데이트)`
        );
      } catch (e) {
        showToast(`구글 시트 내보내기 실패: ${e.message}`);
      } finally {
        setIsSyncingSheets(false);
      }
    },
    [gasWebhookUrl, folders, questionBank, showToast]
  );

  const handlePullFolderFromSheets = useCallback(
    async (targetFolder = "all", overrideUrl = null) => {
      const targetUrl = (overrideUrl !== null ? overrideUrl : gasWebhookUrl).trim();
      const err = validateGasWebhookUrl(targetUrl);
      if (err) {
        showToast(err);
        return;
      }

      setIsSyncingSheets(true);
      try {
        const res = await callGasWebhook(targetUrl, {
          action: "pull",
          targetFolder,
        });

        const pulledFolders = Array.isArray(res.folders) ? res.folders : [];
        if (pulledFolders.length > 0) {
          setFolders((prev) => [...new Set([...prev, ...pulledFolders])]);
        }

        const pulledRows = Array.isArray(res.rows) ? res.rows : [];
        const reconstructed = pulledRows.map(reconstructItemFromSheetRow);

        if (reconstructed.length > 0) {
          setQuestionBank((prev) => {
            const incomingMap = new Map(reconstructed.map((it) => [it.id, it]));
            const updatedExisting = prev.map((oldIt) =>
              incomingMap.has(oldIt.id) ? incomingMap.get(oldIt.id) : oldIt
            );
            const existingIdSet = new Set(prev.map((it) => it.id));
            const brandNew = reconstructed.filter((it) => !existingIdSet.has(it.id));
            return [...brandNew, ...updatedExisting].slice(0, BANK_MAX_ITEMS);
          });
        }

        const nowStr = new Date().toLocaleString("ko-KR", { hour12: false });
        setSheetSyncInfo((prev) => ({
          spreadsheetName: res.spreadsheetName || prev.spreadsheetName,
          lastSyncedAt: nowStr,
          tabs: pulledFolders.map((fname) => ({
            name: fname,
            count: reconstructed.filter((it) => it.folder === fname).length,
          })),
        }));

        showToast(
          `구글 시트 동기화 완료! 폴더 탭 ${pulledFolders.length}개 · 문항 ${reconstructed.length}건을 불러왔습니다.`
        );
      } catch (e) {
        showToast(`구글 시트 불러오기 실패: ${e.message}`);
      } finally {
        setIsSyncingSheets(false);
      }
    },
    [gasWebhookUrl, showToast]
  );

  const handleCreateFolder = useCallback(
    (rawName) => {
      const clean = sanitizeInputText(rawName, 30).trim();
      if (!clean) return;
      setFolders((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      setActiveFolder(clean);
      showToast(`'${clean}' 폴더가 준비되었습니다.`);
    },
    [showToast]
  );

  const handleDeleteFolder = useCallback(
    (folderName) => {
      if (!folderName || folderName === "기본 보관함") return;
      setFolders((prev) => prev.filter((f) => f !== folderName));
      setQuestionBank((prev) =>
        prev.map((item) =>
          item.folder === folderName ? { ...item, folder: "기본 보관함" } : item
        )
      );
      if (activeFolder === folderName) setActiveFolder("기본 보관함");
      showToast(`'${folderName}' 폴더를 삭제하고 내부 문항을 '기본 보관함'으로 이동했습니다.`);
    },
    [activeFolder, showToast]
  );

  const handleUpdateBankItemMeta = useCallback(
    (itemId, nextFolder, nextTags) => {
      setQuestionBank((prev) =>
        prev.map((item) =>
          item.id === itemId
            ? { ...item, folder: nextFolder || "기본 보관함", tags: nextTags }
            : item
        )
      );
      showToast("문항의 폴더 및 출처 태그가 업데이트되었습니다.");
    },
    [showToast]
  );

  const handleRecordFieldStats = useCallback(
    (entries, meta) => {
      const ids = Object.keys(entries || {});
      if (ids.length === 0) return;
      setQuestionBank((prev) =>
        prev.map((item) => {
          const e = entries[item.id];
          if (!e) return item;
          const record = {
            label: meta?.label || "시험",
            date: meta?.date || new Date().toISOString().slice(0, 10),
            takers: meta?.takers ?? null,
            correctRate: e.correctRate,
            discrimination: e.discrimination ?? null,
            savedAt: Date.now(),
          };
          const rest = (Array.isArray(item.fieldStats) ? item.fieldStats : []).filter(
            (x) => !(x.label === record.label && x.date === record.date)
          );
          return { ...item, fieldStats: [record, ...rest].slice(0, FIELD_STATS_MAX_PER_ITEM) };
        })
      );
      showToast(`실측 결과 ${ids.length}문항을 문제 은행에 저장했습니다. 다음 출제부터 같은 유형의 난이도 보정에 반영됩니다.`);
    },
    [showToast]
  );

  // C3: 새로 저장된 문항이 기존 문항과 겹치면 알림
  const seenBankIdsRef = useRef(null);
  useEffect(() => {
    const prevIds = seenBankIdsRef.current;
    seenBankIdsRef.current = new Set(questionBank.map((it) => it.id));
    if (!prevIds) return;
    const added = questionBank.filter((it) => !prevIds.has(it.id));
    if (added.length === 0 || added.length > 5) return;
    const hits = [];
    added.forEach((a) =>
      questionBank.forEach((b) => {
        const h = compareItemsForSimilarity(a, b);
        if (h && h.kind !== "passage") hits.push(h);
      })
    );
    if (hits.length > 0) {
      showToast(
        `⚠️ 방금 저장한 문항과 '${hits[0].label}'인 문항이 문제 은행에 ${hits.length}개 있습니다. 문제 은행의 '중복 의심' 표시를 확인하세요.`
      );
    }
  }, [questionBank, showToast]);

  const handleAddMultipleToCart = useCallback(
    (ids) => {
      if (!Array.isArray(ids) || ids.length === 0) return;
      setCartIds((prev) => [...new Set([...prev, ...ids])]);
      showToast(`${ids.length}개 문항을 시험지 장바구니에 일괄 추가했습니다.`);
    },
    [showToast]
  );

  const validatePassageInput = (rawText) => {
    const clean = sanitizeInputText(rawText);
    const words = clean.split(/\s+/).filter(Boolean).length;
    if (!clean.trim()) return "영어 지문을 입력해 주세요.";
    if (words < 18) {
      return `지문이 너무 짧습니다(현재 ${words}단어). 정확한 수능형 출제를 위해 최소 3문장(20단어) 이상의 영어 지문을 입력해 주세요.`;
    }
    return null;
  };

  // C2: 같은 유형의 실측 정답률·변별도를 다음 출제 프롬프트에 반영 (렌더마다 최신 값으로 교체되는 ref)
  const fieldCalibRef = useRef(null);
  fieldCalibRef.current = (type) => {
    if (fieldTargetBand === "off") return "";
    const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
    const cal = computeFieldCalibration(questionBank, type, bench.label);
    const label = STEM_PRESETS.find((p) => p.type === type)?.label || type;
    return buildFieldCalibrationDirective(cal, fieldTargetBand, label);
  };

  const requestSingleQuestionAPI = useCallback(
    async (targetType, targetStem, inputPassage, signal, orchestrationDirective = "") => {
      const modularSystemPrompt = buildSystemPrompt(targetType, targetGrade);
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const cleanedInputPassage = cleanPassageForTargetType(inputPassage, targetType);
      const directiveBlock = orchestrationDirective
        ? `\n\n<플래너 타겟 배정 및 N제 공유 메모리 중복 방지 지침 (최우선 준수)>\n${orchestrationDirective}`
        : "";
      const calibBlock = fieldCalibRef.current ? fieldCalibRef.current(targetType) : "";

      const buildPayload = (extraRepairNote = "") => ({
        contents: [
          {
            parts: [
              {
                text: `[목표 시험 수준]: ${bench.label} (${bench.examRef} / ${bench.cefr})\n[문항 유형 코드]: ${targetType}\n[단서 (발문)]: ${sanitizeInputText(
                  targetStem,
                  400
                )}\n\n[입력 지문 (Input Passage)]\n${sanitizeInputText(
                  cleanedInputPassage,
                  10000
                )}${directiveBlock}${calibBlock}${extraRepairNote}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: modularSystemPrompt }] },
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
          responseSchema: CSAT_RESPONSE_SCHEMA,
        },
      });

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.draft,
        stage: "draft",
        payload: buildPayload(),
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 3,
        externalSignal: signal,
      });

      let normalized = normalizeQuestionResult(safeParseJsonResponse(rawText), targetType);

      // 마커 누락(예: 어휘 ①~⑤ 중 하나 누락, 삽입 위치 누락) 또는 보기 5개 불일치 감지 시 즉시 자동 재교정 호출
      if (normalized && normalized.is_suitable !== false) {
        const structuralIssues = validateQuestionStructure(normalized, targetType);
        if (structuralIssues.length > 0 && !signal?.aborted) {
          const repairNote = `\n\n<긴급 형식·마커 무결성 교정 지시 (최우선 수행)>\n직전 초안에서 다음 구조 오류가 감지되었습니다:\n- ${structuralIssues.join(
            "\n- "
          )}\n위 결함을 완벽히 수정하여 ①~⑤ 5개 마커와 5개 선택지가 단 하나도 누락되거나 중복되지 않도록 다시 작성하십시오.`;
          const retryRawText = await callAiWithResilience({
            modelTier: AI_STAGE_TIERS.draft,
            stage: "draft",
            payload: buildPayload(repairNote),
            customApiKey,
            timeoutMs: 35000,
            maxRetries: 2,
            externalSignal: signal,
          });
          normalized = normalizeQuestionResult(safeParseJsonResponse(retryRawText), targetType);
        }
      }

      return normalized;
    },
    [customApiKey, targetGrade]
  );

  const requestBlueprintPlannerAPI = useCallback(
    async (inputPassage, signal) => {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `다음 영어 지문의 담화 DNA를 [${bench.label} - ${bench.examRef}] 기준에 맞춰 정밀 분석하고, 최적의 출제 포트폴리오(3~4종)와 문항 간 중복 없는 타겟 분산 설계도를 작성하십시오.\n\n[입력 영어 지문]\n${sanitizeInputText(
                  inputPassage,
                  10000
                )}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: BLUEPRINT_PLANNER_SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
          responseSchema: BLUEPRINT_PLANNER_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.planner,
        stage: "planner",
        payload,
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey, targetGrade]
  );

  const requestBlindSolverAPI = useCallback(
    async (targetType, inputPassage, draftQuestionObj, signal) => {
      const blindSheet = buildBlindTestSheet(targetType, inputPassage, draftQuestionObj);
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `다음 시험지 문항을 읽고 정답 번호(1~5)와 선지별 소거 근거, 복수 정답/모호성 여부를 판정하십시오.\n\n${blindSheet}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: BLIND_SOLVER_SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0.05,
          responseMimeType: "application/json",
          responseSchema: BLIND_SOLVER_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.solver,
        stage: "solver",
        payload,
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey]
  );

  const requestCriticAuditAPI = useCallback(
    async (
      targetType,
      inputPassage,
      draftObj,
      solverAttempt,
      signal,
      orchestrationDirective = ""
    ) => {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const directiveNote = orchestrationDirective
        ? `\n\n[적용된 특별 출제·재생성 지침 (감수 시 존중 필수)]:\n${orchestrationDirective}`
        : "";
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `[목표 시험 기준]: ${bench.label} (${bench.examRef})\n[문항 유형]: ${targetType}\n[원문 지문]:\n${sanitizeInputText(
                  inputPassage,
                  6000
                )}${directiveNote}\n\n[출제위원 초안 JSON]:\n${JSON.stringify({
                  question: draftObj.question,
                  options: draftObj.options,
                  answer: draftObj.answer,
                  explanation: draftObj.explanation,
                })}\n\n[블라인드 수험생 풀이 결과]:\n- 선택 답안: ${
                  solverAttempt.selected_option_number
                }번 (확신도 ${solverAttempt.confidence_score}%)\n- 추론 요약: ${
                  solverAttempt.reasoning_trace
                }\n- 모호성 보고: ${solverAttempt.ambiguity_report}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: CRITIC_AUDIT_SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: CRITIC_AUDIT_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.audit,
        stage: "audit",
        payload,
        customApiKey,
        timeoutMs: 30000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey, targetGrade]
  );

  const requestCriticRefinerAPI = useCallback(
    async (
      targetType,
      inputPassage,
      draftObj,
      solverAttempt,
      intendedNum,
      signal,
      orchestrationDirective = ""
    ) => {
      const criticPrompt = buildCriticRefinerPrompt(targetType, targetGrade);
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const directiveNote = orchestrationDirective
        ? `\n\n[교사 특별 출제·재생성 요구 조건 (교정 시에도 반드시 유지)]:\n${orchestrationDirective}`
        : "";
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `[목표 시험 기준]: ${bench.label} (${bench.examRef})\n[문항 유형]: ${targetType}\n[원문 지문]:\n${sanitizeInputText(
                  inputPassage,
                  8000
                )}${directiveNote}\n\n[출제위원 초안]:\n${JSON.stringify({
                  question: draftObj.question,
                  modified_passage: draftObj.modified_passage,
                  passage_structure: draftObj.passage_structure,
                  insertion_sentence: draftObj.insertion_sentence,
                  summary_sentence: draftObj.summary_sentence,
                  options: draftObj.options,
                  answer: draftObj.answer,
                  answer_detail: draftObj.answer_detail,
                  explanation: draftObj.explanation,
                  distractor_logic: draftObj.distractor_logic,
                })}\n\n[검출된 문제 상황]:\n- 출제자 의도 정답: ${intendedNum}번\n- 블라인드 수험생 선택 답안: ${
                  solverAttempt.selected_option_number
                }번 (확신도 ${solverAttempt.confidence_score}%)\n- 수험생 추론: ${
                  solverAttempt.reasoning_trace
                }\n- 수험생 모호성/결함 지적: ${
                  solverAttempt.ambiguity_report
                }\n- 수험생 선지별 평가: ${JSON.stringify(solverAttempt.option_evaluations)}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: criticPrompt }] },
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
          responseSchema: CRITIC_REFINER_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.refine,
        stage: "refine",
        payload,
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey, targetGrade]
  );

  const runAgenticPipeline = useCallback(
    async (
      targetType,
      targetStem,
      inputPassage,
      signal,
      labelPrefix = "",
      orchestrationDirective = ""
    ) => {
      const prefix = labelPrefix ? `[${labelPrefix}] ` : "";
      const localLogs = [];
      const recordLog = (role, color, msg) => {
        const entry = pushAgentLog(role, color, `${prefix}${msg}`);
        localLogs.push(entry);
      };

      setStatus("analyzing");
      setActiveStep(0);
      if (orchestrationDirective) {
        recordLog("설계기획자", "#818cf8", "타겟 분산 배정 및 선행 문항 중복 방지 지침 하달 완료");
      }
      recordLog(
        "출제위원",
        "#a855f7",
        `${activeBenchmark.label} 기준 적합성 심의 및 초안·매력적 교란지 설계 시작`
      );

      const draft = await requestSingleQuestionAPI(
        targetType,
        targetStem,
        inputPassage,
        signal,
        orchestrationDirective
      );

      if (draft.is_suitable === false) {
        recordLog("출제위원", "#f43f5e", "글감 부적합 판정 — 대체 추천 유형을 제안합니다.");
        return draft;
      }

      const intendedIdx = resolveAnswerIndex(draft.options, draft.answer);
      const intendedNum = intendedIdx !== -1 ? intendedIdx + 1 : 0;
      recordLog(
        "출제위원",
        "#a855f7",
        `초안 설계 완료 (의도한 정답: ${intendedNum}번) → 정답을 가린 채 블라인드 수험생에게 전달`
      );

      setStatus("blind_solving");
      setActiveStep(1);
      const solver1 = await requestBlindSolverAPI(targetType, inputPassage, draft, signal);
      const isMatch1 = intendedNum !== 0 && solver1.selected_option_number === intendedNum;

      const solverAttempts = [
        {
          round: 1,
          intendedAnswerNum: intendedNum,
          selectedOptionNum: solver1.selected_option_number,
          isMatch: isMatch1,
          confidence: solver1.confidence_score,
          hasAmbiguity: Boolean(solver1.has_ambiguity),
          ambiguityReport: solver1.ambiguity_report,
          reasoningTrace: solver1.reasoning_trace,
          optionEvaluations: solver1.option_evaluations,
        },
      ];

      if (pipelineLevelRef.current === "light") {
        const okLight = isMatch1 && !solver1.has_ambiguity;
        recordLog(
          "수험생AI",
          okLight ? "#10b981" : "#f59e0b",
          okLight
            ? `가벼운 검수 통과: 블라인드 풀이 정답 일치 (${solver1.selected_option_number}번, 확신도 ${solver1.confidence_score}%)`
            : `가벼운 검수 경고: 출제 의도 ${intendedNum}번 / 수험생 도출 ${solver1.selected_option_number}번 — 직접 확인하거나 정밀 검수로 다시 만드세요`
        );
        return {
          ...draft,
          agent_audit: {
            verdict: okLight ? "LIGHT_PASS" : "LIGHT_WARNING",
            finalConfidence: solver1.confidence_score || (okLight ? 85 : 50),
            solverAttempts,
            criticReport: {
              defectAnalysis: "",
              summary: okLight
                ? "가벼운 검수(블라인드 1회 풀이)에서 정답이 일치했습니다."
                : solver1.ambiguity_report || "가벼운 검수에서 정답 불일치 또는 모호성이 감지되었습니다.",
              checklist: [],
            },
            logs: localLogs,
          },
        };
      }

      setActiveStep(2);
      const needsSelfCorrection =
        !isMatch1 || Boolean(solver1.has_ambiguity) || (solver1.confidence_score ?? 0) < 85;

      if (!needsSelfCorrection) {
        recordLog(
          "수험생AI",
          "#06b6d4",
          `1차 블라인드 풀이 정답 일치! (${solver1.selected_option_number}번, 확신도 ${solver1.confidence_score}%)`
        );
        setStatus("reviewing");
        setActiveStep(3);
        const auditRes = await requestCriticAuditAPI(
          targetType,
          inputPassage,
          draft,
          solver1,
          signal,
          orchestrationDirective
        );

        if (!auditRes.needs_rewrite) {
          recordLog(
            "검토위원",
            "#10b981",
            `무결성 최종 승인 (신뢰도 ${auditRes.final_confidence}%): ${auditRes.audit_summary}`
          );
          return {
            ...draft,
            agent_audit: {
              verdict: "VERIFIED_PASS",
              finalConfidence: auditRes.final_confidence || solver1.confidence_score || 95,
              solverAttempts,
              criticReport: {
                defectAnalysis: "",
                summary: auditRes.audit_summary,
                checklist: auditRes.quality_checklist || [],
              },
              logs: localLogs,
            },
          };
        }

        recordLog(
          "검토위원",
          "#f59e0b",
          `선지 품질 보완 요청 감지 → 자가 교정 루프 전환: ${auditRes.audit_summary}`
        );
      } else {
        recordLog(
          "수험생AI",
          "#f59e0b",
          !isMatch1
            ? `정답 불일치 감지! (출제 의도: ${intendedNum}번 vs 수험생 도출: ${solver1.selected_option_number}번)`
            : `모호성/신뢰도 경고 감지 (확신도 ${solver1.confidence_score}%): ${
                solver1.ambiguity_report || "근거 보강 필요"
              }`
        );
      }

      setStatus("critic_refining");
      setActiveStep(3);
      recordLog(
        "검토위원",
        "#f97316",
        "결함 원인 분석 및 오답 선지·정답 단서 자가 교정(Self-Correction) 수행 중..."
      );

      const cleanedInputForCritic = cleanPassageForTargetType(inputPassage, targetType);
      const refined = await requestCriticRefinerAPI(
        targetType,
        cleanedInputForCritic,
        draft,
        solver1,
        intendedNum,
        signal,
        orchestrationDirective
      );

      let correctedDraft = normalizeQuestionResult(
        {
          ...draft,
          question: refined.question || draft.question,
          modified_passage:
            refined.modified_passage !== undefined && refined.modified_passage !== null
              ? refined.modified_passage
              : draft.modified_passage,
          summary_sentence:
            refined.summary_sentence !== undefined && refined.summary_sentence !== null
              ? refined.summary_sentence
              : draft.summary_sentence,
          passage_structure: refined.passage_structure || draft.passage_structure,
          insertion_sentence:
            refined.insertion_sentence !== undefined && refined.insertion_sentence !== null
              ? refined.insertion_sentence
              : draft.insertion_sentence,
          options:
            Array.isArray(refined.options) && refined.options.length === 5
              ? refined.options
              : draft.options,
          answer: refined.answer || draft.answer,
          answer_detail:
            refined.answer_detail !== undefined && refined.answer_detail !== null
              ? refined.answer_detail
              : draft.answer_detail,
          explanation: refined.explanation || draft.explanation,
          distractor_logic: refined.distractor_logic || draft.distractor_logic,
        },
        targetType
      );

      // 교정 과정에서 마커가 훼손된 경우 초안의 정상 마커 구조를 보존
      if (
        validateQuestionStructure(correctedDraft, targetType).length > 0 &&
        validateQuestionStructure(draft, targetType).length === 0
      ) {
        correctedDraft = draft;
      }

      const refinedAnsIdx = resolveAnswerIndex(correctedDraft.options, correctedDraft.answer);
      const refinedAnsNum = refinedAnsIdx !== -1 ? refinedAnsIdx + 1 : intendedNum;

      recordLog(
        "검토위원",
        "#f97316",
        `자가 교정 완료 (교정 정답: ${refinedAnsNum}번) → 2차 블라인드 재풀이 검증 요청`
      );

      setStatus("re_verifying");
      setActiveStep(4);
      const solver2 = await requestBlindSolverAPI(
        targetType,
        inputPassage,
        correctedDraft,
        signal
      );
      const isMatch2 = refinedAnsNum !== 0 && solver2.selected_option_number === refinedAnsNum;

      solverAttempts.push({
        round: 2,
        intendedAnswerNum: refinedAnsNum,
        selectedOptionNum: solver2.selected_option_number,
        isMatch: isMatch2,
        confidence: solver2.confidence_score,
        hasAmbiguity: Boolean(solver2.has_ambiguity),
        ambiguityReport: solver2.ambiguity_report,
        reasoningTrace: solver2.reasoning_trace,
        optionEvaluations: solver2.option_evaluations,
      });

      const finalPassed = isMatch2 && !solver2.has_ambiguity;
      recordLog(
        "수험생AI",
        finalPassed ? "#10b981" : "#f43f5e",
        finalPassed
          ? `2차 블라인드 재검증 통과! (${solver2.selected_option_number}번 일치, 확신도 ${solver2.confidence_score}%)`
          : `2차 재검증 완료 (수험생 도출: ${solver2.selected_option_number}번) — 교사 최종 확인 권장`
      );

      return {
        ...correctedDraft,
        agent_audit: {
          verdict: finalPassed ? "SELF_CORRECTED" : "WARNING_REVIEW",
          finalConfidence: solver2.confidence_score || 90,
          solverAttempts,
          criticReport: {
            defectAnalysis: refined.defect_analysis,
            summary: refined.refinement_summary,
            checklist: refined.quality_checklist || [],
          },
          logs: localLogs,
        },
      };
    },
    [
      activeBenchmark.label,
      pushAgentLog,
      requestSingleQuestionAPI,
      requestBlindSolverAPI,
      requestCriticAuditAPI,
      requestCriticRefinerAPI,
    ]
  );

  const handleRunBlueprintPlanner = useCallback(async () => {
    const validationErr = validatePassageInput(passage);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg("");
    setIsPlanningBlueprint(true);
    setStatus("planning");
    pushAgentLog("설계기획자", "#818cf8", "지문 담화 DNA 스캔 및 최적 N제 타겟 분산 설계 시작");

    try {
      const plan = await requestBlueprintPlannerAPI(passage, controller.signal);
      setBlueprint(plan);
      setStatus("idle");
      const recNames = (plan.recommended_portfolio || [])
        .map((r) => `${r.type_code}(${r.fit_score}%)`)
        .join(", ");
      pushAgentLog("설계기획자", "#10b981", `출제 설계도 완성 — 추천 포트폴리오: ${recNames}`);
      showToast("AI 지문 DNA 진단 및 N제 타겟 분산 설계도가 완성되었습니다!");
    } catch (err) {
      setErrorMsg("지문 진단 실패: " + (err.message || "다시 시도해 주세요."));
      setStatus("error");
    } finally {
      setIsPlanningBlueprint(false);
    }
  }, [passage, pushAgentLog, requestBlueprintPlannerAPI, showToast]);

  const executeGenerateSingle = useCallback(
    async (
      overrideType = null,
      overrideStem = null,
      overrideLabel = null,
      overrideDirective = "",
      appliedConditionLabel = ""
    ) => {
      const targetType = overrideType || currentType;
      const targetStem = overrideStem !== null ? overrideStem : stem;
      const targetLabel = overrideLabel || STEM_PRESETS[presetIdx]?.label || targetType;

      const validationErr = validatePassageInput(passage);
      if (validationErr) {
        setErrorMsg(validationErr);
        return;
      }
      if (!targetStem.trim()) {
        setErrorMsg("발문(Stem)을 입력하거나 유형을 선택해 주세요.");
        return;
      }

      const matchedPlan = blueprint?.recommended_portfolio?.find(
        (p) => p.type_code === targetType
      );
      const effectiveDirective =
        overrideDirective ||
        (matchedPlan?.assigned_target
          ? `[플래너 배정 타겟 구간]: ${matchedPlan.assigned_target}`
          : "");

      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setErrorMsg("");
      setResult(null);
      setCurrentBankId(null);
      setLiveAgentLogs([]);
      setStatus("analyzing");
      setActiveStep(0);

      stepTimersRef.current.forEach(clearTimeout);
      if (!agenticMode) {
        stepTimersRef.current = [
          setTimeout(() => setActiveStep(1), 700),
          setTimeout(() => {
            setActiveStep(2);
            setStatus("generating");
          }, 1800),
          setTimeout(() => {
            setActiveStep(3);
            setStatus("reviewing");
          }, 3400),
        ];
      }

      try {
        const rawParsed = agenticMode
          ? await runAgenticPipeline(
              targetType,
              targetStem,
              passage,
              controller.signal,
              "",
              effectiveDirective
            )
          : await requestSingleQuestionAPI(
              targetType,
              targetStem,
              passage,
              controller.signal,
              effectiveDirective
            );

        stepTimersRef.current.forEach(clearTimeout);

        const noteForBadge =
          !appliedConditionLabel && matchedPlan?.assigned_target
            ? `[플래너 배정 타겟 구간]: ${matchedPlan.assigned_target}`
            : "";

        const parsed =
          rawParsed.is_suitable !== false
            ? {
                ...rawParsed,
                ...(noteForBadge ? { orchestration_note: noteForBadge } : {}),
                ...(appliedConditionLabel
                  ? { applied_regen_condition: appliedConditionLabel }
                  : {}),
              }
            : rawParsed;

        setResult(parsed);
        setStatus("done");
        setActiveStep(5);

        if (parsed.is_suitable === false) {
          showToast("지문 적합성 심의 결과를 확인해 주세요.");
        } else {
          const savedId = saveItemToBank(targetType, targetLabel, passage, parsed);
          setCurrentBankId(savedId);
          showToast(
            parsed.agent_audit?.verdict === "SELF_CORRECTED"
              ? "검토위원 자가 교정 및 재검증을 거쳐 무결성 문항이 완성되었습니다!"
              : agenticMode
              ? "블라인드 수험생 크로스체크 통과! 문제 은행에 자동 보관되었습니다."
              : "문항 생성 완료! 로컬 문제 은행에 자동 보관되었습니다."
          );
        }

        setTimeout(() => {
          resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 200);
      } catch (err) {
        stepTimersRef.current.forEach(clearTimeout);
        setErrorMsg(err.message || "문항 생성 중 오류가 발생했습니다.");
        setStatus("error");
      }
    },
    [
      passage,
      stem,
      currentType,
      presetIdx,
      blueprint,
      agenticMode,
      runAgenticPipeline,
      requestSingleQuestionAPI,
      saveItemToBank,
      showToast,
    ]
  );

  const executeGenerateBatch = async (overrideTypes = null) => {
    const typesToRun = Array.isArray(overrideTypes) ? overrideTypes : selectedBatchTypes;
    const validationErr = validatePassageInput(passage);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    if (typesToRun.length === 0) {
      setErrorMsg("최소 1개 이상의 변형 유형을 선택해 주세요.");
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg("");
    setIsBatchRunning(true);
    setBatchViewMode("all");
    setLiveAgentLogs([]);
    setStatus("generating");
    setActiveStep(0);

    let activeBlueprint = blueprint;
    if (!activeBlueprint && agenticMode && typesToRun.length >= 2) {
      try {
        setStatus("planning");
        pushAgentLog(
          "설계기획자",
          "#818cf8",
          `N제 ${typesToRun.length}문항 간 타겟 중복 방지를 위한 사전 지문 DNA 스캔 중...`
        );
        activeBlueprint = await requestBlueprintPlannerAPI(passage, controller.signal);
        setBlueprint(activeBlueprint);
        pushAgentLog(
          "설계기획자",
          "#10b981",
          "사전 타겟 분산 설계 완료 → 공유 메모리 오케스트레이션 가동"
        );
      } catch {
        // 사전 플래너 실패 시에도 동적 공유 메모리만으로 중단 없이 진행
      }
      setStatus("generating");
    }

    const queue = typesToRun.map((tCode) => {
      const preset = STEM_PRESETS.find((p) => p.type === tCode);
      return {
        type: tCode,
        label: preset?.label || tCode,
        stem: preset?.value || "",
        status: "pending",
        result: null,
        bankId: null,
        error: null,
      };
    });
    setBatchResults(queue);

    setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 200);

    const sharedMemoryFootprints = [];
    let successCount = 0;

    for (let i = 0; i < queue.length; i++) {
      if (controller.signal.aborted) break;
      const target = queue[i];
      if (!agenticMode) {
        setActiveStep(Math.min(4, Math.floor(((i + 1) / queue.length) * 4)));
      }

      setBatchResults((prev) =>
        prev.map((item, idx) => (idx === i ? { ...item, status: "running" } : item))
      );

      const matchedPlan = activeBlueprint?.recommended_portfolio?.find(
        (p) => p.type_code === target.type
      );
      const directiveParts = [];
      if (matchedPlan?.assigned_target) {
        directiveParts.push(`• [플래너 지정 타겟 구간]: ${matchedPlan.assigned_target}`);
      }
      if (sharedMemoryFootprints.length > 0) {
        directiveParts.push(
          `• [선행 문항에서 이미 사용된 타겟 (중복 타겟팅 엄금)]:\n${sharedMemoryFootprints.join(
            "\n"
          )}\n→ 위 선행 문항들과 동일한 문장이나 동일한 어구/구문 포인트를 중복해서 타겟으로 삼지 말고, 지문 내 다른 논리 구간·다른 문장·다른 어법/어휘 포인트를 선정하여 세트 전체의 평가 범위와 변별력을 극대화하십시오.`
        );
      }
      const orchestrationDirective = directiveParts.join("\n\n");

      try {
        const rawParsed = agenticMode
          ? await runAgenticPipeline(
              target.type,
              target.stem,
              passage,
              controller.signal,
              `#${i + 1} ${target.label.split(" ")[0]}`,
              orchestrationDirective
            )
          : await requestSingleQuestionAPI(
              target.type,
              target.stem,
              passage,
              controller.signal,
              orchestrationDirective
            );

        const noteSummary =
          matchedPlan?.assigned_target ||
          (sharedMemoryFootprints.length > 0
            ? `선행 ${sharedMemoryFootprints.length}문항과 타겟 문장 분산 조율 적용`
            : "");

        const parsed =
          noteSummary && rawParsed.is_suitable !== false
            ? { ...rawParsed, orchestration_note: noteSummary }
            : rawParsed;

        let savedId = null;
        if (parsed.is_suitable !== false) {
          savedId = saveItemToBank(target.type, target.label, passage, parsed);
          successCount++;
          const footprint = extractQuestionFootprint(
            target.type,
            `문항 #${i + 1} (${target.label.split(" ")[0]})`,
            parsed
          );
          if (footprint) {
            sharedMemoryFootprints.push(footprint);
            pushAgentLog(
              "공유메모리",
              "#818cf8",
              `문항 #${i + 1} 타겟 등록 완료 → 후속 문항 중복 타겟팅 차단`
            );
          }
        }
        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === i
              ? {
                  ...item,
                  status: parsed.is_suitable === false ? "unsuitable" : "done",
                  result: parsed,
                  bankId: savedId,
                }
              : item
          )
        );
      } catch (err) {
        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === i ? { ...item, status: "error", error: err.message || "생성 실패" } : item
          )
        );
      }
    }

    setIsBatchRunning(false);
    setStatus("done");
    setActiveStep(5);
    if (!controller.signal.aborted) {
      showToast(`N제 타겟 분산 출제 완료! 적합 문항 ${successCount}건이 문제 은행에 보관되었습니다.`);
    }
  };

  const handleParseBulkToQueue = useCallback(
    (textToParse) => {
      const parsedBlocks = parseMultiPassagesFromText(
        textToParse,
        passageQueue.length + 1
      );
      if (parsedBlocks.length === 0) {
        setErrorMsg(
          "추출 가능한 영어 지문(18단어 이상)을 찾지 못했습니다. 지문 사이에 빈 줄(엔터 2번) 또는 [21번] 같은 제목 줄을 넣어 구분해 주세요."
        );
        return;
      }
      setErrorMsg("");
      const newItems = parsedBlocks.map((blk, idx) => ({
        id: `pq_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        title: blk.title,
        passage: blk.passage,
        wordCount: blk.wordCount,
        status: "pending",
        results: [],
        bankIds: [],
        error: null,
      }));
      setPassageQueue((prev) => [...prev, ...newItems]);
      setBulkPasteText("");
      setShowBulkPasteDrawer(false);
      showToast(`${newItems.length}개의 영어 지문이 일괄 출제 큐(Queue)에 등록되었습니다!`);
    },
    [passageQueue.length, showToast]
  );

  const handleQueueFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      handleParseBulkToQueue(raw);
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const executeGenerateQueue = async (onlyPending = true) => {
    if (queueTargetTypes.length === 0) {
      setErrorMsg("다지문 큐에서 지문당 출제할 유형을 최소 1개 이상 선택해 주세요.");
      return;
    }
    const runnableIndices = passageQueue
      .map((item, idx) =>
        !onlyPending || item.status === "pending" || item.status === "error" ? idx : -1
      )
      .filter((idx) => idx !== -1);

    if (runnableIndices.length === 0) {
      showToast("대기 중이거나 재시도할 지문이 없습니다. '전체 재실행'을 누르거나 새 지문을 추가해 주세요.");
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg("");
    setIsQueueRunning(true);
    setLiveAgentLogs([]);
    setStatus("generating");
    setActiveStep(0);

    let totalSavedCount = 0;
    const newlyCreatedBankIds = [];

    for (let r = 0; r < runnableIndices.length; r++) {
      if (controller.signal.aborted) break;
      const qIdx = runnableIndices[r];
      const qItem = passageQueue[qIdx];
      if (!qItem) continue;

      setPassageQueue((prev) =>
        prev.map((it, idx) =>
          idx === qIdx ? { ...it, status: "running", error: null, results: [], bankIds: [] } : it
        )
      );
      setExpandedQueueItemId(qItem.id);

      const perPassageFootprints = [];
      const itemGeneratedResults = [];
      const itemBankIds = [];
      let itemHadError = false;

      for (let t = 0; t < queueTargetTypes.length; t++) {
        if (controller.signal.aborted) break;
        const typeCode = queueTargetTypes[t];
        const preset = STEM_PRESETS.find((p) => p.type === typeCode);
        const typeLabel = preset?.label || typeCode;
        const typeStem = preset?.value || "";

        const directive =
          perPassageFootprints.length > 0
            ? `• [동일 지문 선행 문항 타겟 (중복 엄금)]:\n${perPassageFootprints.join("\n")}\n→ 위 선행 문항과 다른 문장·구간을 타겟팅하여 출제하십시오.`
            : "";

        try {
          const rawParsed = agenticMode
            ? await runAgenticPipeline(
                typeCode,
                typeStem,
                qItem.passage,
                controller.signal,
                `${qItem.title}·${typeLabel.split(" ")[0]}`,
                directive
              )
            : await requestSingleQuestionAPI(
                typeCode,
                typeStem,
                qItem.passage,
                controller.signal,
                directive
              );

          const savedId =
            rawParsed.is_suitable !== false
              ? saveItemToBank(typeCode, typeLabel, qItem.passage, rawParsed, {
                  folder: activeFolder,
                  tags: [qItem.title],
                  sourceTitle: qItem.title,
                })
              : null;

          if (savedId) {
            totalSavedCount++;
            itemBankIds.push(savedId);
            newlyCreatedBankIds.push(savedId);
            const fp = extractQuestionFootprint(typeCode, typeLabel.split(" ")[0], rawParsed);
            if (fp) perPassageFootprints.push(fp);
          }

          itemGeneratedResults.push({
            type: typeCode,
            label: typeLabel,
            result: rawParsed,
            bankId: savedId,
          });

          setPassageQueue((prev) =>
            prev.map((it, idx) =>
              idx === qIdx
                ? {
                    ...it,
                    results: [...itemGeneratedResults],
                    bankIds: [...itemBankIds],
                  }
                : it
            )
          );
        } catch (err) {
          itemHadError = true;
          setPassageQueue((prev) =>
            prev.map((it, idx) =>
              idx === qIdx
                ? { ...it, error: err.message || "일부 유형 출제 중 오류 발생" }
                : it
            )
          );
        }
      }

      setPassageQueue((prev) =>
        prev.map((it, idx) =>
          idx === qIdx
            ? {
                ...it,
                status:
                  itemGeneratedResults.length > 0
                    ? "done"
                    : itemHadError
                    ? "error"
                    : "pending",
              }
            : it
        )
      );
    }

    if (autoAddQueueToCart && newlyCreatedBankIds.length > 0) {
      setCartIds((prev) => [...new Set([...prev, ...newlyCreatedBankIds])]);
    }

    setIsQueueRunning(false);
    setStatus("done");
    setActiveStep(5);
    if (!controller.signal.aborted) {
      showToast(
        `다지문 큐 일괄 출제 완료! 총 ${totalSavedCount}문항이 [${activeFolder}] 폴더에 보관되었습니다.`
      );
    }
  };

  const handleCancelGeneration = () => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    stepTimersRef.current.forEach(clearTimeout);
    setIsBatchRunning(false);
    setIsQueueRunning(false);
    setStatus("idle");
    showToast("진행 중인 AI 요청을 취소했습니다.");
  };

  const handleGeneratePassage = async () => {
    if (!topicKeyword.trim()) {
      setErrorMsg("생성할 지문의 중심 소재나 키워드를 입력해 주세요.");
      return;
    }
    setErrorMsg("");
    setIsGeneratingPassage(true);
    try {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const isPractical =
        generationMode === "single" && (currentType === "purpose" || currentType === "mood");
      const isSummary = generationMode === "single" && currentType === "summary";
      const targetLenStr = isPractical
        ? `${bench.wordRange.practical}단어`
        : isSummary
        ? `${bench.wordRange.summary}단어`
        : `${bench.wordRange.idealMin}~${bench.wordRange.idealMax}단어`;

      const prompt = `당신은 ${bench.examRef} 영어 지문 출제위원입니다.
중심 소재: "${sanitizeInputText(topicKeyword, 150)}"

<지문 설계 규격 (${bench.label} 실측 기준)>
1. 본문 분량 및 단일 문단 원칙: 정확히 ${targetLenStr} 내외로 작성하되, 문단 나누기나 줄바꿈 없이 반드시 '하나의 단일 문단(Single Paragraph)'으로 작성하십시오.
2. 문장·구문 밀도: ${bench.sentenceWords}
3. 소재·담화 전개: ${bench.syntaxAndThemes} (명시적 응집 장치인 지시사·대명사·연결어를 자연스럽게 포함하여 변형 출제가 용이하도록 설계)
4. 어휘 수준 및 각주(* 단어: 뜻) 규칙: ${bench.vocabPolicy}
   - 각주가 필요한 단어가 있을 경우 본문 바로 다음 줄에 "* word1: 한국어 뜻 ** word2: 한국어 뜻" 형식으로만 표기하십시오.
5. 마크다운 제목이나 부연 설명 없이 오직 영어 지문(및 필요한 경우 하단 * 각주 줄)만 출력하십시오.`;

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.passage,
        stage: "passage",
        payload: {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.6 },
        },
        customApiKey,
      });
      setPassage(collapseToSingleParagraph(rawText.trim()));
      setShowTopicInput(false);
      setTopicKeyword("");
      showToast(`${bench.label} 실제 기출 규격(${targetLenStr}, 단일 문단) 영어 지문이 생성되었습니다.`);
    } catch (err) {
      setErrorMsg("지문 생성 실패: " + err.message);
    } finally {
      setIsGeneratingPassage(false);
    }
  };

  const handleLevelPassage = async () => {
    const err = validatePassageInput(passage);
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg("");
    setIsLevelingPassage(true);
    try {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];

      const prompt = `아래 영어 지문의 핵심 논지와 문장 간 논리 결속 구조는 그대로 유지하되, [${bench.examRef} (${bench.label} / ${bench.cefr})] 실제 기출 수준에 완벽히 부합하도록 재작성(Paraphrase & Level-Calibrate)하라.

<학년별 실측 변환 규격>
1. 목표 본문 분량 및 단일 문단 원칙: ${bench.wordRange.idealMin}~${bench.wordRange.idealMax}단어, 중간 줄바꿈 없는 '하나의 단일 문단(Single Paragraph)'으로 작성
2. 목표 통사·구문 복잡도: ${bench.sentenceWords}
3. 어휘 천장 및 하단 각주(* 단어: 뜻) 규칙: ${bench.vocabPolicy}
   - 해당 학년 교육과정 어휘 수준을 넘는 단어가 쓰였다면 본문 마지막 줄에 "* word: 한국어 뜻" 각주를 실제 모의고사/수능 시험지 형식으로 첨부하라.
4. 부가 설명 없이 재작성된 영어 본문(및 필요한 경우 하단 * 각주 줄)만 출력하라.

[원본 지문]
${sanitizeInputText(passage, 8000)}`;

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.passage,
        stage: "passage",
        payload: {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3 },
        },
        customApiKey,
      });
      setPassage(collapseToSingleParagraph(rawText.trim()));
      showToast(`${bench.label}(${bench.examRef} 기준, 단일 문단)으로 지문이 재조정되었습니다.`);
    } catch (e) {
      setErrorMsg("난이도 변환 실패: " + e.message);
    } finally {
      setIsLevelingPassage(false);
    }
  };

  const handleResetAll = () => {
    setResult(null);
    setCurrentBankId(null);
    setBatchResults([]);
    setBlueprint(null);
    setLiveAgentLogs([]);
    setStatus("idle");
    setActiveStep(0);
    setPassage("");
    setTopicKeyword("");
    setShowTopicInput(false);
    setErrorMsg("");
    window.scrollTo({ top: 0, behavior: "smooth" });
    showToast("작업 화면이 초기화되었습니다. 새 문항을 설계해 보세요!");
  };

  const findRecommendedPresetIdx = (resObj) => {
    if (!resObj) return -1;
    if (resObj.recommended_type_code) {
      const idx = STEM_PRESETS.findIndex(
        (p) => p.type === resObj.recommended_type_code.trim().toLowerCase()
      );
      if (idx !== -1 && idx !== presetIdx) return idx;
    }
    if (resObj.recommended_type) {
      const recStr = resObj.recommended_type.toLowerCase();
      const idx = STEM_PRESETS.findIndex(
        (p) =>
          p.type !== "custom" &&
          (recStr.includes(p.type) || recStr.includes(p.label.split(" ")[0].toLowerCase()))
      );
      if (idx !== -1 && idx !== presetIdx) return idx;
    }
    return -1;
  };

  const handleSwitchToRecommended = () => {
    const recIdx = findRecommendedPresetIdx(result);
    if (recIdx === -1) return;
    const nextPreset = STEM_PRESETS[recIdx];
    setPresetIdx(recIdx);
    setStem(nextPreset.value);
    showToast(`'${nextPreset.label}' 유형으로 즉시 전환하여 재출제합니다.`);
    executeGenerateSingle(nextPreset.type, nextPreset.value, nextPreset.label);
  };

  const handleToggleCart = useCallback((id) => {
    if (!id) return;
    setCartIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const handleBatchUpdateBankItems = useCallback(
    (updatedItemsById) => {
      if (!updatedItemsById || Object.keys(updatedItemsById).length === 0) return;
      setQuestionBank((prev) =>
        prev.map((item) => (updatedItemsById[item.id] ? updatedItemsById[item.id] : item))
      );
      if (currentBankId && updatedItemsById[currentBankId]?.result) {
        setResult(updatedItemsById[currentBankId].result);
      }
      setBatchResults((prev) =>
        prev.map((b) =>
          b.bankId && updatedItemsById[b.bankId]?.result
            ? { ...b, result: updatedItemsById[b.bankId].result }
            : b
        )
      );
    },
    [currentBankId]
  );

  const handleDeleteSingleResult = useCallback(() => {
    if (currentBankId) {
      setQuestionBank((prev) => prev.filter((item) => item.id !== currentBankId));
      setCartIds((prev) => prev.filter((cid) => cid !== currentBankId));
    }
    setResult(null);
    setCurrentBankId(null);
    setLiveAgentLogs([]);
    setStatus("idle");
    setActiveStep(0);
    showToast("현재 문항이 삭제되었습니다.");
  }, [currentBankId, showToast]);

  const handleRegenerateSingleResult = useCallback(
    (customCondition = "") => {
      const cleanCond =
        typeof customCondition === "string" ? sanitizeInputText(customCondition, 600).trim() : "";
      const prevSnapshot = result;

      if (currentBankId) {
        setQuestionBank((prev) => prev.filter((item) => item.id !== currentBankId));
        setCartIds((prev) => prev.filter((cid) => cid !== currentBankId));
        setCurrentBankId(null);
      }

      const matchedPlan = blueprint?.recommended_portfolio?.find(
        (p) => p.type_code === currentType
      );
      const directiveParts = [];
      if (cleanCond) {
        directiveParts.push(buildTeacherRegenDirective(cleanCond, prevSnapshot));
      } else if (matchedPlan?.assigned_target) {
        directiveParts.push(`[플래너 배정 타겟 구간]: ${matchedPlan.assigned_target}`);
      }

      showToast(
        cleanCond
          ? `요청 조건("${cleanCond.slice(0, 28)}${cleanCond.length > 28 ? "..." : ""}")을 반영하여 재생성합니다.`
          : "기존 문항을 교체하여 다시 출제합니다."
      );
      executeGenerateSingle(null, null, null, directiveParts.join("\n\n"), cleanCond);
    },
    [result, currentBankId, blueprint, currentType, executeGenerateSingle, showToast]
  );

  const handleDeleteBatchItem = useCallback(
    (batchIdx) => {
      const targetItem = batchResults[batchIdx];
      if (targetItem?.bankId) {
        setQuestionBank((prev) => prev.filter((item) => item.id !== targetItem.bankId));
        setCartIds((prev) => prev.filter((cid) => cid !== targetItem.bankId));
      }
      setBatchResults((prev) => prev.filter((_, idx) => idx !== batchIdx));
      setBatchViewMode("all");
      showToast("선택한 문항이 삭제되었습니다.");
    },
    [batchResults, showToast]
  );

  const handleRegenerateBatchItem = useCallback(
    async (batchIdx, customCondition = "") => {
      const target = batchResults[batchIdx];
      if (!target || isBatchRunning || regeneratingBatchIdx !== null) return;

      const cleanCond =
        typeof customCondition === "string" ? sanitizeInputText(customCondition, 600).trim() : "";
      const prevSnapshot = target.result;

      if (target.bankId) {
        setQuestionBank((prev) => prev.filter((item) => item.id !== target.bankId));
        setCartIds((prev) => prev.filter((cid) => cid !== target.bankId));
      }

      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setErrorMsg("");
      setRegeneratingBatchIdx(batchIdx);
      setBatchResults((prev) =>
        prev.map((item, idx) =>
          idx === batchIdx ? { ...item, status: "running", error: null, bankId: null } : item
        )
      );

      // 세트 내 다른 완료 문항들의 타겟과 중복되지 않도록 공유 메모리 재구성
      const otherFootprints = batchResults
        .map((item, idx) =>
          idx !== batchIdx && item.status === "done" && item.result
            ? extractQuestionFootprint(
                item.type,
                `문항 #${idx + 1} (${item.label.split(" ")[0]})`,
                item.result
              )
            : null
        )
        .filter(Boolean);

      const matchedPlan = blueprint?.recommended_portfolio?.find(
        (p) => p.type_code === target.type
      );
      const directiveParts = [];
      if (cleanCond) {
        directiveParts.push(buildTeacherRegenDirective(cleanCond, prevSnapshot));
      } else if (matchedPlan?.assigned_target) {
        directiveParts.push(`• [플래너 지정 타겟 구간]: ${matchedPlan.assigned_target}`);
      }
      if (otherFootprints.length > 0) {
        directiveParts.push(
          `• [세트 내 타 문항 사용 타겟 (중복 엄금)]:\n${otherFootprints.join("\n")}`
        );
      }
      const orchestrationDirective = directiveParts.join("\n\n");

      try {
        const rawParsed = agenticMode
          ? await runAgenticPipeline(
              target.type,
              target.stem,
              passage,
              controller.signal,
              `재생성 #${batchIdx + 1} ${target.label.split(" ")[0]}`,
              orchestrationDirective
            )
          : await requestSingleQuestionAPI(
              target.type,
              target.stem,
              passage,
              controller.signal,
              orchestrationDirective
            );

        const parsed =
          rawParsed.is_suitable !== false
            ? {
                ...rawParsed,
                ...(orchestrationDirective && !cleanCond
                  ? {
                      orchestration_note:
                        matchedPlan?.assigned_target || "세트 내 타 문항과 타겟 분산 재조율 적용",
                    }
                  : {}),
                ...(cleanCond ? { applied_regen_condition: cleanCond } : {}),
              }
            : rawParsed;

        const savedId =
          parsed.is_suitable !== false
            ? saveItemToBank(target.type, target.label, passage, parsed)
            : null;

        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === batchIdx
              ? {
                  ...item,
                  status: parsed.is_suitable === false ? "unsuitable" : "done",
                  result: parsed,
                  bankId: savedId,
                  error: null,
                }
              : item
          )
        );
        setBatchErrorCondMap((prev) => {
          const copy = { ...prev };
          delete copy[batchIdx];
          return copy;
        });
        setStatus("done");
        setActiveStep(5);
        showToast(
          cleanCond
            ? `문항 #${batchIdx + 1} 요청 조건 반영 재생성이 완료되었습니다!`
            : `문항 #${batchIdx + 1} [${target.label.split(" ")[0]}] 재생성이 완료되었습니다!`
        );
      } catch (err) {
        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === batchIdx
              ? { ...item, status: "error", error: err.message || "재생성 실패" }
              : item
          )
        );
        setStatus("error");
      } finally {
        setRegeneratingBatchIdx(null);
      }
    },
    [
      batchResults,
      isBatchRunning,
      regeneratingBatchIdx,
      blueprint,
      agenticMode,
      runAgenticPipeline,
      requestSingleQuestionAPI,
      passage,
      saveItemToBank,
      showToast,
    ]
  );

  const handleUpdateSingleResult = useCallback(
    (updatedRes) => {
      setResult(updatedRes);
      if (currentBankId) {
        setQuestionBank((prev) =>
          prev.map((item) =>
            item.id === currentBankId ? { ...item, result: updatedRes } : item
          )
        );
      }
      showToast("발문·선택지 수정 사항이 문제 은행에도 반영되었습니다.");
    },
    [currentBankId, showToast]
  );

  const handleUpdateBatchResult = useCallback(
    (batchIdx, bankId, updatedRes) => {
      setBatchResults((prev) =>
        prev.map((item, i) => (i === batchIdx ? { ...item, result: updatedRes } : item))
      );
      if (bankId) {
        setQuestionBank((prev) =>
          prev.map((item) => (item.id === bankId ? { ...item, result: updatedRes } : item))
        );
      }
      showToast("N제 문항의 발문·선택지 수정 사항이 문제 은행에도 반영되었습니다.");
    },
    [showToast]
  );

  const isBusy =
    [
      "planning",
      "analyzing",
      "generating",
      "blind_solving",
      "reviewing",
      "critic_refining",
      "re_verifying",
    ].includes(status) ||
    isBatchRunning ||
    isQueueRunning ||
    regeneratingBatchIdx !== null ||
    isPlanningBlueprint;
  const typeHint = generationMode === "single" ? getTypeHint(currentType) : null;
  const recommendedIdx = result?.is_suitable === false ? findRecommendedPresetIdx(result) : -1;
  const completedBatchCount = batchResults.filter((b) =>
    ["done", "unsuitable", "error"].includes(b.status)
  ).length;
  const completedQueueCount = passageQueue.filter((q) => q.status === "done").length;
  const totalQueueBankIds = useMemo(
    () => passageQueue.flatMap((q) => q.bankIds || []).filter(Boolean),
    [passageQueue]
  );
  const cartItemsForPrint = useMemo(
    () => cartIds.map((id) => questionBank.find((b) => b.id === id)).filter(Boolean),
    [cartIds, questionBank]
  );
  const paginatedPrintPages = useMemo(
    () =>
      paginateExamItems(
        cartItemsForPrint,
        includeSolutionInExam,
        continuousColumnFlow
      ),
    [cartItemsForPrint, includeSolutionInExam, continuousColumnFlow]
  );

  return (
    <div
      className={`min-h-screen transition-colors duration-200 ${
        darkMode ? "theme-dark bg-[#090b14] text-slate-100" : "theme-light bg-slate-50 text-slate-900"
      } ${largeText ? "text-[17px]" : "text-[15px]"}`}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700;900&family=Noto+Serif+KR:wght@400;600;700;900&display=swap');
        body { font-family: 'Noto Sans KR', -apple-system, BlinkMacSystemFont, sans-serif; }

        .theme-light header {
          background-color: rgba(255, 255, 255, 0.92) !important;
          border-color: #e2e8f0 !important;
        }
        .theme-light .bg-slate-950,
        .theme-light .bg-slate-950\\/90,
        .theme-light .bg-slate-950\\/85,
        .theme-light .bg-slate-950\\/80,
        .theme-light .bg-slate-950\\/70,
        .theme-light .bg-slate-950\\/60,
        .theme-light .bg-slate-950\\/45 {
          background-color: #f8fafc !important;
        }
        .theme-light .bg-slate-900,
        .theme-light .bg-slate-900\\/90,
        .theme-light .bg-slate-900\\/85,
        .theme-light .bg-slate-900\\/80,
        .theme-light .bg-slate-900\\/75,
        .theme-light .bg-slate-900\\/60,
        .theme-light .bg-slate-900\\/40 {
          background-color: #ffffff !important;
        }
        .theme-light .bg-slate-800 {
          background-color: #f1f5f9 !important;
        }
        .theme-light .bg-slate-800:hover {
          background-color: #e2e8f0 !important;
        }
        .theme-light [class*="from-indigo-950"] {
          background-image: linear-gradient(to bottom right, #eef2ff, #ffffff, #f8fafc) !important;
        }
        .theme-light .bg-purple-950\\/25,
        .theme-light .bg-purple-950\\/20,
        .theme-light .bg-violet-950\\/30 {
          background-color: #f5f3ff !important;
        }
        .theme-light .bg-blue-950\\/25,
        .theme-light .bg-blue-950\\/30,
        .theme-light .bg-blue-950\\/20 {
          background-color: #eff6ff !important;
        }
        .theme-light .bg-emerald-950\\/35,
        .theme-light .bg-emerald-950\\/25,
        .theme-light .bg-emerald-950\\/20 {
          background-color: #ecfdf5 !important;
        }
        .theme-light .bg-amber-950\\/20 {
          background-color: #fffbeb !important;
        }
        .theme-light .bg-indigo-950\\/40,
        .theme-light .bg-indigo-950\\/35,
        .theme-light .bg-indigo-950\\/30,
        .theme-light .bg-indigo-950\\/25,
        .theme-light .bg-indigo-950\\/20 {
          background-color: #eef2ff !important;
        }
        .theme-light .bg-rose-950\\/40,
        .theme-light .bg-rose-950\\/30,
        .theme-light .bg-rose-950\\/25 {
          background-color: #fff1f2 !important;
        }
        .theme-light .border-slate-800,
        .theme-light .border-slate-800\\/90,
        .theme-light .border-slate-700,
        .theme-light .border-slate-700\\/70,
        .theme-light .border-slate-700\\/60,
        .theme-light .border-slate-600 {
          border-color: #cbd5e1 !important;
        }
        .theme-light .text-white:not(.bg-purple-600):not(.bg-blue-600):not(.bg-emerald-600):not(.bg-indigo-600):not(.bg-rose-500):not(.bg-rose-600):not([class*="from-purple-600"]):not([class*="from-cyan-500"]) {
          color: #0f172a !important;
        }
        .theme-light .text-slate-100,
        .theme-light .text-slate-200 {
          color: #1e293b !important;
        }
        .theme-light .text-slate-300 {
          color: #334155 !important;
        }
        .theme-light .text-slate-400,
        .theme-light .text-slate-500 {
          color: #64748b !important;
        }
        .theme-light .text-purple-200,
        .theme-light .text-purple-300,
        .theme-light .text-violet-100,
        .theme-light .text-violet-200,
        .theme-light .text-violet-300 {
          color: #6d28d9 !important;
        }
        .theme-light .text-blue-200,
        .theme-light .text-blue-300 {
          color: #1d4ed8 !important;
        }
        .theme-light .text-emerald-50,
        .theme-light .text-emerald-100,
        .theme-light .text-emerald-200,
        .theme-light .text-emerald-300 {
          color: #047857 !important;
        }
        .theme-light .text-amber-200,
        .theme-light .text-amber-300 {
          color: #b45309 !important;
        }
        .theme-light .text-indigo-100,
        .theme-light .text-indigo-200,
        .theme-light .text-indigo-300 {
          color: #4338ca !important;
        }
        .theme-light .text-cyan-200,
        .theme-light .text-cyan-300,
        .theme-light .text-teal-200 {
          color: #0e7490 !important;
        }
        .theme-light .text-rose-50,
        .theme-light .text-rose-200,
        .theme-light .text-rose-300 {
          color: #be123c !important;
        }

        #csat-print-portal {
          display: none;
        }

        @media print {
          @page {
            size: A4 portrait;
            margin: 8mm;
          }
          html, body {
            background: #ffffff !important;
            color: #111827 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: visible !important;
            height: auto !important;
          }
          #csat-screen-root {
            display: none !important;
          }
          #csat-print-portal {
            display: block !important;
            width: 100% !important;
            background: #ffffff !important;
          }
          .csat-print-page {
            page-break-after: always;
            break-after: page;
            box-shadow: none !important;
            border-radius: 0 !important;
            margin: 0 auto !important;
          }
          .csat-print-page:last-child {
            page-break-after: auto;
            break-after: auto;
          }
        }
      `}</style>

      <div id="csat-screen-root">
      {!isOnline && (
        <div
          role="alert"
          className="bg-rose-600 text-white text-xs sm:text-sm font-extrabold text-center py-2 px-4"
        >
          ⚠️ 현재 오프라인 상태입니다. 인터넷 연결이 복구될 때까지 AI 출제는 제한되지만, 로컬 문제 은행과 인쇄는 정상 이용 가능합니다.
        </div>
      )}

      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-full bg-emerald-500 text-slate-950 text-xs sm:text-sm font-extrabold shadow-2xl flex items-center gap-2"
        >
          <span>✓</span> {toastMsg}
        </div>
      )}

      <EvalModal
        isOpen={evalModalOpen}
        onClose={() => setEvalModalOpen(false)}
        questionBank={questionBank}
        requestBlindSolverAPI={requestBlindSolverAPI}
        requestSingleQuestionAPI={requestSingleQuestionAPI}
        showToast={showToast}
      />

      <QuestionBankModal
        isOpen={bankModalOpen}
        initialTab={bankModalTab}
        onClose={() => setBankModalOpen(false)}
        bank={questionBank}
        folders={folders}
        onCreateFolder={handleCreateFolder}
        onDeleteFolder={handleDeleteFolder}
        onUpdateBankItemMeta={handleUpdateBankItemMeta}
        onRecordFieldStats={handleRecordFieldStats}
        onAddMultipleToCart={handleAddMultipleToCart}
        cartIds={cartIds}
        examTitle={examTitle}
        onChangeExamTitle={setExamTitle}
        includeSolutionInExam={includeSolutionInExam}
        onToggleIncludeSolution={() => setIncludeSolutionInExam((v) => !v)}
        continuousColumnFlow={continuousColumnFlow}
        onToggleContinuousColumnFlow={() => setContinuousColumnFlow((v) => !v)}
        gasWebhookUrl={gasWebhookUrl}
        onSaveGasWebhookUrl={handleSaveGasUrl}
        gasAutoSync={gasAutoSync}
        onToggleGasAutoSync={() => setGasAutoSync((v) => !v)}
        isSyncingSheets={isSyncingSheets}
        sheetSyncInfo={sheetSyncInfo}
        onPingGoogleSheets={handlePingGoogleSheets}
        onPushFolderToSheets={handlePushFolderToSheets}
        onPullFolderFromSheets={handlePullFolderFromSheets}
        onToggleCart={handleToggleCart}
        onMoveCartItem={(idx, dir) => {
          setCartIds((prev) => {
            const next = [...prev];
            const target = idx + dir;
            if (target < 0 || target >= next.length) return prev;
            [next[idx], next[target]] = [next[target], next[idx]];
            return next;
          });
        }}
        onClearCart={() => {
          setCartIds([]);
          showToast("시험지 장바구니를 비웠습니다.");
        }}
        onDeleteBankItem={(id) => {
          setQuestionBank((prev) => prev.filter((b) => b.id !== id));
          setCartIds((prev) => prev.filter((cid) => cid !== id));
          showToast("문항이 삭제되었습니다.");
        }}
        onClearBank={() => {
          setQuestionBank([]);
          setCartIds([]);
          showToast("보관함이 초기화되었습니다.");
        }}
        onImportBankJson={(imported) => {
          const existingIds = new Set(questionBank.map((x) => x.id));
          const validNew = imported.filter((x) => x && x.id && x.result && !existingIds.has(x.id));
          const overflow = Math.max(0, validNew.length + questionBank.length - BANK_MAX_ITEMS);
          setQuestionBank((prev) => [...validNew, ...prev].slice(0, BANK_MAX_ITEMS));
          showToast(
            overflow > 0
              ? `${validNew.length}개 병합 · 보관 한도(${BANK_MAX_ITEMS})를 넘은 오래된 ${overflow}문항은 제외되었습니다.`
              : `${validNew.length}개의 문항을 보관함에 병합했습니다.`
          );
        }}
        onBatchUpdateBankItems={handleBatchUpdateBankItems}
        onLoadItemToEditor={(item) => {
          setGenerationMode("single");
          if (item.grade) setTargetGrade(item.grade);
          const foundIdx = STEM_PRESETS.findIndex((p) => p.type === item.type);
          if (foundIdx !== -1) {
            setPresetIdx(foundIdx);
            setStem(item.result?.question || STEM_PRESETS[foundIdx].value);
          }
          setPassage(item.passage || "");
          setResult(item.result);
          setCurrentBankId(item.id);
          setLiveAgentLogs(item.result?.agent_audit?.logs || []);
          setStatus("done");
          setActiveStep(5);
          showToast("선택한 문항을 편집 화면으로 불러왔습니다.");
        }}
        showToast={showToast}
      />

      <header className="border-b border-slate-800 bg-slate-950/80 backdrop-blur sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              aria-hidden="true"
              className="w-9 h-9 rounded-xl flex items-center justify-center text-base font-black text-white bg-gradient-to-br from-purple-600 to-indigo-600 shadow-lg"
            >
              수
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base sm:text-lg font-black text-white m-0">
                  CSAT 문항 제작 엔진 v6.1
                </h1>
                <span className="text-[11px] px-2 py-0.5 rounded-full font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/35">
                  고1·고2 학평 & 2027 대수능 기출 보정
                </span>
              </div>
              <p className="text-xs text-slate-400 m-0 hidden sm:block">
                학년별 어휘·각주·지문 길이 실측 반영 · 구글 시트 폴더 탭 연동 · 연속 다단 2단 시험지 PDF
              </p>
            </div>
          </div>

          <nav aria-label="주요 기능 및 화면 설정" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLargeText((v) => !v)}
              aria-pressed={largeText}
              title="글자 크기 확대/표준 전환"
              className={`px-2.5 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer ${
                largeText
                  ? "bg-purple-600 text-white border-purple-500"
                  : "bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500"
              }`}
            >
              가+ 큰글씨
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((v) => !v)}
              aria-pressed={darkMode}
              title="다크모드 / 라이트모드 전환"
              className={`px-3 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer flex items-center gap-1.5 ${
                darkMode
                  ? "bg-slate-900 text-amber-300 border-slate-700 hover:border-amber-400/60"
                  : "bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200"
              }`}
            >
              {darkMode ? "🌙 다크모드" : "☀️ 라이트모드"}
            </button>

            <button
              type="button"
              onClick={() => {
                setBankModalTab("sheets");
                setBankModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/30 transition cursor-pointer flex items-center gap-1.5"
            >
              📊 시트 연동
              {gasWebhookUrl && (
                <span className="w-2 h-2 rounded-full bg-emerald-400" title="구글 시트 연결됨" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setEvalModalOpen(true)}
              disabled={isBusy}
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-teal-500/15 text-teal-200 border border-teal-400/35 hover:bg-teal-500/25 disabled:opacity-40 transition cursor-pointer"
              title="정답을 아는 문항으로 AI 검증 정확도와 형식 오류율을 잽니다"
            >
              🧪 품질 점검
            </button>

            <button
              type="button"
              onClick={() => {
                setBankModalTab("history");
                setBankModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 transition cursor-pointer flex items-center gap-1.5"
            >
              🗄️ 문제 은행
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-purple-500 text-white">
                {questionBank.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBankModalTab("cart");
                setBankModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 hover:bg-amber-500/30 transition cursor-pointer flex items-center gap-1.5"
            >
              🛒 장바구니
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-amber-400 text-slate-950 font-black">
                {cartIds.length}
              </span>
            </button>
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 sm:p-6 pb-20 flex flex-col lg:flex-row gap-6">
        <div className="flex-1 min-w-0">
          <div className="p-3.5 sm:p-4 rounded-2xl mb-4 bg-slate-900 border border-emerald-500/30 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-emerald-300 flex items-center gap-1.5">
                  <span>🎓 출제 목표 학년·기출 수준 기준</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-200 border border-emerald-400/30">
                    {activeBenchmark.examRef} 실측 반영
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 m-0 mt-0.5">
                  선택한 학년 기준이 <strong>문항·선택지 어휘 수준, 어법 포인트, 지문 생성 분량, 하단 각주(* 단어: 뜻)</strong>에 동시 적용됩니다.
                </p>
              </div>

              <div
                role="group"
                aria-label="출제 목표 학년 선택"
                className="flex p-1 rounded-xl bg-slate-950 border border-slate-800 shrink-0"
              >
                {[1, 2, 3].map((gNum) => {
                  const active = targetGrade === gNum;
                  return (
                    <button
                      key={gNum}
                      type="button"
                      disabled={isBusy}
                      onClick={() => setTargetGrade(gNum)}
                      aria-pressed={active}
                      className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                        active
                          ? "bg-emerald-500 text-slate-950 shadow"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {gNum === 3 ? "고3 대수능" : `고${gNum} 학평`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
              <div className="px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-300">
                <strong className="text-emerald-300">권장 지문 길이:</strong>{" "}
                {activeBenchmark.wordRange.idealMin}~{activeBenchmark.wordRange.idealMax}단어{" "}
                <span className="text-slate-500">(요약 {activeBenchmark.wordRange.summary}w)</span>
              </div>
              <div className="px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-300">
                <strong className="text-emerald-300">어휘 수준:</strong> {activeBenchmark.cefr} + 기출형 *각주
              </div>
              <div className="px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-300 truncate">
                <strong className="text-emerald-300">문장 밀도:</strong> {activeBenchmark.sentenceWords}
              </div>
            </div>
          </div>

          {/* 출제 문항 자동 보관 폴더 & 출처 태그 지정 바 (+ 구글 시트 즉시 동기화) */}
          <div className="p-3.5 rounded-2xl mb-4 bg-slate-900/90 border border-purple-500/30 flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span className="text-xs font-extrabold text-purple-300">📁 보관 폴더:</span>
              <select
                value={activeFolder}
                onChange={(e) => setActiveFolder(e.target.value)}
                aria-label="출제 문항 자동 저장 폴더"
                className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-950 border border-slate-700 text-white cursor-pointer"
              >
                {folders.map((fname) => (
                  <option key={fname} value={fname}>
                    {fname}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowQuickFolderAdd((v) => !v)}
                title="새 보관 폴더 추가"
                className="px-2 py-1.5 rounded-xl text-xs font-extrabold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 cursor-pointer"
              >
                + 폴더
              </button>
              <button
                type="button"
                disabled={isSyncingSheets}
                onClick={() => {
                  if (!gasWebhookUrl) {
                    setBankModalTab("sheets");
                    setBankModalOpen(true);
                    return;
                  }
                  handlePushFolderToSheets(activeFolder);
                }}
                title={
                  gasWebhookUrl
                    ? `'${activeFolder}' 폴더를 구글 시트 동명 탭으로 즉시 동기화합니다`
                    : "구글 시트 폴더 연동 설정 열기"
                }
                className="px-2.5 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-500/15 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
              >
                {isSyncingSheets
                  ? "⏳ 동기화..."
                  : gasWebhookUrl
                  ? `☁️ '${activeFolder}' 시트 전송`
                  : "📊 시트 연동"}
              </button>
            </div>

            {showQuickFolderAdd ? (
              <div className="flex items-center gap-1.5 flex-1">
                <input
                  type="text"
                  value={quickFolderName}
                  onChange={(e) => setQuickFolderName(e.target.value)}
                  placeholder="새 폴더명 입력 (예: 1학기 기말 후보)..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && quickFolderName.trim()) {
                      handleCreateFolder(quickFolderName);
                      setQuickFolderName("");
                      setShowQuickFolderAdd(false);
                    }
                  }}
                  className="flex-1 px-3 py-1.5 rounded-xl text-xs bg-slate-950 border border-purple-400 text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (quickFolderName.trim()) {
                      handleCreateFolder(quickFolderName);
                      setQuickFolderName("");
                      setShowQuickFolderAdd(false);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                >
                  추가
                </button>
                <button
                  type="button"
                  onClick={() => setShowQuickFolderAdd(false)}
                  className="px-2 py-1.5 rounded-xl text-xs bg-slate-800 text-slate-300 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <span className="text-xs font-extrabold text-cyan-300 shrink-0">🏷️ 출처·태그:</span>
                <input
                  type="text"
                  value={activeTagsInput}
                  onChange={(e) => setActiveTagsInput(e.target.value)}
                  placeholder="쉼표로 태그 입력 (예: 26년 9월 고2, 수능특강 4강, 기말후보) — 출제 시 자동 부착"
                  aria-label="출제 문항 자동 부착 출처 태그"
                  className="flex-1 px-3 py-1.5 rounded-xl text-xs bg-slate-950 border border-slate-700 focus:border-cyan-400 text-white outline-none"
                />
              </div>
            )}
          </div>

          <div
            role="tablist"
            aria-label="출제 모드 선택"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-1.5 rounded-2xl mb-5 bg-slate-900 border border-slate-800"
          >
            <button
              type="button"
              role="tab"
              aria-selected={generationMode === "single"}
              onClick={() => !isBusy && setGenerationMode("single")}
              className={`py-3 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer ${
                generationMode === "single"
                  ? "bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              🎯 단일 문항 정밀 출제
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={generationMode === "batch"}
              onClick={() => !isBusy && setGenerationMode("batch")}
              className={`py-3 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer ${
                generationMode === "batch"
                  ? "bg-gradient-to-r from-amber-500 to-orange-600 text-slate-950 shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              📚 1지문 다문항(N제) 세트
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={generationMode === "queue"}
              onClick={() => !isBusy && setGenerationMode("queue")}
              className={`py-3 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                generationMode === "queue"
                  ? "bg-gradient-to-r from-cyan-500 to-teal-500 text-slate-950 shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <span>🗂️ 다지문 일괄 큐</span>
              {passageQueue.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-slate-950/30 text-current">
                  {passageQueue.length}
                </span>
              )}
            </button>
          </div>

          {generationMode === "queue" ? (
            <div className="space-y-4 mb-5">
              {/* 1. 다지문 일괄 입력·분리 드로어 */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-cyan-500/35 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="m-0 text-sm font-black text-cyan-200">
                      🗂️ 다지문 일괄 큐(Multi-Passage Queue) 등록
                    </h3>
                    <p className="text-xs text-slate-400 m-0 mt-0.5">
                      모의고사·부교재 지문 여러 편을 한꺼번에 붙여넣으면 지문별로 자동 분리하고 출처 제목(`[21번]` 등)까지 태그로 추출합니다.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      ref={queueTxtInputRef}
                      type="file"
                      accept=".txt"
                      onChange={handleQueueFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => queueTxtInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                    >
                      📂 .TXT 파일 올리기
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setBulkPasteText(MULTI_PASSAGE_SAMPLE);
                        setShowBulkPasteDrawer(true);
                        showToast("기출 다지문 샘플 3편을 입력창에 불러왔습니다. [큐에 분리 등록]을 눌러보세요!");
                      }}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-500/15 text-purple-200 border border-purple-400/30 hover:bg-purple-500/25 cursor-pointer"
                    >
                      📄 다지문 샘플 3편
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowBulkPasteDrawer((v) => !v)}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-cyan-200 cursor-pointer"
                    >
                      {showBulkPasteDrawer ? "접기 ▴" : "지문 추가 열기 ▾"}
                    </button>
                  </div>
                </div>

                {showBulkPasteDrawer && (
                  <div className="space-y-2.5 pt-1">
                    <textarea
                      value={bulkPasteText}
                      onChange={(e) => setBulkPasteText(e.target.value)}
                      rows={7}
                      placeholder={`여러 지문을 한 번에 붙여넣으세요. 구분 예시:\n[26년 9월 고2 21번]\n영어 지문 본문...\n\n[26년 9월 고2 22번]\n영어 지문 본문...\n(또는 지문 사이 빈 줄 / === 구분선 모두 자동 인식)`}
                      className="w-full p-3.5 rounded-xl bg-slate-950 border border-slate-700 focus:border-cyan-400 text-white text-xs sm:text-sm leading-relaxed font-serif outline-none resize-y"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400">
                        💡 각 지문의 줄바꿈은 자동으로 1문단 병합되며, 하단 `* 단어: 뜻` 각주도 지문별로 안전하게 유지됩니다.
                      </span>
                      <button
                        type="button"
                        disabled={isBusy || !bulkPasteText.trim()}
                        onClick={() => handleParseBulkToQueue(bulkPasteText)}
                        className="px-4 py-2 rounded-xl text-xs font-black bg-cyan-500 hover:bg-cyan-400 text-slate-950 disabled:opacity-40 cursor-pointer shadow"
                      >
                        ➕ 지문 자동 분리 후 큐에 등록
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 2. 지문당 출제할 유형 선택 */}
              <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-extrabold text-teal-300">
                      🎯 각 지문마다 생성할 문항 유형 ({queueTargetTypes.length}종 선택 → 총{" "}
                      {passageQueue.length * queueTargetTypes.length}문항 예정 · Claude 호출{" "}
                      {formatAiCallRange(pipelineLevel, passageQueue.length * queueTargetTypes.length)})
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoAddQueueToCart}
                      onChange={(e) => setAutoAddQueueToCart(e.target.checked)}
                      className="accent-amber-400"
                    />
                    출제 완료 문항 자동으로 시험지 장바구니 담기
                  </label>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {STEM_PRESETS.filter((p) => p.type !== "custom").map((p) => {
                    const checked = queueTargetTypes.includes(p.type);
                    const meta = TYPE_META[p.type] || TYPE_META.custom;
                    return (
                      <button
                        key={p.type}
                        type="button"
                        disabled={isBusy}
                        aria-pressed={checked}
                        onClick={() =>
                          setQueueTargetTypes((prev) =>
                            prev.includes(p.type)
                              ? prev.filter((x) => x !== p.type)
                              : [...prev, p.type]
                          )
                        }
                        className={`px-2.5 py-2 rounded-xl text-left text-xs font-bold flex items-center gap-1.5 border transition cursor-pointer ${
                          checked
                            ? "bg-slate-800 text-white border-cyan-400 ring-1 ring-cyan-400/40"
                            : "bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200"
                        }`}
                      >
                        <span>{checked ? "✅" : meta.emoji}</span>
                        <span className="truncate">{p.label.split(" (")[0]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. 등록된 지문 큐 리스트 */}
              <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs sm:text-sm font-extrabold text-white">
                    📋 대기열 지문 목록 ({completedQueueCount} / {passageQueue.length}편 출제 완료)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {totalQueueBankIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleAddMultipleToCart(totalQueueBankIds)}
                        className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 cursor-pointer"
                      >
                        🛒 생성된 {totalQueueBankIds.length}문항 전체 장바구니 담기
                      </button>
                    )}
                    {passageQueue.some((q) => q.status === "done") && !isBusy && (
                      <button
                        type="button"
                        onClick={() =>
                          setPassageQueue((prev) => prev.filter((q) => q.status !== "done"))
                        }
                        className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 cursor-pointer"
                      >
                        완료 지문 정리
                      </button>
                    )}
                    {passageQueue.length > 0 && !isBusy && (
                      <button
                        type="button"
                        onClick={() => setPassageQueue([])}
                        className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 cursor-pointer"
                      >
                        큐 전체 비우기
                      </button>
                    )}
                  </div>
                </div>

                {passageQueue.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl">
                    등록된 지문이 없습니다. 위 입력창에 여러 지문을 붙여넣거나 [📄 다지문 샘플 3편]을 눌러 시작해 보세요.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {passageQueue.map((qItem, qIdx) => {
                      const isExpanded = expandedQueueItemId === qItem.id;
                      const statusMeta =
                        qItem.status === "done"
                          ? { label: `출제 완료 (${qItem.results?.length || 0}문항)`, cls: "bg-emerald-500/20 text-emerald-300 border-emerald-400/40" }
                          : qItem.status === "running"
                          ? { label: "AI 출제 진행 중⏳", cls: "bg-cyan-500/20 text-cyan-200 border-cyan-400/40 animate-pulse" }
                          : qItem.status === "error"
                          ? { label: "오류 발생", cls: "bg-rose-500/20 text-rose-300 border-rose-400/40" }
                          : { label: "대기 중", cls: "bg-slate-800 text-slate-300 border-slate-700" };

                      return (
                        <div
                          key={qItem.id}
                          className="p-3.5 rounded-xl bg-slate-950/85 border border-slate-800 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="w-6 h-6 rounded-full bg-cyan-500/20 text-cyan-300 text-xs font-black flex items-center justify-center shrink-0">
                                {qIdx + 1}
                              </span>
                              <input
                                type="text"
                                value={qItem.title}
                                disabled={isBusy}
                                aria-label={`큐 지문 ${qIdx + 1} 출처 제목`}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPassageQueue((prev) =>
                                    prev.map((it, idx) =>
                                      idx === qIdx ? { ...it, title: val } : it
                                    )
                                  );
                                }}
                                className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-slate-900 border border-slate-700 text-white w-44 sm:w-56"
                              />
                              <span className="text-[11px] font-mono text-slate-400 shrink-0">
                                {qItem.wordCount}w
                              </span>
                              <span
                                className={`text-[11px] px-2 py-0.5 rounded-md font-extrabold border shrink-0 ${statusMeta.cls}`}
                              >
                                {statusMeta.label}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {qItem.results?.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedQueueItemId(isExpanded ? null : qItem.id)
                                  }
                                  className="px-2.5 py-1 rounded-lg text-xs font-bold bg-purple-500/20 text-purple-200 border border-purple-400/35 cursor-pointer"
                                >
                                  {isExpanded ? "문항 접기 ▴" : `문항 보기 (${qItem.results.length}) ▾`}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setPassage(qItem.passage);
                                  setGenerationMode("single");
                                  showToast(`'${qItem.title}' 지문을 단일 편집창으로 불러왔습니다.`);
                                }}
                                className="px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
                              >
                                편집창 열기
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  setPassageQueue((prev) => prev.filter((_, idx) => idx !== qIdx))
                                }
                                className="px-2 py-1 rounded-lg text-xs bg-rose-500/15 text-rose-300 cursor-pointer"
                              >
                                ✕
                              </button>
                            </div>
                          </div>

                          <div className="text-xs text-slate-400 truncate font-serif">
                            {qItem.passage}
                          </div>

                          {qItem.error && (
                            <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-500/30 px-3 py-1.5 rounded-lg">
                              ⚠️ {qItem.error}
                            </div>
                          )}

                          {isExpanded && qItem.results?.length > 0 && (
                            <div className="pt-3 border-t border-slate-800 space-y-3">
                              {qItem.results.map((rEntry, rIdx) => (
                                <QuestionResultCard
                                  key={`${qItem.id}_${rEntry.type}_${rIdx}`}
                                  result={rEntry.result}
                                  itemType={rEntry.type}
                                  itemLabel={rEntry.label}
                                  rawPassage={qItem.passage}
                                  questionNumber={rIdx + 1}
                                  sourceTitle={qItem.title}
                                  folderName={activeFolder}
                                  itemTags={parseTagList([
                                    ...parseTagList(activeTagsInput),
                                    qItem.title,
                                  ])}
                                  bankId={rEntry.bankId}
                                  isInCart={
                                    rEntry.bankId ? cartIds.includes(rEntry.bankId) : false
                                  }
                                  onToggleCart={handleToggleCart}
                                  darkMode={darkMode}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : generationMode === "single" ? (
            <div className="space-y-4 mb-4">
              <div>
                <label
                  htmlFor="question-type-select"
                  className="block text-xs font-extrabold text-slate-300 mb-1.5"
                >
                  평가 유형 선택
                </label>
                <select
                  id="question-type-select"
                  value={presetIdx}
                  onChange={(e) => {
                    const i = Number(e.target.value);
                    setPresetIdx(i);
                    setStem(STEM_PRESETS[i].value);
                  }}
                  className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 text-white font-bold focus:border-purple-400 outline-none cursor-pointer"
                >
                  {GROUPS.map((g) => (
                    <optgroup key={g} label={"─ " + g}>
                      {STEM_PRESETS.filter((p) => p.group === g).map((p) => {
                        const i = STEM_PRESETS.indexOf(p);
                        return (
                          <option key={i} value={i}>
                            {p.label}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))}
                </select>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-extrabold"
                    style={{
                      background: currentMeta.color + "20",
                      color: currentMeta.color,
                      border: `1px solid ${currentMeta.color}40`,
                    }}
                  >
                    {currentMeta.emoji} {STEM_PRESETS[presetIdx]?.label}
                  </span>
                </div>
              </div>

              {currentType !== "custom" && (
                <FieldCalibrationHint
                  cal={currentFieldCal}
                  bandKey={fieldTargetBand}
                  onChangeBand={setFieldTargetBand}
                  typeLabel={STEM_PRESETS[presetIdx]?.label || currentType}
                />
              )}

              <div>
                <label
                  htmlFor="stem-textarea"
                  className="block text-xs font-extrabold text-slate-300 mb-1.5"
                >
                  발문 (Stem)
                </label>
                <textarea
                  id="stem-textarea"
                  value={stem}
                  onChange={(e) => setStem(e.target.value)}
                  rows={2}
                  className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 text-white leading-relaxed focus:border-purple-400 outline-none resize-y"
                />
              </div>
            </div>
          ) : (
            <div className="p-4 sm:p-5 rounded-2xl mb-4 bg-slate-900 border border-amber-500/30">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <span className="text-xs sm:text-sm font-extrabold text-amber-300">
                    출제할 변형 유형 다중 선택 ({selectedBatchTypes.length}개 선택됨)
                  </span>
                  <p className="text-xs text-slate-400 m-0 mt-0.5">
                    하나의 원문 지문으로 내신·수능 대비 다각도 변형 워크북을 한 번에 생성합니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => !isBatchRunning && setSelectedBatchTypes([])}
                  className="text-xs px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
                >
                  선택 해제
                </button>
              </div>

              <div className="flex flex-wrap gap-2 mb-3 pb-3 border-b border-slate-800">
                {BATCH_PRESETS.map((bp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => !isBatchRunning && setSelectedBatchTypes(bp.types)}
                    className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-500/15 text-amber-200 border border-amber-400/30 hover:bg-amber-500/25 cursor-pointer"
                  >
                    {bp.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {STEM_PRESETS.filter((p) => p.type !== "custom").map((p) => {
                  const isChecked = selectedBatchTypes.includes(p.type);
                  const meta = TYPE_META[p.type] || TYPE_META.custom;
                  return (
                    <button
                      key={p.type}
                      type="button"
                      aria-pressed={isChecked}
                      onClick={() => {
                        if (isBatchRunning) return;
                        setSelectedBatchTypes((prev) =>
                          prev.includes(p.type)
                            ? prev.filter((t) => t !== p.type)
                            : [...prev, p.type]
                        );
                      }}
                      className={`px-3 py-2.5 rounded-xl text-left text-xs font-bold flex items-center gap-1.5 border transition cursor-pointer ${
                        isChecked
                          ? "bg-slate-800 text-white border-amber-400 ring-1 ring-amber-400/40"
                          : "bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200"
                      }`}
                    >
                      <span>{isChecked ? "✅" : meta.emoji}</span>
                      <span className="truncate">{p.label.split(" (")[0]}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {generationMode !== "queue" && (
          <div className="mb-4">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
              <label htmlFor="passage-textarea" className="text-xs font-extrabold text-slate-300">
                입력 영어 지문 (단일 문단 자동 정렬 · 임시저장 적용중)
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!passage.trim() || isBusy}
                  onClick={() => {
                    const collapsed = collapseToSingleParagraph(passage);
                    const { bodyText } = splitPassageAndFootnotes(collapsed);
                    const wc = bodyText.split(/\s+/).filter(Boolean).length;
                    if (wc < 18) {
                      setErrorMsg("큐에 추가하려면 최소 18단어 이상의 지문이 필요합니다.");
                      return;
                    }
                    setPassageQueue((prev) => [
                      ...prev,
                      {
                        id: `pq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        title: parseTagList(activeTagsInput)[0] || `지문 ${prev.length + 1}`,
                        passage: collapsed,
                        wordCount: wc,
                        status: "pending",
                        results: [],
                        bankIds: [],
                        error: null,
                      },
                    ]);
                    showToast("현재 지문을 다지문 큐(Queue) 대기열에 추가했습니다.");
                  }}
                  className="text-xs px-2.5 py-1.5 rounded-xl font-bold bg-cyan-500/15 text-cyan-200 border border-cyan-400/35 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
                >
                  🗂️ 큐에 추가
                </button>

                <button
                  type="button"
                  disabled={!passage.trim() || isBusy}
                  onClick={() => {
                    setPassage((prev) => collapseToSingleParagraph(prev));
                    showToast("줄바꿈을 제거하고 하나의 문단으로 병합했습니다.");
                  }}
                  title="PDF 등에서 복사해 온 지문의 끊어진 줄바꿈을 하나의 문단으로 합칩니다"
                  className="text-xs px-2.5 py-1.5 rounded-xl font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  ¶ 1문단 병합
                </button>

                <button
                  type="button"
                  disabled={isBusy || !passage.trim()}
                  onClick={handleRunBlueprintPlanner}
                  className="text-xs px-3 py-1.5 rounded-xl font-extrabold bg-indigo-500/20 text-indigo-200 border border-indigo-400/40 hover:bg-indigo-500/30 disabled:opacity-40 cursor-pointer"
                >
                  {isPlanningBlueprint ? "🧭 DNA 진단 중..." : "🧭 AI 지문 진단·출제 설계"}
                </button>

                <button
                  type="button"
                  onClick={() => setShowTopicInput((v) => !v)}
                  className="text-xs px-3 py-1.5 rounded-xl font-bold bg-blue-500/15 text-blue-300 border border-blue-400/30 hover:bg-blue-500/25 cursor-pointer"
                >
                  ✨ AI 지문 생성
                </button>

                <button
                  type="button"
                  onClick={handleLevelPassage}
                  disabled={!passage.trim() || isLevelingPassage}
                  className="text-xs px-3 py-1.5 rounded-xl font-extrabold bg-emerald-500/15 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
                >
                  {isLevelingPassage
                    ? "변환 중..."
                    : `🎚️ ${targetGrade === 3 ? "수능" : `고${targetGrade}`} 수준으로 지문 보정`}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const sampleType = generationMode === "batch" ? "default" : currentType;
                    const sample = getSamplePassage(targetGrade, sampleType);
                    setPassage(sample);
                    setErrorMsg("");
                    showToast(
                      `${activeBenchmark.examRef} 실제 기출 샘플 지문을 불러왔습니다.`
                    );
                  }}
                  className="text-xs px-3 py-1.5 rounded-xl font-bold bg-purple-500/15 text-purple-300 border border-purple-400/30 hover:bg-purple-500/25 cursor-pointer"
                >
                  📄 {targetGrade === 3 ? "수능" : `고${targetGrade}`} 기출 샘플
                </button>
              </div>
            </div>

            {showTopicInput && (
              <div className="flex flex-col sm:flex-row gap-2 mb-2.5 p-3 rounded-xl bg-blue-950/30 border border-blue-400/30">
                <input
                  type="text"
                  value={topicKeyword}
                  onChange={(e) => setTopicKeyword(e.target.value)}
                  placeholder={`[${activeBenchmark.label}] 생성할 지문 소재 입력 (예: 확증 편향, 선택 설계, 수면 부채...)`}
                  aria-label="생성할 지문 주제어"
                  className="flex-1 bg-slate-950 px-3 py-2 rounded-lg text-sm text-white border border-slate-700 outline-none"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleGeneratePassage();
                  }}
                />
                <button
                  type="button"
                  onClick={handleGeneratePassage}
                  disabled={isGeneratingPassage}
                  className="px-4 py-2 rounded-lg text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 cursor-pointer"
                >
                  {isGeneratingPassage ? "생성 중⏳" : `${activeBenchmark.label} 지문 작성`}
                </button>
              </div>
            )}

            <textarea
              id="passage-textarea"
              value={passage}
              onChange={(e) => setPassage(e.target.value)}
              rows={9}
              placeholder="수능·모의고사 수준 영어 지문을 붙여넣거나 상단 [기출 샘플] / [AI 지문 생성]을 눌러보세요..."
              className="w-full p-4 rounded-2xl bg-slate-900 border border-slate-700 text-white leading-relaxed focus:border-purple-400 outline-none resize-y font-serif"
            />
            <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-slate-400 mt-1.5 px-1">
              <span>
                {wordCount === 0
                  ? "✓ 새로고침해도 입력 중인 지문과 목표 학년 설정이 자동 복원됩니다."
                  : wordCount < 18
                  ? "⚠️ 최소 20단어 이상의 지문을 입력해 주세요."
                  : wordCount < activeBenchmark.wordRange.min
                  ? `ℹ️ ${activeBenchmark.label} 표준(${activeBenchmark.wordRange.idealMin}~${activeBenchmark.wordRange.idealMax}단어)보다 다소 짧습니다.`
                  : wordCount <= activeBenchmark.wordRange.max
                  ? `✓ ${activeBenchmark.label} 기출 적정 분량(${activeBenchmark.wordRange.idealMin}~${activeBenchmark.wordRange.idealMax}단어) 범위에 부합합니다.`
                  : `ℹ️ ${activeBenchmark.label} 표준(${activeBenchmark.wordRange.idealMin}~${activeBenchmark.wordRange.idealMax}단어)보다 긴 장문 지문입니다.`}
              </span>
              <span
                className={`font-mono font-extrabold px-2 py-0.5 rounded ${
                  wordCount >= activeBenchmark.wordRange.min &&
                  wordCount <= activeBenchmark.wordRange.max
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "text-slate-300"
                }`}
              >
                본문 {wordCount} words (권장 {activeBenchmark.wordRange.idealMin}~{activeBenchmark.wordRange.idealMax}w)
              </span>
            </div>

            {!blueprint && passage.trim().length >= 40 && (
              <div className="mt-3 p-3 rounded-xl bg-indigo-950/30 border border-indigo-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="text-xs text-indigo-200">
                  <strong className="font-extrabold">🧭 어떤 유형으로 출제할지 고민되시나요?</strong>{" "}
                  플래너 AI가 지문 구조를 스캔하여 최적 유형 조합과 중복 없는 타겟 분산 설계도를 제안합니다.
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleRunBlueprintPlanner}
                  className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-indigo-600 hover:bg-indigo-500 text-white shrink-0 disabled:opacity-40 cursor-pointer"
                >
                  {isPlanningBlueprint ? "🧭 지문 DNA 분석 중..." : "🧭 지문 DNA 진단 & N제 설계"}
                </button>
              </div>
            )}
          </div>
          )}

          {generationMode !== "queue" && (
          <BlueprintPlannerPanel
            blueprint={blueprint}
            isBusy={isBusy}
            onRescan={handleRunBlueprintPlanner}
            onClose={() => setBlueprint(null)}
            onRunSingleFromPlan={(planItem) => {
              const foundIdx = STEM_PRESETS.findIndex((p) => p.type === planItem.type_code);
              if (foundIdx === -1) return;
              const nextPreset = STEM_PRESETS[foundIdx];
              setGenerationMode("single");
              setPresetIdx(foundIdx);
              setStem(nextPreset.value);
              executeGenerateSingle(
                nextPreset.type,
                nextPreset.value,
                nextPreset.label,
                `[플래너 배정 타겟 구간]: ${planItem.assigned_target}`
              );
            }}
            onApplyBatchTypesOnly={(typeCodes) => {
              setGenerationMode("batch");
              setSelectedBatchTypes(typeCodes);
              showToast(`플래너 추천 ${typeCodes.length}종 유형이 N제 선택 목록에 반영되었습니다.`);
            }}
            onLaunchOrchestratedBatch={(typeCodes) => {
              setGenerationMode("batch");
              setSelectedBatchTypes(typeCodes);
              executeGenerateBatch(typeCodes);
            }}
          />
          )}

          {typeHint && (
            <div className="p-3 rounded-xl mb-4 text-xs leading-relaxed bg-slate-900 border border-slate-800 text-slate-300">
              {typeHint}
            </div>
          )}

          <div className="p-3.5 rounded-2xl mb-3 bg-slate-900/90 border border-cyan-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-xs font-extrabold text-cyan-200 flex items-center gap-1.5">
                <span>🤖 AI 출제 파이프라인 검증 수준</span>
                {agenticMode && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-400/30">
                    복수정답 원천 차단
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 m-0 mt-0.5">
                {PIPELINE_LEVELS[pipelineLevel].desc}
              </p>
              <p className="text-[11px] text-cyan-300/90 m-0 mt-0.5 font-bold">
                문항 1개당 Claude 호출 {formatAiCallRange(pipelineLevel, 1)} (형식 수리 시 +1) · 사용량은 본인 Claude 한도에서 차감
              </p>
            </div>

            <div
              role="group"
              aria-label="검증 파이프라인 선택"
              className="flex flex-wrap p-1 rounded-xl bg-slate-950 border border-slate-800 shrink-0"
            >
              {Object.entries(PIPELINE_LEVELS).map(([key, lv]) => (
                <button
                  key={key}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setPipelineLevel(key)}
                  aria-pressed={pipelineLevel === key}
                  className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                    pipelineLevel === key
                      ? key === "fast"
                        ? "bg-purple-600 text-white shadow"
                        : "bg-gradient-to-r from-cyan-500 to-blue-600 text-slate-950 shadow"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {lv.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2">
            {generationMode === "single" ? (
              <button
                type="button"
                onClick={() => executeGenerateSingle()}
                disabled={isBusy}
                className={`flex-1 py-4 px-5 rounded-2xl text-sm font-black shadow-lg hover:brightness-110 disabled:opacity-50 transition cursor-pointer ${
                  agenticMode
                    ? "bg-gradient-to-r from-cyan-500 via-blue-600 to-indigo-600 text-white"
                    : "bg-gradient-to-r from-purple-600 to-indigo-600 text-white"
                }`}
              >
                {isBusy
                  ? agenticMode
                    ? `🧠 [${activeBenchmark.label}] 출제 → 블라인드 풀이 → 교차 검증 진행 중...`
                    : `⏳ [${activeBenchmark.label}] 적합성 심의 및 문항 생성 중...`
                  : pipelineLevel === "full"
                  ? `🧠 [${activeBenchmark.label}] 3단 에이전트 상호 검증 출제`
                  : pipelineLevel === "light"
                  ? `⚖️ [${activeBenchmark.label}] 가벼운 검수 출제 (초안 + 블라인드 풀이)`
                  : `⚡ [${activeBenchmark.label}] 빠른 문항 출제 (1-Step)`}
              </button>
            ) : generationMode === "batch" ? (
              <button
                type="button"
                onClick={() => executeGenerateBatch()}
                disabled={isBusy}
                className="flex-1 py-4 px-5 rounded-2xl text-slate-950 text-sm font-black shadow-lg bg-gradient-to-r from-amber-400 to-orange-500 hover:brightness-105 disabled:opacity-50 transition cursor-pointer"
              >
                {isBatchRunning
                  ? `⏳ [${activeBenchmark.label}] N제 세트 ${
                      agenticMode ? "타겟 분산 + 3단 검증 " : ""
                    }생성 중... (${completedBatchCount} / ${batchResults.length})`
                  : `📚 [${activeBenchmark.label}] 선택한 ${selectedBatchTypes.length}개 유형 N제 세트 ${
                      agenticMode ? `(${PIPELINE_LEVELS[pipelineLevel].label.slice(2)}) ` : ""
                    }일괄 생성 · 호출 ${formatAiCallRange(pipelineLevel, selectedBatchTypes.length)}`}
              </button>
            ) : (
              <div className="flex-1 flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={() => executeGenerateQueue(true)}
                  disabled={isBusy || passageQueue.length === 0}
                  className="flex-1 py-4 px-5 rounded-2xl text-slate-950 text-sm font-black shadow-lg bg-gradient-to-r from-cyan-400 to-teal-400 hover:brightness-105 disabled:opacity-50 transition cursor-pointer"
                >
                  {isQueueRunning
                    ? `⏳ 다지문 큐 연속 출제 중... (${completedQueueCount} / ${passageQueue.length}편 완료)`
                    : `🚀 대기 중인 지문 일괄 연속 출제 (${
                        passageQueue.filter((q) => q.status !== "done").length
                      }편 × ${queueTargetTypes.length}유형)`}
                </button>
                {passageQueue.some((q) => q.status === "done") && !isBusy && (
                  <button
                    type="button"
                    onClick={() => executeGenerateQueue(false)}
                    className="py-4 px-4 rounded-2xl text-xs font-extrabold bg-slate-800 text-cyan-200 border border-cyan-500/35 hover:bg-slate-700 cursor-pointer shrink-0"
                  >
                    🔄 큐 전체 재실행
                  </button>
                )}
              </div>
            )}

            {isBusy && (
              <button
                type="button"
                onClick={handleCancelGeneration}
                className="px-4 py-4 rounded-2xl bg-rose-500/20 text-rose-300 border border-rose-500/40 text-xs font-extrabold hover:bg-rose-500/30 cursor-pointer shrink-0"
              >
                중단
              </button>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mt-4 p-4 rounded-2xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3"
            >
              <span>⚠️ {errorMsg}</span>
              <button
                type="button"
                onClick={() =>
                  generationMode === "single" ? executeGenerateSingle() : executeGenerateBatch()
                }
                className="px-3.5 py-1.5 rounded-xl bg-rose-500 text-white text-xs font-extrabold cursor-pointer"
              >
                🔄 다시 시도
              </button>
            </div>
          )}

          {!isBusy && !result && batchResults.length === 0 && !errorMsg && (
            <div className="mt-6 p-6 rounded-2xl bg-slate-900/40 border border-dashed border-slate-800 text-center">
              <p className="text-sm font-bold text-slate-300 m-0 mb-1">
                지문을 입력하고 출제 버튼을 누르면 {activeBenchmark.examRef} 수준에 맞춘 문항·교란지 해설이 표시됩니다.
              </p>
              <p className="text-xs text-slate-400 m-0">
                출제 완료 후 장바구니에 담아 [📰 2단 시험지]로 즉시 미리보기 및 인쇄할 수 있습니다.
              </p>
            </div>
          )}

          {generationMode === "single" && result && (
            <section ref={resultRef} aria-label="출제 결과" className="mt-6">
              <div className="flex flex-wrap justify-end gap-2 mb-4">
                <button
                  type="button"
                  onClick={handleResetAll}
                  className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-blue-500/15 text-blue-300 border border-blue-400/30 cursor-pointer"
                >
                  🔄 처음으로 (새 문항)
                </button>
                {result.is_suitable !== false && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const txt = formatItemToText(
                          {
                            type: currentType,
                            typeLabel: STEM_PRESETS[presetIdx]?.label || currentType,
                            passage,
                            result,
                          },
                          null,
                          true
                        );
                        if (copyTextSafe(txt)) showToast("문항과 해설이 클립보드에 복사되었습니다.");
                      }}
                      className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-slate-800 text-white border border-slate-700 cursor-pointer"
                    >
                      📋 텍스트 복사
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const txt = formatItemToText(
                          {
                            type: currentType,
                            typeLabel: STEM_PRESETS[presetIdx]?.label || currentType,
                            passage,
                            result,
                          },
                          null,
                          true
                        );
                        saveBlobFile(
                          new Blob([txt], { type: "text/plain;charset=utf-8" }),
                          `CSAT_G${targetGrade}_${currentType}_${Date.now()}.txt`,
                          "텍스트 파일(.txt)이 저장되었습니다."
                        );
                      }}
                      className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-emerald-600 text-white cursor-pointer"
                    >
                      💾 TXT 저장
                    </button>
                  </>
                )}
              </div>

              <QuestionResultCard
                result={result}
                itemType={currentType}
                itemLabel={STEM_PRESETS[presetIdx]?.label || currentType}
                rawPassage={passage}
                folderName={activeFolder}
                itemTags={parseTagList(activeTagsInput)}
                bankId={currentBankId}
                isInCart={currentBankId ? cartIds.includes(currentBankId) : false}
                onToggleCart={handleToggleCart}
                recommendedIdx={recommendedIdx}
                onSwitchRecommended={handleSwitchToRecommended}
                onUpdateResult={handleUpdateSingleResult}
                onRegenerate={handleRegenerateSingleResult}
                onDelete={handleDeleteSingleResult}
                isRegenerating={isBusy}
                darkMode={darkMode}
              />
            </section>
          )}

          {generationMode === "batch" && batchResults.length > 0 && (
            <section ref={resultRef} aria-label="N제 변형 세트 결과" className="mt-6">
              <div className="p-4 rounded-2xl mb-4 bg-slate-900 border border-amber-500/30">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="text-xs sm:text-sm font-extrabold text-amber-300">
                    📚 N제 변형 세트 출제 현황 ({completedBatchCount} / {batchResults.length} 완료)
                  </div>

                  {!isBatchRunning && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleResetAll}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-500/15 text-blue-300 border border-blue-400/30 cursor-pointer"
                      >
                        🔄 처음으로
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const validIds = batchResults.map((b) => b.bankId).filter(Boolean);
                          setCartIds((prev) => [...new Set([...prev, ...validIds])]);
                          showToast(`${validIds.length}문항을 모두 시험지 장바구니에 담았습니다.`);
                        }}
                        className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 cursor-pointer"
                      >
                        🛒 세트 전체 장바구니 담기
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setBatchViewMode("all")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer ${
                      batchViewMode === "all"
                        ? "bg-purple-600 text-white"
                        : "bg-slate-800 text-slate-300"
                    }`}
                  >
                    전체 연속 보기 ({batchResults.length})
                  </button>
                  {batchResults.map((b, idx) => {
                    const icon =
                      b.status === "done"
                        ? "✓"
                        : b.status === "running"
                        ? "⏳"
                        : b.status === "unsuitable"
                        ? "⚠️"
                        : b.status === "error"
                        ? "✕"
                        : "·";
                    return (
                      <button
                        key={b.type}
                        type="button"
                        onClick={() => setBatchViewMode(idx)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          batchViewMode === idx
                            ? "bg-amber-500/25 text-amber-200 border-amber-400"
                            : "bg-slate-950 text-slate-300 border-slate-800"
                        }`}
                      >
                        {icon} #{idx + 1} {b.label.split(" ")[0]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {batchResults.map((b, idx) => {
                if (batchViewMode !== "all" && batchViewMode !== idx) return null;
                if (b.status === "pending" || b.status === "running") {
                  return (
                    <div
                      key={b.type}
                      className="p-5 rounded-2xl mb-4 flex items-center gap-3 bg-purple-950/20 border border-dashed border-purple-500/40"
                    >
                      <span className="text-xl">{b.status === "running" ? "⏳" : "🕒"}</span>
                      <div>
                        <div className="text-sm font-extrabold text-purple-200">
                          문항 #{idx + 1} [{b.label}]{" "}
                          {b.status === "running" ? "출제 및 교란지 검증 중..." : "순차 대기 중"}
                        </div>
                        <div className="text-xs text-slate-400">
                          응답 시간 제한(90초) 및 자동 재시도 보호가 적용되어 있습니다.
                        </div>
                      </div>
                    </div>
                  );
                }
                if (b.status === "error") {
                  const errCond = batchErrorCondMap[idx] || "";
                  return (
                    <div
                      key={`${b.type}_${idx}`}
                      className="p-4 rounded-2xl mb-4 text-xs text-rose-300 bg-rose-950/30 border border-rose-500/35 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <strong>문항 #{idx + 1} [{b.label}] 오류:</strong> {b.error}
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDeleteBatchItem(idx)}
                          className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-500/20 text-rose-200 border border-rose-400/40 hover:bg-rose-500/30 disabled:opacity-40 cursor-pointer"
                        >
                          🗑️ 삭제
                        </button>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={errCond}
                          disabled={isBusy}
                          onChange={(e) =>
                            setBatchErrorCondMap((prev) => ({ ...prev, [idx]: e.target.value }))
                          }
                          placeholder="재생성 시 반영할 추가 조건 입력 (선택 사항)..."
                          className="flex-1 px-3 py-2 rounded-xl text-xs bg-slate-950 border border-slate-700 text-white outline-none"
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !isBusy) {
                              handleRegenerateBatchItem(idx, errCond);
                            }
                          }}
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRegenerateBatchItem(idx, errCond)}
                          className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-cyan-500/25 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          {errCond.trim() ? "✨ 조건 반영 재생성" : "🔄 이 문항 재생성"}
                        </button>
                      </div>
                    </div>
                  );
                }
                return (
                  <QuestionResultCard
                    key={`${b.type}_${idx}`}
                    result={b.result}
                    itemType={b.type}
                    itemLabel={b.label}
                    rawPassage={passage}
                    questionNumber={idx + 1}
                    folderName={activeFolder}
                    itemTags={parseTagList(activeTagsInput)}
                    bankId={b.bankId}
                    isInCart={b.bankId ? cartIds.includes(b.bankId) : false}
                    onToggleCart={handleToggleCart}
                    onUpdateResult={(updated) => handleUpdateBatchResult(idx, b.bankId, updated)}
                    onRegenerate={(cond) => handleRegenerateBatchItem(idx, cond)}
                    onDelete={() => handleDeleteBatchItem(idx)}
                    isRegenerating={regeneratingBatchIdx === idx}
                    darkMode={darkMode}
                  />
                );
              })}
            </section>
          )}
        </div>

        <aside className="w-full lg:w-[290px] shrink-0">
          <div className="sticky top-20 space-y-4">
            <div className="p-4 rounded-2xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center justify-between mb-3">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                  {agenticMode ? "에이전트 검증 파이프라인" : "빠른 출제 파이프라인"}
                </div>
                {agenticMode && (
                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300">
                    Real-Time
                  </span>
                )}
              </div>
              <div className="mb-4">
                <StatusBadge status={status} />
              </div>

              <div className="space-y-2">
                {PIPELINE_STEPS.map((stepName, i) => {
                  const isDone = activeStep > i;
                  const isActive = activeStep === i && isBusy;
                  return (
                    <div
                      key={i}
                      className={`flex items-center gap-2.5 py-1 transition-opacity ${
                        isActive ? "opacity-100" : isDone ? "opacity-85" : "opacity-35"
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-extrabold shrink-0 ${
                          isDone
                            ? "bg-emerald-500 text-slate-950"
                            : isActive
                            ? "bg-cyan-500 text-slate-950 animate-pulse"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {isDone ? "✓" : i + 1}
                      </span>
                      <span
                        className={`text-xs ${
                          isActive ? "font-extrabold text-cyan-200" : "text-slate-300"
                        }`}
                      >
                        {stepName}
                      </span>
                    </div>
                  );
                })}
              </div>

              {agenticMode && (
                <div className="mt-4 pt-3 border-t border-slate-800">
                  <div className="text-[11px] font-extrabold text-cyan-300 mb-2 flex items-center justify-between">
                    <span>🕵️ 실시간 심의 중계</span>
                    {liveAgentLogs.length > 0 && (
                      <span className="text-[10px] text-slate-400 font-mono">
                        {liveAgentLogs.length} logs
                      </span>
                    )}
                  </div>
                  {liveAgentLogs.length === 0 ? (
                    <div className="text-[11px] text-slate-500 leading-relaxed py-2">
                      문항 출제를 시작하면 출제위원·수험생·검토위원 AI의 실제 검증 대화가 실시간으로 기록됩니다.
                    </div>
                  ) : (
                    <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                      {liveAgentLogs.map((log) => (
                        <div
                          key={log.id}
                          className="p-2 rounded-lg bg-slate-950/85 border border-slate-800/90 text-[11px] leading-relaxed"
                        >
                          <div className="flex items-center justify-between mb-0.5">
                            <span
                              className="font-extrabold px-1.5 py-0.5 rounded text-[10px]"
                              style={{
                                background: log.badgeColor + "25",
                                color: log.badgeColor,
                              }}
                            >
                              {log.agentRole}
                            </span>
                            <span className="text-[10px] text-slate-500 font-mono">
                              {log.timeStr}
                            </span>
                          </div>
                          <div className="text-slate-300">{log.text}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl bg-slate-900/80 border border-amber-500/25 space-y-3">
              <div className="text-xs font-extrabold text-amber-300">출제 보관함 요약</div>
              <div className="text-xs space-y-1.5 text-slate-300">
                <div className="flex justify-between">
                  <span>목표 기출 수준</span>
                  <strong className="text-emerald-300">{activeBenchmark.label}</strong>
                </div>
                <div className="flex justify-between">
                  <span>현재 보관 폴더</span>
                  <strong className="text-purple-300 truncate max-w-[130px]">{activeFolder}</strong>
                </div>
                <div className="flex justify-between">
                  <span>다지문 큐 대기열</span>
                  <strong className="text-cyan-300">{passageQueue.length}편</strong>
                </div>
                <div className="flex justify-between">
                  <span>문제 은행 보관</span>
                  <strong className="text-white">{questionBank.length}문항</strong>
                </div>
                <div className="flex justify-between">
                  <span>시험지 장바구니</span>
                  <strong className="text-amber-300">{cartIds.length}문항</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setBankModalTab(cartIds.length > 0 ? "cart" : "history");
                  setBankModalOpen(true);
                }}
                className="w-full py-2.5 rounded-xl text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 transition cursor-pointer"
              >
                {cartIds.length > 0 ? "📰 2단 시험지 인쇄 열기" : "🗄️ 문제 은행 열기"}
              </button>
            </div>
          </div>
        </aside>
      </main>
      </div>

      <ArtifactStatusChip />
      <AiProgressPanel />

      <div id="csat-print-portal" aria-hidden="true">
        <ExamA4PagesView
          pages={paginatedPrintPages}
          examTitle={examTitle}
          includeSolution={includeSolutionInExam}
          allItems={cartItemsForPrint}
          fixedA4Width={false}
        />
      </div>
    </div>
  );
}