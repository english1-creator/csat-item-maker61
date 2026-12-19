import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { getEffectivePoints, resolveAnswerIndex, splitPassageAndFootnotes, stripLeadingChoicePrefix } from "../data/samplePassages.jsx"; // @split-import
import { flattenPassageBody, inflateGzipBase64, packZipStored } from "./basicHwpx.jsx"; // @split-import
import { HWPX_WONANJI_KITS } from "./wonanjiKits.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { WJ_HP, WJ_CIRCLES, WJ_ORDER_COMBOS, WONANJI_PREF_STORAGE_KEY, WONANJI_META_FIELDS, wjGunzipBytes, wjCleanText, wjKids, wjFirst, wjEl, wjRenumberIds, wjClone, wjMakeRun, wjRunCharPrs, wjClearRuns, wjSetText, wjSetMixed, wjMarkAnswer, wjSetCandidates, wjHighlightSubstring, wjCellP, wjSetCell, wjReplaceTexts, wjPassageSegments, wjParseAbPairs, wjSplitByCircleBraces, wjParseUnderlineCandidates, wjPlainStemAndGloss, WJ_INDENT, wjBuildItemBlock, wjHeaderPairs, wonanjiMissingMeta, buildWonanjiHwpxBlob }; // @split-export
