// 회귀 테스트: 모듈을 테스트용으로 묶은 뒤 모든 시나리오를 jsdom에서 실행
// 사용: npm test   (특정 시나리오만: npm test -- ai eval)
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tests = path.join(root, "tests");
const ALL = ["ai", "planner", "downloads", "migrate", "device2", "unsynced", "regen", "edit", "unavailable", "wonanji", "wonanji_ui", "light", "progress", "field", "calib", "similar", "similar_new", "layout", "layout_ui", "blueprint", "sheets", "infosheet", "difficulty", "bankjson"];

await build({
  entryPoints: [path.join(tests, "entry.mjs")],
  bundle: true,
  format: "esm",
  target: "es2020",
  external: ["react", "react-dom"],
  loader: { ".jsx": "jsx" },
  jsx: "transform",
  outfile: path.join(tests, "bundle.mjs"),
  logLevel: "warning",
});

const pick = process.argv.slice(2).filter((a) => ALL.includes(a));
let pass = 0;
let fail = 0;
for (const sc of pick.length ? pick : ALL) {
  let out = "";
  try {
    out = execFileSync(process.execPath, ["run_scenarios.mjs", sc], { cwd: tests, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    out = String(e.stdout || "") + String(e.stderr || "");
  }
  const p = (out.match(/^PASS/gm) || []).length;
  const f = (out.match(/^FAIL/gm) || []).length + (/Error/.test(out) && !/react errors: \[\]/.test(out) ? 1 : 0);
  pass += p;
  fail += f;
  console.log(`${f ? "✗" : "✓"} ${sc.padEnd(12)} 통과 ${p}${f ? `  실패 ${f}` : ""}`);
  if (f) console.log(out.split("\n").filter((l) => /^FAIL|Error/.test(l)).join("\n"));
}
console.log(`\n합계: 통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
