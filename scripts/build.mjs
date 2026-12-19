// 아티팩트용 빌드: dist/index.html + dist/app.js + dist/app.css
// 사용: npm run build
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [path.join(root, "src/main.jsx")],
  bundle: true,
  format: "iife",
  target: "es2020",
  loader: { ".jsx": "jsx" },
  jsx: "transform",
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: path.join(dist, "app.js"),
  logLevel: "warning",
});

execFileSync(
  process.execPath,
  [path.join(root, "node_modules/tailwindcss/lib/cli.js"), "-c", "tailwind.config.js", "-i", "styles.css", "-o", "dist/app.css", "--minify"],
  { cwd: root, stdio: "inherit" }
);

fs.copyFileSync(path.join(root, "index.html"), path.join(dist, "index.html"));
for (const f of ["index.html", "app.js", "app.css"]) {
  console.log(`dist/${f}  ${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(0)}KB`);
}
