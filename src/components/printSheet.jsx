import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { CIRCLE_NUMS, formatStemWithPoints, getEffectivePoints, splitPassageAndFootnotes, stripLeadingChoicePrefix } from "../data/samplePassages.jsx"; // @split-import
// @split-body-start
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

// @split-body-end
export { loadedScriptCache, loadExternalScript, estimateMixedTextLines, splitIntoSafeSentences, buildQuestionFlowBlocks, trySplitPassageBlock, paginateExamItems, renderPaperPassageInline, PaperFlowBlock, ExamA4PagesView, buildStandalonePrintHtml }; // @split-export
