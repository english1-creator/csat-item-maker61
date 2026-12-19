import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ExamA4PagesView, buildStandalonePrintHtml, loadExternalScript, paginateExamItems } from "./printSheet.jsx"; // @split-import
import { STEM_PRESETS, TYPE_META } from "../config/stemPresets.jsx"; // @split-import
import { DEFAULT_FOLDERS, parseTagList } from "../config/storageKeys.jsx"; // @split-import
import { CIRCLE_MARKER_TYPES, CIRCLE_NUMS, buildDifficultyCalibratedCartPoints, evaluateQuestionDifficulty, formatItemToText, formatStemWithPoints, getEffectivePoints, isItemAnswerRelocatable, resolveAnswerIndex } from "../data/samplePassages.jsx"; // @split-import
import { AnswerLayoutControls, EXAM_FORM_STORAGE_KEY, buildBalancedLayout, buildFormBItems } from "../features/answerLayout.jsx"; // @split-import
import { AnswerSheetsPanel } from "../features/answerSheets.jsx"; // @split-import
import { BlueprintPanel } from "../features/blueprint.jsx"; // @split-import
import { FieldStatBadge, FieldStatsPanel } from "../features/fieldStats.jsx"; // @split-import
import { CartSimilarityNotice, SimilarityBadge, buildSimilarityIndex } from "../features/similarity.jsx"; // @split-import
import { HWPX_PAPERS, buildExamHwpxBlob, wrapHwpxInZip } from "../hwpx/basicHwpx.jsx"; // @split-import
import { WONANJI_META_FIELDS, WONANJI_PREF_STORAGE_KEY, buildWonanjiHwpxBlob, wonanjiMissingMeta } from "../hwpx/wonanjiBuilder.jsx"; // @split-import
import { HWPX_WONANJI_KITS } from "../hwpx/wonanjiKits.jsx"; // @split-import
import { copyTextSafe, sanitizeInputText, saveBlobFile, toSafeFileName } from "../runtime/artifactBridge.jsx"; // @split-import
import { GAS_FOLDER_SYNC_CODE, buildCsvFromBankItems, buildTsvFromBankItems } from "../sheets/sheetsSync.jsx"; // @split-import
import { safeLoadStorage, safeSaveStorage } from "../utils/storage.jsx"; // @split-import
// @split-body-start
function QuestionBankModal({
  isOpen,
  initialTab = "history",
  onClose,
  bank,
  folders = DEFAULT_FOLDERS,
  onCreateFolder,
  onDeleteFolder,
  onUpdateBankItemMeta,
  onRecordFieldStats,
  onAddMultipleToCart,
  cartIds,
  examTitle: examTitleBase,
  onChangeExamTitle,
  includeSolutionInExam,
  onToggleIncludeSolution,
  continuousColumnFlow = true,
  onToggleContinuousColumnFlow,
  gasWebhookUrl = "",
  onSaveGasWebhookUrl,
  gasAutoSync = false,
  onToggleGasAutoSync,
  isSyncingSheets = false,
  sheetSyncInfo = null,
  onPingGoogleSheets,
  onPushFolderToSheets,
  onPullFolderFromSheets,
  onToggleCart,
  onMoveCartItem,
  onClearCart,
  onDeleteBankItem,
  onClearBank,
  onImportBankJson,
  onLoadItemToEditor,
  onBatchUpdateBankItems,
  showToast,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [selectedFolder, setSelectedFolder] = useState("all");
  const [selectedTag, setSelectedTag] = useState("all");
  const [showFolderInput, setShowFolderInput] = useState(false);
  const [newFolderDraft, setNewFolderDraft] = useState("");
  const [editingMetaId, setEditingMetaId] = useState(null);
  const [editFolderDraft, setEditFolderDraft] = useState("기본 보관함");
  const [editTagsDraft, setEditTagsDraft] = useState("");
  const [confirmClearBank, setConfirmClearBank] = useState(false);
  const [cartSubView, setCartSubView] = useState("list");
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingHwpx, setIsExportingHwpx] = useState(false);
  const [hwpxPaper, setHwpxPaper] = useState("A4");
  const [hwpxTemplate, setHwpxTemplate] = useState(() => {
    const p = safeLoadStorage(WONANJI_PREF_STORAGE_KEY, {});
    return p && HWPX_WONANJI_KITS[p.template] ? p.template : "basic";
  });
  const [wonanjiMeta, setWonanjiMeta] = useState(() => {
    const p = safeLoadStorage(WONANJI_PREF_STORAGE_KEY, {});
    return p && typeof p.meta === "object" && p.meta ? { ...p.meta } : {};
  });
  useEffect(() => {
    safeSaveStorage(WONANJI_PREF_STORAGE_KEY, { template: hwpxTemplate, meta: wonanjiMeta });
  }, [hwpxTemplate, wonanjiMeta]);
  const similarityIndex = useMemo(() => (isOpen ? buildSimilarityIndex(bank || []) : null), [isOpen, bank]);
  const [pdfProgressText, setPdfProgressText] = useState("");
  const [urlDraft, setUrlDraft] = useState(gasWebhookUrl || "");
  const [sheetTargetFolder, setSheetTargetFolder] = useState("all");
  const [showGasCodeGuide, setShowGasCodeGuide] = useState(!gasWebhookUrl);
  const fileInputRef = useRef(null);
  const pdfStageRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setConfirmClearBank(false);
      setEditingMetaId(null);
      setUrlDraft(gasWebhookUrl || "");
    }
  }, [isOpen, initialTab, gasWebhookUrl]);

  const folderCounts = useMemo(() => {
    const counts = { all: bank.length };
    folders.forEach((f) => {
      counts[f] = 0;
    });
    bank.forEach((item) => {
      const f = item.folder || "기본 보관함";
      counts[f] = (counts[f] || 0) + 1;
    });
    return counts;
  }, [bank, folders]);

  const availableTags = useMemo(() => {
    const tagFreq = {};
    bank.forEach((item) => {
      if (selectedFolder !== "all" && (item.folder || "기본 보관함") !== selectedFolder) {
        return;
      }
      (item.tags || []).forEach((tg) => {
        tagFreq[tg] = (tagFreq[tg] || 0) + 1;
      });
    });
    return Object.entries(tagFreq)
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }));
  }, [bank, selectedFolder]);

  const baseCartItems = useMemo(
    () => cartIds.map((id) => bank.find((b) => b.id === id)).filter(Boolean),
    [cartIds, bank]
  );
  // B2: A형(문제 은행 원본) / B형(같은 문항, 선택지 순서만 다름 — 은행에는 저장하지 않음)
  const [examForm, setExamForm] = useState("A");
  const [formSeed, setFormSeed] = useState(() => {
    const s = safeLoadStorage(EXAM_FORM_STORAGE_KEY, {});
    return Number.isInteger(s?.seed) ? s.seed : 20261219;
  });
  const [balanceUndo, setBalanceUndo] = useState(null);
  useEffect(() => {
    safeSaveStorage(EXAM_FORM_STORAGE_KEY, { seed: formSeed });
  }, [formSeed]);
  const formBItems = useMemo(
    () => (examForm === "B" ? buildFormBItems(baseCartItems, formSeed) : null),
    [examForm, baseCartItems, formSeed]
  );
  const cartItems = examForm === "B" && formBItems ? formBItems : baseCartItems;
  const examTitle = examForm === "B" ? `${examTitleBase} (B형)` : examTitleBase;

  const paginatedPages = useMemo(
    () => paginateExamItems(cartItems, includeSolutionInExam, continuousColumnFlow),
    [cartItems, includeSolutionInExam, continuousColumnFlow]
  );

  const cartStats = useMemo(() => {
    const counts = [0, 0, 0, 0, 0];
    let maxStreak = 0;
    let curStreak = 0;
    let prevAns = -1;
    let threeCount = 0;
    let totalScore = 0;
    let movableCount = 0;

    cartItems.forEach((item) => {
      const pts = getEffectivePoints(item);
      if (pts === 3) threeCount += 1;
      totalScore += pts;

      if (isItemAnswerRelocatable(item)) movableCount += 1;

      const ansIdx = resolveAnswerIndex(item?.result?.options, item?.result?.answer);
      if (ansIdx >= 0 && ansIdx < 5) {
        counts[ansIdx] += 1;
        if (ansIdx === prevAns) {
          curStreak += 1;
        } else {
          curStreak = 1;
          prevAns = ansIdx;
        }
        if (curStreak > maxStreak) maxStreak = curStreak;
      }
    });

    const maxCount = Math.max(...counts);
    const minCount = Math.min(...counts);
    const isSkewed = cartItems.length >= 3 && (maxCount - minCount >= 2 || maxStreak >= 3);

    return {
      counts,
      maxStreak,
      isSkewed,
      threeCount,
      twoCount: cartItems.length - threeCount,
      totalScore,
      movableCount,
    };
  }, [cartItems]);

  if (!isOpen) return null;

  const handleBalanceAnswersClick = () => {
    if (!onBatchUpdateBankItems || baseCartItems.length === 0) return;
    if (examForm === "B") {
      showToast("균등 배분은 A형에서 합니다. B형은 A형을 바탕으로 자동으로 다시 섞입니다.");
      return;
    }
    const { updatedMap, movableTotal, counts, maxStreak } = buildBalancedLayout(baseCartItems);
    if (movableTotal === 0) {
      showToast(
        "장바구니 문항이 모두 지문 위치 고정형(어법·어휘·삽입·무관)이라 정답 번호를 이동할 수 없습니다."
      );
      return;
    }
    const changedIds = Object.keys(updatedMap);
    if (changedIds.length > 0) {
      const snapshot = {};
      changedIds.forEach((id) => {
        const orig = baseCartItems.find((it) => it.id === id);
        if (orig) snapshot[id] = orig;
      });
      setBalanceUndo(snapshot);
      onBatchUpdateBankItems(updatedMap);
    }
    const summaryStr = counts.map((c, i) => `${CIRCLE_NUMS[i]}${c}`).join(" · ");
    showToast(
      changedIds.length > 0
        ? `정답 번호 균등 배분 완료! (${changedIds.length}문항 조정 → ${summaryStr}, 최대 연속 ${maxStreak})`
        : `이미 균등 분포입니다 (${summaryStr}, 최대 연속 ${maxStreak})`
    );
  };

  const handleUndoBalance = () => {
    if (!balanceUndo || !onBatchUpdateBankItems) return;
    onBatchUpdateBankItems(balanceUndo);
    setBalanceUndo(null);
    showToast("균등 배분 전 배열로 되돌렸습니다.");
  };

  const handleAutoCalibratePointsClick = () => {
    if (!onBatchUpdateBankItems || cartItems.length === 0) return;
    const { updatedMap, threePointCount, totalPoints } =
      buildDifficultyCalibratedCartPoints(baseCartItems);
    if (Object.keys(updatedMap).length > 0) {
      onBatchUpdateBankItems(updatedMap);
    }
    showToast(
      `난이도 분석 배점 완료! 3점 ${threePointCount}문항 · 2점 ${
        cartItems.length - threePointCount
      }문항 (총 ${totalPoints}점)`
    );
  };

  const handleToggleCartItemPoint = (shownItem) => {
    const item = baseCartItems.find((it) => it.id === shownItem?.id) || shownItem;
    if (!onBatchUpdateBankItems || !item?.result) return;
    const curPts = getEffectivePoints(item);
    const nextPts = curPts === 3 ? 2 : 3;
    const diff = evaluateQuestionDifficulty(item.type, item.result, item.passage);
    onBatchUpdateBankItems({
      [item.id]: {
        ...item,
        result: {
          ...item.result,
          points: nextPts,
          difficulty_score: item.result.difficulty_score ?? diff.score,
          difficulty_reason: item.result.difficulty_reason ?? diff.reason,
        },
      },
    });
  };

  const filteredBank = bank.filter((item) => {
    const itemFolder = item.folder || "기본 보관함";
    if (selectedFolder !== "all" && itemFolder !== selectedFolder) return false;
    if (selectedTag !== "all" && !(item.tags || []).includes(selectedTag)) return false;
    if (filterType !== "all" && item.type !== filterType) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      item.result?.question?.toLowerCase().includes(q) ||
      item.result?.analysis?.topic?.toLowerCase().includes(q) ||
      (item.passage || "").toLowerCase().includes(q) ||
      itemFolder.toLowerCase().includes(q) ||
      (item.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  });

  const handleStartEditMeta = (item) => {
    if (editingMetaId === item.id) {
      setEditingMetaId(null);
      return;
    }
    setEditingMetaId(item.id);
    setEditFolderDraft(item.folder || "기본 보관함");
    setEditTagsDraft((item.tags || []).join(", "));
  };

  const handleSaveItemMeta = (itemId) => {
    if (onUpdateBankItemMeta) {
      onUpdateBankItemMeta(itemId, editFolderDraft || "기본 보관함", parseTagList(editTagsDraft));
    }
    setEditingMetaId(null);
  };

  const handleCreateNewFolderSubmit = () => {
    const clean = sanitizeInputText(newFolderDraft, 30).trim();
    if (!clean) return;
    if (onCreateFolder) onCreateFolder(clean);
    setSelectedFolder(clean);
    setNewFolderDraft("");
    setShowFolderInput(false);
  };

  const buildExamFullText = () => {
    if (cartItems.length === 0) return "";
    let txt = `==================================================\n`;
    txt += `  ${examTitle}\n`;
    txt += `  유형: ${includeSolutionInExam ? "교사용 해설지" : "학생용 문제지"} | 총 ${
      cartItems.length
    }문항 (총 ${cartStats.totalScore}점)\n`;
    txt += `==================================================\n\n`;
    cartItems.forEach((item, idx) => {
      txt += formatItemToText(item, idx + 1, includeSolutionInExam) + "\n";
    });
    if (!includeSolutionInExam) {
      txt += `\n==================================================\n[빠른 정답표 · 총 ${cartStats.totalScore}점]\n`;
      cartItems.forEach((item, idx) => {
        const pts = getEffectivePoints(item);
        txt += `${idx + 1}번: ${item.result?.answer || "-"}${pts === 3 ? " [3점]" : " (2점)"}\n`;
      });
    }
    return txt;
  };

  const downloadPrintableHtmlFallback = () => {
    const stageHtml = pdfStageRef.current?.innerHTML || "";
    if (!stageHtml) return;
    const fullHtml = buildStandalonePrintHtml(examTitle, stageHtml);
    saveBlobFile(
      new Blob([fullHtml], { type: "text/html;charset=utf-8" }),
      `${toSafeFileName(examTitle)}_2단시험지.html`,
      "인쇄용 2단 시험지(.html)를 저장했습니다. 파일을 열어 인쇄(PDF로 저장)하세요."
    );
  };

  const handleDownloadHwpx = async () => {
    if (cartItems.length === 0 || isExportingHwpx) return;
    const useWonanji = hwpxTemplate !== "basic";
    if (useWonanji) {
      const missing = wonanjiMissingMeta(wonanjiMeta);
      if (missing.length > 0) {
        showToast(`원안지에 들어갈 시험 정보를 입력해 주세요: ${missing.join(", ")}`);
        return;
      }
    }
    setIsExportingHwpx(true);
    try {
      let blob;
      let baseName;
      let label;
      let note = "";
      if (useWonanji) {
        const r = await buildWonanjiHwpxBlob({
          items: cartItems,
          templateKey: hwpxTemplate,
          meta: wonanjiMeta,
          markAnswers: includeSolutionInExam,
        });
        blob = r.blob;
        const suffix = includeSolutionInExam ? "원안지_정답표시" : "문제지";
        baseName = toSafeFileName(
          [wonanjiMeta.grade, wonanjiMeta.semester, wonanjiMeta.exam_name, wonanjiMeta.subject, examForm === "B" ? "B형" : "", suffix]
            .map((v) => String(v || "").trim())
            .filter(Boolean)
            .join("_")
        );
        label = includeSolutionInExam ? "원안지(정답 형광펜)" : "원안지 양식 문제지";
        const noChoice = r.kinds.filter((k) => k === "plain_no_choices").length;
        if (noChoice > 0) note = ` 선택지 줄이 없는 문항 ${noChoice}개는 한글에서 확인해 주세요.`;
      } else {
        blob = await buildExamHwpxBlob({
          items: cartItems,
          examTitle,
          includeSolution: includeSolutionInExam,
          paperKey: hwpxPaper,
        });
        const suffix = includeSolutionInExam ? "해설본" : "문제지";
        baseName = `${toSafeFileName(examTitle)}_${suffix}_${hwpxPaper}`;
        label = `2단 ${suffix}`;
      }
      await saveBlobFile(
        blob,
        `${baseName}.hwpx`,
        (r) =>
          (r.zipped
            ? `한글 ${label} ${cartItems.length}문항을 압축 파일(.zip)로 저장했습니다. 압축을 풀면 나오는 .hwpx 파일을 한글에서 여세요.`
            : `한글(.hwpx) ${label} ${cartItems.length}문항을 저장했습니다. 한글에서 열어 확인하세요.`) + note,
        {
          onRejectedExtension: async () => ({
            blob: await wrapHwpxInZip(blob, `${baseName}.hwpx`),
            fileName: `${baseName}_한글파일.zip`,
          }),
        }
      );
    } catch (err) {
      showToast(`HWPX 생성 실패: ${err.message || "다시 시도해 주세요."}`);
    } finally {
      setIsExportingHwpx(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (cartItems.length === 0 || isExportingPdf) return;
    setCartSubView("paper");
    setIsExportingPdf(true);
    setPdfProgressText("PDF 엔진 준비 중...");

    try {
      await Promise.all([
        loadExternalScript(
          "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"
        ),
        loadExternalScript(
          "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"
        ),
      ]);

      if (document.fonts?.ready) {
        await document.fonts.ready;
      }
      await new Promise((r) => setTimeout(r, 120));

      const stageEl = pdfStageRef.current;
      const pageNodes = stageEl ? Array.from(stageEl.querySelectorAll(".csat-a4-page")) : [];
      if (!pageNodes.length || !window.html2canvas || !window.jspdf?.jsPDF) {
        throw new Error("PDF 렌더링 요소를 초기화하지 못했습니다.");
      }

      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({
        orientation: "portrait",
        unit: "mm",
        format: "a4",
        compress: true,
      });

      const pageWidthMm = 210;
      const pageHeightMm = 297;

      for (let i = 0; i < pageNodes.length; i++) {
        setPdfProgressText(`PDF 생성 중 (${i + 1}/${pageNodes.length})`);
        const canvas = await window.html2canvas(pageNodes[i], {
          scale: 2,
          useCORS: true,
          backgroundColor: "#ffffff",
          logging: false,
          scrollX: 0,
          scrollY: 0,
          onclone: (clonedDoc) => {
            const clonedStage = clonedDoc.getElementById("csat-pdf-render-stage");
            if (clonedStage) {
              clonedStage.style.position = "static";
              clonedStage.style.left = "0";
              clonedStage.style.top = "0";
            }
          },
        });

        const imgData = canvas.toDataURL("image/jpeg", 0.95);
        if (i > 0) pdf.addPage("a4", "portrait");

        let renderW = pageWidthMm;
        let renderH = (canvas.height * renderW) / canvas.width;
        let offsetX = 0;
        if (renderH > pageHeightMm) {
          renderH = pageHeightMm;
          renderW = (canvas.width * renderH) / canvas.height;
          offsetX = (pageWidthMm - renderW) / 2;
        }

        pdf.addImage(imgData, "JPEG", offsetX, 0, renderW, renderH, undefined, "FAST");
      }

      await saveBlobFile(
        pdf.output("blob"),
        `${toSafeFileName(examTitle, "CSAT_영어_실전모의고사")}.pdf`,
        `A4 2단 시험지 PDF(${pageNodes.length}쪽)를 저장했습니다.`
      );
    } catch {
      downloadPrintableHtmlFallback();
    } finally {
      setIsExportingPdf(false);
      setPdfProgressText("");
    }
  };

  const handleOpenPrintSheet = () => {
    if (cartItems.length === 0) return;
    setCartSubView("paper");
    handleDownloadPdf();
  };

  const handleExportBackupJson = () => {
    if (bank.length === 0) {
      showToast("백업할 문항이 없습니다.");
      return;
    }
    saveBlobFile(
      new Blob([JSON.stringify(bank, null, 2)], { type: "application/json;charset=utf-8" }),
      `CSAT_문제은행백업_${new Date().toISOString().slice(0, 10)}.json`,
      "문제 은행 JSON 백업 파일이 저장되었습니다."
    );
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!Array.isArray(parsed)) throw new Error("잘못된 형식");
        onImportBankJson(parsed);
      } catch {
        showToast("올바른 문제 은행 백업(.json) 파일이 아닙니다.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bank-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/85 backdrop-blur-sm"
      onClick={onClose}
    >
      {cartItems.length > 0 && (
        <div
          id="csat-pdf-render-stage"
          ref={pdfStageRef}
          aria-hidden="true"
          style={{
            position: "fixed",
            left: "-10000px",
            top: 0,
            width: "794px",
            backgroundColor: "#ffffff",
            pointerEvents: "none",
            zIndex: -1,
          }}
        >
          <ExamA4PagesView
            pages={paginatedPages}
            examTitle={examTitle}
            includeSolution={includeSolutionInExam}
            allItems={cartItems}
            fixedA4Width={true}
          />
        </div>
      )}

      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl overflow-hidden bg-slate-900 border border-purple-500/35 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 bg-slate-950 border-b border-slate-800">
          <div>
            <h2 id="bank-modal-title" className="text-base sm:text-lg font-extrabold text-white m-0">
              🗄️ 로컬 문제 은행 · 구글 시트 폴더 연동 & 2단 시험지 빌더
            </h2>
            <p className="text-xs text-slate-400 m-0">
              보관 폴더 ↔ 구글 시트 탭 1:1 동기화 · JSON/CSV 백업 · 연속 다단 A4 2단 시험지 PDF 인쇄
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("history")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                activeTab === "history" ? "bg-purple-600 text-white" : "bg-slate-800 text-slate-300"
              }`}
            >
              📚 전체 보관함 ({bank.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("sheets")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer flex items-center gap-1.5 ${
                activeTab === "sheets"
                  ? "bg-emerald-500 text-slate-950"
                  : "bg-slate-800 text-emerald-300 border border-emerald-500/30"
              }`}
            >
              <span>📊 구글 시트 연동</span>
              {gasWebhookUrl && (
                <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("cart")}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                activeTab === "cart" ? "bg-amber-400 text-slate-950" : "bg-slate-800 text-amber-300"
              }`}
            >
              🛒 시험지 장바구니 ({cartItems.length})
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="문제 은행 닫기"
              className="w-9 h-9 rounded-xl bg-slate-800 text-slate-300 hover:text-white font-bold cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === "sheets" ? (
            <div className="space-y-4">
              <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-emerald-950/40 via-slate-950 to-slate-900 border border-emerald-500/35 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-lg">📊</span>
                      <h3 className="m-0 text-sm sm:text-base font-black text-emerald-200">
                        보관 폴더 ↔ 구글 스프레드시트(시트 탭) 1:1 클라우드 연동
                      </h3>
                    </div>
                    <p className="text-xs text-slate-300 m-0 mt-1 leading-relaxed">
                      앱의 각 <strong>보관 폴더</strong>(예: <code>1학기 정기고사</code>, <code>모의고사 변형</code>)가 구글 스프레드시트 하단의 <strong>개별 시트 탭(Sheet Tab)</strong>으로 자동 생성되어 문항이 깔끔하게 정리됩니다. 구글 시트 셀에서 직접 발문·선지·배점·해설을 수정한 뒤 다시 앱으로 불러오는 양방향 협업을 지원합니다.
                    </p>
                    <p className="text-xs text-amber-300 m-0 mt-1 leading-relaxed">
                      ⚠️ Claude 아티팩트 버전에서는 외부 서버(Apps Script) 연결이 보안상 차단됩니다. 아래 <strong>'바로 쓰는 내보내기'(복사·CSV)</strong>만 사용할 수 있습니다.
                    </p>
                  </div>
                  {sheetSyncInfo?.spreadsheetName && (
                    <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40">
                      🟢 연결됨: {sheetSyncInfo.spreadsheetName}
                    </span>
                  )}
                </div>

                <div className="space-y-2 pt-2">
                  <label
                    htmlFor="gas-webhook-input"
                    className="block text-xs font-extrabold text-emerald-300"
                  >
                    Google Apps Script 웹 앱 URL (.../exec)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="gas-webhook-input"
                      type="url"
                      value={urlDraft}
                      onChange={(e) => setUrlDraft(e.target.value)}
                      placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                      className="flex-1 px-3.5 py-2.5 rounded-xl text-xs bg-slate-950 border border-slate-700 focus:border-emerald-400 text-white font-mono outline-none"
                    />
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isSyncingSheets}
                        onClick={() => {
                          if (onSaveGasWebhookUrl) onSaveGasWebhookUrl(urlDraft);
                          if (onPingGoogleSheets) onPingGoogleSheets(urlDraft);
                        }}
                        className="px-4 py-2.5 rounded-xl text-xs font-extrabold bg-emerald-500 hover:bg-emerald-400 text-slate-950 disabled:opacity-40 cursor-pointer shadow"
                      >
                        {isSyncingSheets ? "⏳ 확인 중..." : "🔌 URL 저장 & 연결 확인"}
                      </button>
                      {gasWebhookUrl && (
                        <button
                          type="button"
                          disabled={isSyncingSheets}
                          onClick={() => {
                            setUrlDraft("");
                            if (onSaveGasWebhookUrl) onSaveGasWebhookUrl("");
                            showToast("구글 시트 웹앱 URL 연결을 해제했습니다.");
                          }}
                          className="px-3 py-2.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 hover:text-rose-300 cursor-pointer"
                        >
                          연결 해제
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(gasAutoSync)}
                      onChange={() => onToggleGasAutoSync && onToggleGasAutoSync()}
                      className="accent-emerald-400 w-4 h-4"
                    />
                    <span>⚡ 새 문항 출제 완료 시 현재 보관 폴더의 구글 시트 탭에 자동 기록</span>
                  </label>

                  {sheetSyncInfo?.lastSyncedAt && (
                    <span className="text-[11px] text-slate-400 font-mono">
                      최근 동기화: {sheetSyncInfo.lastSyncedAt}
                    </span>
                  )}
                </div>

                {Array.isArray(sheetSyncInfo?.tabs) && sheetSyncInfo.tabs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] font-extrabold text-emerald-300">
                      구글 시트 내 폴더 탭 현황:
                    </span>
                    {sheetSyncInfo.tabs.map((tb) => (
                      <span
                        key={tb.name}
                        className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-900 text-emerald-200 border border-emerald-500/30"
                      >
                        📁 {tb.name} ({tb.count}문항)
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 양방향 폴더 동기화 실행 패널 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="text-xs font-extrabold text-cyan-300">
                    ☁️ 양방향 클라우드 폴더 동기화 (Apps Script 웹앱)
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400 shrink-0">대상 폴더:</span>
                    <select
                      value={sheetTargetFolder}
                      onChange={(e) => setSheetTargetFolder(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-xl text-xs font-bold bg-slate-900 border border-slate-700 text-white cursor-pointer"
                    >
                      <option value="all">
                        전체 보관 폴더 ({folders.length}개 폴더 → 각 시트 탭 자동 생성)
                      </option>
                      {folders.map((fname) => (
                        <option key={fname} value={fname}>
                          📁 {fname} ({folderCounts[fname] || 0}문항)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isSyncingSheets || !urlDraft.trim()}
                      onClick={() => {
                        if (urlDraft.trim() !== gasWebhookUrl && onSaveGasWebhookUrl) {
                          onSaveGasWebhookUrl(urlDraft);
                        }
                        if (onPushFolderToSheets) {
                          onPushFolderToSheets(sheetTargetFolder, urlDraft);
                        }
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
                    >
                      ☁️ 구글 시트로 내보내기 (앱 → 시트)
                    </button>
                    <button
                      type="button"
                      disabled={isSyncingSheets || !urlDraft.trim()}
                      onClick={() => {
                        if (urlDraft.trim() !== gasWebhookUrl && onSaveGasWebhookUrl) {
                          onSaveGasWebhookUrl(urlDraft);
                        }
                        if (onPullFolderFromSheets) {
                          onPullFolderFromSheets(sheetTargetFolder, urlDraft);
                        }
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                    >
                      📥 구글 시트에서 불러오기 (시트 → 앱)
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 m-0 leading-relaxed">
                    • <strong>내보내기</strong>: 문항ID 기준으로 기존 행은 업데이트하고 새 문항만 추가합니다(중복 방지).<br />
                    • <strong>불러오기</strong>: 시트의 모든 폴더 탭과 셀에서 직접 수정한 발문·선지·배점·해설을 앱 보관함에 즉시 반영합니다.
                  </p>
                </div>

                {/* 무설치 즉시 호환: TSV 복사 & UTF-8 CSV 다운로드 */}
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="text-xs font-extrabold text-amber-300">
                      ⚡ URL 설정 없이 바로 쓰는 구글 시트·엑셀 내보내기
                    </div>
                    <p className="text-[11px] text-slate-400 m-0 leading-relaxed">
                      웹앱 배포 전에도 선택한 폴더({sheetTargetFolder === "all" ? `전체 ${bank.length}문항` : `'${sheetTargetFolder}' ${folderCounts[sheetTargetFolder] || 0}문항`})를 클립보드로 복사해 빈 구글 시트(<code>sheets.new</code>)의 <strong>A1 셀에 그대로 붙여넣기(Ctrl+V)</strong> 하거나 CSV 파일로 내려받을 수 있습니다.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const targetItems =
                          sheetTargetFolder === "all"
                            ? bank
                            : bank.filter((b) => (b.folder || "기본 보관함") === sheetTargetFolder);
                        if (targetItems.length === 0) {
                          showToast("선택한 폴더에 내보낼 문항이 없습니다.");
                          return;
                        }
                        if (copyTextSafe(buildTsvFromBankItems(targetItems))) {
                          showToast(
                            `${targetItems.length}문항이 시트 표 형식으로 복사되었습니다! 구글 시트 A1 셀에 Ctrl+V 해보세요.`
                          );
                        }
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-slate-800 text-amber-200 border border-amber-400/35 hover:bg-slate-700 cursor-pointer"
                    >
                      📋 구글 시트 붙여넣기용 복사
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const targetItems =
                          sheetTargetFolder === "all"
                            ? bank
                            : bank.filter((b) => (b.folder || "기본 보관함") === sheetTargetFolder);
                        if (targetItems.length === 0) {
                          showToast("선택한 폴더에 내보낼 문항이 없습니다.");
                          return;
                        }
                        const label = sheetTargetFolder === "all" ? "전체폴더" : sheetTargetFolder;
                        saveBlobFile(
                          new Blob([buildCsvFromBankItems(targetItems)], { type: "text/csv;charset=utf-8" }),
                          `CSAT_폴더_${toSafeFileName(label)}_${new Date().toISOString().slice(0, 10)}.csv`,
                          `'${label}' 구글 시트·엑셀 호환 .CSV 파일이 저장되었습니다.`
                        );
                      }}
                      className="py-2.5 px-3 rounded-xl text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 cursor-pointer"
                    >
                      💾 폴더 .CSV 파일 다운로드
                    </button>
                  </div>
                </div>
              </div>

              {/* 1분 완성 Apps Script 코드 복사 도우미 */}
              <div className="p-4 rounded-2xl bg-slate-950 border border-indigo-500/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGasCodeGuide((v) => !v)}
                    className="text-xs sm:text-sm font-extrabold text-indigo-300 flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>📜 1분 완성! 내 구글 시트에 폴더 연동 스크립트 설치하는 법</span>
                    <span>{showGasCodeGuide ? "▴" : "▾"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (copyTextSafe(GAS_FOLDER_SYNC_CODE)) {
                        showToast("Google Apps Script 코드가 복사되었습니다! Apps Script 편집기에 붙여넣으세요.");
                      }
                    }}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                  >
                    📋 Apps Script 코드 원클릭 복사
                  </button>
                </div>

                {showGasCodeGuide && (
                  <div className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
                    <ol className="list-decimal list-inside space-y-1 m-0 pl-1">
                      <li>
                        연동할 새 구글 스프레드시트를 열고 상단 메뉴에서{" "}
                        <strong className="text-white">[확장 프로그램] → [Apps Script]</strong>를 클릭합니다.
                      </li>
                      <li>
                        열린 편집기의 기존 코드를 지우고 우측 상단{" "}
                        <strong className="text-indigo-300">[📋 Apps Script 코드 원클릭 복사]</strong>{" "}
                        버튼을 눌러 붙여넣은 뒤 저장(<code>Ctrl+S</code>)합니다.
                      </li>
                      <li>
                        우측 상단 <strong className="text-white">[배포] → [새 배포]</strong> 클릭 → 유형 선택(톱니바퀴):{" "}
                        <strong className="text-emerald-300">[웹 앱]</strong>, 액세스 권한:{" "}
                        <strong className="text-amber-300">[모든 사용자(Anyone)]</strong> 선택 후 배포합니다.
                      </li>
                      <li>
                        발급된 <code>https://script.google.com/macros/s/.../exec</code> 주소를 복사해 위 입력창에 넣고{" "}
                        <strong className="text-emerald-300">[🔌 URL 저장 & 연결 확인]</strong>을 누르면 보관 폴더가 시트 탭과 연결됩니다!
                      </li>
                    </ol>
                    <pre className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-300 font-mono max-h-48 overflow-y-auto whitespace-pre-wrap">
                      {GAS_FOLDER_SYNC_CODE}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          ) : activeTab === "history" ? (
            <div>
              {/* 폴더 관리 및 분류 탭 바 */}
              <div className="p-3.5 rounded-xl mb-3 bg-slate-950/90 border border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-purple-300">
                    📁 시험지·단원별 폴더 분류
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isSyncingSheets}
                      onClick={() => {
                        if (!gasWebhookUrl) {
                          setActiveTab("sheets");
                          showToast("구글 시트 웹앱 URL을 먼저 설정해 주세요.");
                          return;
                        }
                        if (onPushFolderToSheets) {
                          onPushFolderToSheets(selectedFolder);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/30 cursor-pointer"
                    >
                      {isSyncingSheets
                        ? "⏳ 시트 동기화 중..."
                        : selectedFolder === "all"
                        ? "☁️ 전체 폴더 구글시트 전송"
                        : `☁️ '${selectedFolder}' 시트 탭 전송`}
                    </button>
                    {selectedFolder !== "all" &&
                      selectedFolder !== "기본 보관함" &&
                      onDeleteFolder && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = selectedFolder;
                            setSelectedFolder("all");
                            onDeleteFolder(target);
                          }}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
                        >
                          🗑️ '{selectedFolder}' 폴더 삭제
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => setShowFolderInput((v) => !v)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 cursor-pointer"
                    >
                      + 새 폴더 만들기
                    </button>
                  </div>
                </div>

                {showFolderInput && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={newFolderDraft}
                      onChange={(e) => setNewFolderDraft(e.target.value)}
                      placeholder="예: 26년 1학기 기말고사, 수능특강 5강..."
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCreateNewFolderSubmit();
                      }}
                      className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-slate-900 border border-purple-400/50 text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleCreateNewFolderSubmit}
                      className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                    >
                      폴더 추가
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFolder("all");
                      setSelectedTag("all");
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-extrabold border transition cursor-pointer ${
                      selectedFolder === "all"
                        ? "bg-purple-600 text-white border-purple-400"
                        : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600"
                    }`}
                  >
                    전체 보관함 ({folderCounts.all || 0})
                  </button>
                  {folders.map((fname) => (
                    <button
                      key={fname}
                      type="button"
                      onClick={() => {
                        setSelectedFolder(fname);
                        setSelectedTag("all");
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                        selectedFolder === fname
                          ? "bg-purple-500/25 text-purple-200 border-purple-400"
                          : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600"
                      }`}
                    >
                      📁 {fname} ({folderCounts[fname] || 0})
                    </button>
                  ))}
                </div>

                {availableTags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/80">
                    <span className="text-[11px] font-extrabold text-cyan-300 mr-1">🏷️ 출처·태그:</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTag("all")}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold border cursor-pointer ${
                        selectedTag === "all"
                          ? "bg-cyan-500/25 text-cyan-200 border-cyan-400"
                          : "bg-slate-900 text-slate-400 border-slate-800"
                      }`}
                    >
                      전체 태그
                    </button>
                    {availableTags.slice(0, 18).map(({ tag, count }) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setSelectedTag((prev) => (prev === tag ? "all" : tag))}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold border cursor-pointer ${
                          selectedTag === tag
                            ? "bg-cyan-500/25 text-cyan-200 border-cyan-400"
                            : "bg-slate-900 text-slate-300 border-slate-800 hover:border-cyan-500/40"
                        }`}
                      >
                        #{tag} ({count})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="주제, 발문, 태그, 지문 영어 단어 검색..."
                    aria-label="보관함 문항 검색"
                    className="flex-1 px-3.5 py-2 rounded-xl text-xs bg-slate-950 border border-slate-700 text-white"
                  />
                  <select
                    value={filterType}
                    onChange={(e) => setFilterType(e.target.value)}
                    aria-label="유형별 필터"
                    className="px-3 py-2 rounded-xl text-xs bg-slate-950 border border-slate-700 text-white cursor-pointer"
                  >
                    <option value="all">전체 유형 ({filteredBank.length})</option>
                    {STEM_PRESETS.filter((p) => p.type !== "custom").map((p) => (
                      <option key={p.type} value={p.type}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap gap-2">
                  {filteredBank.length > 0 && onAddMultipleToCart && (
                    <button
                      type="button"
                      onClick={() => onAddMultipleToCart(filteredBank.map((x) => x.id))}
                      className="px-3 py-2 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 hover:bg-amber-500/30 cursor-pointer"
                    >
                      🛒 필터 문항 일괄 담기 ({filteredBank.length})
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                  >
                    📂 백업 불러오기
                  </button>
                  <button
                    type="button"
                    onClick={handleExportBackupJson}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-blue-500/20 text-blue-200 border border-blue-400/35 cursor-pointer"
                  >
                    💾 JSON 파일 백업
                  </button>
                  {bank.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!confirmClearBank) setConfirmClearBank(true);
                        else {
                          onClearBank();
                          setConfirmClearBank(false);
                        }
                      }}
                      className="px-3 py-2 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 cursor-pointer"
                    >
                      {confirmClearBank ? "⚠️ 확인: 전체 삭제" : "🗑️ 비우기"}
                    </button>
                  )}
                </div>
              </div>

              {filteredBank.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-sm">
                  {bank.length === 0
                    ? "저장된 문항이 없습니다. 문항을 출제하면 이곳에 자동으로 누적됩니다."
                    : "선택한 폴더·태그 또는 검색 조건과 일치하는 문항이 없습니다."}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredBank.map((item) => {
                    const meta = TYPE_META[item.type] || TYPE_META.custom;
                    const inCart = cartIds.includes(item.id);
                    const itemFolder = item.folder || "기본 보관함";
                    const itemTags = item.tags || [];
                    const isEditingMeta = editingMetaId === item.id;

                    return (
                      <div
                        key={item.id}
                        className={`p-4 rounded-xl border space-y-3 ${
                          inCart
                            ? "bg-slate-950 border-amber-400/50"
                            : "bg-slate-950/70 border-slate-800"
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-1">
                              <span
                                className="text-[11px] px-2 py-0.5 rounded font-bold"
                                style={{ background: meta.color + "22", color: meta.color }}
                              >
                                {meta.emoji} {item.typeLabel}
                              </span>
                              {getEffectivePoints(item) === 3 ? (
                                <span className="text-[11px] px-2 py-0.5 rounded font-extrabold bg-rose-500/20 text-rose-300 border border-rose-400/35">
                                  [3점]
                                </span>
                              ) : (
                                <span className="text-[11px] px-2 py-0.5 rounded font-bold bg-slate-800 text-slate-400">
                                  2점
                                </span>
                              )}
                              {item.gradeLabel && (
                                <span className="text-[11px] px-2 py-0.5 rounded font-bold bg-emerald-500/15 text-emerald-300">
                                  {item.gradeLabel}
                                </span>
                              )}
                              <FieldStatBadge item={item} />
                              <SimilarityBadge hits={similarityIndex?.get(item.id)} />
                              <span className="text-[11px] px-2 py-0.5 rounded font-bold bg-purple-500/15 text-purple-200 border border-purple-500/25">
                                📁 {itemFolder}
                              </span>
                              {itemTags.map((tg) => (
                                <button
                                  key={tg}
                                  type="button"
                                  onClick={() => setSelectedTag(tg)}
                                  className="text-[11px] px-2 py-0.5 rounded font-bold bg-cyan-500/15 text-cyan-200 border border-cyan-500/25 hover:bg-cyan-500/25 cursor-pointer"
                                >
                                  #{tg}
                                </button>
                              ))}
                              {item.result?.analysis?.topic && (
                                <span className="text-xs font-bold text-slate-400 truncate max-w-xs">
                                  · {item.result.analysis.topic}
                                </span>
                              )}
                            </div>
                            <div className="text-sm font-bold text-white truncate">
                              {item.result?.question}
                            </div>
                            <div className="text-xs text-slate-400 truncate mt-0.5">
                              {(item.passage || "").slice(0, 140)}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleStartEditMeta(item)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                isEditingMeta
                                  ? "bg-cyan-500 text-slate-950 border-cyan-300"
                                  : "bg-slate-800 text-cyan-200 border-slate-700 hover:border-cyan-400/50"
                              }`}
                            >
                              🏷️ 폴더·태그
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleCart(item.id)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold border cursor-pointer ${
                                inCart
                                  ? "bg-amber-500/20 text-amber-200 border-amber-400/40"
                                  : "bg-slate-800 text-slate-200 border-slate-700"
                              }`}
                            >
                              {inCart ? "🛒 담김 ✓" : "🛒 담기"}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onLoadItemToEditor(item);
                                onClose();
                              }}
                              className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-blue-500/20 text-blue-200 border border-blue-400/30 cursor-pointer"
                            >
                              📂 열기
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteBankItem(item.id)}
                              aria-label="문항 삭제"
                              className="px-2.5 py-1.5 rounded-lg text-xs bg-rose-500/15 text-rose-300 border border-rose-500/25 cursor-pointer"
                            >
                              🗑️
                            </button>
                          </div>
                        </div>

                        {isEditingMeta && (
                          <div className="p-3 rounded-xl bg-slate-900 border border-cyan-500/35 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <select
                              value={editFolderDraft}
                              onChange={(e) => setEditFolderDraft(e.target.value)}
                              aria-label="문항 보관 폴더 변경"
                              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-950 border border-slate-700 text-white cursor-pointer"
                            >
                              {folders.map((f) => (
                                <option key={f} value={f}>
                                  📁 {f}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={editTagsDraft}
                              onChange={(e) => setEditTagsDraft(e.target.value)}
                              placeholder="출처·태그 입력 (쉼표 구분, 예: 26년 9월 고2, 30번, 기말후보)"
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSaveItemMeta(item.id);
                              }}
                              className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-slate-950 border border-slate-700 text-white outline-none"
                            />
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleSaveItemMeta(item.id)}
                                className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-cyan-500 text-slate-950 cursor-pointer"
                              >
                                저장
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMetaId(null)}
                                className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-800 text-slate-300 cursor-pointer"
                              >
                                취소
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div>
              {cartItems.length === 0 ? (
                <div className="py-16 text-center">
                  <p className="text-slate-300 text-sm mb-4">
                    장바구니에 담긴 문항이 없습니다. 결과 카드나 보관함에서 문항을 담아보세요!
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab("history")}
                    className="px-4 py-2.5 rounded-xl text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                  >
                    📚 보관함에서 문항 고르기
                  </button>
                </div>
              ) : (
                <>
                  <div className="p-4 rounded-xl mb-4 bg-slate-950 border border-amber-500/30 space-y-3">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div className="flex-1 min-w-[220px]">
                        <label
                          htmlFor="exam-title-input"
                          className="block text-[11px] font-extrabold text-amber-300 uppercase mb-1"
                        >
                          시험지 상단 제목
                        </label>
                        <input
                          id="exam-title-input"
                          type="text"
                          value={examTitleBase}
                          onChange={(e) => onChangeExamTitle(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg text-sm font-bold bg-slate-900 border border-slate-700 text-white"
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {onToggleContinuousColumnFlow && (
                          <button
                            type="button"
                            onClick={onToggleContinuousColumnFlow}
                            title="연속 다단: 지문이나 보기가 다음 단으로 자연스럽게 이어져 빈 여백을 없앱니다"
                            className={`px-3 py-2 rounded-xl text-xs font-extrabold border cursor-pointer transition ${
                              continuousColumnFlow
                                ? "bg-cyan-500/20 text-cyan-200 border-cyan-400/45"
                                : "bg-slate-800 text-slate-300 border-slate-700"
                            }`}
                          >
                            {continuousColumnFlow
                              ? "🌊 연속 다단 흐름 (지문·보기 단 넘김)"
                              : "📦 문항 단위 고정"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={onToggleIncludeSolution}
                          className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 cursor-pointer"
                        >
                          {includeSolutionInExam ? "📘 교사용(해설 포함)" : "📄 학생용(하단 정답표)"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCartSubView((v) => (v === "list" ? "paper" : "list"))
                          }
                          className="px-3 py-2 rounded-xl text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                        >
                          {cartSubView === "paper"
                            ? "📋 순서 편집으로"
                            : `📰 2단 시험지 미리보기 (${paginatedPages.length}쪽)`}
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                      <button
                        type="button"
                        onClick={onClearCart}
                        className="text-xs text-slate-400 hover:text-rose-400 cursor-pointer"
                      >
                        장바구니 전체 비우기
                      </button>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (copyTextSafe(buildExamFullText())) {
                              showToast(`시험지 ${cartItems.length}문항이 클립보드에 복사되었습니다.`);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-white border border-slate-700 cursor-pointer"
                        >
                          📋 통합 텍스트 복사
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            saveBlobFile(
                              new Blob([buildExamFullText()], { type: "text/plain;charset=utf-8" }),
                              `${toSafeFileName(examTitle)}.txt`,
                              "통합 시험지(.txt)가 저장되었습니다."
                            );
                          }}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white cursor-pointer"
                        >
                          💾 시험지 .TXT 저장
                        </button>
                        <button
                          type="button"
                          disabled={isExportingPdf}
                          onClick={handleOpenPrintSheet}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-indigo-500/25 text-indigo-200 border border-indigo-400/40 hover:bg-indigo-500/35 disabled:opacity-40 cursor-pointer"
                        >
                          🖨️ 2단 시험지 인쇄 창
                        </button>
                        <select
                          value={hwpxTemplate}
                          onChange={(e) => setHwpxTemplate(e.target.value)}
                          aria-label="한글 시험지 양식"
                          className="px-2 py-1.5 rounded-lg text-xs font-bold bg-slate-900 border border-sky-500/50 text-white cursor-pointer"
                        >
                          <option value="basic">기본 2단 양식</option>
                          {Object.entries(HWPX_WONANJI_KITS).map(([key, kit]) => (
                            <option key={key} value={key}>
                              {kit.label}
                            </option>
                          ))}
                        </select>
                        {hwpxTemplate === "basic" && (
                          <select
                            value={hwpxPaper}
                            onChange={(e) => setHwpxPaper(e.target.value)}
                            aria-label="한글 시험지 용지 크기"
                            className="px-2 py-1.5 rounded-lg text-xs font-bold bg-slate-900 border border-slate-700 text-white cursor-pointer"
                          >
                            {Object.entries(HWPX_PAPERS).map(([key, p]) => (
                              <option key={key} value={key}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={isExportingHwpx}
                          onClick={handleDownloadHwpx}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer shadow"
                        >
                          {isExportingHwpx
                            ? "⏳ HWPX 생성 중..."
                            : hwpxTemplate === "basic"
                            ? "📝 한글(.hwpx) 2단 시험지"
                            : "🏫 한글(.hwpx) 원안지"}
                        </button>
                        <button
                          type="button"
                          disabled={isExportingPdf}
                          onClick={handleDownloadPdf}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer shadow"
                        >
                          {isExportingPdf
                            ? `⏳ ${pdfProgressText || "PDF 생성 중..."}`
                            : "📄 2단 시험지 PDF 다운로드"}
                        </button>
                        <p className="basis-full m-0 text-[11px] leading-relaxed text-sky-300/90">
                          ℹ️ Claude 아티팩트에서는 .hwpx를 직접 저장할 수 없어 <strong>압축 파일(.zip)</strong>로 내려받습니다. <strong>압축을 풀면</strong> 나오는 .hwpx 파일을 한글에서 여세요.
                        </p>
                        {hwpxTemplate !== "basic" && (
                          <div className="basis-full grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 rounded-xl bg-slate-900 border border-sky-500/30">
                            <div className="col-span-full text-[11px] font-extrabold text-sky-200">
                              🏫 원안지 시험 정보 · {HWPX_WONANJI_KITS[hwpxTemplate]?.label} ·{" "}
                              {includeSolutionInExam ? "정답 형광펜 표시(교사용)" : "정답 표시 없음(학생용)"}
                            </div>
                            {WONANJI_META_FIELDS.map((f) => (
                              <label key={f.key} htmlFor={`wonanji-${f.key}`} className="flex flex-col gap-1 text-[11px] font-bold text-slate-300">
                                {f.label}
                                <input
                                  id={`wonanji-${f.key}`}
                                  type="text"
                                  value={wonanjiMeta[f.key] || ""}
                                  placeholder={f.placeholder}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    setWonanjiMeta((prev) => ({ ...prev, [f.key]: v }));
                                  }}
                                  className="px-2 py-1.5 rounded-lg text-xs bg-slate-950 border border-slate-700 text-white"
                                />
                              </label>
                            ))}
                            <p className="col-span-full m-0 text-[11px] leading-relaxed text-slate-400">
                              어법·어휘(밑줄 ①~⑤), 무관한 문장, 문장 삽입, 글의 순서, (A)(B) 빈칸·요약은 원안지의 해당 표·밑줄 서식으로,
                              나머지 유형은 '지문 + 5지선다' 서식으로 들어갑니다. 정답 형광펜은 위의 교사용/학생용 전환으로 켜고 끕니다.
                              서술형 문항과 정답·해설지는 포함되지 않습니다.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-slate-800">
                      <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-col justify-between gap-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-cyan-200">
                            ⚖️ 정답 번호(①~⑤) 분포
                          </span>
                          <span
                            className={`text-[11px] px-2 py-0.5 rounded font-extrabold ${
                              cartStats.isSkewed
                                ? "bg-amber-500/20 text-amber-300 border border-amber-400/40"
                                : "bg-emerald-500/20 text-emerald-300 border border-emerald-400/35"
                            }`}
                          >
                            {cartStats.maxStreak >= 3
                              ? `연속 ${cartStats.maxStreak}문항 동일 정답`
                              : cartStats.isSkewed
                              ? "번호 쏠림 감지"
                              : "균형 양호"}
                          </span>
                        </div>

                        <div className="grid grid-cols-5 gap-1.5">
                          {CIRCLE_NUMS.map((cNum, cIdx) => {
                            const cnt = cartStats.counts[cIdx];
                            const ideal = cartItems.length / 5;
                            const high = cartItems.length >= 5 && cnt > Math.ceil(ideal) + 1;
                            return (
                              <div
                                key={cNum}
                                className={`py-1.5 px-2 rounded-lg text-center border text-xs ${
                                  cnt === 0
                                    ? "bg-slate-950/60 border-slate-800 text-slate-500"
                                    : high
                                    ? "bg-amber-500/20 border-amber-400/50 text-amber-200 font-extrabold"
                                    : "bg-slate-950 border-slate-700 text-slate-200 font-bold"
                                }`}
                              >
                                <span>{cNum}</span>{" "}
                                <span className="font-mono font-black">{cnt}</span>
                              </div>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          onClick={handleBalanceAnswersClick}
                          disabled={examForm === "B"}
                          className="w-full py-2 px-3 rounded-lg text-xs font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/30 disabled:opacity-40 transition cursor-pointer"
                        >
                          ⚖️ 정답 번호 ①~⑤ 자동 균등 배분 (3연속 방지)
                        </button>
                        <AnswerLayoutControls
                          baseItems={baseCartItems}
                          examForm={examForm}
                          onChangeForm={setExamForm}
                          formSeed={formSeed}
                          onReshuffleB={() => setFormSeed((s) => (s * 7919 + 104729) % 2147483647)}
                          undoSnapshot={balanceUndo}
                          onUndo={handleUndoBalance}
                        />
                      </div>

                      <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-col justify-between gap-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-rose-200">
                            🎯 난이도 기반 2점 / [3점] 배점
                          </span>
                          <span className="text-xs font-black px-2.5 py-0.5 rounded bg-rose-500/20 text-rose-200 border border-rose-400/35">
                            총 {cartStats.totalScore}점
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-xs px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                          <span>
                            2점 문항: <strong className="text-white">{cartStats.twoCount}개</strong>
                          </span>
                          <span className="text-slate-600">|</span>
                          <span>
                            [3점] 고난도:{" "}
                            <strong className="text-rose-300">{cartStats.threeCount}개</strong>{" "}
                            <span className="text-[11px] text-slate-400">
                              ({Math.round((cartStats.threeCount / cartItems.length) * 100)}%)
                            </span>
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={handleAutoCalibratePointsClick}
                          disabled={examForm === "B"}
                          className="w-full py-2 px-3 rounded-lg text-xs font-extrabold bg-rose-500/20 text-rose-200 border border-rose-400/40 hover:bg-rose-500/30 transition cursor-pointer"
                        >
                          🎯 난이도 분석 기반 [3점] 자동 배정
                        </button>
                      </div>
                    </div>
                  </div>

                  {cartSubView === "list" ? (
                    <div className="space-y-2.5">
                      <CartSimilarityNotice cartItems={cartItems} />
                      <FieldStatsPanel
                        cartItems={cartItems}
                        examTitle={examTitle}
                        onSave={(entries, meta) => onRecordFieldStats?.(entries, meta)}
                        showToast={showToast}
                      />
                      <BlueprintPanel cartItems={cartItems} examTitle={examTitle} showToast={showToast} />
                      <AnswerSheetsPanel
                        cartItems={cartItems}
                        baseCartItems={baseCartItems}
                        formSeed={formSeed}
                        examForm={examForm}
                        examTitle={examTitle}
                        showToast={showToast}
                      />
                      {cartItems.map((item, idx) => {
                        const itemPts = getEffectivePoints(item);
                        const itemAnsIdx = resolveAnswerIndex(
                          item.result?.options,
                          item.result?.answer
                        );
                        const ansCircle =
                          itemAnsIdx !== -1 ? CIRCLE_NUMS[itemAnsIdx] : item.result?.answer;
                        const diff = evaluateQuestionDifficulty(
                          item.type,
                          item.result,
                          item.passage
                        );
                        const isAnchored = CIRCLE_MARKER_TYPES.has(item.type);

                        return (
                          <div
                            key={item.id}
                            className="p-3.5 rounded-xl flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 bg-slate-950 border border-slate-800"
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <span className="w-7 h-7 rounded-full bg-amber-500/20 text-amber-300 text-xs font-extrabold flex items-center justify-center shrink-0">
                                {idx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-emerald-300">
                                  <span>[{item.typeLabel}]</span>
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-200">
                                    정답 {ansCircle}
                                  </span>
                                  {isAnchored && (
                                    <span
                                      title="지문 내 위치 마커가 고정된 유형입니다"
                                      className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-normal"
                                    >
                                      위치 고정형
                                    </span>
                                  )}
                                  <span className="text-[11px] text-slate-400 font-normal truncate">
                                    · 난이도 {item.result?.difficulty_score ?? diff.score} (
                                    {item.result?.difficulty_reason ?? diff.reason})
                                  </span>
                                  <FieldStatBadge item={item} />
                                </div>
                                <div className="text-xs text-slate-200 truncate mt-0.5">
                                  {formatStemWithPoints(item.result?.question, itemPts)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleCartItemPoint(item)}
                                title="클릭하여 2점 / [3점] 배점을 전환합니다"
                                className={`px-2.5 py-1 rounded text-xs font-black border cursor-pointer transition ${
                                  itemPts === 3
                                    ? "bg-rose-500/25 text-rose-200 border-rose-400/50"
                                    : "bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500"
                                }`}
                              >
                                {itemPts === 3 ? "[3점]" : "2점"}
                              </button>
                              <button
                                type="button"
                                onClick={() => onMoveCartItem(idx, -1)}
                                disabled={idx === 0}
                                aria-label="위로 이동"
                                className="px-2.5 py-1 rounded bg-slate-800 text-xs text-white disabled:opacity-30 cursor-pointer"
                              >
                                ▲
                              </button>
                              <button
                                type="button"
                                onClick={() => onMoveCartItem(idx, 1)}
                                disabled={idx === cartItems.length - 1}
                                aria-label="아래로 이동"
                                className="px-2.5 py-1 rounded bg-slate-800 text-xs text-white disabled:opacity-30 cursor-pointer"
                              >
                                ▼
                              </button>
                              <button
                                type="button"
                                onClick={() => onToggleCart(item.id)}
                                className="px-2.5 py-1 rounded bg-rose-500/20 text-xs text-rose-300 cursor-pointer"
                              >
                                제외
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-2xl p-4 sm:p-6 bg-slate-800/70 border border-slate-700 overflow-x-auto">
                      <div className="text-xs text-slate-300 font-bold mb-3 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          📐 A4 수능형 2단 조판 미리보기 — 총 {paginatedPages.length}페이지 ({cartItems.length}문항)
                        </span>
                        <span className="text-amber-300">
                          상단 [📄 2단 시험지 PDF 다운로드]를 누르면 실제 A4 비율 PDF로 즉시 저장됩니다.
                        </span>
                      </div>
                      <ExamA4PagesView
                        pages={paginatedPages}
                        examTitle={examTitle}
                        includeSolution={includeSolutionInExam}
                        allItems={cartItems}
                        fixedA4Width={false}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// @split-body-end
export { QuestionBankModal }; // @split-export
