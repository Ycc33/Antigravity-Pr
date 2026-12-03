import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const binDir = path.join(rootDir, "bin");
const uiOutDir = path.join(rootDir, "ui");
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(uiOutDir, { recursive: true });

await build({
  entryPoints: [path.join(rootDir, "src/server.mjs")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  minify: true,
  outfile: path.join(binDir, "server.cjs"),
});

const uiResult = await build({
  entryPoints: [path.join(rootDir, "src/ui/app.ts")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2020",
  minify: true,
  write: false,
});

const jsBundle = uiResult.outputFiles[0].text;
const template = fs.readFileSync(path.join(rootDir, "src/ui/template.html"), "utf8");
const safeJs = jsBundle.replace(/<\/script>/gi, "<\\/script>");
const finalHtml = template.replace("/*__APP_BUNDLE__*/", () => safeJs);
fs.writeFileSync(path.join(uiOutDir, "app.html"), finalHtml, "utf8");

console.log(
  `Built bin/server.cjs (${(fs.statSync(path.join(binDir, "server.cjs")).size / 1024).toFixed(1)} KB) ` +
    `and ui/app.html (${(fs.statSync(path.join(uiOutDir, "app.html")).size / 1024).toFixed(1)} KB)`,
);
