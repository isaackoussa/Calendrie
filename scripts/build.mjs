// Prépare vendor/ : lecture des PDF (pdf.js), des .docx (mammoth) et voix Piper.
// Même chaîne que Lumen (lummenn.netlify.app).
import { build } from "esbuild";
import { copyFile, cp, mkdir, readdir } from "node:fs/promises";

const out = "vendor";
await mkdir(`${out}/ort`, { recursive: true });
const copies = {
  "node_modules/pdfjs-dist/build/pdf.min.mjs": "pdf.min.mjs",
  "node_modules/pdfjs-dist/build/pdf.worker.min.mjs": "pdf.worker.min.mjs",
  "node_modules/mammoth/mammoth.browser.min.js": "mammoth.js",
};
for (const [from, to] of Object.entries(copies)) await copyFile(from, `${out}/${to}`);
// Formules mathématiques : KaTeX (script, styles et polices)
await mkdir(`${out}/katex`, { recursive: true });
await copyFile("node_modules/katex/dist/katex.min.js", `${out}/katex/katex.min.js`);
await copyFile("node_modules/katex/dist/katex.min.css", `${out}/katex/katex.min.css`);
await cp("node_modules/katex/dist/fonts", `${out}/katex/fonts`, { recursive: true });
await build({
  entryPoints: ["src/piper.js"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  outfile: `${out}/piper.js`,
  external: ["fs", "path", "crypto", "worker_threads", "url", "module"],
  logLevel: "warning",
});
const ortDist = "node_modules/onnxruntime-web/dist";
for (const f of await readdir(ortDist)) {
  if (/^ort-wasm-simd-threaded\.(mjs|wasm)$/.test(f)) await copyFile(`${ortDist}/${f}`, `${out}/ort/${f}`);
}
console.log("vendor prêt");
