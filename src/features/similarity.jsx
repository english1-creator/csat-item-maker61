import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { CIRCLE_NUMS, resolveAnswerIndex } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { SIMILAR_PASSAGE_THRESHOLD, SIMILAR_TARGET_THRESHOLD, simFingerprintCache, normalizeForSimilarity, shingleSet, jaccard, itemTargetText, similarityFingerprint, compareItemsForSimilarity, buildSimilarityIndex, findCartSimilarities, CartSimilarityNotice, SimilarityBadge }; // @split-export
