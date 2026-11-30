import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const labDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(labDir, "../..");
const require = createRequire(import.meta.url);

function loadEsbuild() {
  const candidates = [
    path.join(repoRoot, "packages", "core", "node_modules", "esbuild"),
    path.join(repoRoot, "node_modules", "esbuild")
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return require(c);
  }
  const pnpmDir = path.join(repoRoot, "node_modules", ".pnpm");
  if (fs.existsSync(pnpmDir)) {
    const match = fs
      .readdirSync(pnpmDir)
      .filter((d) => d.startsWith("esbuild@"))
      .sort()
      .pop();
    if (match) {
      return require(path.join(pnpmDir, match, "node_modules", "esbuild"));
    }
  }
  return require("esbuild");
}

const esbuild = loadEsbuild();
const outWwwDir = path.join(labDir, "dist", "android-assets", "www");
fs.mkdirSync(outWwwDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(labDir, "web", "app.ts")],
  outfile: path.join(outWwwDir, "app.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome115", "es2022"],
  sourcemap: false,
  minify: false,
  alias: {
    "@hardkas/sdk/mobile": path.join(repoRoot, "packages", "sdk", "dist", "mobile.js"),
    "@hardkas/core/portable": path.join(repoRoot, "packages", "core", "dist", "portable.js")
  }
});

const bundleText = fs.readFileSync(path.join(outWwwDir, "app.js"), "utf8");
if (/\bfrom\s+["']node:|createRequire\(|from\s+["']ws["']/.test(bundleText)) {
  throw new Error("Mobile WebView bundle leaked a Node builtin or ws import");
}

fs.copyFileSync(path.join(labDir, "web", "index.html"), path.join(outWwwDir, "index.html"));
fs.copyFileSync(path.join(labDir, "web", "styles.css"), path.join(outWwwDir, "styles.css"));

console.log(`[mobile-android-wallet] Built portable WebView bundle -> ${outWwwDir} (${Math.round(bundleText.length / 1024)} KB)`);
