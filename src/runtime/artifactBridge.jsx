import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { BANK_STORAGE_KEY, CART_STORAGE_KEY, FOLDERS_STORAGE_KEY, QUEUE_STORAGE_KEY, UNSYNCED_STORAGE_KEY } from "../config/storageKeys.jsx"; // @split-import
// @split-body-start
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
  unsyncedJson: new Map(),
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

/**
 * 아직 계정에 올라가지 못한 문항 목록: { 계정 문서 id: { at: 바뀐 시각, uid } }
 * 다음 접속 때 이 목록의 문항만 되살린다. 목록에 없는 로컬 문항은 다른 기기에서 지운 옛 사본으로 본다.
 */
function loadUnsyncedBank() {
  try {
    return JSON.parse(localStorage.getItem(UNSYNCED_STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

function saveUnsyncedBank(entries) {
  try {
    localStorage.setItem(UNSYNCED_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 저장 공간 부족은 문제 은행 저장 쪽에서 안내
  }
}

function markBankUnsynced(changedItems, allItems) {
  const entries = loadUnsyncedBank();
  changedItems.forEach((it) => {
    const id = toDbId(it.id);
    const json = JSON.stringify(it);
    if (dbSync.bankDocJson.get(id) === json) {
      delete entries[id];
      return;
    }
    entries[id] = { at: Date.now(), uid: ARTIFACT_RT.uid || null };
    dbSync.unsyncedJson.set(id, json);
  });
  const liveIds = new Set(allItems.map((it) => toDbId(it?.id)));
  Object.keys(entries).forEach((id) => {
    if (!liveIds.has(id)) delete entries[id];
  });
  saveUnsyncedBank(entries);
}

function clearBankUnsynced(id, json) {
  const latestJson = dbSync.unsyncedJson.get(id);
  if (latestJson !== undefined && latestJson !== json) return; // 쓰는 사이에 다시 바뀐 문항
  dbSync.unsyncedJson.delete(id);
  const entries = loadUnsyncedBank();
  if (!entries[id]) return;
  delete entries[id];
  saveUnsyncedBank(entries);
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
    clearBankUnsynced(id, json);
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
 * 반환: null(사용 불가) 또는 { bank, bankFound, unsyncedIds, cart, folders, queue, missing:[키...] }
 * unsyncedIds: 계정보다 이 브라우저의 내용이 새것이라 되살려야 하는 문항의 계정 문서 id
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
    const bankSavedAt = new Map();
    bankSnap.docs.forEach((d) => {
      const j = d.data()?.json;
      if (typeof j !== "string") return;
      try {
        const it = JSON.parse(j);
        if (it && it.id != null) {
          bank.push(it);
          dbSync.bankDocJson.set(d.id, j);
          bankSavedAt.set(d.id, d.data()?.savedAt || 0);
        }
      } catch {
        // 손상된 문서는 건너뜀
      }
    });
    bank.sort((a, b) => (b?.createdAt || 0) - (a?.createdAt || 0));

    const markerFound = jsonById[DB_BANK_MARKER] !== undefined;
    if (markerFound) dbSync.lastJson.set(DB_BANK_MARKER, "1");
    const bankFound = markerFound || bank.length > 0;

    const unsyncedIds = new Set(
      Object.entries(loadUnsyncedBank())
        .filter(([id, e]) => (!e.uid || e.uid === ARTIFACT_RT.uid) && e.at >= (bankSavedAt.get(id) || 0))
        .map(([id]) => id)
    );

    const out = {
      bank,
      bankFound,
      unsyncedIds,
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

// @split-body-end
export { ARTIFACT_RT, artifactToastHandler, setArtifactToastHandler, artifactToast, notifyArtifactRt, isArtifactSandbox, useClaudeCapability, startArtifactRuntime, legacyAnchorDownload, DOWNLOAD_ERROR_MESSAGES, saveBlobFile, dbSync, isDbSyncKey, toDbId, dbStateColl, dbBankColl, dbStateDocId, DB_BANK_MARKER, DB_ERROR_MESSAGES, reportDbError, loadUnsyncedBank, saveUnsyncedBank, markBankUnsynced, clearBankUnsynced, writeBankToDb, writeStateKeyToDb, flushDbKey, artifactDbPersist, hydrateArtifactDb, ArtifactStatusChip, toSafeFileName, sanitizeInputText, copyTextSafe }; // @split-export
