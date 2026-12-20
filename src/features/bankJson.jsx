import { toSafeFileName } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
/* ──────────────────────────────────────────────
   문항 JSON 내보내기·불러오기
   - 내보내기: { format, version, exportedAt, scope, folders, items }
   - 불러오기: 위 형식 + 예전 백업(문항 배열만 있는 파일) 모두 허용
   - 같은 id는 건너뛰고, 보관 한도를 넘으면 오래된 문항부터 제외
   ────────────────────────────────────────────── */
const BANK_JSON_FORMAT = "csat-item-bank";
const BANK_JSON_VERSION = 1;
const BANK_JSON_MAX_BYTES = 30 * 1024 * 1024;

function buildBankJsonExport({ items = [], folders = [], scope = "all" } = {}) {
  const usedFolders = [...new Set([...folders, ...items.map((it) => it.folder || "기본 보관함")])];
  return {
    format: BANK_JSON_FORMAT,
    version: BANK_JSON_VERSION,
    exportedAt: new Date().toISOString(),
    scope,
    count: items.length,
    folders: usedFolders,
    items,
  };
}

function bankJsonFileName(scope = "all") {
  const label = scope === "all" ? "전체" : toSafeFileName(String(scope)) || "폴더";
  return `CSAT_문항_${label}_${new Date().toISOString().slice(0, 10)}.json`;
}

function normalizeImportedItem(raw, idx) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!raw.result || typeof raw.result !== "object" || Array.isArray(raw.result)) return null;
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 120)
      : `q_import_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
  const folder = typeof raw.folder === "string" && raw.folder.trim() ? raw.folder.trim().slice(0, 30) : "기본 보관함";
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === "string").map((t) => t.slice(0, 30)).slice(0, 20) : [];
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now();
  return {
    ...raw,
    id,
    folder,
    tags,
    createdAt,
    passage: typeof raw.passage === "string" ? raw.passage : raw.result.modified_passage || "",
  };
}

function parseBankJsonText(text) {
  if (typeof text !== "string" || !text.trim()) return { error: "빈 파일입니다." };
  if (text.length > BANK_JSON_MAX_BYTES) return { error: "파일이 너무 큽니다(30MB 초과)." };
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { error: "JSON 형식이 아닙니다. 이 앱에서 저장한 .json 파일인지 확인해 주세요." };
  }
  let rawItems;
  let rawFolders = [];
  if (Array.isArray(data)) rawItems = data;
  else if (data && typeof data === "object" && Array.isArray(data.items)) {
    if (data.format && data.format !== BANK_JSON_FORMAT) return { error: "CSAT 문항 파일이 아닙니다." };
    rawItems = data.items;
    rawFolders = Array.isArray(data.folders) ? data.folders : [];
  } else return { error: "문항 목록을 찾지 못했습니다." };

  const items = [];
  let invalid = 0;
  rawItems.forEach((raw, i) => {
    const it = normalizeImportedItem(raw, i);
    if (it) items.push(it);
    else invalid += 1;
  });
  if (items.length === 0) return { error: invalid ? `불러올 수 있는 문항이 없습니다(형식 오류 ${invalid}건).` : "파일에 문항이 없습니다." };
  const folders = [
    ...new Set([
      ...rawFolders.filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim().slice(0, 30)),
      ...items.map((it) => it.folder),
    ]),
  ];
  return { items, folders, invalid };
}

function mergeBankItems(existing = [], incoming = [], max = Infinity) {
  const seen = new Set(existing.map((x) => x.id));
  const fresh = [];
  let skipped = 0;
  incoming.forEach((it) => {
    if (seen.has(it.id)) skipped += 1;
    else {
      seen.add(it.id);
      fresh.push(it);
    }
  });
  const combined = [...fresh, ...existing].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const next = combined.slice(0, max);
  return { next, added: fresh.length, skipped, overflow: Math.max(0, combined.length - next.length) };
}

function describeImportResult({ added, skipped, overflow }, invalid = 0) {
  const parts = [`${added}문항을 불러왔습니다`];
  if (skipped) parts.push(`이미 있는 ${skipped}문항은 건너뜀`);
  if (invalid) parts.push(`형식 오류 ${invalid}건 제외`);
  if (overflow) parts.push(`보관 한도를 넘은 오래된 ${overflow}문항 제외`);
  return parts.join(" · ") + ".";
}

function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("파일을 읽지 못했습니다."));
    reader.readAsText(file);
  });
}
// @split-body-end
export { BANK_JSON_FORMAT, BANK_JSON_VERSION, buildBankJsonExport, bankJsonFileName, parseBankJsonText, mergeBankItems, describeImportResult, readTextFile }; // @split-export
