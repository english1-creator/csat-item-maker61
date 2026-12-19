import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { sanitizeInputText } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { BANK_STORAGE_KEY, CART_STORAGE_KEY, DRAFT_STORAGE_KEY, UI_PREF_STORAGE_KEY, FOLDERS_STORAGE_KEY, QUEUE_STORAGE_KEY, GAS_URL_STORAGE_KEY, GAS_SYNC_PREF_STORAGE_KEY, DEFAULT_FOLDERS, parseTagList }; // @split-export
