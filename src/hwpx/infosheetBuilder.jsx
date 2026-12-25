import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { inflateGzipBase64, packZipStored } from "./basicHwpx.jsx"; // @split-import
import { HWPX_INFOSHEET_KIT } from "./infosheetKit.jsx"; // @split-import
// @split-body-start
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
    isSetRowSpan(c(tr)[7], 1); // 견본 행은 여러 행에 걸친 병합 셀이라 한 행으로 줄인다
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

// @split-body-end
export { IS_HP, IS_BF, isNum, isLevel, isSetCellText, isCellText, isCheckGrid, validateInfosheetSpec, buildInfosheetHwpxBlob }; // @split-export
