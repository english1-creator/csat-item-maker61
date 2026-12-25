import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AI_STAGE_TIERS, AiProgressPanel, callAiWithResilience, safeParseJsonResponse } from "./ai/aiClient.jsx"; // @split-import
import { QuestionBankModal } from "./components/QuestionBankModal.jsx"; // @split-import
import { ExamA4PagesView, paginateExamItems } from "./components/printSheet.jsx"; // @split-import
import { AUDIT_WARNING_VERDICTS, PIPELINE_LEVELS, StatusBadge, formatAiCallRange } from "./components/renderers.jsx"; // @split-import
import { BlueprintPlannerPanel, QuestionResultCard } from "./components/resultCard.jsx"; // @split-import
import { GRADE_BENCHMARKS } from "./config/gradeBenchmarks.jsx"; // @split-import
import { BATCH_PRESETS, GROUPS, STEM_PRESETS, TYPE_META } from "./config/stemPresets.jsx"; // @split-import
import { BANK_STORAGE_KEY, CART_STORAGE_KEY, DEFAULT_FOLDERS, DRAFT_STORAGE_KEY, FOLDERS_STORAGE_KEY, QUEUE_STORAGE_KEY, UI_PREF_STORAGE_KEY, parseTagList } from "./config/storageKeys.jsx"; // @split-import
import { MULTI_PASSAGE_SAMPLE, buildTeacherRegenDirective, cleanPassageForTargetType, collapseToSingleParagraph, formatItemToText, getSamplePassage, getTypeHint, normalizeQuestionResult, parseMultiPassagesFromText, resolveAnswerIndex, splitPassageAndFootnotes, validateQuestionStructure } from "./data/samplePassages.jsx"; // @split-import
import { FIELD_STATS_MAX_PER_ITEM, FIELD_TARGET_BANDS, FieldCalibrationHint, buildFieldCalibrationDirective, computeFieldCalibration } from "./features/fieldStats.jsx"; // @split-import
import { compareItemsForSimilarity } from "./features/similarity.jsx"; // @split-import
import { DIFFICULTY_BANDS, DIFFICULTY_SEASONS, DifficultyControls, isDifficultySeasonAvailable, pickDefaultDifficultySeason, resolveWordGuide, DifficultyReport, buildDifficultyDirective, buildDifficultyFixPrompt, compareToTarget, measurePassage, resolveDifficultyTarget } from "./features/difficulty.jsx"; // @split-import
import { BLIND_SOLVER_SCHEMA, BLIND_SOLVER_SYSTEM_PROMPT, CRITIC_AUDIT_SCHEMA, CRITIC_AUDIT_SYSTEM_PROMPT, CRITIC_REFINER_SCHEMA, buildBlindTestSheet, buildCriticRefinerPrompt } from "./prompts/agentPrompts.jsx"; // @split-import
import { CSAT_RESPONSE_SCHEMA, buildSystemPrompt } from "./prompts/kicePrompts.jsx"; // @split-import
import { BLUEPRINT_PLANNER_SCHEMA, BLUEPRINT_PLANNER_SYSTEM_PROMPT, extractQuestionFootprint } from "./prompts/plannerPrompts.jsx"; // @split-import
import { ArtifactStatusChip, artifactDbPersist, copyTextSafe, hydrateArtifactDb, markBankUnsynced, sanitizeInputText, saveBlobFile, setArtifactToastHandler, toDbId } from "./runtime/artifactBridge.jsx"; // @split-import
import { bankJsonFileName, buildBankJsonExport, describeImportResult, mergeBankItems, parseBankJsonText, readTextFile } from "./features/bankJson.jsx"; // @split-import
import { BANK_MAX_ITEMS, compactBankItemForStorage, compactQueueItemForStorage, safeLoadStorage, safeSaveStorage } from "./utils/storage.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   10. MAIN APPLICATION COMPONENT (교사 전용 Agentic AI + 고1·고2·수능 기출 보정)
   ═══════════════════════════════════════════════════════════════════════════ */
export default function App() {
  const initialDraft = useMemo(() => safeLoadStorage(DRAFT_STORAGE_KEY, null), []);
  const initialPrefs = useMemo(
    () =>
      safeLoadStorage(UI_PREF_STORAGE_KEY, {
        largeText: false,
        darkMode: true,
        agenticMode: true,
        targetGrade: 3,
        continuousColumnFlow: true,
      }),
    []
  );

  const [generationMode, setGenerationMode] = useState(initialDraft?.generationMode || "single");
  const [presetIdx, setPresetIdx] = useState(initialDraft?.presetIdx ?? 0);
  const [stem, setStem] = useState(initialDraft?.stem ?? STEM_PRESETS[0].value);
  const [passage, setPassage] = useState(initialDraft?.passage ?? "");
  const [result, setResult] = useState(initialDraft?.result ?? null);
  const [currentBankId, setCurrentBankId] = useState(initialDraft?.currentBankId ?? null);
  const [selectedBatchTypes, setSelectedBatchTypes] = useState(
    initialDraft?.selectedBatchTypes || ["topic", "blank", "grammar", "ordering"]
  );
  const [batchResults, setBatchResults] = useState(initialDraft?.batchResults || []);
  const [batchViewMode, setBatchViewMode] = useState("all");
  const [blueprint, setBlueprint] = useState(initialDraft?.blueprint ?? null);
  const [isPlanningBlueprint, setIsPlanningBlueprint] = useState(false);

  // 폴더 및 출처 태그 관리 상태
  const [folders, setFolders] = useState(() => {
    const saved = safeLoadStorage(FOLDERS_STORAGE_KEY, DEFAULT_FOLDERS);
    return Array.isArray(saved) && saved.length > 0 ? saved : DEFAULT_FOLDERS;
  });
  const [activeFolder, setActiveFolder] = useState(
    initialDraft?.activeFolder || "기본 보관함"
  );
  const [activeTagsInput, setActiveTagsInput] = useState(
    initialDraft?.activeTagsInput || ""
  );
  const [showQuickFolderAdd, setShowQuickFolderAdd] = useState(false);
  const [quickFolderName, setQuickFolderName] = useState("");

  // 다지문 일괄 큐(Multi-Passage Queue) 상태
  const [passageQueue, setPassageQueue] = useState(() =>
    safeLoadStorage(QUEUE_STORAGE_KEY, [])
  );
  const [queueTargetTypes, setQueueTargetTypes] = useState(
    initialDraft?.queueTargetTypes || ["topic", "blank"]
  );
  const [bulkPasteText, setBulkPasteText] = useState("");
  const [showBulkPasteDrawer, setShowBulkPasteDrawer] = useState(true);
  const [isQueueRunning, setIsQueueRunning] = useState(false);
  const [autoAddQueueToCart, setAutoAddQueueToCart] = useState(false);
  const [expandedQueueItemId, setExpandedQueueItemId] = useState(null);
  const queueTxtInputRef = useRef(null);

  const [largeText, setLargeText] = useState(Boolean(initialPrefs.largeText));
  const [darkMode, setDarkMode] = useState(
    initialPrefs.darkMode !== undefined ? Boolean(initialPrefs.darkMode) : true
  );
  const [pipelineLevel, setPipelineLevel] = useState(() => {
    if (PIPELINE_LEVELS[initialPrefs.pipelineLevel]) return initialPrefs.pipelineLevel;
    return initialPrefs.agenticMode === false ? "fast" : "full";
  });
  const agenticMode = pipelineLevel !== "fast";
  const [fieldTargetBand, setFieldTargetBand] = useState(() =>
    FIELD_TARGET_BANDS[initialPrefs.fieldTargetBand] ? initialPrefs.fieldTargetBand : "mid"
  );
  const pipelineLevelRef = useRef(pipelineLevel);
  pipelineLevelRef.current = pipelineLevel;
  const [targetGrade, setTargetGrade] = useState(
    initialDraft?.targetGrade ?? initialPrefs?.targetGrade ?? 3
  );
  const [autoDiffSeason] = useState(() => pickDefaultDifficultySeason(new Date()));
  const [todayMonth] = useState(() => new Date().getMonth() + 1);
  const [diffSeasonManual, setDiffSeasonManual] = useState(
    Boolean(initialPrefs.diffSeasonManual) && DIFFICULTY_SEASONS[initialPrefs.diffSeason] && isDifficultySeasonAvailable(initialPrefs.diffSeason)
  );
  const [diffSeason, setDiffSeason] = useState(
    Boolean(initialPrefs.diffSeasonManual) && DIFFICULTY_SEASONS[initialPrefs.diffSeason] && isDifficultySeasonAvailable(initialPrefs.diffSeason)
      ? initialPrefs.diffSeason
      : autoDiffSeason
  );
  const [diffBand, setDiffBand] = useState(DIFFICULTY_BANDS[initialPrefs.diffBand] ? initialPrefs.diffBand : "mid");
  const [diffAutoFix, setDiffAutoFix] = useState(initialPrefs.diffAutoFix !== undefined ? Boolean(initialPrefs.diffAutoFix) : true);
  const [continuousColumnFlow, setContinuousColumnFlow] = useState(
    initialPrefs.continuousColumnFlow !== undefined
      ? Boolean(initialPrefs.continuousColumnFlow)
      : true
  );
  const bankJsonInputRef = useRef(null);
  const importedIdsRef = useRef(new Set());
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );

  const [status, setStatus] = useState(initialDraft?.result ? "done" : "idle");
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [regeneratingBatchIdx, setRegeneratingBatchIdx] = useState(null);
  const [batchErrorCondMap, setBatchErrorCondMap] = useState({});
  const [errorMsg, setErrorMsg] = useState("");
  const [activeStep, setActiveStep] = useState(initialDraft?.result ? 5 : 0);
  const [liveAgentLogs, setLiveAgentLogs] = useState(
    initialDraft?.result?.agent_audit?.logs || []
  );

  const [questionBank, setQuestionBank] = useState(() => safeLoadStorage(BANK_STORAGE_KEY, []));
  const [cartIds, setCartIds] = useState(() => safeLoadStorage(CART_STORAGE_KEY, []));

  // v5.4: API 키 없음. 호출은 Claude sample() 기능이 사용자 본인 계정으로 수행한다.
  const customApiKey = "";

  const [bankModalOpen, setBankModalOpen] = useState(false);
  const [bankModalTab, setBankModalTab] = useState("history");
  const [examTitle, setExamTitle] = useState("2027학년도 수능·학평 대비 영어 실전 모의고사");
  const [includeSolutionInExam, setIncludeSolutionInExam] = useState(false);

  const [isGeneratingPassage, setIsGeneratingPassage] = useState(false);
  const [isLevelingPassage, setIsLevelingPassage] = useState(false);
  const [showTopicInput, setShowTopicInput] = useState(false);
  const [topicKeyword, setTopicKeyword] = useState("");

  const [toastMsg, setToastMsg] = useState("");
  const resultRef = useRef(null);
  const abortControllerRef = useRef(null);
  const toastTimerRef = useRef(null);
  const stepTimersRef = useRef([]);

  useEffect(() => {
    safeSaveStorage(UI_PREF_STORAGE_KEY, {
      largeText,
      darkMode,
      agenticMode,
      pipelineLevel,
      fieldTargetBand,
      targetGrade,
      continuousColumnFlow,
      diffSeason,
      diffSeasonManual,
      diffBand,
      diffAutoFix,
    });
  }, [largeText, darkMode, agenticMode, pipelineLevel, fieldTargetBand, targetGrade, continuousColumnFlow, diffSeason, diffSeasonManual, diffBand, diffAutoFix]);

  useEffect(() => {
    safeSaveStorage(DRAFT_STORAGE_KEY, {
      generationMode,
      presetIdx,
      stem,
      passage,
      targetGrade,
      activeFolder,
      activeTagsInput,
      queueTargetTypes,
      result,
      currentBankId,
      selectedBatchTypes,
      blueprint,
      batchResults: batchResults.filter((b) => b.status === "done" || b.status === "unsuitable"),
    });
  }, [
    generationMode,
    presetIdx,
    stem,
    passage,
    targetGrade,
    activeFolder,
    activeTagsInput,
    queueTargetTypes,
    result,
    currentBankId,
    selectedBatchTypes,
    blueprint,
    batchResults,
  ]);

  const showToast = useCallback((msg) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = setTimeout(() => setToastMsg(""), Math.min(10000, Math.max(3200, String(msg).length * 90)));
  }, []);

  const storageWarnedRef = useRef(false);
  const trackedBankRef = useRef(questionBank);
  useEffect(() => {
    const trackedItems = new Set(trackedBankRef.current);
    trackedBankRef.current = questionBank;
    markBankUnsynced(questionBank.filter((it) => it && !trackedItems.has(it)).map(compactBankItemForStorage), questionBank);
    const ok = safeSaveStorage(BANK_STORAGE_KEY, questionBank.map(compactBankItemForStorage));
    if (!ok && !storageWarnedRef.current) {
      storageWarnedRef.current = true;
      showToast("브라우저 저장 공간이 가득 차 문제 은행이 저장되지 않았습니다. [JSON 백업] 후 오래된 문항을 정리해 주세요.");
    }
    if (ok) storageWarnedRef.current = false;
  }, [questionBank, showToast]);

  useEffect(() => {
    safeSaveStorage(CART_STORAGE_KEY, cartIds);
  }, [cartIds]);

  useEffect(() => {
    safeSaveStorage(FOLDERS_STORAGE_KEY, folders);
  }, [folders]);

  useEffect(() => {
    safeSaveStorage(QUEUE_STORAGE_KEY, passageQueue.map(compactQueueItemForStorage));
  }, [passageQueue]);

  // v5.4: 파일 저장·계정 저장소 알림을 앱 토스트로 연결
  useEffect(() => {
    setArtifactToastHandler(showToast);
    return () => setArtifactToastHandler(null);
  }, [showToast]);

  // v5.4: 로그인한 사용자의 계정 저장소(db)에서 문제 은행·장바구니·폴더·큐를 한 번 불러온다.
  const artifactStateRef = useRef({});
  artifactStateRef.current = { questionBank, cartIds, folders, passageQueue };
  useEffect(() => {
    let cancelled = false;
    const initialIds = new Set((questionBank || []).map((it) => it?.id));
    hydrateArtifactDb().then((res) => {
      if (cancelled || !res) return;
      const dbIds = new Set(res.bank.map((it) => it.id));
      if (res.bankFound) {
        setQuestionBank((prev) => {
          const kept = (prev || []).filter(
            (it) => it && (res.unsyncedIds.has(toDbId(it.id)) || (!initialIds.has(it.id) && !dbIds.has(it.id)))
          );
          const keptIds = new Set(kept.map((it) => it.id));
          return [...kept, ...res.bank.filter((it) => !keptIds.has(it.id))]
            .sort((a, b) => (b?.createdAt || 0) - (a?.createdAt || 0))
            .slice(0, BANK_MAX_ITEMS);
        });
      }
      if (Array.isArray(res.cart)) {
        setCartIds((prev) => [
          ...res.cart,
          ...prev.filter((id) => !dbIds.has(id) && !res.cart.includes(id) && res.unsyncedIds.has(toDbId(id))),
        ]);
      }
      if (Array.isArray(res.folders) && res.folders.length > 0) setFolders(res.folders);
      if (Array.isArray(res.queue)) setPassageQueue(res.queue);

      // 계정에 아직 없는 항목은 이 브라우저에 있던 데이터를 계정으로 올린다(이관).
      const cur = artifactStateRef.current;
      res.missing.forEach((key) => {
        if (key === BANK_STORAGE_KEY) artifactDbPersist(key, (cur.questionBank || []).map(compactBankItemForStorage));
        else if (key === CART_STORAGE_KEY) artifactDbPersist(key, cur.cartIds);
        else if (key === FOLDERS_STORAGE_KEY) artifactDbPersist(key, cur.folders);
        else if (key === QUEUE_STORAGE_KEY)
          artifactDbPersist(key, (cur.passageQueue || []).map(compactQueueItemForStorage));
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const syncOnline = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    return () => {
      window.removeEventListener("online", syncOnline);
      window.removeEventListener("offline", syncOnline);
    };
  }, []);

  const currentType = STEM_PRESETS[presetIdx]?.type || "custom";
  const currentMeta = TYPE_META[currentType] || TYPE_META.custom;
  const currentFieldCal = useMemo(
    () => computeFieldCalibration(questionBank, currentType, (GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3]).label),
    [questionBank, currentType, targetGrade]
  );
  const activeBenchmark = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
  const wordGuide = useMemo(
    () => resolveWordGuide({ season: diffSeason, grade: targetGrade, band: diffBand }),
    [diffSeason, targetGrade, diffBand]
  );
  const wordIdeal = wordGuide
    ? { lo: wordGuide.general.lo, hi: wordGuide.general.hi, min: wordGuide.general.lo - 10, max: wordGuide.general.hi + 10 }
    : { lo: activeBenchmark.wordRange.idealMin, hi: activeBenchmark.wordRange.idealMax, min: activeBenchmark.wordRange.min, max: activeBenchmark.wordRange.max };
  const wordCount = useMemo(() => {
    const { bodyText } = splitPassageAndFootnotes(passage);
    return bodyText.trim().split(/\s+/).filter(Boolean).length;
  }, [passage]);

  const PIPELINE_STEPS = agenticMode
    ? [
        "출제 에이전트 초안·교란지 설계",
        "블라인드 수험생 정답가림 풀이",
        "정답 대조 및 복수정답·모호성 탐지",
        "수석 검토위원 감수 및 자가 교정",
        "최종 무결성 확증 및 자동 보관",
      ]
    : [
        "글감 적합성 및 담화 분석",
        "핵심 논지 및 단서 추출",
        "매력적 교란지 설계",
        "JSON 스키마 무결성 검증",
        "문제 은행 자동 보관",
      ];

  const pushAgentLog = useCallback((agentRole, badgeColor, text) => {
    const timeStr = new Date().toLocaleTimeString("ko-KR", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const entry = { id: `${Date.now()}_${Math.random()}`, agentRole, badgeColor, text, timeStr };
    setLiveAgentLogs((prev) => [...prev, entry]);
    return entry;
  }, []);

  const saveItemToBank = useCallback(
    (itemType, itemLabel, rawPassage, parsedResult, extraMeta = {}) => {
      if (!parsedResult || parsedResult.is_suitable === false) return null;
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const folderToSave = extraMeta.folder || activeFolder || "기본 보관함";
      const mergedTags = parseTagList([
        ...parseTagList(activeTagsInput),
        ...(extraMeta.tags || []),
      ]);
      const newId = `q_${Date.now()}_${itemType}_${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id: newId,
        createdAt: Date.now(),
        type: itemType,
        typeLabel: itemLabel,
        grade: targetGrade,
        gradeLabel: bench.label,
        folder: folderToSave,
        tags: mergedTags,
        sourceTitle: extraMeta.sourceTitle || "",
        passage: rawPassage,
        result: parsedResult,
      };
      // 재생성이면 새 문항이 준비된 지금 이전 문항과 교체하고, 장바구니의 자리도 이어받는다.
      const { replaceId } = extraMeta;
      setQuestionBank((prev) =>
        [entry, ...(replaceId ? prev.filter((it) => it.id !== replaceId) : prev)].slice(0, BANK_MAX_ITEMS)
      );
      if (replaceId) setCartIds((prev) => prev.map((cid) => (cid === replaceId ? newId : cid)));

      return newId;
    },
    [targetGrade, activeFolder, activeTagsInput]
  );

  const handleExportBankJson = useCallback(
    (scope = "all") => {
      const items =
        scope === "all" ? questionBank : questionBank.filter((it) => (it.folder || "기본 보관함") === scope);
      if (items.length === 0) {
        showToast(scope === "all" ? "저장할 문항이 없습니다." : `'${scope}' 폴더에 저장할 문항이 없습니다.`);
        return;
      }
      const payload = buildBankJsonExport({ items, folders: scope === "all" ? folders : [scope], scope });
      saveBlobFile(
        new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }),
        bankJsonFileName(scope),
        `${items.length}문항을 JSON 파일로 저장했습니다.`
      );
    },
    [questionBank, folders, showToast]
  );

  const handleImportBankJsonText = useCallback(
    (text) => {
      const parsed = parseBankJsonText(text);
      if (parsed.error) {
        showToast(parsed.error);
        return null;
      }
      const res = mergeBankItems(questionBank, parsed.items, BANK_MAX_ITEMS);
      importedIdsRef.current = new Set(parsed.items.map((it) => it.id));
      setQuestionBank(res.next);
      setFolders((prev) => [...new Set([...prev, ...parsed.folders])]);
      showToast(describeImportResult(res, parsed.invalid));
      return res;
    },
    [questionBank, showToast]
  );

  const handleImportBankJsonFile = useCallback(
    async (file) => {
      if (!file) return;
      try {
        handleImportBankJsonText(await readTextFile(file));
      } catch (e) {
        showToast(e.message || "파일을 읽지 못했습니다.");
      }
    },
    [handleImportBankJsonText, showToast]
  );

  const handleCreateFolder = useCallback(
    (rawName) => {
      const clean = sanitizeInputText(rawName, 30).trim();
      if (!clean) return;
      setFolders((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      setActiveFolder(clean);
      showToast(`'${clean}' 폴더가 준비되었습니다.`);
    },
    [showToast]
  );

  const handleDeleteFolder = useCallback(
    (folderName) => {
      if (!folderName || folderName === "기본 보관함") return;
      setFolders((prev) => prev.filter((f) => f !== folderName));
      setQuestionBank((prev) =>
        prev.map((item) =>
          item.folder === folderName ? { ...item, folder: "기본 보관함" } : item
        )
      );
      if (activeFolder === folderName) setActiveFolder("기본 보관함");
      showToast(`'${folderName}' 폴더를 삭제하고 내부 문항을 '기본 보관함'으로 이동했습니다.`);
    },
    [activeFolder, showToast]
  );

  const handleUpdateBankItemMeta = useCallback(
    (itemId, nextFolder, nextTags) => {
      setQuestionBank((prev) =>
        prev.map((item) =>
          item.id === itemId
            ? { ...item, folder: nextFolder || "기본 보관함", tags: nextTags }
            : item
        )
      );
      showToast("문항의 폴더 및 출처 태그가 업데이트되었습니다.");
    },
    [showToast]
  );

  const handleRecordFieldStats = useCallback(
    (entries, meta) => {
      const ids = Object.keys(entries || {});
      if (ids.length === 0) return;
      setQuestionBank((prev) =>
        prev.map((item) => {
          const e = entries[item.id];
          if (!e) return item;
          const record = {
            label: meta?.label || "시험",
            date: meta?.date || new Date().toISOString().slice(0, 10),
            takers: meta?.takers ?? null,
            correctRate: e.correctRate,
            discrimination: e.discrimination ?? null,
            savedAt: Date.now(),
          };
          const rest = (Array.isArray(item.fieldStats) ? item.fieldStats : []).filter(
            (x) => !(x.label === record.label && x.date === record.date)
          );
          return { ...item, fieldStats: [record, ...rest].slice(0, FIELD_STATS_MAX_PER_ITEM) };
        })
      );
      showToast(`실측 결과 ${ids.length}문항을 문제 은행에 저장했습니다. 다음 출제부터 같은 유형의 난이도 보정에 반영됩니다.`);
    },
    [showToast]
  );

  // C3: 새로 저장된 문항이 기존 문항과 겹치면 알림
  const seenBankIdsRef = useRef(null);
  useEffect(() => {
    const prevIds = seenBankIdsRef.current;
    seenBankIdsRef.current = new Set(questionBank.map((it) => it.id));
    if (!prevIds) return;
    const imported = importedIdsRef.current;
    importedIdsRef.current = new Set();
    const added = questionBank.filter((it) => !prevIds.has(it.id) && !imported.has(it.id));
    if (added.length === 0 || added.length > 5) return;
    const hits = [];
    added.forEach((a) =>
      questionBank.forEach((b) => {
        const h = compareItemsForSimilarity(a, b);
        if (h && h.kind !== "passage") hits.push(h);
      })
    );
    if (hits.length > 0) {
      showToast(
        `⚠️ 방금 저장한 문항과 '${hits[0].label}'인 문항이 문제 은행에 ${hits.length}개 있습니다. 문제 은행의 '중복 의심' 표시를 확인하세요.`
      );
    }
  }, [questionBank, showToast]);

  const handleAddMultipleToCart = useCallback(
    (ids) => {
      if (!Array.isArray(ids) || ids.length === 0) return;
      setCartIds((prev) => [...new Set([...prev, ...ids])]);
      showToast(`${ids.length}개 문항을 시험지 장바구니에 일괄 추가했습니다.`);
    },
    [showToast]
  );

  const validatePassageInput = (rawText) => {
    const clean = sanitizeInputText(rawText);
    const words = clean.split(/\s+/).filter(Boolean).length;
    if (!clean.trim()) return "영어 지문을 입력해 주세요.";
    if (words < 18) {
      return `지문이 너무 짧습니다(현재 ${words}단어). 정확한 수능형 출제를 위해 최소 3문장(20단어) 이상의 영어 지문을 입력해 주세요.`;
    }
    return null;
  };

  // C2: 같은 유형의 실측 정답률·변별도를 다음 출제 프롬프트에 반영 (렌더마다 최신 값으로 교체되는 ref)
  const fieldCalibRef = useRef(null);
  fieldCalibRef.current = (type) => {
    if (fieldTargetBand === "off") return "";
    const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
    const cal = computeFieldCalibration(questionBank, type, bench.label);
    const label = STEM_PRESETS.find((p) => p.type === type)?.label || type;
    return buildFieldCalibrationDirective(cal, fieldTargetBand, label);
  };

  const requestSingleQuestionAPI = useCallback(
    async (targetType, targetStem, inputPassage, signal, orchestrationDirective = "") => {
      const modularSystemPrompt = buildSystemPrompt(targetType, targetGrade, wordGuide);
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const cleanedInputPassage = cleanPassageForTargetType(inputPassage, targetType);
      const directiveBlock = orchestrationDirective
        ? `\n\n<플래너 타겟 배정 및 N제 공유 메모리 중복 방지 지침 (최우선 준수)>\n${orchestrationDirective}`
        : "";
      const calibBlock = fieldCalibRef.current ? fieldCalibRef.current(targetType) : "";

      const buildPayload = (extraRepairNote = "") => ({
        contents: [
          {
            parts: [
              {
                text: `[목표 시험 수준]: ${bench.label} (${bench.examRef} / ${bench.cefr})\n[문항 유형 코드]: ${targetType}\n[단서 (발문)]: ${sanitizeInputText(
                  targetStem,
                  400
                )}\n\n[입력 지문 (Input Passage)]\n${sanitizeInputText(
                  cleanedInputPassage,
                  10000
                )}${directiveBlock}${calibBlock}${extraRepairNote}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: modularSystemPrompt }] },
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
          responseSchema: CSAT_RESPONSE_SCHEMA,
        },
      });

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.draft,
        stage: "draft",
        payload: buildPayload(),
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 3,
        externalSignal: signal,
      });

      let normalized = normalizeQuestionResult(safeParseJsonResponse(rawText), targetType);

      // 마커 누락(예: 어휘 ①~⑤ 중 하나 누락, 삽입 위치 누락) 또는 보기 5개 불일치 감지 시 즉시 자동 재교정 호출
      if (normalized && normalized.is_suitable !== false) {
        const structuralIssues = validateQuestionStructure(normalized, targetType);
        if (structuralIssues.length > 0 && !signal?.aborted) {
          const repairNote = `\n\n<긴급 형식·마커 무결성 교정 지시 (최우선 수행)>\n직전 초안에서 다음 구조 오류가 감지되었습니다:\n- ${structuralIssues.join(
            "\n- "
          )}\n위 결함을 완벽히 수정하여 ①~⑤ 5개 마커와 5개 선택지가 단 하나도 누락되거나 중복되지 않도록 다시 작성하십시오.`;
          const retryRawText = await callAiWithResilience({
            modelTier: AI_STAGE_TIERS.draft,
            stage: "draft",
            payload: buildPayload(repairNote),
            customApiKey,
            timeoutMs: 35000,
            maxRetries: 2,
            externalSignal: signal,
          });
          normalized = normalizeQuestionResult(safeParseJsonResponse(retryRawText), targetType);
        }
      }

      return normalized;
    },
    [customApiKey, targetGrade]
  );

  const requestBlueprintPlannerAPI = useCallback(
    async (inputPassage, signal) => {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `다음 영어 지문의 담화 DNA를 [${bench.label} - ${bench.examRef}] 기준에 맞춰 정밀 분석하고, 최적의 출제 포트폴리오(3~4종)와 문항 간 중복 없는 타겟 분산 설계도를 작성하십시오.\n\n[입력 영어 지문]\n${sanitizeInputText(
                  inputPassage,
                  10000
                )}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: BLUEPRINT_PLANNER_SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
          responseSchema: BLUEPRINT_PLANNER_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.planner,
        stage: "planner",
        payload,
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey, targetGrade, wordGuide]
  );

  const requestBlindSolverAPI = useCallback(
    async (targetType, inputPassage, draftQuestionObj, signal) => {
      const blindSheet = buildBlindTestSheet(targetType, inputPassage, draftQuestionObj);
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `다음 시험지 문항을 읽고 정답 번호(1~5)와 선지별 소거 근거, 복수 정답/모호성 여부를 판정하십시오.\n\n${blindSheet}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: BLIND_SOLVER_SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0.05,
          responseMimeType: "application/json",
          responseSchema: BLIND_SOLVER_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.solver,
        stage: "solver",
        payload,
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey]
  );

  const requestCriticAuditAPI = useCallback(
    async (
      targetType,
      inputPassage,
      draftObj,
      solverAttempt,
      signal,
      orchestrationDirective = ""
    ) => {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const directiveNote = orchestrationDirective
        ? `\n\n[적용된 특별 출제·재생성 지침 (감수 시 존중 필수)]:\n${orchestrationDirective}`
        : "";
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `[목표 시험 기준]: ${bench.label} (${bench.examRef})\n[문항 유형]: ${targetType}\n[원문 지문]:\n${sanitizeInputText(
                  inputPassage,
                  6000
                )}${directiveNote}\n\n[출제위원 초안 JSON]:\n${JSON.stringify({
                  question: draftObj.question,
                  options: draftObj.options,
                  answer: draftObj.answer,
                  explanation: draftObj.explanation,
                })}\n\n[블라인드 수험생 풀이 결과]:\n- 선택 답안: ${
                  solverAttempt.selected_option_number
                }번 (확신도 ${solverAttempt.confidence_score}%)\n- 추론 요약: ${
                  solverAttempt.reasoning_trace
                }\n- 모호성 보고: ${solverAttempt.ambiguity_report}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: CRITIC_AUDIT_SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: CRITIC_AUDIT_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.audit,
        stage: "audit",
        payload,
        customApiKey,
        timeoutMs: 30000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey, targetGrade]
  );

  const requestCriticRefinerAPI = useCallback(
    async (
      targetType,
      inputPassage,
      draftObj,
      solverAttempt,
      intendedNum,
      signal,
      orchestrationDirective = ""
    ) => {
      const criticPrompt = buildCriticRefinerPrompt(targetType, targetGrade, wordGuide);
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const directiveNote = orchestrationDirective
        ? `\n\n[교사 특별 출제·재생성 요구 조건 (교정 시에도 반드시 유지)]:\n${orchestrationDirective}`
        : "";
      const payload = {
        contents: [
          {
            parts: [
              {
                text: `[목표 시험 기준]: ${bench.label} (${bench.examRef})\n[문항 유형]: ${targetType}\n[원문 지문]:\n${sanitizeInputText(
                  inputPassage,
                  8000
                )}${directiveNote}\n\n[출제위원 초안]:\n${JSON.stringify({
                  question: draftObj.question,
                  modified_passage: draftObj.modified_passage,
                  passage_structure: draftObj.passage_structure,
                  insertion_sentence: draftObj.insertion_sentence,
                  summary_sentence: draftObj.summary_sentence,
                  options: draftObj.options,
                  answer: draftObj.answer,
                  answer_detail: draftObj.answer_detail,
                  explanation: draftObj.explanation,
                  distractor_logic: draftObj.distractor_logic,
                })}\n\n[검출된 문제 상황]:\n- 출제자 의도 정답: ${intendedNum}번\n- 블라인드 수험생 선택 답안: ${
                  solverAttempt.selected_option_number
                }번 (확신도 ${solverAttempt.confidence_score}%)\n- 수험생 추론: ${
                  solverAttempt.reasoning_trace
                }\n- 수험생 모호성/결함 지적: ${
                  solverAttempt.ambiguity_report
                }\n- 수험생 선지별 평가: ${JSON.stringify(solverAttempt.option_evaluations)}`,
              },
            ],
          },
        ],
        systemInstruction: { parts: [{ text: criticPrompt }] },
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
          responseSchema: CRITIC_REFINER_SCHEMA,
        },
      };

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.refine,
        stage: "refine",
        payload,
        customApiKey,
        timeoutMs: 35000,
        maxRetries: 2,
        externalSignal: signal,
      });
      return safeParseJsonResponse(rawText);
    },
    [customApiKey, targetGrade, wordGuide]
  );

  const runAgenticPipeline = useCallback(
    async (
      targetType,
      targetStem,
      inputPassage,
      signal,
      labelPrefix = "",
      orchestrationDirective = ""
    ) => {
      const prefix = labelPrefix ? `[${labelPrefix}] ` : "";
      const localLogs = [];
      const recordLog = (role, color, msg) => {
        const entry = pushAgentLog(role, color, `${prefix}${msg}`);
        localLogs.push(entry);
      };

      setStatus("analyzing");
      setActiveStep(0);
      if (orchestrationDirective) {
        recordLog("설계기획자", "#818cf8", "타겟 분산 배정 및 선행 문항 중복 방지 지침 하달 완료");
      }
      recordLog(
        "출제위원",
        "#a855f7",
        `${activeBenchmark.label} 기준 적합성 심의 및 초안·매력적 교란지 설계 시작`
      );

      const draft = await requestSingleQuestionAPI(
        targetType,
        targetStem,
        inputPassage,
        signal,
        orchestrationDirective
      );

      if (draft.is_suitable === false) {
        recordLog("출제위원", "#f43f5e", "글감 부적합 판정 — 대체 추천 유형을 제안합니다.");
        return draft;
      }

      const intendedIdx = resolveAnswerIndex(draft.options, draft.answer);
      const intendedNum = intendedIdx !== -1 ? intendedIdx + 1 : 0;
      recordLog(
        "출제위원",
        "#a855f7",
        `초안 설계 완료 (의도한 정답: ${intendedNum}번) → 정답을 가린 채 블라인드 수험생에게 전달`
      );

      setStatus("blind_solving");
      setActiveStep(1);
      const solver1 = await requestBlindSolverAPI(targetType, inputPassage, draft, signal);
      const isMatch1 = intendedNum !== 0 && solver1.selected_option_number === intendedNum;

      const solverAttempts = [
        {
          round: 1,
          intendedAnswerNum: intendedNum,
          selectedOptionNum: solver1.selected_option_number,
          isMatch: isMatch1,
          confidence: solver1.confidence_score,
          hasAmbiguity: Boolean(solver1.has_ambiguity),
          ambiguityReport: solver1.ambiguity_report,
          reasoningTrace: solver1.reasoning_trace,
          optionEvaluations: solver1.option_evaluations,
        },
      ];

      if (pipelineLevelRef.current === "light") {
        const okLight = isMatch1 && !solver1.has_ambiguity;
        recordLog(
          "수험생AI",
          okLight ? "#10b981" : "#f59e0b",
          okLight
            ? `가벼운 검수 통과: 블라인드 풀이 정답 일치 (${solver1.selected_option_number}번, 확신도 ${solver1.confidence_score}%)`
            : `가벼운 검수 경고: 출제 의도 ${intendedNum}번 / 수험생 도출 ${solver1.selected_option_number}번 — 직접 확인하거나 정밀 검수로 다시 만드세요`
        );
        return {
          ...draft,
          agent_audit: {
            verdict: okLight ? "LIGHT_PASS" : "LIGHT_WARNING",
            finalConfidence: solver1.confidence_score || (okLight ? 85 : 50),
            solverAttempts,
            criticReport: {
              defectAnalysis: "",
              summary: okLight
                ? "가벼운 검수(블라인드 1회 풀이)에서 정답이 일치했습니다."
                : solver1.ambiguity_report || "가벼운 검수에서 정답 불일치 또는 모호성이 감지되었습니다.",
              checklist: [],
            },
            logs: localLogs,
          },
        };
      }

      setActiveStep(2);
      const needsSelfCorrection =
        !isMatch1 || Boolean(solver1.has_ambiguity) || (solver1.confidence_score ?? 0) < 85;

      if (!needsSelfCorrection) {
        recordLog(
          "수험생AI",
          "#06b6d4",
          `1차 블라인드 풀이 정답 일치! (${solver1.selected_option_number}번, 확신도 ${solver1.confidence_score}%)`
        );
        setStatus("reviewing");
        setActiveStep(3);
        const auditRes = await requestCriticAuditAPI(
          targetType,
          inputPassage,
          draft,
          solver1,
          signal,
          orchestrationDirective
        );

        if (!auditRes.needs_rewrite) {
          recordLog(
            "검토위원",
            "#10b981",
            `무결성 최종 승인 (신뢰도 ${auditRes.final_confidence}%): ${auditRes.audit_summary}`
          );
          return {
            ...draft,
            agent_audit: {
              verdict: "VERIFIED_PASS",
              finalConfidence: auditRes.final_confidence || solver1.confidence_score || 95,
              solverAttempts,
              criticReport: {
                defectAnalysis: "",
                summary: auditRes.audit_summary,
                checklist: auditRes.quality_checklist || [],
              },
              logs: localLogs,
            },
          };
        }

        recordLog(
          "검토위원",
          "#f59e0b",
          `선지 품질 보완 요청 감지 → 자가 교정 루프 전환: ${auditRes.audit_summary}`
        );
      } else {
        recordLog(
          "수험생AI",
          "#f59e0b",
          !isMatch1
            ? `정답 불일치 감지! (출제 의도: ${intendedNum}번 vs 수험생 도출: ${solver1.selected_option_number}번)`
            : `모호성/신뢰도 경고 감지 (확신도 ${solver1.confidence_score}%): ${
                solver1.ambiguity_report || "근거 보강 필요"
              }`
        );
      }

      setStatus("critic_refining");
      setActiveStep(3);
      recordLog(
        "검토위원",
        "#f97316",
        "결함 원인 분석 및 오답 선지·정답 단서 자가 교정(Self-Correction) 수행 중..."
      );

      const cleanedInputForCritic = cleanPassageForTargetType(inputPassage, targetType);
      const refined = await requestCriticRefinerAPI(
        targetType,
        cleanedInputForCritic,
        draft,
        solver1,
        intendedNum,
        signal,
        orchestrationDirective
      );

      let correctedDraft = normalizeQuestionResult(
        {
          ...draft,
          question: refined.question || draft.question,
          modified_passage:
            refined.modified_passage !== undefined && refined.modified_passage !== null
              ? refined.modified_passage
              : draft.modified_passage,
          summary_sentence:
            refined.summary_sentence !== undefined && refined.summary_sentence !== null
              ? refined.summary_sentence
              : draft.summary_sentence,
          passage_structure: refined.passage_structure || draft.passage_structure,
          insertion_sentence:
            refined.insertion_sentence !== undefined && refined.insertion_sentence !== null
              ? refined.insertion_sentence
              : draft.insertion_sentence,
          options:
            Array.isArray(refined.options) && refined.options.length === 5
              ? refined.options
              : draft.options,
          answer: refined.answer || draft.answer,
          answer_detail:
            refined.answer_detail !== undefined && refined.answer_detail !== null
              ? refined.answer_detail
              : draft.answer_detail,
          explanation: refined.explanation || draft.explanation,
          distractor_logic: refined.distractor_logic || draft.distractor_logic,
        },
        targetType
      );

      // 교정 과정에서 마커가 훼손된 경우 초안의 정상 마커 구조를 보존
      if (
        validateQuestionStructure(correctedDraft, targetType).length > 0 &&
        validateQuestionStructure(draft, targetType).length === 0
      ) {
        correctedDraft = draft;
      }

      const refinedAnsIdx = resolveAnswerIndex(correctedDraft.options, correctedDraft.answer);
      const refinedAnsNum = refinedAnsIdx !== -1 ? refinedAnsIdx + 1 : intendedNum;

      recordLog(
        "검토위원",
        "#f97316",
        `자가 교정 완료 (교정 정답: ${refinedAnsNum}번) → 2차 블라인드 재풀이 검증 요청`
      );

      setStatus("re_verifying");
      setActiveStep(4);
      const solver2 = await requestBlindSolverAPI(
        targetType,
        inputPassage,
        correctedDraft,
        signal
      );
      const isMatch2 = refinedAnsNum !== 0 && solver2.selected_option_number === refinedAnsNum;

      solverAttempts.push({
        round: 2,
        intendedAnswerNum: refinedAnsNum,
        selectedOptionNum: solver2.selected_option_number,
        isMatch: isMatch2,
        confidence: solver2.confidence_score,
        hasAmbiguity: Boolean(solver2.has_ambiguity),
        ambiguityReport: solver2.ambiguity_report,
        reasoningTrace: solver2.reasoning_trace,
        optionEvaluations: solver2.option_evaluations,
      });

      const finalPassed = isMatch2 && !solver2.has_ambiguity;
      recordLog(
        "수험생AI",
        finalPassed ? "#10b981" : "#f43f5e",
        finalPassed
          ? `2차 블라인드 재검증 통과! (${solver2.selected_option_number}번 일치, 확신도 ${solver2.confidence_score}%)`
          : `2차 재검증 완료 (수험생 도출: ${solver2.selected_option_number}번) — 교사 최종 확인 권장`
      );

      return {
        ...correctedDraft,
        agent_audit: {
          verdict: finalPassed ? "SELF_CORRECTED" : "WARNING_REVIEW",
          finalConfidence: solver2.confidence_score || 90,
          solverAttempts,
          criticReport: {
            defectAnalysis: refined.defect_analysis,
            summary: refined.refinement_summary,
            checklist: refined.quality_checklist || [],
          },
          logs: localLogs,
        },
      };
    },
    [
      activeBenchmark.label,
      pushAgentLog,
      requestSingleQuestionAPI,
      requestBlindSolverAPI,
      requestCriticAuditAPI,
      requestCriticRefinerAPI,
    ]
  );

  const handleRunBlueprintPlanner = useCallback(async () => {
    const validationErr = validatePassageInput(passage);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg("");
    setIsPlanningBlueprint(true);
    setStatus("planning");
    pushAgentLog("설계기획자", "#818cf8", "지문 담화 DNA 스캔 및 최적 N제 타겟 분산 설계 시작");

    try {
      const plan = await requestBlueprintPlannerAPI(passage, controller.signal);
      setBlueprint(plan);
      setStatus("idle");
      const recNames = (plan.recommended_portfolio || [])
        .map((r) => `${r.type_code}(${r.fit_score}%)`)
        .join(", ");
      pushAgentLog("설계기획자", "#10b981", `출제 설계도 완성 — 추천 포트폴리오: ${recNames}`);
      showToast("AI 지문 DNA 진단 및 N제 타겟 분산 설계도가 완성되었습니다!");
    } catch (err) {
      setErrorMsg("지문 진단 실패: " + (err.message || "다시 시도해 주세요."));
      setStatus("error");
    } finally {
      setIsPlanningBlueprint(false);
    }
  }, [passage, pushAgentLog, requestBlueprintPlannerAPI, showToast]);

  const executeGenerateSingle = useCallback(
    async (
      overrideType = null,
      overrideStem = null,
      overrideLabel = null,
      overrideDirective = "",
      appliedConditionLabel = "",
      replaceTarget = null
    ) => {
      const targetType = overrideType || currentType;
      const targetStem = overrideStem !== null ? overrideStem : stem;
      const targetLabel = overrideLabel || STEM_PRESETS[presetIdx]?.label || targetType;

      const validationErr = validatePassageInput(passage);
      if (validationErr) {
        setErrorMsg(validationErr);
        return;
      }
      if (!targetStem.trim()) {
        setErrorMsg("발문(Stem)을 입력하거나 유형을 선택해 주세요.");
        return;
      }

      const matchedPlan = blueprint?.recommended_portfolio?.find(
        (p) => p.type_code === targetType
      );
      const effectiveDirective =
        overrideDirective ||
        (matchedPlan?.assigned_target
          ? `[플래너 배정 타겟 구간]: ${matchedPlan.assigned_target}`
          : "");

      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setErrorMsg("");
      setResult(null);
      setCurrentBankId(null);
      setLiveAgentLogs([]);
      setStatus("analyzing");
      setActiveStep(0);

      stepTimersRef.current.forEach(clearTimeout);
      if (!agenticMode) {
        stepTimersRef.current = [
          setTimeout(() => setActiveStep(1), 700),
          setTimeout(() => {
            setActiveStep(2);
            setStatus("generating");
          }, 1800),
          setTimeout(() => {
            setActiveStep(3);
            setStatus("reviewing");
          }, 3400),
        ];
      }

      try {
        const rawParsed = agenticMode
          ? await runAgenticPipeline(
              targetType,
              targetStem,
              passage,
              controller.signal,
              "",
              effectiveDirective
            )
          : await requestSingleQuestionAPI(
              targetType,
              targetStem,
              passage,
              controller.signal,
              effectiveDirective
            );

        stepTimersRef.current.forEach(clearTimeout);

        const noteForBadge =
          !appliedConditionLabel && matchedPlan?.assigned_target
            ? `[플래너 배정 타겟 구간]: ${matchedPlan.assigned_target}`
            : "";

        const parsed =
          rawParsed.is_suitable !== false
            ? {
                ...rawParsed,
                ...(noteForBadge ? { orchestration_note: noteForBadge } : {}),
                ...(appliedConditionLabel
                  ? { applied_regen_condition: appliedConditionLabel }
                  : {}),
              }
            : rawParsed;

        setResult(parsed);
        setStatus("done");
        setActiveStep(5);

        if (parsed.is_suitable === false) {
          showToast(
            replaceTarget?.bankId
              ? "지문 적합성 심의 결과를 확인해 주세요. 기존 문항은 문제 은행에 그대로 있습니다."
              : "지문 적합성 심의 결과를 확인해 주세요."
          );
        } else {
          const savedId = saveItemToBank(targetType, targetLabel, passage, parsed, {
            replaceId: replaceTarget?.bankId,
          });
          setCurrentBankId(savedId);
          showToast(
            AUDIT_WARNING_VERDICTS.has(parsed.agent_audit?.verdict)
              ? "검수에서 확인할 점이 나왔습니다. 심의록을 열어 정답을 직접 확인해 주세요. (문제 은행에는 보관되었습니다)"
              : parsed.agent_audit?.verdict === "SELF_CORRECTED"
              ? "검토위원 자가 교정 및 재검증을 거쳐 무결성 문항이 완성되었습니다!"
              : agenticMode
              ? "블라인드 수험생 크로스체크 통과! 문제 은행에 자동 보관되었습니다."
              : "문항 생성 완료! 로컬 문제 은행에 자동 보관되었습니다."
          );
        }

        setTimeout(() => {
          resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 200);
      } catch (err) {
        stepTimersRef.current.forEach(clearTimeout);
        if (replaceTarget && abortControllerRef.current === controller) {
          setResult((cur) => cur ?? replaceTarget.result);
          setCurrentBankId((cur) => cur ?? replaceTarget.bankId);
        }
        setErrorMsg(err.message || "문항 생성 중 오류가 발생했습니다.");
        setStatus("error");
      }
    },
    [
      passage,
      stem,
      currentType,
      presetIdx,
      blueprint,
      agenticMode,
      runAgenticPipeline,
      requestSingleQuestionAPI,
      saveItemToBank,
      showToast,
    ]
  );

  const executeGenerateBatch = async (overrideTypes = null) => {
    const typesToRun = Array.isArray(overrideTypes) ? overrideTypes : selectedBatchTypes;
    const validationErr = validatePassageInput(passage);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    if (typesToRun.length === 0) {
      setErrorMsg("최소 1개 이상의 변형 유형을 선택해 주세요.");
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg("");
    setIsBatchRunning(true);
    setBatchViewMode("all");
    setLiveAgentLogs([]);
    setStatus("generating");
    setActiveStep(0);

    let activeBlueprint = blueprint;
    if (!activeBlueprint && agenticMode && typesToRun.length >= 2) {
      try {
        setStatus("planning");
        pushAgentLog(
          "설계기획자",
          "#818cf8",
          `N제 ${typesToRun.length}문항 간 타겟 중복 방지를 위한 사전 지문 DNA 스캔 중...`
        );
        activeBlueprint = await requestBlueprintPlannerAPI(passage, controller.signal);
        setBlueprint(activeBlueprint);
        pushAgentLog(
          "설계기획자",
          "#10b981",
          "사전 타겟 분산 설계 완료 → 공유 메모리 오케스트레이션 가동"
        );
      } catch {
        // 사전 플래너 실패 시에도 동적 공유 메모리만으로 중단 없이 진행
      }
      setStatus("generating");
    }

    const queue = typesToRun.map((tCode) => {
      const preset = STEM_PRESETS.find((p) => p.type === tCode);
      return {
        type: tCode,
        label: preset?.label || tCode,
        stem: preset?.value || "",
        status: "pending",
        result: null,
        bankId: null,
        error: null,
      };
    });
    setBatchResults(queue);

    setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 200);

    const sharedMemoryFootprints = [];
    let successCount = 0;

    for (let i = 0; i < queue.length; i++) {
      if (controller.signal.aborted) break;
      const target = queue[i];
      if (!agenticMode) {
        setActiveStep(Math.min(4, Math.floor(((i + 1) / queue.length) * 4)));
      }

      setBatchResults((prev) =>
        prev.map((item, idx) => (idx === i ? { ...item, status: "running" } : item))
      );

      const matchedPlan = activeBlueprint?.recommended_portfolio?.find(
        (p) => p.type_code === target.type
      );
      const directiveParts = [];
      if (matchedPlan?.assigned_target) {
        directiveParts.push(`• [플래너 지정 타겟 구간]: ${matchedPlan.assigned_target}`);
      }
      if (sharedMemoryFootprints.length > 0) {
        directiveParts.push(
          `• [선행 문항에서 이미 사용된 타겟 (중복 타겟팅 엄금)]:\n${sharedMemoryFootprints.join(
            "\n"
          )}\n→ 위 선행 문항들과 동일한 문장이나 동일한 어구/구문 포인트를 중복해서 타겟으로 삼지 말고, 지문 내 다른 논리 구간·다른 문장·다른 어법/어휘 포인트를 선정하여 세트 전체의 평가 범위와 변별력을 극대화하십시오.`
        );
      }
      const orchestrationDirective = directiveParts.join("\n\n");

      try {
        const rawParsed = agenticMode
          ? await runAgenticPipeline(
              target.type,
              target.stem,
              passage,
              controller.signal,
              `#${i + 1} ${target.label.split(" ")[0]}`,
              orchestrationDirective
            )
          : await requestSingleQuestionAPI(
              target.type,
              target.stem,
              passage,
              controller.signal,
              orchestrationDirective
            );

        const noteSummary =
          matchedPlan?.assigned_target ||
          (sharedMemoryFootprints.length > 0
            ? `선행 ${sharedMemoryFootprints.length}문항과 타겟 문장 분산 조율 적용`
            : "");

        const parsed =
          noteSummary && rawParsed.is_suitable !== false
            ? { ...rawParsed, orchestration_note: noteSummary }
            : rawParsed;

        let savedId = null;
        if (parsed.is_suitable !== false) {
          savedId = saveItemToBank(target.type, target.label, passage, parsed);
          successCount++;
          const footprint = extractQuestionFootprint(
            target.type,
            `문항 #${i + 1} (${target.label.split(" ")[0]})`,
            parsed
          );
          if (footprint) {
            sharedMemoryFootprints.push(footprint);
            pushAgentLog(
              "공유메모리",
              "#818cf8",
              `문항 #${i + 1} 타겟 등록 완료 → 후속 문항 중복 타겟팅 차단`
            );
          }
        }
        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === i
              ? {
                  ...item,
                  status: parsed.is_suitable === false ? "unsuitable" : "done",
                  result: parsed,
                  bankId: savedId,
                }
              : item
          )
        );
      } catch (err) {
        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === i ? { ...item, status: "error", error: err.message || "생성 실패" } : item
          )
        );
      }
    }

    setIsBatchRunning(false);
    setStatus("done");
    setActiveStep(5);
    if (!controller.signal.aborted) {
      showToast(`N제 타겟 분산 출제 완료! 적합 문항 ${successCount}건이 문제 은행에 보관되었습니다.`);
    }
  };

  const handleParseBulkToQueue = useCallback(
    (textToParse) => {
      const parsedBlocks = parseMultiPassagesFromText(
        textToParse,
        passageQueue.length + 1
      );
      if (parsedBlocks.length === 0) {
        setErrorMsg(
          "추출 가능한 영어 지문(18단어 이상)을 찾지 못했습니다. 지문 사이에 빈 줄(엔터 2번) 또는 [21번] 같은 제목 줄을 넣어 구분해 주세요."
        );
        return;
      }
      setErrorMsg("");
      const newItems = parsedBlocks.map((blk, idx) => ({
        id: `pq_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        title: blk.title,
        passage: blk.passage,
        wordCount: blk.wordCount,
        status: "pending",
        results: [],
        bankIds: [],
        error: null,
      }));
      setPassageQueue((prev) => [...prev, ...newItems]);
      setBulkPasteText("");
      setShowBulkPasteDrawer(false);
      showToast(`${newItems.length}개의 영어 지문이 일괄 출제 큐(Queue)에 등록되었습니다!`);
    },
    [passageQueue.length, showToast]
  );

  const handleQueueFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      handleParseBulkToQueue(raw);
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const executeGenerateQueue = async (onlyPending = true) => {
    if (queueTargetTypes.length === 0) {
      setErrorMsg("다지문 큐에서 지문당 출제할 유형을 최소 1개 이상 선택해 주세요.");
      return;
    }
    const runnableIndices = passageQueue
      .map((item, idx) =>
        !onlyPending || item.status === "pending" || item.status === "error" ? idx : -1
      )
      .filter((idx) => idx !== -1);

    if (runnableIndices.length === 0) {
      showToast("대기 중이거나 재시도할 지문이 없습니다. '전체 재실행'을 누르거나 새 지문을 추가해 주세요.");
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMsg("");
    setIsQueueRunning(true);
    setLiveAgentLogs([]);
    setStatus("generating");
    setActiveStep(0);

    let totalSavedCount = 0;
    const newlyCreatedBankIds = [];

    for (let r = 0; r < runnableIndices.length; r++) {
      if (controller.signal.aborted) break;
      const qIdx = runnableIndices[r];
      const qItem = passageQueue[qIdx];
      if (!qItem) continue;

      setPassageQueue((prev) =>
        prev.map((it, idx) =>
          idx === qIdx ? { ...it, status: "running", error: null, results: [], bankIds: [] } : it
        )
      );
      setExpandedQueueItemId(qItem.id);

      const perPassageFootprints = [];
      const itemGeneratedResults = [];
      const itemBankIds = [];
      let itemHadError = false;

      for (let t = 0; t < queueTargetTypes.length; t++) {
        if (controller.signal.aborted) break;
        const typeCode = queueTargetTypes[t];
        const preset = STEM_PRESETS.find((p) => p.type === typeCode);
        const typeLabel = preset?.label || typeCode;
        const typeStem = preset?.value || "";

        const directive =
          perPassageFootprints.length > 0
            ? `• [동일 지문 선행 문항 타겟 (중복 엄금)]:\n${perPassageFootprints.join("\n")}\n→ 위 선행 문항과 다른 문장·구간을 타겟팅하여 출제하십시오.`
            : "";

        try {
          const rawParsed = agenticMode
            ? await runAgenticPipeline(
                typeCode,
                typeStem,
                qItem.passage,
                controller.signal,
                `${qItem.title}·${typeLabel.split(" ")[0]}`,
                directive
              )
            : await requestSingleQuestionAPI(
                typeCode,
                typeStem,
                qItem.passage,
                controller.signal,
                directive
              );

          const savedId =
            rawParsed.is_suitable !== false
              ? saveItemToBank(typeCode, typeLabel, qItem.passage, rawParsed, {
                  folder: activeFolder,
                  tags: [qItem.title],
                  sourceTitle: qItem.title,
                })
              : null;

          if (savedId) {
            totalSavedCount++;
            itemBankIds.push(savedId);
            newlyCreatedBankIds.push(savedId);
            const fp = extractQuestionFootprint(typeCode, typeLabel.split(" ")[0], rawParsed);
            if (fp) perPassageFootprints.push(fp);
          }

          itemGeneratedResults.push({
            type: typeCode,
            label: typeLabel,
            result: rawParsed,
            bankId: savedId,
          });

          setPassageQueue((prev) =>
            prev.map((it, idx) =>
              idx === qIdx
                ? {
                    ...it,
                    results: [...itemGeneratedResults],
                    bankIds: [...itemBankIds],
                  }
                : it
            )
          );
        } catch (err) {
          itemHadError = true;
          setPassageQueue((prev) =>
            prev.map((it, idx) =>
              idx === qIdx
                ? { ...it, error: err.message || "일부 유형 출제 중 오류 발생" }
                : it
            )
          );
        }
      }

      setPassageQueue((prev) =>
        prev.map((it, idx) =>
          idx === qIdx
            ? {
                ...it,
                status:
                  itemGeneratedResults.length > 0
                    ? "done"
                    : itemHadError
                    ? "error"
                    : "pending",
              }
            : it
        )
      );
    }

    if (autoAddQueueToCart && newlyCreatedBankIds.length > 0) {
      setCartIds((prev) => [...new Set([...prev, ...newlyCreatedBankIds])]);
    }

    setIsQueueRunning(false);
    setStatus("done");
    setActiveStep(5);
    if (!controller.signal.aborted) {
      showToast(
        `다지문 큐 일괄 출제 완료! 총 ${totalSavedCount}문항이 [${activeFolder}] 폴더에 보관되었습니다.`
      );
    }
  };

  const handleCancelGeneration = () => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    stepTimersRef.current.forEach(clearTimeout);
    setIsBatchRunning(false);
    setIsQueueRunning(false);
    setStatus("idle");
    showToast("진행 중인 AI 요청을 취소했습니다.");
  };

  const difficultyType = generationMode === "single" ? currentType : null;
  const difficultyTarget = useMemo(
    () => (diffSeason === "off" ? null : resolveDifficultyTarget({ season: diffSeason, grade: targetGrade, band: diffBand, type: difficultyType })),
    [diffSeason, targetGrade, diffBand, difficultyType]
  );

  const runDifficultyCheck = async (text, target) => {
    if (!target) return { text, rows: [], fixed: false };
    const rows = compareToTarget(measurePassage(text), target);
    const critical = rows.filter((r) => r.status !== "ok" && ["words", "avg_sent", "fk"].includes(r.key));
    if (!diffAutoFix || critical.length === 0) return { text, rows, fixed: false };
    const fixedRaw = await callAiWithResilience({
      modelTier: AI_STAGE_TIERS.passage,
      stage: "passage",
      payload: {
        contents: [{ parts: [{ text: buildDifficultyFixPrompt(text, rows, target) }] }],
        generationConfig: { temperature: 0.3 },
      },
      customApiKey,
    });
    const fixedText = collapseToSingleParagraph(fixedRaw.trim());
    const rows2 = compareToTarget(measurePassage(fixedText), target);
    const bad = (r) => r.filter((x) => x.status !== "ok").length;
    return bad(rows2) <= bad(rows) ? { text: fixedText, rows: rows2, fixed: true } : { text, rows, fixed: false };
  };

  const difficultyToast = (check) => {
    if (!check.rows.length) return "";
    const ok = check.rows.filter((r) => r.status === "ok").length;
    return ` 난이도 실측 ${ok}/${check.rows.length}개 지표 적합${check.fixed ? " (1회 자동 재작성 반영)" : ""}.`;
  };

  const handleGeneratePassage = async () => {
    if (!topicKeyword.trim()) {
      setErrorMsg("생성할 지문의 중심 소재나 키워드를 입력해 주세요.");
      return;
    }
    setErrorMsg("");
    setIsGeneratingPassage(true);
    try {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];
      const isPractical =
        generationMode === "single" && (currentType === "purpose" || currentType === "mood");
      const isSummary = generationMode === "single" && currentType === "summary";
      const targetLenStr = difficultyTarget
        ? `${Math.round(difficultyTarget.metrics.words.lo)}~${Math.round(difficultyTarget.metrics.words.hi)}단어`
        : isPractical
        ? `${bench.wordRange.practical}단어`
        : isSummary
        ? `${bench.wordRange.summary}단어`
        : `${bench.wordRange.idealMin}~${bench.wordRange.idealMax}단어`;

      const prompt = `당신은 ${bench.examRef} 영어 지문 출제위원입니다.
중심 소재: "${sanitizeInputText(topicKeyword, 150)}"

<지문 설계 규격 (${bench.label} 실측 기준)>
1. 본문 분량 및 단일 문단 원칙: 정확히 ${targetLenStr} 내외로 작성하되, 문단 나누기나 줄바꿈 없이 반드시 '하나의 단일 문단(Single Paragraph)'으로 작성하십시오.
2. 문장·구문 밀도: ${bench.sentenceWords}
3. 소재·담화 전개: ${bench.syntaxAndThemes} (명시적 응집 장치인 지시사·대명사·연결어를 자연스럽게 포함하여 변형 출제가 용이하도록 설계)
4. 어휘 수준 및 각주(* 단어: 뜻) 규칙: ${bench.vocabPolicy}
   - 각주가 필요한 단어가 있을 경우 본문 바로 다음 줄에 "* word1: 한국어 뜻 ** word2: 한국어 뜻" 형식으로만 표기하십시오.
5. 마크다운 제목이나 부연 설명 없이 오직 영어 지문(및 필요한 경우 하단 * 각주 줄)만 출력하십시오.${
        difficultyTarget ? `\n\n${buildDifficultyDirective(difficultyTarget)}\n(위 난이도 수치가 앞의 일반 규격과 다르면 수치를 우선합니다.)` : ""
      }`;

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.passage,
        stage: "passage",
        payload: {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.6 },
        },
        customApiKey,
      });
      const check = await runDifficultyCheck(collapseToSingleParagraph(rawText.trim()), difficultyTarget);
      setPassage(check.text);
      setShowTopicInput(false);
      setTopicKeyword("");
      showToast(`${bench.label} 실제 기출 규격(${targetLenStr}, 단일 문단) 영어 지문이 생성되었습니다.${difficultyToast(check)}`);
    } catch (err) {
      setErrorMsg("지문 생성 실패: " + err.message);
    } finally {
      setIsGeneratingPassage(false);
    }
  };

  const handleLevelPassage = async () => {
    const err = validatePassageInput(passage);
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg("");
    setIsLevelingPassage(true);
    try {
      const bench = GRADE_BENCHMARKS[targetGrade] || GRADE_BENCHMARKS[3];

      const prompt = `아래 영어 지문의 핵심 논지와 문장 간 논리 결속 구조는 그대로 유지하되, [${bench.examRef} (${bench.label} / ${bench.cefr})] 실제 기출 수준에 완벽히 부합하도록 재작성(Paraphrase & Level-Calibrate)하라.

<학년별 실측 변환 규격>
1. 목표 본문 분량 및 단일 문단 원칙: ${
        difficultyTarget
          ? `${Math.round(difficultyTarget.metrics.words.lo)}~${Math.round(difficultyTarget.metrics.words.hi)}`
          : `${bench.wordRange.idealMin}~${bench.wordRange.idealMax}`
      }단어, 중간 줄바꿈 없는 '하나의 단일 문단(Single Paragraph)'으로 작성
2. 목표 통사·구문 복잡도: ${bench.sentenceWords}
3. 어휘 천장 및 하단 각주(* 단어: 뜻) 규칙: ${bench.vocabPolicy}
   - 해당 학년 교육과정 어휘 수준을 넘는 단어가 쓰였다면 본문 마지막 줄에 "* word: 한국어 뜻" 각주를 실제 모의고사/수능 시험지 형식으로 첨부하라.
4. 부가 설명 없이 재작성된 영어 본문(및 필요한 경우 하단 * 각주 줄)만 출력하라.${
        difficultyTarget ? `\n\n${buildDifficultyDirective(difficultyTarget)}\n(위 난이도 수치가 앞의 일반 규격과 다르면 수치를 우선한다.)` : ""
      }

[원본 지문]
${sanitizeInputText(passage, 8000)}`;

      const rawText = await callAiWithResilience({
        modelTier: AI_STAGE_TIERS.passage,
        stage: "passage",
        payload: {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3 },
        },
        customApiKey,
      });
      const check = await runDifficultyCheck(collapseToSingleParagraph(rawText.trim()), difficultyTarget);
      setPassage(check.text);
      showToast(`${bench.label}(${bench.examRef} 기준, 단일 문단)으로 지문이 재조정되었습니다.${difficultyToast(check)}`);
    } catch (e) {
      setErrorMsg("난이도 변환 실패: " + e.message);
    } finally {
      setIsLevelingPassage(false);
    }
  };

  const handleResetAll = () => {
    setResult(null);
    setCurrentBankId(null);
    setBatchResults([]);
    setBlueprint(null);
    setLiveAgentLogs([]);
    setStatus("idle");
    setActiveStep(0);
    setPassage("");
    setTopicKeyword("");
    setShowTopicInput(false);
    setErrorMsg("");
    window.scrollTo({ top: 0, behavior: "smooth" });
    showToast("작업 화면이 초기화되었습니다. 새 문항을 설계해 보세요!");
  };

  const findRecommendedPresetIdx = (resObj) => {
    if (!resObj) return -1;
    if (resObj.recommended_type_code) {
      const idx = STEM_PRESETS.findIndex(
        (p) => p.type === resObj.recommended_type_code.trim().toLowerCase()
      );
      if (idx !== -1 && idx !== presetIdx) return idx;
    }
    if (resObj.recommended_type) {
      const recStr = resObj.recommended_type.toLowerCase();
      const idx = STEM_PRESETS.findIndex(
        (p) =>
          p.type !== "custom" &&
          (recStr.includes(p.type) || recStr.includes(p.label.split(" ")[0].toLowerCase()))
      );
      if (idx !== -1 && idx !== presetIdx) return idx;
    }
    return -1;
  };

  const handleSwitchToRecommended = () => {
    const recIdx = findRecommendedPresetIdx(result);
    if (recIdx === -1) return;
    const nextPreset = STEM_PRESETS[recIdx];
    setPresetIdx(recIdx);
    setStem(nextPreset.value);
    showToast(`'${nextPreset.label}' 유형으로 즉시 전환하여 재출제합니다.`);
    executeGenerateSingle(nextPreset.type, nextPreset.value, nextPreset.label);
  };

  const handleToggleCart = useCallback((id) => {
    if (!id) return;
    setCartIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const handleBatchUpdateBankItems = useCallback(
    (updatedItemsById) => {
      if (!updatedItemsById || Object.keys(updatedItemsById).length === 0) return;
      setQuestionBank((prev) =>
        prev.map((item) => (updatedItemsById[item.id] ? updatedItemsById[item.id] : item))
      );
      if (currentBankId && updatedItemsById[currentBankId]?.result) {
        setResult(updatedItemsById[currentBankId].result);
      }
      setBatchResults((prev) =>
        prev.map((b) =>
          b.bankId && updatedItemsById[b.bankId]?.result
            ? { ...b, result: updatedItemsById[b.bankId].result }
            : b
        )
      );
    },
    [currentBankId]
  );

  const handleDeleteSingleResult = useCallback(() => {
    if (currentBankId) {
      setQuestionBank((prev) => prev.filter((item) => item.id !== currentBankId));
      setCartIds((prev) => prev.filter((cid) => cid !== currentBankId));
    }
    setResult(null);
    setCurrentBankId(null);
    setLiveAgentLogs([]);
    setStatus("idle");
    setActiveStep(0);
    showToast("현재 문항이 삭제되었습니다.");
  }, [currentBankId, showToast]);

  const handleRegenerateSingleResult = useCallback(
    (customCondition = "") => {
      const cleanCond =
        typeof customCondition === "string" ? sanitizeInputText(customCondition, 600).trim() : "";
      const prevSnapshot = result;

      const matchedPlan = blueprint?.recommended_portfolio?.find(
        (p) => p.type_code === currentType
      );
      const directiveParts = [];
      if (cleanCond) {
        directiveParts.push(buildTeacherRegenDirective(cleanCond, prevSnapshot));
      } else if (matchedPlan?.assigned_target) {
        directiveParts.push(`[플래너 배정 타겟 구간]: ${matchedPlan.assigned_target}`);
      }

      showToast(
        cleanCond
          ? `요청 조건("${cleanCond.slice(0, 28)}${cleanCond.length > 28 ? "..." : ""}")을 반영하여 재생성합니다.`
          : "기존 문항을 교체하여 다시 출제합니다."
      );
      executeGenerateSingle(null, null, null, directiveParts.join("\n\n"), cleanCond, {
        result: prevSnapshot,
        bankId: currentBankId,
      });
    },
    [result, currentBankId, blueprint, currentType, executeGenerateSingle, showToast]
  );

  const handleDeleteBatchItem = useCallback(
    (batchIdx) => {
      const targetItem = batchResults[batchIdx];
      if (targetItem?.bankId) {
        setQuestionBank((prev) => prev.filter((item) => item.id !== targetItem.bankId));
        setCartIds((prev) => prev.filter((cid) => cid !== targetItem.bankId));
      }
      setBatchResults((prev) => prev.filter((_, idx) => idx !== batchIdx));
      setBatchViewMode("all");
      showToast("선택한 문항이 삭제되었습니다.");
    },
    [batchResults, showToast]
  );

  const handleRegenerateBatchItem = useCallback(
    async (batchIdx, customCondition = "") => {
      const target = batchResults[batchIdx];
      if (!target || isBatchRunning || regeneratingBatchIdx !== null) return;

      const cleanCond =
        typeof customCondition === "string" ? sanitizeInputText(customCondition, 600).trim() : "";
      const prevSnapshot = target.result;

      if (abortControllerRef.current) abortControllerRef.current.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setErrorMsg("");
      setRegeneratingBatchIdx(batchIdx);
      setBatchResults((prev) =>
        prev.map((item, idx) =>
          idx === batchIdx ? { ...item, status: "running", error: null } : item
        )
      );

      // 세트 내 다른 완료 문항들의 타겟과 중복되지 않도록 공유 메모리 재구성
      const otherFootprints = batchResults
        .map((item, idx) =>
          idx !== batchIdx && item.status === "done" && item.result
            ? extractQuestionFootprint(
                item.type,
                `문항 #${idx + 1} (${item.label.split(" ")[0]})`,
                item.result
              )
            : null
        )
        .filter(Boolean);

      const matchedPlan = blueprint?.recommended_portfolio?.find(
        (p) => p.type_code === target.type
      );
      const directiveParts = [];
      if (cleanCond) {
        directiveParts.push(buildTeacherRegenDirective(cleanCond, prevSnapshot));
      } else if (matchedPlan?.assigned_target) {
        directiveParts.push(`• [플래너 지정 타겟 구간]: ${matchedPlan.assigned_target}`);
      }
      if (otherFootprints.length > 0) {
        directiveParts.push(
          `• [세트 내 타 문항 사용 타겟 (중복 엄금)]:\n${otherFootprints.join("\n")}`
        );
      }
      const orchestrationDirective = directiveParts.join("\n\n");

      try {
        const rawParsed = agenticMode
          ? await runAgenticPipeline(
              target.type,
              target.stem,
              passage,
              controller.signal,
              `재생성 #${batchIdx + 1} ${target.label.split(" ")[0]}`,
              orchestrationDirective
            )
          : await requestSingleQuestionAPI(
              target.type,
              target.stem,
              passage,
              controller.signal,
              orchestrationDirective
            );

        const parsed =
          rawParsed.is_suitable !== false
            ? {
                ...rawParsed,
                ...(orchestrationDirective && !cleanCond
                  ? {
                      orchestration_note:
                        matchedPlan?.assigned_target || "세트 내 타 문항과 타겟 분산 재조율 적용",
                    }
                  : {}),
                ...(cleanCond ? { applied_regen_condition: cleanCond } : {}),
              }
            : rawParsed;

        const savedId =
          parsed.is_suitable !== false
            ? saveItemToBank(target.type, target.label, passage, parsed, { replaceId: target.bankId })
            : null;

        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === batchIdx
              ? {
                  ...item,
                  status: parsed.is_suitable === false ? "unsuitable" : "done",
                  result: parsed,
                  bankId: savedId,
                  error: null,
                }
              : item
          )
        );
        setBatchErrorCondMap((prev) => {
          const copy = { ...prev };
          delete copy[batchIdx];
          return copy;
        });
        setStatus("done");
        setActiveStep(5);
        showToast(
          !savedId
            ? `문항 #${batchIdx + 1} 지문 적합성 심의 결과를 확인해 주세요.${target.bankId ? " 기존 문항은 문제 은행에 그대로 있습니다." : ""}`
            : cleanCond
            ? `문항 #${batchIdx + 1} 요청 조건 반영 재생성이 완료되었습니다!`
            : `문항 #${batchIdx + 1} [${target.label.split(" ")[0]}] 재생성이 완료되었습니다!`
        );
      } catch (err) {
        setBatchResults((prev) =>
          prev.map((item, idx) =>
            idx === batchIdx
              ? target.result
                ? { ...item, status: target.status }
                : { ...item, status: "error", error: err.message || "재생성 실패" }
              : item
          )
        );
        if (target.result) {
          showToast(`문항 #${batchIdx + 1} 재생성 실패: ${err.message || "다시 시도해 주세요."} 기존 문항을 그대로 둡니다.`);
        }
        setStatus("error");
      } finally {
        setRegeneratingBatchIdx(null);
      }
    },
    [
      batchResults,
      isBatchRunning,
      regeneratingBatchIdx,
      blueprint,
      agenticMode,
      runAgenticPipeline,
      requestSingleQuestionAPI,
      passage,
      saveItemToBank,
      showToast,
    ]
  );

  const handleUpdateSingleResult = useCallback(
    (updatedRes) => {
      setResult(updatedRes);
      if (currentBankId) {
        setQuestionBank((prev) =>
          prev.map((item) =>
            item.id === currentBankId ? { ...item, result: updatedRes } : item
          )
        );
      }
      showToast("발문·선택지 수정 사항이 문제 은행에도 반영되었습니다.");
    },
    [currentBankId, showToast]
  );

  const handleUpdateBatchResult = useCallback(
    (batchIdx, bankId, updatedRes) => {
      setBatchResults((prev) =>
        prev.map((item, i) => (i === batchIdx ? { ...item, result: updatedRes } : item))
      );
      if (bankId) {
        setQuestionBank((prev) =>
          prev.map((item) => (item.id === bankId ? { ...item, result: updatedRes } : item))
        );
      }
      showToast("N제 문항의 발문·선택지 수정 사항이 문제 은행에도 반영되었습니다.");
    },
    [showToast]
  );

  const isBusy =
    [
      "planning",
      "analyzing",
      "generating",
      "blind_solving",
      "reviewing",
      "critic_refining",
      "re_verifying",
    ].includes(status) ||
    isBatchRunning ||
    isQueueRunning ||
    regeneratingBatchIdx !== null ||
    isPlanningBlueprint;
  const typeHint = generationMode === "single" ? getTypeHint(currentType) : null;
  const recommendedIdx = result?.is_suitable === false ? findRecommendedPresetIdx(result) : -1;
  const completedBatchCount = batchResults.filter((b) =>
    ["done", "unsuitable", "error"].includes(b.status)
  ).length;
  const completedQueueCount = passageQueue.filter((q) => q.status === "done").length;
  const totalQueueBankIds = useMemo(
    () => passageQueue.flatMap((q) => q.bankIds || []).filter(Boolean),
    [passageQueue]
  );
  const cartItemsForPrint = useMemo(
    () => cartIds.map((id) => questionBank.find((b) => b.id === id)).filter(Boolean),
    [cartIds, questionBank]
  );
  const paginatedPrintPages = useMemo(
    () =>
      paginateExamItems(
        cartItemsForPrint,
        includeSolutionInExam,
        continuousColumnFlow
      ),
    [cartItemsForPrint, includeSolutionInExam, continuousColumnFlow]
  );

  return (
    <div
      className={`min-h-screen transition-colors duration-200 ${
        darkMode ? "theme-dark bg-[#090b14] text-slate-100" : "theme-light bg-slate-50 text-slate-900"
      } ${largeText ? "text-[17px]" : "text-[15px]"}`}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700;900&family=Noto+Serif+KR:wght@400;600;700;900&display=swap');
        body { font-family: 'Noto Sans KR', -apple-system, BlinkMacSystemFont, sans-serif; }

        .theme-light header {
          background-color: rgba(255, 255, 255, 0.92) !important;
          border-color: #e2e8f0 !important;
        }
        .theme-light .bg-slate-950,
        .theme-light .bg-slate-950\\/90,
        .theme-light .bg-slate-950\\/85,
        .theme-light .bg-slate-950\\/80,
        .theme-light .bg-slate-950\\/70,
        .theme-light .bg-slate-950\\/60,
        .theme-light .bg-slate-950\\/45 {
          background-color: #f8fafc !important;
        }
        .theme-light .bg-slate-900,
        .theme-light .bg-slate-900\\/90,
        .theme-light .bg-slate-900\\/85,
        .theme-light .bg-slate-900\\/80,
        .theme-light .bg-slate-900\\/75,
        .theme-light .bg-slate-900\\/60,
        .theme-light .bg-slate-900\\/40 {
          background-color: #ffffff !important;
        }
        .theme-light .bg-slate-800 {
          background-color: #f1f5f9 !important;
        }
        .theme-light .bg-slate-800:hover {
          background-color: #e2e8f0 !important;
        }
        .theme-light [class*="from-indigo-950"] {
          background-image: linear-gradient(to bottom right, #eef2ff, #ffffff, #f8fafc) !important;
        }
        .theme-light .bg-purple-950\\/25,
        .theme-light .bg-purple-950\\/20,
        .theme-light .bg-violet-950\\/30 {
          background-color: #f5f3ff !important;
        }
        .theme-light .bg-blue-950\\/25,
        .theme-light .bg-blue-950\\/30,
        .theme-light .bg-blue-950\\/20 {
          background-color: #eff6ff !important;
        }
        .theme-light .bg-emerald-950\\/35,
        .theme-light .bg-emerald-950\\/25,
        .theme-light .bg-emerald-950\\/20 {
          background-color: #ecfdf5 !important;
        }
        .theme-light .bg-amber-950\\/20 {
          background-color: #fffbeb !important;
        }
        .theme-light .bg-indigo-950\\/40,
        .theme-light .bg-indigo-950\\/35,
        .theme-light .bg-indigo-950\\/30,
        .theme-light .bg-indigo-950\\/25,
        .theme-light .bg-indigo-950\\/20 {
          background-color: #eef2ff !important;
        }
        .theme-light .bg-rose-950\\/40,
        .theme-light .bg-rose-950\\/30,
        .theme-light .bg-rose-950\\/25 {
          background-color: #fff1f2 !important;
        }
        .theme-light .border-slate-800,
        .theme-light .border-slate-800\\/90,
        .theme-light .border-slate-700,
        .theme-light .border-slate-700\\/70,
        .theme-light .border-slate-700\\/60,
        .theme-light .border-slate-600 {
          border-color: #cbd5e1 !important;
        }
        .theme-light .text-white:not(.bg-purple-600):not(.bg-blue-600):not(.bg-emerald-600):not(.bg-indigo-600):not(.bg-rose-500):not(.bg-rose-600):not([class*="from-purple-600"]):not([class*="from-cyan-500"]) {
          color: #0f172a !important;
        }
        .theme-light .text-slate-100,
        .theme-light .text-slate-200 {
          color: #1e293b !important;
        }
        .theme-light .text-slate-300 {
          color: #334155 !important;
        }
        .theme-light .text-slate-400,
        .theme-light .text-slate-500 {
          color: #64748b !important;
        }
        .theme-light .text-purple-200,
        .theme-light .text-purple-300,
        .theme-light .text-violet-100,
        .theme-light .text-violet-200,
        .theme-light .text-violet-300 {
          color: #6d28d9 !important;
        }
        .theme-light .text-blue-200,
        .theme-light .text-blue-300 {
          color: #1d4ed8 !important;
        }
        .theme-light .text-emerald-50,
        .theme-light .text-emerald-100,
        .theme-light .text-emerald-200,
        .theme-light .text-emerald-300 {
          color: #047857 !important;
        }
        .theme-light .text-amber-200,
        .theme-light .text-amber-300 {
          color: #b45309 !important;
        }
        .theme-light .text-indigo-100,
        .theme-light .text-indigo-200,
        .theme-light .text-indigo-300 {
          color: #4338ca !important;
        }
        .theme-light .text-cyan-200,
        .theme-light .text-cyan-300,
        .theme-light .text-teal-200 {
          color: #0e7490 !important;
        }
        .theme-light .text-rose-50,
        .theme-light .text-rose-200,
        .theme-light .text-rose-300 {
          color: #be123c !important;
        }

        #csat-print-portal {
          display: none;
        }

        @media print {
          @page {
            size: A4 portrait;
            margin: 8mm;
          }
          html, body {
            background: #ffffff !important;
            color: #111827 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: visible !important;
            height: auto !important;
          }
          #csat-screen-root {
            display: none !important;
          }
          #csat-print-portal {
            display: block !important;
            width: 100% !important;
            background: #ffffff !important;
          }
          .csat-print-page {
            page-break-after: always;
            break-after: page;
            box-shadow: none !important;
            border-radius: 0 !important;
            margin: 0 auto !important;
          }
          .csat-print-page:last-child {
            page-break-after: auto;
            break-after: auto;
          }
        }
      `}</style>

      <div id="csat-screen-root">
      {!isOnline && (
        <div
          role="alert"
          className="bg-rose-600 text-white text-xs sm:text-sm font-extrabold text-center py-2 px-4"
        >
          ⚠️ 현재 오프라인 상태입니다. 인터넷 연결이 복구될 때까지 AI 출제는 제한되지만, 로컬 문제 은행과 인쇄는 정상 이용 가능합니다.
        </div>
      )}

      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-full bg-emerald-500 text-slate-950 text-xs sm:text-sm font-extrabold shadow-2xl flex items-center gap-2"
        >
          <span>✓</span> {toastMsg}
        </div>
      )}

      <QuestionBankModal
        isOpen={bankModalOpen}
        initialTab={bankModalTab}
        onClose={() => setBankModalOpen(false)}
        bank={questionBank}
        folders={folders}
        onCreateFolder={handleCreateFolder}
        onDeleteFolder={handleDeleteFolder}
        onUpdateBankItemMeta={handleUpdateBankItemMeta}
        onRecordFieldStats={handleRecordFieldStats}
        onAddMultipleToCart={handleAddMultipleToCart}
        cartIds={cartIds}
        examTitle={examTitle}
        onChangeExamTitle={setExamTitle}
        includeSolutionInExam={includeSolutionInExam}
        onToggleIncludeSolution={() => setIncludeSolutionInExam((v) => !v)}
        continuousColumnFlow={continuousColumnFlow}
        onToggleContinuousColumnFlow={() => setContinuousColumnFlow((v) => !v)}
        onExportBankJson={handleExportBankJson}
        onImportBankJsonFile={handleImportBankJsonFile}
        onToggleCart={handleToggleCart}
        onMoveCartItem={(idx, dir) => {
          setCartIds((prev) => {
            const next = [...prev];
            const target = idx + dir;
            if (target < 0 || target >= next.length) return prev;
            [next[idx], next[target]] = [next[target], next[idx]];
            return next;
          });
        }}
        onClearCart={() => {
          setCartIds([]);
          showToast("시험지 장바구니를 비웠습니다.");
        }}
        onDeleteBankItem={(id) => {
          setQuestionBank((prev) => prev.filter((b) => b.id !== id));
          setCartIds((prev) => prev.filter((cid) => cid !== id));
          showToast("문항이 삭제되었습니다.");
        }}
        onClearBank={() => {
          setQuestionBank([]);
          setCartIds([]);
          showToast("보관함이 초기화되었습니다.");
        }}
        onBatchUpdateBankItems={handleBatchUpdateBankItems}
        onLoadItemToEditor={(item) => {
          setGenerationMode("single");
          if (item.grade) setTargetGrade(item.grade);
          const foundIdx = STEM_PRESETS.findIndex((p) => p.type === item.type);
          if (foundIdx !== -1) {
            setPresetIdx(foundIdx);
            setStem(item.result?.question || STEM_PRESETS[foundIdx].value);
          }
          setPassage(item.passage || "");
          setResult(item.result);
          setCurrentBankId(item.id);
          setLiveAgentLogs(item.result?.agent_audit?.logs || []);
          setStatus("done");
          setActiveStep(5);
          showToast("선택한 문항을 편집 화면으로 불러왔습니다.");
        }}
        showToast={showToast}
      />

      <header className="border-b border-slate-800 bg-slate-950/80 backdrop-blur sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              aria-hidden="true"
              className="w-9 h-9 rounded-xl flex items-center justify-center text-base font-black text-white bg-gradient-to-br from-purple-600 to-indigo-600 shadow-lg"
            >
              수
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base sm:text-lg font-black text-white m-0">
                  CSAT 문항 제작 엔진 v6.1
                </h1>
                <span className="text-[11px] px-2 py-0.5 rounded-full font-extrabold bg-cyan-500/20 text-cyan-200 border border-cyan-400/35">
                  고1·고2 학평 & 2027 대수능 기출 보정
                </span>
              </div>
              <p className="text-xs text-slate-400 m-0 hidden sm:block">
                학년별 어휘·각주·지문 길이 실측 반영 · 문항 JSON 저장·불러오기 · 연속 다단 2단 시험지 PDF
              </p>
            </div>
          </div>

          <nav aria-label="주요 기능 및 화면 설정" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLargeText((v) => !v)}
              aria-pressed={largeText}
              title="글자 크기 확대/표준 전환"
              className={`px-2.5 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer ${
                largeText
                  ? "bg-purple-600 text-white border-purple-500"
                  : "bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500"
              }`}
            >
              가+ 큰글씨
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((v) => !v)}
              aria-pressed={darkMode}
              title="다크모드 / 라이트모드 전환"
              className={`px-3 py-2 rounded-xl text-xs font-extrabold border transition cursor-pointer flex items-center gap-1.5 ${
                darkMode
                  ? "bg-slate-900 text-amber-300 border-slate-700 hover:border-amber-400/60"
                  : "bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200"
              }`}
            >
              {darkMode ? "🌙 다크모드" : "☀️ 라이트모드"}
            </button>

            <input
              ref={bankJsonInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="문항 JSON 파일 선택"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                handleImportBankJsonFile(f);
              }}
            />
            <button
              type="button"
              onClick={() => handleExportBankJson("all")}
              title="보관함의 모든 문항을 JSON 파일로 저장합니다"
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/30 transition cursor-pointer"
            >
              ⬇️ JSON 저장
            </button>
            <button
              type="button"
              onClick={() => bankJsonInputRef.current?.click()}
              title="저장해 둔 JSON 파일의 문항을 보관함에 추가합니다(같은 문항은 건너뜀)"
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-sky-500/20 text-sky-200 border border-sky-400/35 hover:bg-sky-500/30 transition cursor-pointer"
            >
              ⬆️ JSON 불러오기
            </button>

            <button
              type="button"
              onClick={() => {
                setBankModalTab("history");
                setBankModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 transition cursor-pointer flex items-center gap-1.5"
            >
              🗄️ 문제 은행
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-purple-500 text-white">
                {questionBank.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBankModalTab("cart");
                setBankModalOpen(true);
              }}
              className="px-3 py-2 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 hover:bg-amber-500/30 transition cursor-pointer flex items-center gap-1.5"
            >
              🛒 장바구니
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-amber-400 text-slate-950 font-black">
                {cartIds.length}
              </span>
            </button>
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 sm:p-6 pb-20 flex flex-col lg:flex-row gap-6">
        <div className="flex-1 min-w-0">
          <div className="p-3.5 sm:p-4 rounded-2xl mb-4 bg-slate-900 border border-emerald-500/30 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-emerald-300 flex items-center gap-1.5">
                  <span>🎓 출제 목표 학년·기출 수준 기준</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-200 border border-emerald-400/30">
                    {activeBenchmark.examRef} 실측 반영
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 m-0 mt-0.5">
                  선택한 학년 기준이 <strong>문항·선택지 어휘 수준, 어법 포인트, 지문 생성 분량, 하단 각주(* 단어: 뜻)</strong>에 동시 적용됩니다.
                </p>
              </div>

              <div
                role="group"
                aria-label="출제 목표 학년 선택"
                className="flex p-1 rounded-xl bg-slate-950 border border-slate-800 shrink-0"
              >
                {[1, 2, 3].map((gNum) => {
                  const active = targetGrade === gNum;
                  return (
                    <button
                      key={gNum}
                      type="button"
                      disabled={isBusy}
                      onClick={() => setTargetGrade(gNum)}
                      aria-pressed={active}
                      className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                        active
                          ? "bg-emerald-500 text-slate-950 shadow"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {gNum === 3 ? "고3 대수능" : `고${gNum} 학평`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
              <div className="px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-300">
                <strong className="text-emerald-300">권장 지문 길이:</strong>{" "}
                {wordGuide ? (
                  <>
                    <span className="text-emerald-200 font-bold">{wordGuide.short} 실측</span> {wordIdeal.lo}~{wordIdeal.hi}단어{" "}
                    <span className="text-slate-500">
                      (실용문·심경 {wordGuide.practical.lo}~{wordGuide.practical.hi}w · 요약 {wordGuide.summary.lo}~{wordGuide.summary.hi}w)
                    </span>
                  </>
                ) : (
                  <>
                    {activeBenchmark.wordRange.idealMin}~{activeBenchmark.wordRange.idealMax}단어{" "}
                    <span className="text-slate-500">(요약 {activeBenchmark.wordRange.summary}w)</span>
                  </>
                )}
              </div>
              <div className="px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-300">
                <strong className="text-emerald-300">어휘 수준:</strong> {activeBenchmark.cefr} + 기출형 *각주
              </div>
              <div className="px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-slate-300 truncate">
                <strong className="text-emerald-300">문장 밀도:</strong> {activeBenchmark.sentenceWords}
              </div>
            </div>
          </div>

          {/* 출제 문항 자동 보관 폴더 & 출처 태그 지정 바 (+ 폴더 JSON 저장) */}
          <div className="p-3.5 rounded-2xl mb-4 bg-slate-900/90 border border-purple-500/30 flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span className="text-xs font-extrabold text-purple-300">📁 보관 폴더:</span>
              <select
                value={activeFolder}
                onChange={(e) => setActiveFolder(e.target.value)}
                aria-label="출제 문항 자동 저장 폴더"
                className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-950 border border-slate-700 text-white cursor-pointer"
              >
                {folders.map((fname) => (
                  <option key={fname} value={fname}>
                    {fname}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowQuickFolderAdd((v) => !v)}
                title="새 보관 폴더 추가"
                className="px-2 py-1.5 rounded-xl text-xs font-extrabold bg-purple-500/20 text-purple-200 border border-purple-400/35 hover:bg-purple-500/30 cursor-pointer"
              >
                + 폴더
              </button>
              <button
                type="button"
                onClick={() => handleExportBankJson(activeFolder)}
                title={`'${activeFolder}' 폴더의 문항만 JSON 파일로 저장합니다`}
                className="px-2.5 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-500/15 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/25 cursor-pointer"
              >
                ⬇️ 폴더 JSON
              </button>
            </div>

            {showQuickFolderAdd ? (
              <div className="flex items-center gap-1.5 flex-1">
                <input
                  type="text"
                  value={quickFolderName}
                  onChange={(e) => setQuickFolderName(e.target.value)}
                  placeholder="새 폴더명 입력 (예: 1학기 기말 후보)..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && quickFolderName.trim()) {
                      handleCreateFolder(quickFolderName);
                      setQuickFolderName("");
                      setShowQuickFolderAdd(false);
                    }
                  }}
                  className="flex-1 px-3 py-1.5 rounded-xl text-xs bg-slate-950 border border-purple-400 text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (quickFolderName.trim()) {
                      handleCreateFolder(quickFolderName);
                      setQuickFolderName("");
                      setShowQuickFolderAdd(false);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-purple-600 text-white cursor-pointer"
                >
                  추가
                </button>
                <button
                  type="button"
                  onClick={() => setShowQuickFolderAdd(false)}
                  className="px-2 py-1.5 rounded-xl text-xs bg-slate-800 text-slate-300 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <span className="text-xs font-extrabold text-cyan-300 shrink-0">🏷️ 출처·태그:</span>
                <input
                  type="text"
                  value={activeTagsInput}
                  onChange={(e) => setActiveTagsInput(e.target.value)}
                  placeholder="쉼표로 태그 입력 (예: 26년 9월 고2, 수능특강 4강, 기말후보) — 출제 시 자동 부착"
                  aria-label="출제 문항 자동 부착 출처 태그"
                  className="flex-1 px-3 py-1.5 rounded-xl text-xs bg-slate-950 border border-slate-700 focus:border-cyan-400 text-white outline-none"
                />
              </div>
            )}
          </div>

          <div
            role="tablist"
            aria-label="출제 모드 선택"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-1.5 rounded-2xl mb-5 bg-slate-900 border border-slate-800"
          >
            <button
              type="button"
              role="tab"
              aria-selected={generationMode === "single"}
              onClick={() => !isBusy && setGenerationMode("single")}
              className={`py-3 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer ${
                generationMode === "single"
                  ? "bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              🎯 단일 문항 정밀 출제
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={generationMode === "batch"}
              onClick={() => !isBusy && setGenerationMode("batch")}
              className={`py-3 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer ${
                generationMode === "batch"
                  ? "bg-gradient-to-r from-amber-500 to-orange-600 text-slate-950 shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              📚 1지문 다문항(N제) 세트
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={generationMode === "queue"}
              onClick={() => !isBusy && setGenerationMode("queue")}
              className={`py-3 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                generationMode === "queue"
                  ? "bg-gradient-to-r from-cyan-500 to-teal-500 text-slate-950 shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <span>🗂️ 다지문 일괄 큐</span>
              {passageQueue.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-slate-950/30 text-current">
                  {passageQueue.length}
                </span>
              )}
            </button>
          </div>

          {generationMode === "queue" ? (
            <div className="space-y-4 mb-5">
              {/* 1. 다지문 일괄 입력·분리 드로어 */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-cyan-500/35 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="m-0 text-sm font-black text-cyan-200">
                      🗂️ 다지문 일괄 큐(Multi-Passage Queue) 등록
                    </h3>
                    <p className="text-xs text-slate-400 m-0 mt-0.5">
                      모의고사·부교재 지문 여러 편을 한꺼번에 붙여넣으면 지문별로 자동 분리하고 출처 제목(`[21번]` 등)까지 태그로 추출합니다.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      ref={queueTxtInputRef}
                      type="file"
                      accept=".txt"
                      onChange={handleQueueFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => queueTxtInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                    >
                      📂 .TXT 파일 올리기
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setBulkPasteText(MULTI_PASSAGE_SAMPLE);
                        setShowBulkPasteDrawer(true);
                        showToast("기출 다지문 샘플 3편을 입력창에 불러왔습니다. [큐에 분리 등록]을 눌러보세요!");
                      }}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-500/15 text-purple-200 border border-purple-400/30 hover:bg-purple-500/25 cursor-pointer"
                    >
                      📄 다지문 샘플 3편
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowBulkPasteDrawer((v) => !v)}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-cyan-200 cursor-pointer"
                    >
                      {showBulkPasteDrawer ? "접기 ▴" : "지문 추가 열기 ▾"}
                    </button>
                  </div>
                </div>

                {showBulkPasteDrawer && (
                  <div className="space-y-2.5 pt-1">
                    <textarea
                      value={bulkPasteText}
                      onChange={(e) => setBulkPasteText(e.target.value)}
                      rows={7}
                      placeholder={`여러 지문을 한 번에 붙여넣으세요. 구분 예시:\n[26년 9월 고2 21번]\n영어 지문 본문...\n\n[26년 9월 고2 22번]\n영어 지문 본문...\n(또는 지문 사이 빈 줄 / === 구분선 모두 자동 인식)`}
                      className="w-full p-3.5 rounded-xl bg-slate-950 border border-slate-700 focus:border-cyan-400 text-white text-xs sm:text-sm leading-relaxed font-serif outline-none resize-y"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400">
                        💡 각 지문의 줄바꿈은 자동으로 1문단 병합되며, 하단 `* 단어: 뜻` 각주도 지문별로 안전하게 유지됩니다.
                      </span>
                      <button
                        type="button"
                        disabled={isBusy || !bulkPasteText.trim()}
                        onClick={() => handleParseBulkToQueue(bulkPasteText)}
                        className="px-4 py-2 rounded-xl text-xs font-black bg-cyan-500 hover:bg-cyan-400 text-slate-950 disabled:opacity-40 cursor-pointer shadow"
                      >
                        ➕ 지문 자동 분리 후 큐에 등록
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 2. 지문당 출제할 유형 선택 */}
              <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-extrabold text-teal-300">
                      🎯 각 지문마다 생성할 문항 유형 ({queueTargetTypes.length}종 선택 → 총{" "}
                      {passageQueue.length * queueTargetTypes.length}문항 예정 · Claude 호출{" "}
                      {formatAiCallRange(pipelineLevel, passageQueue.length * queueTargetTypes.length)})
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoAddQueueToCart}
                      onChange={(e) => setAutoAddQueueToCart(e.target.checked)}
                      className="accent-amber-400"
                    />
                    출제 완료 문항 자동으로 시험지 장바구니 담기
                  </label>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {STEM_PRESETS.filter((p) => p.type !== "custom").map((p) => {
                    const checked = queueTargetTypes.includes(p.type);
                    const meta = TYPE_META[p.type] || TYPE_META.custom;
                    return (
                      <button
                        key={p.type}
                        type="button"
                        disabled={isBusy}
                        aria-pressed={checked}
                        onClick={() =>
                          setQueueTargetTypes((prev) =>
                            prev.includes(p.type)
                              ? prev.filter((x) => x !== p.type)
                              : [...prev, p.type]
                          )
                        }
                        className={`px-2.5 py-2 rounded-xl text-left text-xs font-bold flex items-center gap-1.5 border transition cursor-pointer ${
                          checked
                            ? "bg-slate-800 text-white border-cyan-400 ring-1 ring-cyan-400/40"
                            : "bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200"
                        }`}
                      >
                        <span>{checked ? "✅" : meta.emoji}</span>
                        <span className="truncate">{p.label.split(" (")[0]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. 등록된 지문 큐 리스트 */}
              <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs sm:text-sm font-extrabold text-white">
                    📋 대기열 지문 목록 ({completedQueueCount} / {passageQueue.length}편 출제 완료)
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {totalQueueBankIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleAddMultipleToCart(totalQueueBankIds)}
                        className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 cursor-pointer"
                      >
                        🛒 생성된 {totalQueueBankIds.length}문항 전체 장바구니 담기
                      </button>
                    )}
                    {passageQueue.some((q) => q.status === "done") && !isBusy && (
                      <button
                        type="button"
                        onClick={() =>
                          setPassageQueue((prev) => prev.filter((q) => q.status !== "done"))
                        }
                        className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 cursor-pointer"
                      >
                        완료 지문 정리
                      </button>
                    )}
                    {passageQueue.length > 0 && !isBusy && (
                      <button
                        type="button"
                        onClick={() => setPassageQueue([])}
                        className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30 cursor-pointer"
                      >
                        큐 전체 비우기
                      </button>
                    )}
                  </div>
                </div>

                {passageQueue.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl">
                    등록된 지문이 없습니다. 위 입력창에 여러 지문을 붙여넣거나 [📄 다지문 샘플 3편]을 눌러 시작해 보세요.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {passageQueue.map((qItem, qIdx) => {
                      const isExpanded = expandedQueueItemId === qItem.id;
                      const statusMeta =
                        qItem.status === "done"
                          ? { label: `출제 완료 (${qItem.results?.length || 0}문항)`, cls: "bg-emerald-500/20 text-emerald-300 border-emerald-400/40" }
                          : qItem.status === "running"
                          ? { label: "AI 출제 진행 중⏳", cls: "bg-cyan-500/20 text-cyan-200 border-cyan-400/40 animate-pulse" }
                          : qItem.status === "error"
                          ? { label: "오류 발생", cls: "bg-rose-500/20 text-rose-300 border-rose-400/40" }
                          : { label: "대기 중", cls: "bg-slate-800 text-slate-300 border-slate-700" };

                      return (
                        <div
                          key={qItem.id}
                          className="p-3.5 rounded-xl bg-slate-950/85 border border-slate-800 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="w-6 h-6 rounded-full bg-cyan-500/20 text-cyan-300 text-xs font-black flex items-center justify-center shrink-0">
                                {qIdx + 1}
                              </span>
                              <input
                                type="text"
                                value={qItem.title}
                                disabled={isBusy}
                                aria-label={`큐 지문 ${qIdx + 1} 출처 제목`}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPassageQueue((prev) =>
                                    prev.map((it, idx) =>
                                      idx === qIdx ? { ...it, title: val } : it
                                    )
                                  );
                                }}
                                className="px-2.5 py-1 rounded-lg text-xs font-extrabold bg-slate-900 border border-slate-700 text-white w-44 sm:w-56"
                              />
                              <span className="text-[11px] font-mono text-slate-400 shrink-0">
                                {qItem.wordCount}w
                              </span>
                              <span
                                className={`text-[11px] px-2 py-0.5 rounded-md font-extrabold border shrink-0 ${statusMeta.cls}`}
                              >
                                {statusMeta.label}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {qItem.results?.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedQueueItemId(isExpanded ? null : qItem.id)
                                  }
                                  className="px-2.5 py-1 rounded-lg text-xs font-bold bg-purple-500/20 text-purple-200 border border-purple-400/35 cursor-pointer"
                                >
                                  {isExpanded ? "문항 접기 ▴" : `문항 보기 (${qItem.results.length}) ▾`}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setPassage(qItem.passage);
                                  setGenerationMode("single");
                                  showToast(`'${qItem.title}' 지문을 단일 편집창으로 불러왔습니다.`);
                                }}
                                className="px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
                              >
                                편집창 열기
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  setPassageQueue((prev) => prev.filter((_, idx) => idx !== qIdx))
                                }
                                className="px-2 py-1 rounded-lg text-xs bg-rose-500/15 text-rose-300 cursor-pointer"
                              >
                                ✕
                              </button>
                            </div>
                          </div>

                          <div className="text-xs text-slate-400 truncate font-serif">
                            {qItem.passage}
                          </div>

                          {qItem.error && (
                            <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-500/30 px-3 py-1.5 rounded-lg">
                              ⚠️ {qItem.error}
                            </div>
                          )}

                          {isExpanded && qItem.results?.length > 0 && (
                            <div className="pt-3 border-t border-slate-800 space-y-3">
                              {qItem.results.map((rEntry, rIdx) => (
                                <QuestionResultCard
                                  key={`${qItem.id}_${rEntry.type}_${rIdx}`}
                                  result={rEntry.result}
                                  itemType={rEntry.type}
                                  itemLabel={rEntry.label}
                                  rawPassage={qItem.passage}
                                  questionNumber={rIdx + 1}
                                  sourceTitle={qItem.title}
                                  folderName={activeFolder}
                                  itemTags={parseTagList([
                                    ...parseTagList(activeTagsInput),
                                    qItem.title,
                                  ])}
                                  bankId={rEntry.bankId}
                                  isInCart={
                                    rEntry.bankId ? cartIds.includes(rEntry.bankId) : false
                                  }
                                  onToggleCart={handleToggleCart}
                                  darkMode={darkMode}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : generationMode === "single" ? (
            <div className="space-y-4 mb-4">
              <div>
                <label
                  htmlFor="question-type-select"
                  className="block text-xs font-extrabold text-slate-300 mb-1.5"
                >
                  평가 유형 선택
                </label>
                <select
                  id="question-type-select"
                  value={presetIdx}
                  onChange={(e) => {
                    const i = Number(e.target.value);
                    setPresetIdx(i);
                    setStem(STEM_PRESETS[i].value);
                  }}
                  className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 text-white font-bold focus:border-purple-400 outline-none cursor-pointer"
                >
                  {GROUPS.map((g) => (
                    <optgroup key={g} label={"─ " + g}>
                      {STEM_PRESETS.filter((p) => p.group === g).map((p) => {
                        const i = STEM_PRESETS.indexOf(p);
                        return (
                          <option key={i} value={i}>
                            {p.label}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))}
                </select>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-extrabold"
                    style={{
                      background: currentMeta.color + "20",
                      color: currentMeta.color,
                      border: `1px solid ${currentMeta.color}40`,
                    }}
                  >
                    {currentMeta.emoji} {STEM_PRESETS[presetIdx]?.label}
                  </span>
                </div>
              </div>

              {currentType !== "custom" && (
                <FieldCalibrationHint
                  cal={currentFieldCal}
                  bandKey={fieldTargetBand}
                  onChangeBand={setFieldTargetBand}
                  typeLabel={STEM_PRESETS[presetIdx]?.label || currentType}
                />
              )}

              <div>
                <label
                  htmlFor="stem-textarea"
                  className="block text-xs font-extrabold text-slate-300 mb-1.5"
                >
                  발문 (Stem)
                </label>
                <textarea
                  id="stem-textarea"
                  value={stem}
                  onChange={(e) => setStem(e.target.value)}
                  rows={2}
                  className="w-full p-3 rounded-xl bg-slate-900 border border-slate-700 text-white leading-relaxed focus:border-purple-400 outline-none resize-y"
                />
              </div>
            </div>
          ) : (
            <div className="p-4 sm:p-5 rounded-2xl mb-4 bg-slate-900 border border-amber-500/30">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <span className="text-xs sm:text-sm font-extrabold text-amber-300">
                    출제할 변형 유형 다중 선택 ({selectedBatchTypes.length}개 선택됨)
                  </span>
                  <p className="text-xs text-slate-400 m-0 mt-0.5">
                    하나의 원문 지문으로 내신·수능 대비 다각도 변형 워크북을 한 번에 생성합니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => !isBatchRunning && setSelectedBatchTypes([])}
                  className="text-xs px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
                >
                  선택 해제
                </button>
              </div>

              <div className="flex flex-wrap gap-2 mb-3 pb-3 border-b border-slate-800">
                {BATCH_PRESETS.map((bp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => !isBatchRunning && setSelectedBatchTypes(bp.types)}
                    className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-500/15 text-amber-200 border border-amber-400/30 hover:bg-amber-500/25 cursor-pointer"
                  >
                    {bp.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {STEM_PRESETS.filter((p) => p.type !== "custom").map((p) => {
                  const isChecked = selectedBatchTypes.includes(p.type);
                  const meta = TYPE_META[p.type] || TYPE_META.custom;
                  return (
                    <button
                      key={p.type}
                      type="button"
                      aria-pressed={isChecked}
                      onClick={() => {
                        if (isBatchRunning) return;
                        setSelectedBatchTypes((prev) =>
                          prev.includes(p.type)
                            ? prev.filter((t) => t !== p.type)
                            : [...prev, p.type]
                        );
                      }}
                      className={`px-3 py-2.5 rounded-xl text-left text-xs font-bold flex items-center gap-1.5 border transition cursor-pointer ${
                        isChecked
                          ? "bg-slate-800 text-white border-amber-400 ring-1 ring-amber-400/40"
                          : "bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200"
                      }`}
                    >
                      <span>{isChecked ? "✅" : meta.emoji}</span>
                      <span className="truncate">{p.label.split(" (")[0]}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {generationMode !== "queue" && (
          <div className="mb-4">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
              <label htmlFor="passage-textarea" className="text-xs font-extrabold text-slate-300">
                입력 영어 지문 (단일 문단 자동 정렬 · 임시저장 적용중)
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!passage.trim() || isBusy}
                  onClick={() => {
                    const collapsed = collapseToSingleParagraph(passage);
                    const { bodyText } = splitPassageAndFootnotes(collapsed);
                    const wc = bodyText.split(/\s+/).filter(Boolean).length;
                    if (wc < 18) {
                      setErrorMsg("큐에 추가하려면 최소 18단어 이상의 지문이 필요합니다.");
                      return;
                    }
                    setPassageQueue((prev) => [
                      ...prev,
                      {
                        id: `pq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        title: parseTagList(activeTagsInput)[0] || `지문 ${prev.length + 1}`,
                        passage: collapsed,
                        wordCount: wc,
                        status: "pending",
                        results: [],
                        bankIds: [],
                        error: null,
                      },
                    ]);
                    showToast("현재 지문을 다지문 큐(Queue) 대기열에 추가했습니다.");
                  }}
                  className="text-xs px-2.5 py-1.5 rounded-xl font-bold bg-cyan-500/15 text-cyan-200 border border-cyan-400/35 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
                >
                  🗂️ 큐에 추가
                </button>

                <button
                  type="button"
                  disabled={!passage.trim() || isBusy}
                  onClick={() => {
                    setPassage((prev) => collapseToSingleParagraph(prev));
                    showToast("줄바꿈을 제거하고 하나의 문단으로 병합했습니다.");
                  }}
                  title="PDF 등에서 복사해 온 지문의 끊어진 줄바꿈을 하나의 문단으로 합칩니다"
                  className="text-xs px-2.5 py-1.5 rounded-xl font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  ¶ 1문단 병합
                </button>

                <button
                  type="button"
                  disabled={isBusy || !passage.trim()}
                  onClick={handleRunBlueprintPlanner}
                  className="text-xs px-3 py-1.5 rounded-xl font-extrabold bg-indigo-500/20 text-indigo-200 border border-indigo-400/40 hover:bg-indigo-500/30 disabled:opacity-40 cursor-pointer"
                >
                  {isPlanningBlueprint ? "🧭 DNA 진단 중..." : "🧭 AI 지문 진단·출제 설계"}
                </button>

                <button
                  type="button"
                  onClick={() => setShowTopicInput((v) => !v)}
                  className="text-xs px-3 py-1.5 rounded-xl font-bold bg-blue-500/15 text-blue-300 border border-blue-400/30 hover:bg-blue-500/25 cursor-pointer"
                >
                  ✨ AI 지문 생성
                </button>

                <button
                  type="button"
                  onClick={handleLevelPassage}
                  disabled={!passage.trim() || isLevelingPassage}
                  className="text-xs px-3 py-1.5 rounded-xl font-extrabold bg-emerald-500/15 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
                >
                  {isLevelingPassage
                    ? "변환 중..."
                    : `🎚️ ${targetGrade === 3 ? "수능" : `고${targetGrade}`} 수준으로 지문 보정`}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const sampleType = generationMode === "batch" ? "default" : currentType;
                    const sample = getSamplePassage(targetGrade, sampleType);
                    setPassage(sample);
                    setErrorMsg("");
                    showToast(
                      `${activeBenchmark.examRef} 실제 기출 샘플 지문을 불러왔습니다.`
                    );
                  }}
                  className="text-xs px-3 py-1.5 rounded-xl font-bold bg-purple-500/15 text-purple-300 border border-purple-400/30 hover:bg-purple-500/25 cursor-pointer"
                >
                  📄 {targetGrade === 3 ? "수능" : `고${targetGrade}`} 기출 샘플
                </button>
              </div>
            </div>

            <div className="mb-2.5 p-2.5 rounded-xl bg-slate-900/60 border border-slate-700">
              <DifficultyControls
                season={diffSeason}
                band={diffBand}
                autoFix={diffAutoFix}
                autoSeason={autoDiffSeason}
                seasonManual={diffSeasonManual}
                todayMonth={todayMonth}
                onChange={(patch) => {
                  if (patch.season !== undefined) {
                    setDiffSeason(patch.season);
                    setDiffSeasonManual(patch.seasonManual !== undefined ? patch.seasonManual : patch.season !== autoDiffSeason);
                  }
                  if (patch.band !== undefined) setDiffBand(patch.band);
                  if (patch.autoFix !== undefined) setDiffAutoFix(patch.autoFix);
                }}
              />
            </div>

            {showTopicInput && (
              <div className="flex flex-col sm:flex-row gap-2 mb-2.5 p-3 rounded-xl bg-blue-950/30 border border-blue-400/30">
                <input
                  type="text"
                  value={topicKeyword}
                  onChange={(e) => setTopicKeyword(e.target.value)}
                  placeholder={`[${activeBenchmark.label}] 생성할 지문 소재 입력 (예: 확증 편향, 선택 설계, 수면 부채...)`}
                  aria-label="생성할 지문 주제어"
                  className="flex-1 bg-slate-950 px-3 py-2 rounded-lg text-sm text-white border border-slate-700 outline-none"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleGeneratePassage();
                  }}
                />
                <button
                  type="button"
                  onClick={handleGeneratePassage}
                  disabled={isGeneratingPassage}
                  className="px-4 py-2 rounded-lg text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 cursor-pointer"
                >
                  {isGeneratingPassage ? "생성 중⏳" : `${activeBenchmark.label} 지문 작성`}
                </button>
              </div>
            )}

            <textarea
              id="passage-textarea"
              value={passage}
              onChange={(e) => setPassage(e.target.value)}
              rows={9}
              placeholder="수능·모의고사 수준 영어 지문을 붙여넣거나 상단 [기출 샘플] / [AI 지문 생성]을 눌러보세요..."
              className="w-full p-4 rounded-2xl bg-slate-900 border border-slate-700 text-white leading-relaxed focus:border-purple-400 outline-none resize-y font-serif"
            />
            {passage.trim().length >= 40 && (
              <DifficultyReport text={passage} season={diffSeason} grade={targetGrade} band={diffBand} type={difficultyType} />
            )}
            <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-slate-400 mt-1.5 px-1">
              <span>
                {wordCount === 0
                  ? "✓ 새로고침해도 입력 중인 지문과 목표 학년 설정이 자동 복원됩니다."
                  : wordCount < 18
                  ? "⚠️ 최소 20단어 이상의 지문을 입력해 주세요."
                  : wordCount < wordIdeal.min
                  ? `ℹ️ ${activeBenchmark.label}${wordGuide ? ` ${wordGuide.short}` : ""} 표준(${wordIdeal.lo}~${wordIdeal.hi}단어)보다 다소 짧습니다.`
                  : wordCount <= wordIdeal.max
                  ? `✓ ${activeBenchmark.label}${wordGuide ? ` ${wordGuide.short}` : ""} 기출 적정 분량(${wordIdeal.lo}~${wordIdeal.hi}단어) 범위에 부합합니다.`
                  : `ℹ️ ${activeBenchmark.label}${wordGuide ? ` ${wordGuide.short}` : ""} 표준(${wordIdeal.lo}~${wordIdeal.hi}단어)보다 긴 장문 지문입니다.`}
              </span>
              <span
                className={`font-mono font-extrabold px-2 py-0.5 rounded ${
                  wordCount >= wordIdeal.min &&
                  wordCount <= wordIdeal.max
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "text-slate-300"
                }`}
              >
                본문 {wordCount} words (권장 {wordIdeal.lo}~{wordIdeal.hi}w)
              </span>
            </div>

            {!blueprint && passage.trim().length >= 40 && (
              <div className="mt-3 p-3 rounded-xl bg-indigo-950/30 border border-indigo-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="text-xs text-indigo-200">
                  <strong className="font-extrabold">🧭 어떤 유형으로 출제할지 고민되시나요?</strong>{" "}
                  플래너 AI가 지문 구조를 스캔하여 최적 유형 조합과 중복 없는 타겟 분산 설계도를 제안합니다.
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleRunBlueprintPlanner}
                  className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-indigo-600 hover:bg-indigo-500 text-white shrink-0 disabled:opacity-40 cursor-pointer"
                >
                  {isPlanningBlueprint ? "🧭 지문 DNA 분석 중..." : "🧭 지문 DNA 진단 & N제 설계"}
                </button>
              </div>
            )}
          </div>
          )}

          {generationMode !== "queue" && (
          <BlueprintPlannerPanel
            blueprint={blueprint}
            isBusy={isBusy}
            onRescan={handleRunBlueprintPlanner}
            onClose={() => setBlueprint(null)}
            onRunSingleFromPlan={(planItem) => {
              const foundIdx = STEM_PRESETS.findIndex((p) => p.type === planItem.type_code);
              if (foundIdx === -1) return;
              const nextPreset = STEM_PRESETS[foundIdx];
              setGenerationMode("single");
              setPresetIdx(foundIdx);
              setStem(nextPreset.value);
              executeGenerateSingle(
                nextPreset.type,
                nextPreset.value,
                nextPreset.label,
                `[플래너 배정 타겟 구간]: ${planItem.assigned_target}`
              );
            }}
            onApplyBatchTypesOnly={(typeCodes) => {
              setGenerationMode("batch");
              setSelectedBatchTypes(typeCodes);
              showToast(`플래너 추천 ${typeCodes.length}종 유형이 N제 선택 목록에 반영되었습니다.`);
            }}
            onLaunchOrchestratedBatch={(typeCodes) => {
              setGenerationMode("batch");
              setSelectedBatchTypes(typeCodes);
              executeGenerateBatch(typeCodes);
            }}
          />
          )}

          {typeHint && (
            <div className="p-3 rounded-xl mb-4 text-xs leading-relaxed bg-slate-900 border border-slate-800 text-slate-300">
              {typeHint}
            </div>
          )}

          <div className="p-3.5 rounded-2xl mb-3 bg-slate-900/90 border border-cyan-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-xs font-extrabold text-cyan-200 flex items-center gap-1.5">
                <span>🤖 AI 출제 파이프라인 검증 수준</span>
                {agenticMode && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-400/30">
                    복수정답 원천 차단
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 m-0 mt-0.5">
                {PIPELINE_LEVELS[pipelineLevel].desc}
              </p>
              <p className="text-[11px] text-cyan-300/90 m-0 mt-0.5 font-bold">
                문항 1개당 Claude 호출 {formatAiCallRange(pipelineLevel, 1)} (형식 수리 시 +1) · 사용량은 본인 Claude 한도에서 차감
              </p>
            </div>

            <div
              role="group"
              aria-label="검증 파이프라인 선택"
              className="flex flex-wrap p-1 rounded-xl bg-slate-950 border border-slate-800 shrink-0"
            >
              {Object.entries(PIPELINE_LEVELS).map(([key, lv]) => (
                <button
                  key={key}
                  type="button"
                  disabled={isBusy}
                  onClick={() => setPipelineLevel(key)}
                  aria-pressed={pipelineLevel === key}
                  className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                    pipelineLevel === key
                      ? key === "fast"
                        ? "bg-purple-600 text-white shadow"
                        : "bg-gradient-to-r from-cyan-500 to-blue-600 text-slate-950 shadow"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {lv.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2">
            {generationMode === "single" ? (
              <button
                type="button"
                onClick={() => executeGenerateSingle()}
                disabled={isBusy}
                className={`flex-1 py-4 px-5 rounded-2xl text-sm font-black shadow-lg hover:brightness-110 disabled:opacity-50 transition cursor-pointer ${
                  agenticMode
                    ? "bg-gradient-to-r from-cyan-500 via-blue-600 to-indigo-600 text-white"
                    : "bg-gradient-to-r from-purple-600 to-indigo-600 text-white"
                }`}
              >
                {isBusy
                  ? agenticMode
                    ? `🧠 [${activeBenchmark.label}] 출제 → 블라인드 풀이 → 교차 검증 진행 중...`
                    : `⏳ [${activeBenchmark.label}] 적합성 심의 및 문항 생성 중...`
                  : pipelineLevel === "full"
                  ? `🧠 [${activeBenchmark.label}] 3단 에이전트 상호 검증 출제`
                  : pipelineLevel === "light"
                  ? `⚖️ [${activeBenchmark.label}] 가벼운 검수 출제 (초안 + 블라인드 풀이)`
                  : `⚡ [${activeBenchmark.label}] 빠른 문항 출제 (1-Step)`}
              </button>
            ) : generationMode === "batch" ? (
              <button
                type="button"
                onClick={() => executeGenerateBatch()}
                disabled={isBusy}
                className="flex-1 py-4 px-5 rounded-2xl text-slate-950 text-sm font-black shadow-lg bg-gradient-to-r from-amber-400 to-orange-500 hover:brightness-105 disabled:opacity-50 transition cursor-pointer"
              >
                {isBatchRunning
                  ? `⏳ [${activeBenchmark.label}] N제 세트 ${
                      agenticMode ? "타겟 분산 + 3단 검증 " : ""
                    }생성 중... (${completedBatchCount} / ${batchResults.length})`
                  : `📚 [${activeBenchmark.label}] 선택한 ${selectedBatchTypes.length}개 유형 N제 세트 ${
                      agenticMode ? `(${PIPELINE_LEVELS[pipelineLevel].label.slice(2)}) ` : ""
                    }일괄 생성 · 호출 ${formatAiCallRange(pipelineLevel, selectedBatchTypes.length)}`}
              </button>
            ) : (
              <div className="flex-1 flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={() => executeGenerateQueue(true)}
                  disabled={isBusy || passageQueue.length === 0}
                  className="flex-1 py-4 px-5 rounded-2xl text-slate-950 text-sm font-black shadow-lg bg-gradient-to-r from-cyan-400 to-teal-400 hover:brightness-105 disabled:opacity-50 transition cursor-pointer"
                >
                  {isQueueRunning
                    ? `⏳ 다지문 큐 연속 출제 중... (${completedQueueCount} / ${passageQueue.length}편 완료)`
                    : `🚀 대기 중인 지문 일괄 연속 출제 (${
                        passageQueue.filter((q) => q.status !== "done").length
                      }편 × ${queueTargetTypes.length}유형)`}
                </button>
                {passageQueue.some((q) => q.status === "done") && !isBusy && (
                  <button
                    type="button"
                    onClick={() => executeGenerateQueue(false)}
                    className="py-4 px-4 rounded-2xl text-xs font-extrabold bg-slate-800 text-cyan-200 border border-cyan-500/35 hover:bg-slate-700 cursor-pointer shrink-0"
                  >
                    🔄 큐 전체 재실행
                  </button>
                )}
              </div>
            )}

            {isBusy && (
              <button
                type="button"
                onClick={handleCancelGeneration}
                className="px-4 py-4 rounded-2xl bg-rose-500/20 text-rose-300 border border-rose-500/40 text-xs font-extrabold hover:bg-rose-500/30 cursor-pointer shrink-0"
              >
                중단
              </button>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="mt-4 p-4 rounded-2xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3"
            >
              <span>⚠️ {errorMsg}</span>
              <button
                type="button"
                onClick={() =>
                  generationMode === "single" ? executeGenerateSingle() : executeGenerateBatch()
                }
                className="px-3.5 py-1.5 rounded-xl bg-rose-500 text-white text-xs font-extrabold cursor-pointer"
              >
                🔄 다시 시도
              </button>
            </div>
          )}

          {!isBusy && !result && batchResults.length === 0 && !errorMsg && (
            <div className="mt-6 p-6 rounded-2xl bg-slate-900/40 border border-dashed border-slate-800 text-center">
              <p className="text-sm font-bold text-slate-300 m-0 mb-1">
                지문을 입력하고 출제 버튼을 누르면 {activeBenchmark.examRef} 수준에 맞춘 문항·교란지 해설이 표시됩니다.
              </p>
              <p className="text-xs text-slate-400 m-0">
                출제 완료 후 장바구니에 담아 [📰 2단 시험지]로 즉시 미리보기 및 인쇄할 수 있습니다.
              </p>
            </div>
          )}

          {generationMode === "single" && result && (
            <section ref={resultRef} aria-label="출제 결과" className="mt-6">
              <div className="flex flex-wrap justify-end gap-2 mb-4">
                <button
                  type="button"
                  onClick={handleResetAll}
                  className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-blue-500/15 text-blue-300 border border-blue-400/30 cursor-pointer"
                >
                  🔄 처음으로 (새 문항)
                </button>
                {result.is_suitable !== false && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const txt = formatItemToText(
                          {
                            type: currentType,
                            typeLabel: STEM_PRESETS[presetIdx]?.label || currentType,
                            passage,
                            result,
                          },
                          null,
                          true
                        );
                        if (copyTextSafe(txt)) showToast("문항과 해설이 클립보드에 복사되었습니다.");
                      }}
                      className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-slate-800 text-white border border-slate-700 cursor-pointer"
                    >
                      📋 텍스트 복사
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const txt = formatItemToText(
                          {
                            type: currentType,
                            typeLabel: STEM_PRESETS[presetIdx]?.label || currentType,
                            passage,
                            result,
                          },
                          null,
                          true
                        );
                        saveBlobFile(
                          new Blob([txt], { type: "text/plain;charset=utf-8" }),
                          `CSAT_G${targetGrade}_${currentType}_${Date.now()}.txt`,
                          "텍스트 파일(.txt)이 저장되었습니다."
                        );
                      }}
                      className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-emerald-600 text-white cursor-pointer"
                    >
                      💾 TXT 저장
                    </button>
                  </>
                )}
              </div>

              <QuestionResultCard
                result={result}
                itemType={currentType}
                itemLabel={STEM_PRESETS[presetIdx]?.label || currentType}
                rawPassage={passage}
                folderName={activeFolder}
                itemTags={parseTagList(activeTagsInput)}
                bankId={currentBankId}
                isInCart={currentBankId ? cartIds.includes(currentBankId) : false}
                onToggleCart={handleToggleCart}
                recommendedIdx={recommendedIdx}
                onSwitchRecommended={handleSwitchToRecommended}
                onUpdateResult={handleUpdateSingleResult}
                onRegenerate={handleRegenerateSingleResult}
                onDelete={handleDeleteSingleResult}
                isRegenerating={isBusy}
                darkMode={darkMode}
              />
            </section>
          )}

          {generationMode === "batch" && batchResults.length > 0 && (
            <section ref={resultRef} aria-label="N제 변형 세트 결과" className="mt-6">
              <div className="p-4 rounded-2xl mb-4 bg-slate-900 border border-amber-500/30">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="text-xs sm:text-sm font-extrabold text-amber-300">
                    📚 N제 변형 세트 출제 현황 ({completedBatchCount} / {batchResults.length} 완료)
                  </div>

                  {!isBatchRunning && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleResetAll}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-500/15 text-blue-300 border border-blue-400/30 cursor-pointer"
                      >
                        🔄 처음으로
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const validIds = batchResults.map((b) => b.bankId).filter(Boolean);
                          setCartIds((prev) => [...new Set([...prev, ...validIds])]);
                          showToast(`${validIds.length}문항을 모두 시험지 장바구니에 담았습니다.`);
                        }}
                        className="px-3 py-1.5 rounded-xl text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40 cursor-pointer"
                      >
                        🛒 세트 전체 장바구니 담기
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setBatchViewMode("all")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer ${
                      batchViewMode === "all"
                        ? "bg-purple-600 text-white"
                        : "bg-slate-800 text-slate-300"
                    }`}
                  >
                    전체 연속 보기 ({batchResults.length})
                  </button>
                  {batchResults.map((b, idx) => {
                    const icon =
                      b.status === "done"
                        ? "✓"
                        : b.status === "running"
                        ? "⏳"
                        : b.status === "unsuitable"
                        ? "⚠️"
                        : b.status === "error"
                        ? "✕"
                        : "·";
                    return (
                      <button
                        key={b.type}
                        type="button"
                        onClick={() => setBatchViewMode(idx)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          batchViewMode === idx
                            ? "bg-amber-500/25 text-amber-200 border-amber-400"
                            : "bg-slate-950 text-slate-300 border-slate-800"
                        }`}
                      >
                        {icon} #{idx + 1} {b.label.split(" ")[0]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {batchResults.map((b, idx) => {
                if (batchViewMode !== "all" && batchViewMode !== idx) return null;
                if (b.status === "pending" || b.status === "running") {
                  return (
                    <div
                      key={b.type}
                      className="p-5 rounded-2xl mb-4 flex items-center gap-3 bg-purple-950/20 border border-dashed border-purple-500/40"
                    >
                      <span className="text-xl">{b.status === "running" ? "⏳" : "🕒"}</span>
                      <div>
                        <div className="text-sm font-extrabold text-purple-200">
                          문항 #{idx + 1} [{b.label}]{" "}
                          {b.status === "running" ? "출제 및 교란지 검증 중..." : "순차 대기 중"}
                        </div>
                        <div className="text-xs text-slate-400">
                          응답 시간 제한(90초) 및 자동 재시도 보호가 적용되어 있습니다.
                        </div>
                      </div>
                    </div>
                  );
                }
                if (b.status === "error") {
                  const errCond = batchErrorCondMap[idx] || "";
                  return (
                    <div
                      key={`${b.type}_${idx}`}
                      className="p-4 rounded-2xl mb-4 text-xs text-rose-300 bg-rose-950/30 border border-rose-500/35 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <strong>문항 #{idx + 1} [{b.label}] 오류:</strong> {b.error}
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDeleteBatchItem(idx)}
                          className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-500/20 text-rose-200 border border-rose-400/40 hover:bg-rose-500/30 disabled:opacity-40 cursor-pointer"
                        >
                          🗑️ 삭제
                        </button>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={errCond}
                          disabled={isBusy}
                          onChange={(e) =>
                            setBatchErrorCondMap((prev) => ({ ...prev, [idx]: e.target.value }))
                          }
                          placeholder="재생성 시 반영할 추가 조건 입력 (선택 사항)..."
                          className="flex-1 px-3 py-2 rounded-xl text-xs bg-slate-950 border border-slate-700 text-white outline-none"
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !isBusy) {
                              handleRegenerateBatchItem(idx, errCond);
                            }
                          }}
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRegenerateBatchItem(idx, errCond)}
                          className="px-3.5 py-2 rounded-xl text-xs font-extrabold bg-cyan-500/25 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          {errCond.trim() ? "✨ 조건 반영 재생성" : "🔄 이 문항 재생성"}
                        </button>
                      </div>
                    </div>
                  );
                }
                return (
                  <QuestionResultCard
                    key={`${b.type}_${idx}`}
                    result={b.result}
                    itemType={b.type}
                    itemLabel={b.label}
                    rawPassage={passage}
                    questionNumber={idx + 1}
                    folderName={activeFolder}
                    itemTags={parseTagList(activeTagsInput)}
                    bankId={b.bankId}
                    isInCart={b.bankId ? cartIds.includes(b.bankId) : false}
                    onToggleCart={handleToggleCart}
                    onUpdateResult={(updated) => handleUpdateBatchResult(idx, b.bankId, updated)}
                    onRegenerate={(cond) => handleRegenerateBatchItem(idx, cond)}
                    onDelete={() => handleDeleteBatchItem(idx)}
                    isRegenerating={regeneratingBatchIdx === idx}
                    darkMode={darkMode}
                  />
                );
              })}
            </section>
          )}
        </div>

        <aside className="w-full lg:w-[290px] shrink-0">
          <div className="sticky top-20 space-y-4">
            <div className="p-4 rounded-2xl bg-slate-900/85 border border-slate-800">
              <div className="flex items-center justify-between mb-3">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
                  {agenticMode ? "에이전트 검증 파이프라인" : "빠른 출제 파이프라인"}
                </div>
                {agenticMode && (
                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300">
                    Real-Time
                  </span>
                )}
              </div>
              <div className="mb-4">
                <StatusBadge status={status} />
              </div>

              <div className="space-y-2">
                {PIPELINE_STEPS.map((stepName, i) => {
                  const isDone = activeStep > i;
                  const isActive = activeStep === i && isBusy;
                  return (
                    <div
                      key={i}
                      className={`flex items-center gap-2.5 py-1 transition-opacity ${
                        isActive ? "opacity-100" : isDone ? "opacity-85" : "opacity-35"
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-extrabold shrink-0 ${
                          isDone
                            ? "bg-emerald-500 text-slate-950"
                            : isActive
                            ? "bg-cyan-500 text-slate-950 animate-pulse"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {isDone ? "✓" : i + 1}
                      </span>
                      <span
                        className={`text-xs ${
                          isActive ? "font-extrabold text-cyan-200" : "text-slate-300"
                        }`}
                      >
                        {stepName}
                      </span>
                    </div>
                  );
                })}
              </div>

              {agenticMode && (
                <div className="mt-4 pt-3 border-t border-slate-800">
                  <div className="text-[11px] font-extrabold text-cyan-300 mb-2 flex items-center justify-between">
                    <span>🕵️ 실시간 심의 중계</span>
                    {liveAgentLogs.length > 0 && (
                      <span className="text-[10px] text-slate-400 font-mono">
                        {liveAgentLogs.length} logs
                      </span>
                    )}
                  </div>
                  {liveAgentLogs.length === 0 ? (
                    <div className="text-[11px] text-slate-500 leading-relaxed py-2">
                      문항 출제를 시작하면 출제위원·수험생·검토위원 AI의 실제 검증 대화가 실시간으로 기록됩니다.
                    </div>
                  ) : (
                    <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                      {liveAgentLogs.map((log) => (
                        <div
                          key={log.id}
                          className="p-2 rounded-lg bg-slate-950/85 border border-slate-800/90 text-[11px] leading-relaxed"
                        >
                          <div className="flex items-center justify-between mb-0.5">
                            <span
                              className="font-extrabold px-1.5 py-0.5 rounded text-[10px]"
                              style={{
                                background: log.badgeColor + "25",
                                color: log.badgeColor,
                              }}
                            >
                              {log.agentRole}
                            </span>
                            <span className="text-[10px] text-slate-500 font-mono">
                              {log.timeStr}
                            </span>
                          </div>
                          <div className="text-slate-300">{log.text}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl bg-slate-900/80 border border-amber-500/25 space-y-3">
              <div className="text-xs font-extrabold text-amber-300">출제 보관함 요약</div>
              <div className="text-xs space-y-1.5 text-slate-300">
                <div className="flex justify-between">
                  <span>목표 기출 수준</span>
                  <strong className="text-emerald-300">{activeBenchmark.label}</strong>
                </div>
                <div className="flex justify-between">
                  <span>현재 보관 폴더</span>
                  <strong className="text-purple-300 truncate max-w-[130px]">{activeFolder}</strong>
                </div>
                <div className="flex justify-between">
                  <span>다지문 큐 대기열</span>
                  <strong className="text-cyan-300">{passageQueue.length}편</strong>
                </div>
                <div className="flex justify-between">
                  <span>문제 은행 보관</span>
                  <strong className="text-white">{questionBank.length}문항</strong>
                </div>
                <div className="flex justify-between">
                  <span>시험지 장바구니</span>
                  <strong className="text-amber-300">{cartIds.length}문항</strong>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setBankModalTab(cartIds.length > 0 ? "cart" : "history");
                  setBankModalOpen(true);
                }}
                className="w-full py-2.5 rounded-xl text-xs font-extrabold bg-amber-400 text-slate-950 hover:bg-amber-300 transition cursor-pointer"
              >
                {cartIds.length > 0 ? "📰 2단 시험지 인쇄 열기" : "🗄️ 문제 은행 열기"}
              </button>
            </div>
          </div>
        </aside>
      </main>
      </div>

      <ArtifactStatusChip />
      <AiProgressPanel />

      <div id="csat-print-portal" aria-hidden="true">
        <ExamA4PagesView
          pages={paginatedPrintPages}
          examTitle={examTitle}
          includeSolution={includeSolutionInExam}
          allItems={cartItemsForPrint}
          fixedA4Width={false}
        />
      </div>
    </div>
  );
}
// @split-body-end
