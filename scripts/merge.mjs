// 분할된 모듈을 원래 순서대로 다시 합쳐 단일 파일(Gemini Canvas·백업용)을 만든다.
// 사용: node scripts/merge.mjs [출력 경로]   (기본: dist/csat_engine_single.tsx)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const manifest = JSON.parse(fs.readFileSync(path.join(src, "modules.json"), "utf8"));
const out = process.argv[2] || path.join(root, "dist", "csat_engine_single.tsx");

const bodies = manifest.modules.map(({ path: p }) => {
  const text = fs.readFileSync(path.join(src, p), "utf8");
  const a = text.indexOf("// @split-body-start\n");
  const b = text.lastIndexOf("\n// @split-body-end");
  if (a === -1 || b === -1) throw new Error(`${p}: @split-body 표식이 없습니다. 표식 줄은 지우지 마세요.`);
  return text.slice(a + "// @split-body-start\n".length, b);
});

const merged = [manifest.reactImport, manifest.head, ...bodies].join("\n");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, merged);
console.log(`단일 파일 생성: ${out} (${merged.split("\n").length}줄)`);
