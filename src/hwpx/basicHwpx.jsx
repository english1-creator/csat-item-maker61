import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { CIRCLE_NUMS, formatStemWithPoints, getEffectivePoints, resolveAnswerIndex, splitPassageAndFootnotes, stripLeadingChoicePrefix } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { HWPX_HEADER_GZ_B64, HWPX_STYLE, HWPX_PAPERS, HWPX_NS, escapeHwpxText, buildHwpxRun, buildHwpxPara, buildHwpxMarkedRuns, buildHwpxSummaryRuns, flattenPassageBody, buildHwpxItemParas, buildHwpxAnswerKeyParas, buildHwpxSecPr, buildHwpxPageFrameRuns, buildHwpxSectionXml, buildHwpxContentHpf, HWPX_STATIC_FILES, inflateGzipBase64, CRC32_TABLE, computeCrc32, packZipStored, wrapHwpxInZip, buildExamHwpxBlob }; // @split-export
