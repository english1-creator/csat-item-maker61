import { JSDOM } from "jsdom";
import fs from "node:fs";

const scenario = process.argv[2];
const dom = new JSDOM("<!doctype html><html><head></head><body><div id='root'></div></body></html>", { url: "https://artifact.test/", pretendToBeVisual: true });
const g = globalThis;
for (const k of ["window","document","navigator","localStorage","sessionStorage","HTMLElement","Node","DOMParser","XMLSerializer","getComputedStyle","requestAnimationFrame","MutationObserver"]) { try { g[k] = dom.window[k]; } catch {} }
g.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.scrollTo = () => {};
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 테스트 데이터 ── */
const testItems = new Function(fs.readFileSync(new URL("./test_items.js", import.meta.url), "utf8") + "\nreturn testItems;")();
const mkItem = (it, i, prefix = "q_test") => ({ ...it, id: `${prefix}_${i}`, createdAt: 1700000000000 + i * 1000, folder: "기본 보관함", tags: [], passage: it.result.modified_passage || "", result: { ...it.result, is_suitable: true, agent_audit: { verdict: "VERIFIED_PASS", finalConfidence: 95, logs: [{ id: 1, text: "x".repeat(500) }], solverAttempts: [{ round: 1, optionEvaluations: { "1": "y".repeat(300) }, reasoningTrace: "r" }], criticReport: { summary: "ok", checklist: [] } } } });
const compact = (item) => ({ ...item, result: { ...item.result, agent_audit: { ...item.result.agent_audit, logs: [], solverAttempts: item.result.agent_audit.solverAttempts.map(({ optionEvaluations, ...r }) => r) } } });
const bankItems = testItems.map((it, i) => mkItem(it, i));

/* ── 모의 db ── */
function makeMockDb() {
  const store = new Map(); const log = [];
  const parentOf = (p) => p.slice(0, p.lastIndexOf("/"));
  const snapOf = (path) => ({ id: path.split("/").pop(), exists: store.has(path), data: () => (store.has(path) ? structuredClone(store.get(path)) : undefined), metadata: { fromCache: false, hasPendingWrites: false } });
  const docRef = (path) => ({ id: path.split("/").pop(), path, get: async () => snapOf(path), set: async (d) => { if (JSON.stringify(d).length > 262144) { const e = new Error("too big"); e.code = "invalid_argument"; throw e; } store.set(path, structuredClone(d)); log.push(["set", path]); }, delete: async () => { store.delete(path); log.push(["delete", path]); }, collection: (p) => collRef(path + "/" + p) });
  const collRef = (path) => ({ path, doc: (id) => docRef(path + "/" + id), get: async () => { const docs = [...store.keys()].filter((k) => parentOf(k) === path).sort().map(snapOf); return { docs, size: docs.length, empty: docs.length === 0, metadata: { fromCache: false } }; } });
  return { store, log, doc: (p) => { if (p.split("/").length % 2) throw new TypeError("odd doc path " + p); return docRef(p); }, collection: (p) => { if (p.split("/").length % 2 === 0) throw new TypeError("even collection path " + p); return collRef(p); } };
}

const db = makeMockDb();
const calls = { sample: [], downloads: [] };
let sampleImpl = async () => ({ text: "{}", truncated: false });
const sample = async (input, opts) => { calls.sample.push({ input, opts }); return sampleImpl(input, opts); };
sample.limits = async () => ({ images: false, webSearch: false });
let jsonMode = "normal"; // normal | removed
const platformParse = (txt) => {
  const tryP = (x) => { try { return { ok: true, v: JSON.parse(x) }; } catch { return { ok: false }; } };
  let r = tryP(txt); if (r.ok) return r;
  const f = txt.match(/```(?:json)?\s*([\s\S]*?)```/); if (f) { r = tryP(f[1]); if (r.ok) return r; }
  const a = txt.search(/[\[{]/), b = Math.max(txt.lastIndexOf("}"), txt.lastIndexOf("]"));
  if (a !== -1 && b > a) { r = tryP(txt.slice(a, b + 1)); if (r.ok) return r; }
  return { ok: false };
};
sample.json = async (input, opts) => {
  calls.sample.push({ input, opts, json: true });
  if (jsonMode === "removed") { const e = new Error("no json"); e.code = "capability_removed"; throw e; }
  const res = await sampleImpl(input, opts);
  const r = platformParse(res.text);
  if (!r.ok || res.truncated) { const e = { code: "invalid_json", message: "bad", text: res.text }; throw e; }
  return r.v;
};
const downloads = { save: async ({ filename, data }) => { if (/\.hwpx$/i.test(filename)) { const e = new Error("ext"); e.code = "rejected_extension"; calls.downloads.push({ filename, rejected: true }); throw e; } calls.downloads.push({ filename, size: data.size, type: data.type, blob: data }); return { status: "saved" }; } };
const user = { id: async () => "u_test1" };

const allNull = scenario === "unavailable";
dom.window.claude = { use: async (name) => (allNull ? null : ({ sample, db, downloads, user }[name] ?? null)) };

const errors = [];
console.error = (...a) => { errors.push(a.map(String).join(" ").slice(0, 300)); };

/* ── 시나리오별 시드 ── */
const uid = "u_test1";
const bankPath = `data/users/${uid}/lists/bank`;
if (scenario === "migrate" || scenario === "downloads" || scenario === "unavailable" || scenario === "wonanji_ui") {
  localStorage.setItem("csat_engine_question_bank_v33", JSON.stringify(bankItems));
  localStorage.setItem("csat_engine_cart_ids_v33", JSON.stringify(bankItems.map((b) => b.id)));
}
if (scenario === "device2") {
  localStorage.setItem("csat_engine_question_bank_v33", JSON.stringify(bankItems.slice(0, 3).map((b) => ({ ...b, id: "q_stale_" + b.id }))));
  bankItems.slice(0, 5).forEach((b) => db.store.set(`${bankPath}/${b.id}`, { json: JSON.stringify(compact(b)), savedAt: 1 }));
  db.store.set(`data/users/${uid}/k_bank_initialized`, { json: "1" });
  db.store.set(`data/users/${uid}/k_csat_engine_cart_ids_v33`, { json: JSON.stringify([bankItems[1].id]) });
}

if (scenario === "field") {
  localStorage.setItem("csat_engine_question_bank_v33", JSON.stringify(bankItems));
  localStorage.setItem("csat_engine_cart_ids_v33", JSON.stringify(bankItems.map((b) => b.id)));
}
if (scenario === "similar") {
  const dupe = { ...bankItems[1], id: "q_dupe_1", createdAt: 1700000099000 };
  localStorage.setItem("csat_engine_question_bank_v33", JSON.stringify([...bankItems, dupe]));
  localStorage.setItem("csat_engine_cart_ids_v33", JSON.stringify([bankItems[1].id, bankItems[2].id, dupe.id]));
  localStorage.setItem("csat_engine_ui_prefs_v40", JSON.stringify({ pipelineLevel: "fast" }));
}
if (scenario === "calib") {
  const topicItem = { ...mkItem(testItems[1], 99, "q_topic"), type: "topic", typeLabel: "주제 (Topic)", gradeLabel: "고3 수능 수준", fieldStats: [{ label: "1학기 중간", date: "2026-05-01", correctRate: 88, discrimination: 0.12 }] };
  localStorage.setItem("csat_engine_question_bank_v33", JSON.stringify([topicItem]));
  localStorage.setItem("csat_engine_ui_prefs_v40", JSON.stringify({ pipelineLevel: "fast" }));
}
if (scenario === "layout_ui" || scenario === "blueprint" || scenario === "sheets" || scenario === "infosheet") {
  const extra = [1, 6, 1, 6, 1, 6, 1].map((src, k) => ({ ...bankItems[src], id: `q_mv_${k}`, createdAt: 1700000500000 + k }));
  const all = [...bankItems, ...extra];
  localStorage.setItem("csat_engine_question_bank_v33", JSON.stringify(all));
  localStorage.setItem("csat_engine_cart_ids_v33", JSON.stringify(all.map((b) => b.id)));
}
if (scenario === "similar_new") localStorage.setItem("csat_engine_ui_prefs_v40", JSON.stringify({ pipelineLevel: "fast" }));
if (scenario === "light") localStorage.setItem("csat_engine_ui_prefs_v40", JSON.stringify({ agenticMode: true, pipelineLevel: "light" }));
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const mod = await import("./bundle.mjs");
const root = createRoot(document.getElementById("root"));
await act(async () => { root.render(React.createElement(mod.default)); });
await act(async () => { await sleep(300); });

const clickBy = async (pred, label) => {
  const btn = [...document.querySelectorAll("button")].find(pred);
  if (!btn) throw new Error("button not found: " + label);
  await act(async () => { btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
};
const chipText = () => [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).filter((t) => t.includes("저장") || t.includes("AI")).join(" | ");
const dbBankIds = () => [...db.store.keys()].filter((k) => k.startsWith(bankPath + "/")).map((k) => k.split("/").pop());
const localBankIds = () => JSON.parse(localStorage.getItem("csat_engine_question_bank_v33") || "[]").map((i) => i.id);
const check = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); if (!cond) process.exitCode = 1; };

/* ─────────────────────────────── 시나리오 ─────────────────────────────── */
if (scenario === "migrate") {
  await act(async () => { await sleep(1800); });
  check("이전 로컬 데이터 7문항이 계정 저장소로 이관됨", dbBankIds().length === 7, `db=${dbBankIds().length}`);
  check("저장 마커 문서 기록", db.store.has(`data/users/${uid}/k_bank_initialized`));
  check("장바구니 문서 기록", db.store.has(`data/users/${uid}/k_csat_engine_cart_ids_v33`));
  const stored = JSON.parse(db.store.get(`${bankPath}/${bankItems[0].id}`).json);
  check("계정에는 로그·옵션평가가 제거된 압축본 저장", stored.result.agent_audit.logs.length === 0 && !stored.result.agent_audit.solverAttempts[0].optionEvaluations);
  check("상태 칩: 계정 저장 표시", chipText().includes("내 Claude 계정에 자동 저장"), chipText());

  await clickBy((b) => b.textContent.includes("🗄️ 문제 은행"), "문제 은행");
  await clickBy((b) => b.getAttribute("aria-label") === "문항 삭제", "문항 삭제");
  await act(async () => { await sleep(1800); });
  check("삭제 후 계정 저장소 6문항", dbBankIds().length === 6, `db=${dbBankIds().length}`);
  check("삭제 후 로컬 캐시 6문항", localBankIds().length === 6, `local=${localBankIds().length}`);
}

if (scenario === "device2") {
  await act(async () => { await sleep(1800); });
  const ids = localBankIds();
  check("다른 기기: 오래된 로컬 3문항이 계정의 5문항으로 교체됨", ids.length === 5 && ids.every((i) => i.startsWith("q_test_")), ids.join(","));
  const sets = db.log.filter((l) => l[0] === "set").map((l) => l[1].split("/").pop());
  check("문항 문서는 재쓰기 없음(폴더·큐만 최초 이관)", !sets.some((s) => s.startsWith("q_")) && sets.length === 2, sets.join(","));
  check("장바구니도 계정 값으로 복원", JSON.parse(localStorage.getItem("csat_engine_cart_ids_v33")).join() === bankItems[1].id);
}

if (scenario === "downloads") {
  await act(async () => { await sleep(600); });
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  await clickBy((b) => b.textContent.includes("한글(.hwpx) 2단 시험지"), "HWPX");
  await act(async () => { await sleep(800); });
  const hw = calls.downloads.filter((d) => /hwpx/i.test(d.filename));
  check(".hwpx 먼저 시도 후 거부", hw[0]?.rejected === true, hw[0]?.filename);
  const zipSave = calls.downloads.find((d) => d.filename.endsWith("_한글파일.zip"));
  hw[1] = zipSave;
  check("거부 후 '_한글파일.zip' 으로 저장", !!zipSave && zipSave.size > 20000, `${zipSave?.filename} ${zipSave?.size}B`);
  const bytes = new Uint8Array(await hw[1].blob.arrayBuffer());
  check("ZIP 시그니처(PK) 확인", bytes[0] === 0x50 && bytes[1] === 0x4b);
  const toast = [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).join(" | ");
  check("안내 토스트: 압축을 풀어 여는 방법", toast.includes("압축을 풀면"), toast.slice(0, 120));
  fs.writeFileSync("v55_output.zip", Buffer.from(bytes));

  await clickBy((b) => b.textContent.includes("시험지 .TXT 저장"), "TXT");
  await act(async () => { await sleep(300); });
  const tx = calls.downloads.find((d) => d.filename.endsWith(".txt"));
  check("TXT는 downloads.save 로 저장", !!tx && tx.size > 100, tx?.filename);
}

if (scenario === "unavailable") {
  await act(async () => { await sleep(500); });
  check("window.claude 가 null만 돌려줘도 앱이 로드됨", document.body.textContent.includes("CSAT 문항 제작 엔진"));
  check("로컬 캐시에서 문제 은행 로드", localBankIds().length === 7);
  check("상태 칩: AI 사용 불가 표시", chipText().includes("AI 사용 불가"), chipText());
  check("상태 칩: 브라우저 저장 표시", chipText().includes("이 브라우저에만 저장"), chipText());
  let msg = "";
  try { await mod.callAiWithResilience({ payload: { contents: [{ parts: [{ text: "hi" }] }] }, maxRetries: 0 }); } catch (e) { msg = e.message; }
  check("AI 호출은 안내 메시지와 함께 거절", msg === mod.AI_UNAVAILABLE_MESSAGE, msg.slice(0, 60));
  check("db 쓰기 없음", db.log.length === 0);
}

if (scenario === "ai") {
  await act(async () => { await sleep(300); });
  const schema = { type: "OBJECT", properties: { ok: { type: "BOOLEAN" }, note: { type: "STRING" } }, required: ["ok"] };
  const payload = { contents: [{ parts: [{ text: "[입력 지문]\nHello world" }] }], systemInstruction: { parts: [{ text: "당신은 출제위원입니다." }] }, generationConfig: { temperature: 0.15, responseMimeType: "application/json", responseSchema: schema } };
  const msgs = mod.buildAiMessages(payload);
  check("메시지: 시스템 지침·스키마 포함, user로 끝남", msgs.length === 1 && msgs[0].content.includes("[시스템 지침]") && msgs[0].content.includes("[JSON 스키마]"));
  const n0 = () => calls.sample.length;
  let base;

  sampleImpl = async () => ({ text: '```json\n{"ok":true}\n```', truncated: false });
  base = n0(); const r1 = JSON.parse(await mod.callAiWithResilience({ payload }));
  const lastCall = calls.sample[calls.sample.length - 1];
  check("A1 정상: sample.json 사용, 1회 호출", r1.ok === true && lastCall.json === true && n0() - base === 1);
  check("sample 옵션: cache=false, modelTier=default, signal", lastCall.opts.cache === false && lastCall.opts.modelTier === "default" && !!lastCall.opts.signal);

  sampleImpl = async () => ({ text: '{"ok":true,"note":"첫 줄\n둘째 줄",}', truncated: false });
  base = n0(); const r2 = JSON.parse(await mod.callAiWithResilience({ payload }));
  check("A1 로컬 복구: 문자열 속 줄바꿈·끝 쉼표를 호출 없이 고침", r2.note === "첫 줄\n둘째 줄" && n0() - base === 1, `calls=${n0() - base}`);

  let k = 0;
  sampleImpl = async (input) => { k++; return k === 1 ? { text: "문항: ok는 참입니다 (JSON 아님)", truncated: false } : { text: '{"ok":true,"note":"repaired"}', truncated: false }; };
  base = n0(); const r3 = JSON.parse(await mod.callAiWithResilience({ payload }));
  const repairIn = calls.sample[calls.sample.length - 1].input;
  check("A1 수리 요청 1회로 복구", r3.note === "repaired" && n0() - base === 2, `calls=${n0() - base}`);
  check("수리 요청에 깨진 응답·스키마 포함", typeof repairIn === "string" && repairIn.includes("[깨진 응답]") && repairIn.includes("JSON 아님") && repairIn.includes("[JSON 스키마]"));

  sampleImpl = async () => ({ text: "전혀 JSON이 아닌 응답", truncated: false });
  base = n0(); let m5 = ""; try { await mod.callAiWithResilience({ payload }); } catch (e) { m5 = e.message; }
  check("A1 수리도 실패하면 안내 후 중단(총 2회)", m5.includes("해석하지 못했습니다") && n0() - base === 2, `calls=${n0() - base} ${m5}`);

  let u = 0;
  sampleImpl = async () => { u++; if (u === 1) throw { code: "upstream_error", message: "x" }; return { text: '{"ok":1}', truncated: false }; };
  base = n0(); const r6 = JSON.parse(await mod.callAiWithResilience({ payload, maxRetries: 3 }));
  check("일시 오류(upstream_error)만 1회 재시도", r6.ok === 1 && n0() - base === 2);

  sampleImpl = async () => { throw { code: "upstream_error", message: "x" }; };
  base = n0(); let m7 = ""; try { await mod.callAiWithResilience({ payload, maxRetries: 3 }); } catch (e) { m7 = e.message; }
  check("일시 오류 반복 시 2회에서 멈춤", n0() - base === 2 && m7.includes("불안정"), `calls=${n0() - base}`);

  sampleImpl = async () => { throw { code: "rate_limited", message: "x" }; };
  base = n0(); let m8 = ""; try { await mod.callAiWithResilience({ payload, maxRetries: 3 }); } catch (e) { m8 = e.message; }
  check("rate_limited 는 재시도 없이 안내", n0() - base === 1 && m8.includes("한도"));

  sampleImpl = async () => { throw { code: "not_granted", message: "x" }; };
  let m9 = ""; try { await mod.callAiWithResilience({ payload }); } catch (e) { m9 = e.message; }
  check("not_granted 안내", m9.includes("권한"));

  jsonMode = "removed";
  sampleImpl = async () => ({ text: 'Here: {"ok":true}', truncated: false });
  base = n0(); const r10 = JSON.parse(await mod.callAiWithResilience({ payload }));
  check("오래된 앱(sample.json 없음) → 일반 호출로 대체", r10.ok === true && n0() - base === 2);
  jsonMode = "normal";

  sampleImpl = async () => ({ text: "자유 서술 응답", truncated: false });
  base = n0(); const r11 = await mod.callAiWithResilience({ payload: { contents: [{ parts: [{ text: "지문 생성" }] }] } });
  check("JSON이 아닌 요청은 sample() 사용", r11 === "자유 서술 응답" && calls.sample[calls.sample.length - 1].json !== true);

  const ac = new AbortController();
  sampleImpl = async (_i, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej({ code: "cancelled", message: "c" })));
  setTimeout(() => ac.abort(), 100);
  let m12 = ""; try { await mod.callAiWithResilience({ payload, externalSignal: ac.signal }); } catch (e) { m12 = e.message; }
  check("사용자 취소 즉시 중단", m12.includes("취소"), m12);
}

if (scenario === "planner") {
  await act(async () => { await sleep(300); });
  const tas = [...document.querySelectorAll("textarea")];
  console.log("textareas:", tas.map((t) => (t.placeholder || t.getAttribute("aria-label") || "").slice(0, 40)));
  const passageText = "Many people believe that creativity is a gift reserved for a few talented individuals. However, research suggests that creativity is a skill that can be developed through deliberate practice. Writers, scientists, and artists alike rely on habits that invite new ideas rather than waiting for sudden inspiration. For example, keeping a daily notebook encourages people to notice small details that would otherwise be forgotten. Over time, these notes become a rich source of connections that lead to original work. Therefore, the key to creativity lies not in rare talent but in consistent attention and curiosity.";
  const ta = tas.find((t) => /지문|passage|영어/i.test(t.placeholder || "")) || tas[0];
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setter.call(ta, passageText); ta.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  sampleImpl = async (input) => {
    const text = typeof input === "string" ? input : input.map((m) => m.content).join("\n");
    return { text: JSON.stringify({ structure_pattern: "통념-반박형", cohesion_score: 82, inference_score: 74, linguistic_score: 68, executive_briefing: "테스트 브리핑", recommended_portfolio: [{ type_code: "topic", fit_score: 90, rationale: "r", assigned_target: "t" }, { type_code: "blank", fit_score: 80, rationale: "r", assigned_target: "t" }], unsuitable_types: [] }), truncated: false };
  };
  await clickBy((b) => b.textContent.includes("AI 지문 진단"), "AI 지문 진단");
  await act(async () => { await sleep(500); });
  const toast = [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).join(" | ");
  const last = calls.sample[calls.sample.length - 1];
  check("진단 버튼이 sample()을 호출", !!last, `calls=${calls.sample.length}`);
  check("호출 메시지에 시스템 지침·지문·스키마 포함", last && last.input.map((m) => m.content).join().includes("Many people believe") && last.input.map((m) => m.content).join().includes("recommended_portfolio"));
  check("결과가 화면에 반영(완성 토스트)", toast.includes("설계도가 완성"), toast.slice(0, 160));

  sampleImpl = async () => { const e = new Error("x"); e.code = "rate_limited"; throw e; };
  const before = calls.sample.length;
  await clickBy((b) => b.textContent.includes("AI 지문 진단"), "AI 지문 진단");
  await act(async () => { await sleep(500); });
  const body = document.body.textContent;
  check("한도 초과 시 화면에 안내(자동 재시도 없음)", body.includes("사용 한도에 도달") && calls.sample.length - before === 1, `calls=${calls.sample.length - before}`);
}

if (scenario === "wonanji") {
  await act(async () => { await sleep(200); });
  const items = bankItems.map((b) => ({ ...b, result: { ...b.result, points: b.result.points || 2 } }));
  const meta = { school: "대구테스트고", grade: "3학년", semester: "1학기", exam_name: "기말고사", subject: "영어독해와작문", total_pages: "6" };
  for (const key of Object.keys(mod.HWPX_WONANJI_KITS)) {
    for (const mark of [true, false]) {
      const r = await mod.buildWonanjiHwpxBlob({ items, templateKey: key, meta, markAnswers: mark });
      const fn = `wj_${key}_${mark ? "ans" : "stu"}.hwpx`;
      fs.writeFileSync(fn, Buffer.from(await r.blob.arrayBuffer()));
      console.log(`BUILT ${fn} ${r.blob.size}B kinds=${r.kinds.join(",")}`);
    }
  }
  let err = ""; try { await mod.buildWonanjiHwpxBlob({ items: [], templateKey: "영어II", meta }); } catch (e) { err = e.message; }
  check("빈 장바구니는 오류", err.includes("문항이 없습니다"));
  check("예상 호출 수 표기", mod.formatAiCallRange("full", 4) === "약 12~20회" && mod.formatAiCallRange("light", 3) === "약 6회");
  check("단계별 모델: 생성·교정 complex, 풀이 default", mod.AI_STAGE_TIERS.draft === "complex" && mod.AI_STAGE_TIERS.refine === "complex" && mod.AI_STAGE_TIERS.solver === "default");
}

if (scenario === "wonanji_ui") {
  await act(async () => { await sleep(600); });
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  const sel = [...document.querySelectorAll("select")].find((s) => s.getAttribute("aria-label") === "한글 시험지 양식");
  check("양식 선택 상자 표시(기본 + 원안지 2종)", sel && sel.options.length === 3, sel && [...sel.options].map((o) => o.textContent).join(" / "));
  const setSel = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set;
  await act(async () => { setSel.call(sel, "영어II"); sel.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  check("원안지 선택 시 용지 선택 숨김", ![...document.querySelectorAll("select")].some((s) => s.getAttribute("aria-label") === "한글 시험지 용지 크기"));
  await clickBy((b) => b.textContent.includes("한글(.hwpx) 원안지"), "원안지 버튼");
  await act(async () => { await sleep(200); });
  let toast = [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).join(" | ");
  check("시험 정보 미입력 시 안내하고 생성하지 않음", toast.includes("시험 정보를 입력") && calls.downloads.length === 0, toast.slice(0, 80));
  const setInput = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
  const fill = { school: "대구테스트고", grade: "2학년", semester: "1학기", exam_name: "중간고사", subject: "영어I" };
  for (const [k, v] of Object.entries(fill)) {
    const el = document.getElementById(`wonanji-${k}`);
    await act(async () => { setInput.call(el, v); el.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  }
  await clickBy((b) => b.textContent.includes("한글(.hwpx) 원안지"), "원안지 버튼");
  await act(async () => { await sleep(1500); });
  const z = calls.downloads.find((d) => d.filename.endsWith("_한글파일.zip"));
  check("원안지 zip 저장(학년_학기_시험명_과목_문제지)", z && z.filename === "2학년_1학기_중간고사_영어I_문제지_한글파일.zip", z?.filename);
  if (z) fs.writeFileSync("wj_ui.zip", Buffer.from(await z.blob.arrayBuffer()));
  const pref = JSON.parse(localStorage.getItem("csat_engine_wonanji_prefs_v55") || "{}");
  check("양식·시험 정보가 다음 방문을 위해 저장됨", pref.template === "영어II" && pref.meta?.subject === "영어I");
}

if (scenario === "light") {
  await act(async () => { await sleep(300); });
  const pressed = [...document.querySelectorAll('[aria-label="검증 파이프라인 선택"] button')].map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`);
  check("검수 3단계 버튼, 저장된 '가벼운 검수' 복원", pressed.length === 3 && pressed[1].includes("true"), pressed.join(" | "));
  check("문항당 예상 호출 표시", document.body.textContent.includes("문항 1개당 Claude 호출 약 2회"));
  const ta = [...document.querySelectorAll("textarea")].find((t) => /지문|passage|영어/i.test(t.placeholder || ""));
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  const passageText = "Many people believe that creativity is a gift reserved for a few talented individuals. However, research suggests that creativity is a skill that can be developed through deliberate practice. Writers, scientists, and artists alike rely on habits that invite new ideas rather than waiting for sudden inspiration. For example, keeping a daily notebook encourages people to notice small details that would otherwise be forgotten. Over time, these notes become a rich source of connections that lead to original work. Therefore, the key to creativity lies not in rare talent but in consistent attention and curiosity.";
  await act(async () => { setter.call(ta, passageText); ta.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  const opts = ["creativity as a skill built through habits", "the rarity of artistic talent", "why notebooks are outdated", "the speed of scientific discovery", "how inspiration arrives suddenly"];
  sampleImpl = async (input) => {
    const text = Array.isArray(input) ? input.map((m) => m.content).join("\n") : input;
    if (text.includes("selected_option_number")) return { text: JSON.stringify({ selected_option_number: 1, confidence_score: 93, reasoning_trace: "r", option_evaluations: { 1: "a", 2: "b", 3: "c", 4: "d", 5: "e" }, has_ambiguity: false, ambiguity_report: "" }), truncated: false };
    return { text: JSON.stringify({ is_suitable: true, question: "다음 글의 주제로 가장 적절한 것은?", modified_passage: passageText, options: opts, answer: opts[0], answer_detail: "", explanation: "해설", distractor_logic: [], points: 2, analysis: { genre: "논설문", topic: "창의성" } }), truncated: false };
  };
  const before = calls.sample.length;
  await clickBy((b) => b.textContent.includes("가벼운 검수 출제"), "가벼운 검수 출제");
  await act(async () => { await sleep(1500); });
  const used = calls.sample.slice(before);
  check("가벼운 검수: Claude 호출 2회(초안+블라인드 풀이)", used.length === 2, `calls=${used.length}`);
  check("단계별 모델: 초안 complex → 풀이 default", used[0]?.opts.modelTier === "complex" && used[1]?.opts.modelTier === "default", used.map((u) => u.opts.modelTier).join(","));
  const bodyTxt = document.body.textContent;
  check("결과 패널에 가벼운 검수 통과 표시", bodyTxt.includes("가벼운 검수 · 블라인드 1회 풀이 정답 일치") || bodyTxt.includes("가벼운 검수 통과"), "");
  const saved = JSON.parse(localStorage.getItem("csat_engine_question_bank_v33") || "[]");
  check("문제 은행에 자동 저장(LIGHT_PASS)", saved.some((it) => it.result?.agent_audit?.verdict === "LIGHT_PASS"), `bank=${saved.length}`);
}

if (scenario === "progress") {
  await act(async () => { await sleep(200); });
  let release;
  sampleImpl = async (_in, o) => {
    o.onText?.({ text: '{"ok":tr', delta: '{"ok":tr' });
    await new Promise((r) => { release = r; });
    return { text: '{"ok":true}', truncated: false };
  };
  const payload = { contents: [{ parts: [{ text: "x" }] }], generationConfig: { responseMimeType: "application/json" } };
  let p;
  await act(async () => { p = mod.callAiWithResilience({ payload, modelTier: "default", stage: "solver" }); await sleep(80); });
  const live = document.body.textContent;
  check("진행 패널: 단계 이름 표시", live.includes("블라인드 수험생 풀이"), "");
  check("진행 패널: 수신 글자 수 표시", live.includes("8자 수신"), live.match(/\d+자 수신/)?.[0]);
  const before = mod.AI_CALL_STATS.calls;
  await act(async () => { release(); await p; await sleep(50); });
  check("응답 완료 후 패널 사라짐", !/자 수신|생각 중…/.test(document.body.textContent) && !document.body.textContent.includes("첫 글자까지"));
  check("호출 통계 집계", mod.AI_CALL_STATS.calls >= before && mod.AI_CALL_STATS.calls >= 1);
  sampleImpl = async () => ({ text: "JSON 아님", truncated: false });
  const r0 = mod.AI_CALL_STATS.repairs;
  try { await mod.callAiWithResilience({ payload }); } catch {}
  check("형식 수리 통계 집계", mod.AI_CALL_STATS.repairs === r0 + 1 && mod.AI_CALL_STATS.repairFailures >= 1);
}

if (scenario === "eval") {
  await act(async () => { await sleep(300); });
  await clickBy((b) => b.textContent.includes("🧪 품질 점검"), "품질 점검");
  check("품질 점검 창 열림", !!document.querySelector('[role="dialog"][aria-label="품질 점검"]'));
  const P = "Many students believe that rereading a textbook is the best way to prepare for an exam. However, studies show that testing yourself is far more effective.";
  const mk = (n, type, ans) => ({ name: `케이스${n}`, type, passage: P + " " + n, options: ["a" + n, "b" + n, "c" + n, "d" + n, "e" + n], answer: ans });
  const json = JSON.stringify({ cases: [mk(1, "topic", 1), mk(2, "title", "③"), mk(3, "claim", 5), { type: "zzz", passage: "x", options: [], answer: 9 }] });
  const ta = document.getElementById("eval-paste");
  const setTa = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setTa.call(ta, json); ta.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await clickBy((b) => b.textContent.includes("붙여넣은 JSON 추가"), "JSON 추가");
  const dlg = () => document.querySelector('[role="dialog"][aria-label="품질 점검"]').textContent;
  check("3문항 불러오고 잘못된 1개는 오류 표시", dlg().includes("평가 세트 (3문항") && dlg().includes("알 수 없는 유형 코드"), "");
  check("예상 호출 수 표시(3회)", dlg().includes("예상 Claude 호출: 약 3회"));
  // 수험생 AI: 케이스1 정답(1), 케이스2 정답(3), 케이스3 오답(2)
  sampleImpl = async (input) => {
    const text = Array.isArray(input) ? input.map((m) => m.content).join("\n") : input;
    const pick = text.includes("a1") ? 1 : text.includes("a2") ? 3 : 2;
    return { text: JSON.stringify({ selected_option_number: pick, confidence_score: 80 + pick, reasoning_trace: "r", option_evaluations: {}, has_ambiguity: false, ambiguity_report: "" }), truncated: false };
  };
  const c0 = calls.sample.length;
  await clickBy((b) => b.textContent.includes("품질 점검 시작"), "시작");
  check("시작 전 확인 단계", dlg().includes("진행할까요?") && calls.sample.length === c0);
  await clickBy((b) => b.textContent.trim() === "시작", "확인 시작");
  await act(async () => { await sleep(800); });
  check("정답 일치율 66.7% (2/3)", dlg().includes("66.7%") && dlg().includes("2/3"), "");
  check("호출 3회", calls.sample.length - c0 === 3, `calls=${calls.sample.length - c0}`);
  const runs = JSON.parse(localStorage.getItem("csat_engine_eval_runs_v56") || "[]");
  check("점검 기록 저장(정답 일치율·모델 설정)", runs.length === 1 && runs[0].accuracy === 66.7 && runs[0].tiers.draft === "complex", JSON.stringify(runs[0]).slice(0, 120));
  check("평가 세트 저장(다음 방문)", JSON.parse(localStorage.getItem("csat_engine_eval_set_v56") || "[]").length === 3);

  // 생성 형식 점검 포함 재실행
  const cb = [...document.querySelectorAll('[role="dialog"] input[type="checkbox"]')][0];
  await act(async () => { cb.click(); });
  check("생성 포함 시 예상 호출 9회", dlg().includes("약 9회"));
  sampleImpl = async (input) => {
    const text = Array.isArray(input) ? input.map((m) => m.content).join("\n") : input;
    if (text.includes("selected_option_number")) return { text: JSON.stringify({ selected_option_number: 1, confidence_score: 90, reasoning_trace: "r", option_evaluations: {}, has_ambiguity: false, ambiguity_report: "" }), truncated: false };
    const o = ["opt one", "opt two", "opt three", "opt four", "opt five"];
    return { text: JSON.stringify({ is_suitable: true, question: "다음 글의 주제로 가장 적절한 것은?", modified_passage: P, options: o, answer: o[0], explanation: "e", points: 2 }), truncated: false };
  };
  const c1 = calls.sample.length;
  await clickBy((b) => b.textContent.includes("품질 점검 시작"), "시작");
  await clickBy((b) => b.textContent.trim() === "시작", "확인 시작");
  await act(async () => { await sleep(1500); });
  check("생성 형식 오류율·자기 일치 표시", dlg().includes("생성 형식 오류율") && /자기 일치\s*100%/.test(dlg().replace(/\s+/g, " ")), dlg().replace(/\s+/g, " ").match(/생성 형식 오류율.{0,60}/)?.[0]);
  check("생성 포함 호출 9회", calls.sample.length - c1 === 9, `calls=${calls.sample.length - c1}`);
  await clickBy((b) => b.textContent.includes("결과 CSV 저장"), "CSV");
  await act(async () => { await sleep(200); });
  const csv = calls.downloads.find((d) => d.filename.startsWith("CSAT_품질점검_"));
  check("결과 CSV 저장", !!csv && csv.size > 50, csv?.filename);
}

if (scenario === "field") {
  await act(async () => { await sleep(500); });
  check("문항 분석표 붙여넣기 해석", JSON.stringify(mod.parseFieldStatsPaste("번호 정답률 변별도\n1\t72.5\t0.41\n2, 0.58, 0.3")) === JSON.stringify({ 1: { correctRate: "72.5", discrimination: "0.41" }, 2: { correctRate: "0.58", discrimination: "0.3" } }));
  check("정답률 소수 → % 변환", mod.parseCorrectRateInput("0.58") === 58 && mod.parseCorrectRateInput("72%") === 72 && Number.isNaN(mod.parseCorrectRateInput("140")));
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  await clickBy((b) => b.textContent.includes("시험 후 실측 결과 입력"), "실측 입력");
  const pa = document.getElementById("fs-paste");
  const setTa = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setTa.call(pa, "1\t85\t0.15\n2\t0.42\t0.35\n3\t61\t-0.05"); pa.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await clickBy((b) => b.textContent.trim() === "표에 채우기", "표에 채우기");
  check("붙여넣기로 표 채움", document.getElementById("fs-cr-2").value === "0.42" && document.getElementById("fs-dc-3").value === "-0.05");
  await clickBy((b) => b.textContent.includes("문제 은행에 실측 결과 저장"), "저장");
  await act(async () => { await sleep(300); });
  const bank = JSON.parse(localStorage.getItem("csat_engine_question_bank_v33"));
  const byId = Object.fromEntries(bank.map((b) => [b.id, b]));
  check("3문항에 실측 저장(정답률·변별도)", byId["q_test_0"].fieldStats?.[0]?.correctRate === 85 && byId["q_test_1"].fieldStats?.[0]?.correctRate === 42 && byId["q_test_2"].fieldStats?.[0]?.discrimination === -0.05 && !byId["q_test_3"].fieldStats, JSON.stringify(byId["q_test_1"].fieldStats));
  const txt = document.body.textContent;
  check("장바구니에 실측 배지(정답률·변별도 해석)", txt.includes("정답률 85% · 매우 쉬움") && txt.includes("역변별"), "");
  await act(async () => { await sleep(1500); });
  check("계정 저장소에도 반영", JSON.parse(db.store.get(`${bankPath}/q_test_0`)?.json || "{}").fieldStats?.[0]?.correctRate === 85);
}

if (scenario === "calib") {
  await act(async () => { await sleep(400); });
  const cal = mod.computeFieldCalibration(JSON.parse(localStorage.getItem("csat_engine_question_bank_v33")), "topic", "고3 수능 수준");
  check("실측 보정 계산(평균 정답률·변별도)", cal && cal.n === 1 && cal.avgCorrect === 88 && cal.avgDisc === 0.12, JSON.stringify(cal));
  const dirText = mod.buildFieldCalibrationDirective(cal, "mid", "주제");
  check("보정 지시문: 더 어렵게 + 변별도 보완", dirText.includes("한 단계 높이십시오") && dirText.includes("변별도 보완"));
  check("보정 끔이면 지시문 없음", mod.buildFieldCalibrationDirective(cal, "off", "주제") === "");
  check("출제 화면 힌트 표시", document.body.textContent.includes("실측 1문항 평균 정답률 88%") && document.body.textContent.includes("더 어렵게"));
  const ta = [...document.querySelectorAll("textarea")].find((t) => /지문|passage|영어/i.test(t.placeholder || ""));
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  const P = "Many people believe that creativity is a gift reserved for a few talented individuals. However, research suggests that creativity is a skill that can be developed through deliberate practice. Writers, scientists, and artists alike rely on habits that invite new ideas rather than waiting for sudden inspiration. For example, keeping a daily notebook encourages people to notice small details that would otherwise be forgotten. Over time, these notes become a rich source of connections that lead to original work.";
  await act(async () => { setter.call(ta, P); ta.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  const o = ["creativity as a skill built through habits", "the rarity of artistic talent", "why notebooks are outdated", "the speed of discovery", "how inspiration arrives"];
  sampleImpl = async () => ({ text: JSON.stringify({ is_suitable: true, question: "다음 글의 주제로 가장 적절한 것은?", modified_passage: P, options: o, answer: o[0], explanation: "e", points: 2 }), truncated: false });
  const c0 = calls.sample.length;
  await clickBy((b) => b.textContent.includes("빠른 문항 출제"), "빠른 출제");
  await act(async () => { await sleep(1200); });
  const prompt = calls.sample.slice(c0).map((c) => (Array.isArray(c.input) ? c.input.map((m) => m.content).join("\n") : c.input)).join("\n");
  check("출제 프롬프트에 실측 보정 블록 포함", prompt.includes("<실측 난이도 보정") && prompt.includes("평균 정답률 88%"), "");
  const sel = document.getElementById("field-target-band");
  const setSel = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set;
  await act(async () => { setSel.call(sel, "easy"); sel.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  check("목표를 '쉬움(70~85)'으로 바꾸면 88%는 유지로 재계산·저장", document.body.textContent.includes("현재 수준 유지") && JSON.parse(localStorage.getItem("csat_engine_ui_prefs_v40")).fieldTargetBand === "easy");
}

if (scenario === "similar") {
  await act(async () => { await sleep(400); });
  const [a, b] = [bankItems[1], bankItems[4]];
  const copySameType = { ...a, id: "copy1" };
  const sameTargetOtherType = { ...a, id: "copy2", type: "title" };
  const otherTarget = { ...a, id: "copy3", type: "title", result: { ...a.result, options: ["x1 y1 z1", "x2 y2 z2", "x3 y3 z3", "x4 y4 z4", "x5 y5 z5"], answer: "x1 y1 z1" } };
  check("같은 지문·같은 유형 → 중복", mod.compareItemsForSimilarity(a, copySameType)?.kind === "dup");
  check("같은 지문·같은 정답 → 출제 포인트 겹침", mod.compareItemsForSimilarity(a, sameTargetOtherType)?.kind === "target");
  check("같은 지문·다른 포인트 → 지문 재사용", mod.compareItemsForSimilarity(a, otherTarget)?.kind === "passage");
  check("다른 지문 → 없음", mod.compareItemsForSimilarity(a, b) === null);
  const big = Array.from({ length: 300 }, (_, i) => ({ ...bankItems[i % 7], id: "big" + i, passage: bankItems[i % 7].passage + " filler" + i }));
  const t0 = Date.now(); const idx = mod.buildSimilarityIndex(big); const ms = Date.now() - t0;
  check("300문항 색인 속도", ms < 3000, `${ms}ms, 항목 ${idx.size}`);

  // 장바구니 안 중복 경고
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  const t1 = document.body.textContent;
  check("장바구니: 1번↔3번 같은 지문·같은 유형 경고", t1.includes("시험지 안에 중복·유사 문항 1쌍") && t1.includes("1번 ↔ 3번: 같은 지문·같은 유형"), t1.match(/시험지 안에[^\n]{0,60}/)?.[0]);
  // 문제 은행 목록 배지
  await clickBy((b) => /보관 이력|문제 은행 목록|📚 은행|전체 보관/.test(b.textContent) && b.closest('[role="dialog"], .fixed'), "은행 탭").catch(async () => {});
  const tabBtn = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("보관함") && b.textContent.length < 30);
  if (tabBtn) await act(async () => { tabBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  const t2 = document.body.textContent;
  check("문제 은행 목록: '중복 의심' 배지", (t2.match(/중복 의심 1/g) || []).length >= 2, `count=${(t2.match(/중복 의심 1/g) || []).length}`);
}

if (scenario === "similar_new") {
  await act(async () => { await sleep(300); });
  const ta = [...document.querySelectorAll("textarea")].find((t) => /지문|passage|영어/i.test(t.placeholder || ""));
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  const P = "Many people believe that creativity is a gift reserved for a few talented individuals. However, research suggests that creativity is a skill that can be developed through deliberate practice. Writers, scientists, and artists alike rely on habits that invite new ideas rather than waiting for sudden inspiration. For example, keeping a daily notebook encourages people to notice small details that would otherwise be forgotten.";
  await act(async () => { setter.call(ta, P); ta.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  const o = ["creativity as a skill built through habits", "the rarity of artistic talent", "why notebooks are outdated", "the speed of discovery", "how inspiration arrives"];
  sampleImpl = async () => ({ text: JSON.stringify({ is_suitable: true, question: "다음 글의 주제로 가장 적절한 것은?", modified_passage: P, options: o, answer: o[0], explanation: "e", points: 2 }), truncated: false });
  await clickBy((b) => b.textContent.includes("빠른 문항 출제"), "1차");
  await act(async () => { await sleep(1000); });
  const firstToast = [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).join(" | ");
  check("첫 저장은 경고 없음", !firstToast.includes("중복 의심"), "");
  await clickBy((b) => b.textContent.includes("빠른 문항 출제"), "2차");
  await act(async () => { await sleep(1000); });
  const toast = [...document.querySelectorAll('[role="status"]')].map((n) => n.textContent).join(" | ");
  check("같은 지문·같은 유형 재출제 시 경고", toast.includes("같은 지문·같은 유형"), toast.slice(0, 140));
}

if (scenario === "layout") {
  await act(async () => { await sleep(200); });
  const CIR = ["①", "②", "③", "④", "⑤"];
  const mkMovable = (k, ans) => {
    const opts = ["alpha " + k, "beta " + k, "gamma " + k, "delta " + k, "epsilon " + k];
    return { id: "m" + k, type: "blank", typeLabel: "빈칸", passage: "p" + k, result: { options: opts, answer: opts[ans], explanation: `정답은 ${CIR[ans]}이다. ${CIR[(ans + 1) % 5]}은 지문과 반대이다.`, distractor_logic: Object.fromEntries(opts.map((o, i) => [String(i + 1), `${o} 근거`])) } };
  };
  const fixedItem = (k, ans) => ({ id: "f" + k, type: "grammar", typeLabel: "어법", passage: "x", result: { options: CIR, answer: CIR[ans], modified_passage: "" } });
  // 1) 모두 ①인 15문항(고정 3개 포함)
  const items = [...Array(12)].map((_, k) => mkMovable(k, 0));
  items.splice(4, 0, fixedItem(1, 2)); items.splice(9, 0, fixedItem(2, 2)); items.splice(13, 0, fixedItem(3, 4));
  const before = mod.analyzeAnswerLayout(items);
  const r = mod.buildBalancedLayout(items);
  check("균등 배분: 15문항 각 번호 3개", r.counts.join() === "3,3,3,3,3", `${before.counts.join()} → ${r.counts.join()}`);
  check("균등 배분: 같은 번호 3연속 없음", r.maxStreak <= 2, `최대 연속 ${r.maxStreak}`);
  check("고정형(어법) 문항은 그대로", !r.updatedMap.f1 && !r.updatedMap.f2 && !r.updatedMap.f3);
  const moved = Object.values(r.updatedMap)[0];
  const orig = items.find((x) => x.id === moved.id);
  const newAns = mod.analyzeAnswerLayout([moved]).answers[0];
  check("정답 내용 보존(선택지 재배열)", moved.result.options[newAns] === orig.result.answer && [...moved.result.options].sort().join() === [...orig.result.options].sort().join());
  const exCir = moved.result.explanation.match(/정답은 ([①-⑤])/)[1];
  check("해설의 정답 번호도 바뀜", CIR.indexOf(exCir) === newAns, moved.result.explanation);
  const second = moved.result.explanation.match(/\. ([①-⑤])은/)[1];
  check("해설의 다른 선지 번호도 같은 내용을 가리킴", moved.result.options[CIR.indexOf(second)] === orig.result.options[1], second);
  check("오답 근거 키도 재배열", Object.entries(moved.result.distractor_logic).every(([k, v]) => v === `${moved.result.options[Number(k) - 1]} 근거`));
  // 2) 무작위 300회: 움직일 수 있는 문항만일 때 항상 균등·3연속 없음
  let bad = 0;
  for (let trial = 0; trial < 300; trial++) {
    const n = 3 + (trial % 28);
    const its = [...Array(n)].map((_, k) => mkMovable(trial * 100 + k, Math.floor(Math.random() * 5)));
    const rr = mod.buildBalancedLayout(its);
    if (rr.maxStreak > 2 || Math.max(...rr.counts) - Math.min(...rr.counts) > 1) bad++;
  }
  check("무작위 300개 장바구니: 항상 균등(차이 ≤1)·3연속 없음", bad === 0, `실패 ${bad}`);
  // 3) B형
  const A = items.map((it) => r.updatedMap[it.id] || it);
  const B1 = mod.buildFormBItems(A, 42), B2 = mod.buildFormBItems(A, 42), B3 = mod.buildFormBItems(A, 7);
  const aAns = mod.analyzeAnswerLayout(A).answers, bAns = mod.analyzeAnswerLayout(B1).answers;
  const movIdx = A.map((it, i) => (it.type === "blank" ? i : -1)).filter((i) => i >= 0);
  const diff = movIdx.filter((i) => aAns[i] !== bAns[i]).length;
  check("B형: 움직일 수 있는 문항은 A형과 정답 위치가 다름", diff >= movIdx.length - 1, `${diff}/${movIdx.length}`);
  check("B형: 균등·3연속 없음", mod.analyzeAnswerLayout(B1).maxStreak <= 2, mod.analyzeAnswerLayout(B1).counts.join());
  check("B형: 같은 번호(시드)면 같은 배열, 다른 번호면 다른 배열", JSON.stringify(B1) === JSON.stringify(B2) && JSON.stringify(B1) !== JSON.stringify(B3));
  check("B형: 고정형은 A형과 동일", ["f1", "f2", "f3"].every((id) => JSON.stringify(B1.find((x) => x.id === id)) === JSON.stringify(A.find((x) => x.id === id))));
  check("B형: 각 문항 정답 내용은 A형과 같음", A.every((it, i) => it.result.options[aAns[i]] === B1[i].result.options[bAns[i]]));
  // 4) 글의 순서 문항도 이동(단락 재배열)
  const ord = bankItems.find((b) => b.type === "ordering");
  const ordMoved = mod.buildFormBItems([ord, ord, ord].map((o, k) => ({ ...o, id: "o" + k })), 3);
  check("글의 순서: (A)(B)(C) 단락을 바꿔 정답 이동", ordMoved.some((o) => mod.analyzeAnswerLayout([o]).answers[0] !== mod.analyzeAnswerLayout([ord]).answers[0]));
}

if (scenario === "layout_ui") {
  await act(async () => { await sleep(500); });
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  const answersShown = () => [...document.querySelectorAll("span")].filter((s) => /^정답 [①-⑤]$/.test(s.textContent.trim())).map((s) => s.textContent.trim().slice(3));
  const aList = answersShown();
  await clickBy((b) => b.textContent.trim() === "B형", "B형");
  const bList = answersShown();
  check("B형 전환: 일부 정답 번호가 바뀜", bList.length === aList.length && bList.some((x, i) => x !== aList[i]), `${aList.join("")} → ${bList.join("")}`);
  const balBtn = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("자동 균등 배분"));
  check("B형에서는 균등 배분 버튼 비활성", balBtn.disabled === true);
  check("B형에서는 은행이 바뀌지 않음", JSON.parse(localStorage.getItem("csat_engine_question_bank_v33")).every((it) => it.result.options));
  await clickBy((b) => b.textContent.includes("시험지 .TXT 저장"), "TXT");
  await act(async () => { await sleep(300); });
  const tx = calls.downloads.find((d) => d.filename.endsWith(".txt"));
  check("B형 파일 이름에 (B형)", tx && tx.filename.includes("B형"), tx?.filename);
  await clickBy((b) => b.textContent.trim() === "A형", "A형");
  check("A형으로 돌아오면 원래 정답", answersShown().join() === aList.join());
  const bankBefore = localStorage.getItem("csat_engine_question_bank_v33");
  await clickBy((b) => b.textContent.includes("자동 균등 배분"), "균등 배분");
  await act(async () => { await sleep(300); });
  const after = answersShown();
  let streak = 1, maxS = 1; for (let i = 1; i < after.length; i++) { streak = after[i] === after[i - 1] ? streak + 1 : 1; maxS = Math.max(maxS, streak); }
  check("균등 배분 후 3연속 없음", maxS <= 2, after.join(""));
  check("되돌리기 버튼 표시", [...document.querySelectorAll("button")].some((b) => b.textContent.includes("균등 배분 되돌리기")));
  await clickBy((b) => b.textContent.includes("균등 배분 되돌리기"), "되돌리기");
  await act(async () => { await sleep(300); });
  check("되돌리기: 원래 정답 배열 복원", answersShown().join() === aList.join(), answersShown().join(""));
}

if (scenario === "blueprint") {
  await act(async () => { await sleep(300); });
  check("유형→성취기준 자동 배정(영어Ⅰ 주제)", mod.defaultStandardCode("영어Ⅰ", "topic") === "12영Ⅰ-01-02");
  check("성취기준 원문 그대로", mod.ENGLISH_STANDARDS_2022["영어Ⅰ"].find((x) => x.code === "12영Ⅰ-01-02").statement === "말이나 글의 주제나 요지를 파악한다.");
  check("함축 의미 → 함축적 의미 성취기준", mod.defaultStandardCode("공통영어1", "implication") === "10공영1-01-05");
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  await clickBy((b) => b.textContent.includes("이원목적분류표 만들기"), "분류표");
  const sel = document.getElementById("bp-course");
  const setSel = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set;
  await act(async () => { setSel.call(sel, "공통영어1"); sel.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  const rowsSel = [...document.querySelectorAll("select")].filter((s) => /번 성취기준$/.test(s.getAttribute("aria-label") || ""));
  check("문항 수만큼 행", rowsSel.length === 14, `rows=${rowsSel.length}`);
  check("자동 배정된 코드가 과목에 맞음", rowsSel.every((s) => s.value === "" || s.value.startsWith("10공영1-")), rowsSel.map((s) => s.value).join(","));
  await clickBy((b) => b.textContent.includes("엑셀용 CSV"), "CSV");
  await clickBy((b) => b.textContent.includes("한글 붙여넣기용 HTML"), "HTML");
  await act(async () => { await sleep(300); });
  const csv = calls.downloads.find((d) => d.filename.endsWith("이원목적분류표.csv"));
  const html = calls.downloads.find((d) => d.filename.endsWith("이원목적분류표.html"));
  check("CSV·HTML 저장", !!csv && !!html, `${csv?.filename} / ${html?.filename}`);
  const csvText = await csv.blob.text();
  check("CSV에 난이도 분포·배점 합계·정답 분포", csvText.includes("난이도 분포") && csvText.includes("배점 합계") && csvText.includes("정답 분포"));
  // 성취기준 인용 검증용 마크다운(코드 바로 뒤 진술문)
  const items = JSON.parse(localStorage.getItem("csat_engine_question_bank_v33"));
  const rows = mod.buildBlueprintRows(items, "공통영어1", {}).concat(mod.buildBlueprintRows(items, "영어Ⅰ", {}), mod.buildBlueprintRows(items, "영어Ⅱ", {}), mod.buildBlueprintRows(items, "영어 독해와 작문", {}));
  fs.writeFileSync("blueprint_quotes.md", rows.filter((r) => r.code).map((r) => `- [${r.code}] ${r.statement}`).join("\n") + "\n");
  console.log("WROTE blueprint_quotes.md", rows.filter((r) => r.code).length);
  // 행동 영역·난이도 수정 후 유지
  const lv = document.querySelector('select[aria-label="1번 난이도"]');
  await act(async () => { setSel.call(lv, "상"); lv.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  check("교사 수정값 저장", JSON.parse(localStorage.getItem("csat_engine_blueprint_v59")).course === "공통영어1" && Object.values(JSON.parse(localStorage.getItem("csat_engine_blueprint_v59")).overrides).some((o) => o.level === "상"));
}

if (scenario === "sheets") {
  await act(async () => { await sleep(400); });
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  await clickBy((b) => b.textContent.includes("정답표 · OMR형 답안지"), "B4 열기");
  const dlText = async (pred) => { const d = calls.downloads.filter(pred).pop(); return d ? await d.blob.text() : ""; };
  // ① 정답표
  await clickBy((b) => b.textContent.includes("A형 정답표 (HTML)"), "정답표");
  await act(async () => { await sleep(200); });
  const keyHtml = await dlText((d) => d.filename.endsWith("_정답표.html"));
  const bank = JSON.parse(localStorage.getItem("csat_engine_question_bank_v33"));
  const cartIds = JSON.parse(localStorage.getItem("csat_engine_cart_ids_v33"));
  const items = cartIds.map((id) => bank.find((b) => b.id === id));
  const rowsA = mod.answerKeyRows(items);
  const ansInHtml = [...keyHtml.matchAll(/<td class="ans">([^<]*)<\/td>/g)].map((m) => m[1]);
  check("A형 정답표: 14문항 정답이 장바구니와 일치", ansInHtml.join("") === rowsA.map((r) => r.answer).join(""), ansInHtml.join(""));
  await clickBy((b) => b.textContent.includes("A·B형 대조 정답표"), "AB");
  await act(async () => { await sleep(200); });
  const abHtml = await dlText((d) => d.filename.endsWith("_정답표_AB대조.html"));
  const abCells = [...abHtml.matchAll(/<tr><td>(\d+)<\/td><td>[^<]*<\/td><td class="ans">([^<]*)<\/td><td class="ans">([^<]*)<\/td>/g)];
  check("A·B 대조표: 14행, 일부 문항은 A·B 정답이 다름", abCells.length === 14 && abCells.some((m) => m[2] !== m[3]), `행 ${abCells.length}`);
  // B형으로 바꾸면 정답표가 B형 기준
  await clickBy((b) => b.textContent.trim() === "B형", "B형");
  await clickBy((b) => b.textContent.includes("B형 정답표 (HTML)"), "B정답표");
  await act(async () => { await sleep(200); });
  const bHtml = await dlText((d) => d.filename.includes("B형") && d.filename.endsWith("_정답표.html"));
  const bAns = [...bHtml.matchAll(/<td class="ans">([^<]*)<\/td>/g)].map((m) => m[1]).join("");
  check("B형 정답표 = 대조표의 B열", bAns === abCells.map((m) => m[3]).join(""), bAns);
  await clickBy((b) => b.textContent.trim() === "A형", "A형");
  // ③ 서술형 채점기준표 (AI 초안 포함)
  await clickBy((b) => b.textContent.includes("+ 서술형 문항 추가"), "서술형 추가");
  const setTa = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  const q = document.querySelector('textarea[aria-label="서술형 1 문항"]'), a = document.querySelector('textarea[aria-label="서술형 1 모범 답안"]');
  await act(async () => { setTa.call(q, "윗글의 요지를 <조건>에 맞게 영어 한 문장으로 쓰시오. <조건> 12단어 이내, 주어진 단어 habit 포함"); q.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await act(async () => { setTa.call(a, "Creativity grows through daily habits rather than rare talent."); a.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  sampleImpl = async (input) => ({ text: JSON.stringify({ criteria: [{ element: "내용", standard: "습관을 통해 창의성이 길러진다는 요지 포함", points: 3 }, { element: "조건", standard: "habit 포함, 12단어 이내", points: 1 }, { element: "언어 형식", standard: "어법상 정확한 완전한 문장", points: 1 }], deductions: [{ reason: "철자 오류 1개당", points: 0.5 }], acceptable: ["Daily habits, not talent, develop creativity."], notes: "habits도 인정" }), truncated: false });
  const c0 = calls.sample.length;
  await clickBy((b) => b.textContent.includes("Claude로 채점 기준 초안"), "초안");
  await act(async () => { await sleep(500); });
  const sent = calls.sample.slice(c0);
  check("채점 기준 초안: Claude 1회 호출, 총점·모범답안 전달", sent.length === 1 && JSON.stringify(sent[0].input).includes("[총점] 5점") && JSON.stringify(sent[0].input).includes("Creativity grows"), `calls=${sent.length}`);
  check("초안이 표에 채워지고 합계 5/5 ✓", document.querySelector('input[aria-label="서술형 1 채점 요소 2"]')?.value === "조건" && document.body.textContent.includes("요소 배점 합계 5 / 총점 5 ✓"));
  await clickBy((b) => b.textContent.includes("채점기준표 (HTML)"), "채점기준표");
  await act(async () => { await sleep(200); });
  const rbHtml = await dlText((d) => d.filename.endsWith("_서술형_채점기준표.html"));
  check("채점기준표 HTML: 요소·감점·인정 답안 포함", rbHtml.includes("습관을 통해 창의성") && rbHtml.includes("-0.5") && rbHtml.includes("Daily habits, not talent"));
  check("서술형 내용 저장(다음 방문)", JSON.parse(localStorage.getItem("csat_engine_rubric_v60")).length === 1);
  // ② OMR
  await clickBy((b) => b.textContent.includes("학생용 답안지"), "학생 OMR");
  await clickBy((b) => b.textContent.includes("교사용 정답 OMR"), "교사 OMR");
  await act(async () => { await sleep(200); });
  const stu = await dlText((d) => d.filename.endsWith("_답안지.html"));
  const tea = await dlText((d) => d.filename.endsWith("_정답OMR_교사용.html"));
  check("학생용: 14문항 × 5칸, 칠한 칸 없음, 서술형 1칸", (stu.match(/<td class="no">/g) || []).length === 14 && !/class="b on"/.test(stu) && (stu.match(/class="essay"/g) || []).length === 1);
  const filled = [...tea.matchAll(/<td class="no">(\d+)<\/td>((?:<td>.*?<\/td>){5})/g)].map((m) => { const cells = [...m[2].matchAll(/<td>(.*?)<\/td>/g)].map((c) => c[1]); return CIRCLE_ANS(cells); });
  function CIRCLE_ANS(cells) { const i = cells.findIndex((c) => c.includes('class="b on"')); return i >= 0 ? ["①","②","③","④","⑤"][i] : "?"; }
  check("교사용 정답 OMR: 칠한 칸 = 정답표", filled.join("") === rowsA.map((r) => r.answer).join(""), filled.join(""));
  check("교사용: 유형 A 칸 칠함", /class="b on">A</.test(tea));
  fs.writeFileSync("sample_student_omr.html", stu); fs.writeFileSync("sample_teacher_omr.html", tea); fs.writeFileSync("sample_key_ab.html", abHtml); fs.writeFileSync("sample_rubric.html", rbHtml);
}

if (scenario === "infosheet") {
  const zipText = async (blob) => new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()));
  // ① 순수 조립: 스킬 예시 spec(선택형 18 + 서술형 5)
  const spec = JSON.parse(fs.readFileSync(new URL("./infosheet_spec.json", import.meta.url), "utf8"));
  const { blob, warn } = await mod.buildInfosheetHwpxBlob(spec);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  fs.writeFileSync("out_infosheet_js.hwpx", Buffer.from(bytes));
  const head = new TextDecoder().decode(bytes.slice(30, 30 + 8 + 19));
  check("HWPX: 첫 항목 mimetype(무압축)", head.startsWith("mimetypeapplication/hwp+zip"), head);
  const txt = await zipText(blob);
  check("문항정보표: 제목·평가 일시·출제자", txt.includes("2026학년도  2학기  중간고사") && txt.includes("2026년  10월  7일  1교시") && txt.includes("홍길동(인)"));
  check("문항정보표: 합계 행(18문항/65점, 65.0)", txt.includes("합계(18문항/65점)") && txt.includes(">65.0<") && txt.includes("합계(5문항/35점)"));
  check("채점기준표: 감점 단서 행·평가기준", txt.includes("단, 틀린 이름을 쓴 경우 1점씩 감점") && txt.includes("사실적 정보나 지식을 다양하고 적절한 어휘"));
  check("경고 없음(배점 100, 수준 표시 정상)", warn.length === 0, warn.join(" / "));
  // ② 행 수 변화: 선택형 20 + 서술형 3, 채점기준 없는 문항은 빈 블록
  const v = JSON.parse(fs.readFileSync(new URL("./infosheet_spec_var.json", import.meta.url), "utf8"));
  const r2 = await mod.buildInfosheetHwpxBlob(v);
  fs.writeFileSync("out_infosheet_var_js.hwpx", Buffer.from(new Uint8Array(await r2.blob.arrayBuffer())));
  const t2 = await zipText(r2.blob);
  check("선택형 20·서술형 3 행으로 조정", t2.includes("선택형 ( 20 ),  서술형 ( 3 )") && t2.includes("합계(20문항/") && t2.includes("합계(3문항/"));
  check("배점 합 ≠ 100 경고", r2.warn.some((w) => w.includes("배점 합")), r2.warn.join(" / "));
  let threw = "";
  try { await mod.buildInfosheetHwpxBlob({ meta: {}, objective: [], essay: [] }); } catch (e) { threw = e.message; }
  check("문항 0개면 오류", threw.includes("문항이 없습니다"), threw);
  // ③ 성취수준 A/C/E = 학교 양식 평가기준
  const lv = mod.curriculumLevels("공통영어2", "10공영2-02-02");
  check("성취수준 A·C·E가 학교 양식 상·중·하와 글자까지 같음", !!lv && lv.상 === spec.rubrics[0].levels.상 && lv.중 === spec.rubrics[0].levels.중 && lv.하 === spec.rubrics[0].levels.하);

  // ④ 화면: 장바구니 → 답안지 패널 → 서술형 학교 항목 → 내보내기
  await act(async () => { await sleep(400); });
  await clickBy((b) => b.textContent.includes("🛒 장바구니"), "장바구니");
  await clickBy((b) => b.textContent.includes("정답표 · OMR형 답안지"), "B4 열기");
  await clickBy((b) => b.textContent.includes("+ 서술형 문항 추가"), "서술형 추가");
  const setTa = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
  const setIn = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
  const setSel = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set;
  const typeIn = async (sel, val, setter = setIn, ev = "input") => { const el = document.querySelector(sel); if (!el) throw new Error("no " + sel); await act(async () => { setter.call(el, val); el.dispatchEvent(new dom.window.Event(ev, { bubbles: true })); }); };
  await typeIn('textarea[aria-label="서술형 1 문항"]', "윗글의 밑줄 친 부분에서 어법상 틀린 것 3개를 찾아 바르게 고치시오.", setTa);
  await typeIn('textarea[aria-label="서술형 1 모범 답안"]', "(1) because of → because (2) ...", setTa);
  await typeIn('input[aria-label="서술형 1 총점"]', "6");
  sampleImpl = async () => ({ text: JSON.stringify({ criteria: [{ element: "오류 파악", standard: "틀린 곳 3개를 모두 찾음", points: 3, bands: [{ text: "답안을 세 개 모두 정확하게 쓴 경우", score: 3 }, { text: "답안을 두 개만 정확하게 쓴 경우", score: 2 }, { text: "전혀 수행하지 못한 경우", score: 0 }] }, { element: "오류 수정", standard: "바르게 고침", points: 3, bands: [] }], deductions: [{ reason: "철자 오류", points: 0.5 }], acceptable: [], notes: "" }), truncated: false });
  await clickBy((b) => b.textContent.includes("Claude로 채점 기준 초안"), "초안");
  await act(async () => { await sleep(500); });
  const saved = JSON.parse(localStorage.getItem("csat_engine_rubric_v60"))[0];
  check("AI 초안의 점수 구간(bands) 저장", saved.criteria[0].bands.length === 3 && saved.criteria[0].bands[1].score === "2", JSON.stringify(saved.criteria[0].bands));
  await typeIn('select[aria-label="서술형 1 성취기준 과목"]', "공통영어2", setSel, "change");
  await typeIn('select[aria-label="서술형 1 성취기준"]', "10공영2-02-02", setSel, "change");
  check("성취기준 선택 → 평가기준 상 자동 채움", document.querySelector('textarea[aria-label="서술형 1 평가기준 상"]')?.value === lv.상);
  await typeIn('input[aria-label="서술형 1 내용영역"]', "어법성 판단");
  await typeIn('select[aria-label="서술형 1 문항 수준"]', "하", setSel, "change");
  for (const [k, val] of [["학년도", "2026"], ["학기", "2"], ["시험명", "중간고사"], ["학년", "1"], ["과목", "공통영어2"], ["월", "10"], ["일", "7"], ["출제자", "홍길동, 김철수"]]) await typeIn(`input[aria-label="문항정보표 ${k}"]`, val);
  check("배점 합계 표시(장바구니 배점 + 서술형 6)", document.body.textContent.includes("서술형 1문항 6점"));
  const d0 = calls.downloads.length;
  await clickBy((b) => b.textContent.includes("🏫 문항정보표·채점기준표 (HWPX)"), "학교 양식");
  await act(async () => { await sleep(800); });
  const dls = calls.downloads.slice(d0);
  check("학교 양식: .hwpx 거부 후 zip 저장", dls[0]?.rejected === true && /문항정보표_및_채점기준표_한글파일\.zip$/.test(dls[1]?.filename || ""), dls.map((d) => d.filename).join(", "));
  const zt = dls[1] ? await dls[1].blob.text() : "";
  check("zip 안 문항정보표: 성취기준·내용영역·서술형 블록", zt.includes("[10공영2-02-02] 사실적 정보나 지식을 말이나 글로 전달한다.") && zt.includes("어법성 판단") && zt.includes("답안을 두 개만 정확하게 쓴 경우") && zt.includes("단, 철자 오류 시 0.5점씩 감점"));
  check("구간 없는 요소는 만점·0점 두 줄", zt.includes("바르게 고침") && zt.includes("전혀 수행하지 못하거나, 제시한 모든 구성요소가 틀렸을 경우"));
  const spec2 = mod.buildInfosheetSpec({ cartItems: items14(), blueprint: JSON.parse(localStorage.getItem("csat_engine_blueprint_v59") || "{}"), rubric: JSON.parse(localStorage.getItem("csat_engine_rubric_v60")), meta: { ...JSON.parse(localStorage.getItem("csat_engine_infosheet_v61")), pointsMode: "level" } });
  check("난이도별 배점 모드: 상4/중3.5/하3", spec2.objective.every((o) => o.points === { 상: 4, 중: 3.5, 하: 3 }[o.level]) && spec2.objective.every((o) => o.answer >= 1 && o.answer <= 5));
  function items14() { const bank = JSON.parse(localStorage.getItem("csat_engine_question_bank_v33")); return JSON.parse(localStorage.getItem("csat_engine_cart_ids_v33")).map((id) => bank.find((b) => b.id === id)); }
}

console.log("react errors:", errors.filter((e) => !e.includes("not wrapped in act")).slice(0, 5));
await act(async () => root.unmount());
process.exit(process.exitCode || 0);
