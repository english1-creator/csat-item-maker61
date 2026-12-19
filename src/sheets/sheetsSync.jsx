import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { STEM_PRESETS } from "../config/stemPresets.jsx"; // @split-import
import { GAS_URL_STORAGE_KEY, parseTagList } from "../config/storageKeys.jsx"; // @split-import
import { isArtifactSandbox, sanitizeInputText } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { loadGasWebhookUrl, saveGasWebhookUrl, escapeCsvCell, escapeTsvCell, SHEET_EXPORT_HEADERS, flattenBankItemToRow, buildCsvFromBankItems, buildTsvFromBankItems, validateGasWebhookUrl, serializeItemForSheetSync, reconstructItemFromSheetRow, callGasWebhook, GAS_FOLDER_SYNC_CODE }; // @split-export
