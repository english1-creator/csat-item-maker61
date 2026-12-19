import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { artifactDbPersist, dbSync, isDbSyncKey } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { safeLoadStorage, safeSaveStorage, BANK_MAX_ITEMS, compactBankItemForStorage, compactQueueItemForStorage }; // @split-export
