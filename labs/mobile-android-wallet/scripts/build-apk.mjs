import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const labDir = path.resolve(__dirname, "..");

function pickHighestDir(parent, prefix = "") {
  if (!fs.existsSync(parent)) return undefined;
  const dirs = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!prefix || d.name.startsWith(prefix)))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return dirs.length ? path.join(parent, dirs[dirs.length - 1]) : undefined;
}

function resolveAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(process.env.LOCALAPPDATA || "", "Android", "Sdk"),
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk"),
    path.join(os.homedir(), "Android", "Sdk")
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "platforms")) && fs.existsSync(path.join(c, "build-tools"))) {
      return c;
    }
  }
  throw new Error("Android SDK not found; set ANDROID_HOME");
}

function resolveJavaBin() {
  const candidates = [
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin") : "",
    "D:\\Programas\\andoroidStudio\\jbr\\bin",
    "C:\\Program Files\\Android\\Android Studio\\jbr\\bin",
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Android Studio", "jbr", "bin")
  ].filter(Boolean);
  for (const dir of candidates) {
    const ext = process.platform === "win32" ? ".exe" : "";
    if (fs.existsSync(path.join(dir, `javac${ext}`)) && fs.existsSync(path.join(dir, `jar${ext}`))) {
      return dir;
    }
  }
  throw new Error("JDK / Android Studio JBR bin directory not found; set JAVA_HOME");
}

function run(bin, args, opts = {}) {
  execFileSync(bin, args, { stdio: "inherit", shell: bin.endsWith(".bat") || bin.endsWith(".cmd"), ...opts });
}

const sdk = resolveAndroidSdk();
const javaBin = resolveJavaBin();
const javaHome = path.dirname(javaBin);
const platformDir =
  fs.existsSync(path.join(sdk, "platforms", "android-36"))
    ? path.join(sdk, "platforms", "android-36")
    : pickHighestDir(path.join(sdk, "platforms"), "android-");
const buildToolsDir =
  fs.existsSync(path.join(sdk, "build-tools", "36.0.0"))
    ? path.join(sdk, "build-tools", "36.0.0")
    : pickHighestDir(path.join(sdk, "build-tools"));

if (!platformDir || !buildToolsDir) {
  throw new Error(`Missing Android platform or build-tools in ${sdk}`);
}

const ext = process.platform === "win32" ? ".exe" : "";
const batExt = process.platform === "win32" ? ".bat" : "";
const aapt2 = path.join(buildToolsDir, `aapt2${ext}`);
const d8 = path.join(buildToolsDir, `d8${batExt}`);
const zipalign = path.join(buildToolsDir, `zipalign${ext}`);
const apksigner = path.join(buildToolsDir, `apksigner${batExt}`);
const javac = path.join(javaBin, `javac${ext}`);
const jar = path.join(javaBin, `jar${ext}`);
const keytool = path.join(javaBin, `keytool${ext}`);
const androidJar = path.join(platformDir, "android.jar");

const assetsRoot = path.join(labDir, "dist", "android-assets");
if (!fs.existsSync(path.join(assetsRoot, "www", "app.js"))) {
  throw new Error("Run build:web before build:apk so dist/android-assets/www/app.js exists");
}

const buildDir = path.join(labDir, "dist", "android-build");
fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(path.join(buildDir, "gen"), { recursive: true });
fs.mkdirSync(path.join(buildDir, "classes"), { recursive: true });
fs.mkdirSync(path.join(buildDir, "dex"), { recursive: true });

const androidResDir = path.join(labDir, "android", "app", "src", "main", "res");
const manifestPath = path.join(labDir, "android", "app", "src", "main", "AndroidManifest.xml");
const javaSrcPath = path.join(
  labDir,
  "android",
  "app",
  "src",
  "main",
  "java",
  "io",
  "hardkas",
  "wallet",
  "MainActivity.java"
);

const resZip = path.join(buildDir, "res.zip");
const baseApk = path.join(buildDir, "base.apk");
const mergedApk = path.join(buildDir, "merged.apk");
const alignedApk = path.join(buildDir, "aligned.apk");
const finalApk = path.join(labDir, "dist", "hardkas-pocket-wallet-debug.apk");
const javaExe = path.join(javaBin, `java${ext}`);
const packApkJava = path.join(__dirname, "PackApk.java");

const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  PATH: `${javaBin}${path.delimiter}${process.env.PATH || ""}`
};

console.log("[1/6] Compiling Android resources with aapt2...");
run(aapt2, ["compile", "--dir", androidResDir, "-o", resZip], { env });

console.log("[2/6] Linking APK base & R.java...");
run(
  aapt2,
  [
    "link",
    "-o",
    baseApk,
    "-I",
    androidJar,
    "--manifest",
    manifestPath,
    "--java",
    path.join(buildDir, "gen"),
    resZip,
    "--auto-add-overlay"
  ],
  { env }
);

console.log("[3/6] Compiling MainActivity.java + R.java...");
const rJavaPath = path.join(buildDir, "gen", "io", "hardkas", "wallet", "R.java");
run(
  javac,
  ["--release", "11", "-classpath", androidJar, "-d", path.join(buildDir, "classes"), rJavaPath, javaSrcPath],
  { env }
);

function collectClasses(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectClasses(full, out);
    else if (ent.name.endsWith(".class")) out.push(full);
  }
  return out;
}

console.log("[4/6] Translating JVM bytecode to Android DEX via d8...");
const classFiles = collectClasses(path.join(buildDir, "classes"));
run(d8, ["--min-api", "26", "--lib", androidJar, "--output", path.join(buildDir, "dex"), ...classFiles], { env });

console.log("[5/6] Packaging POSIX assets + classes.dex & aligning APK...");
run(javaExe, [packApkJava, baseApk, path.join(buildDir, "dex", "classes.dex"), assetsRoot, mergedApk], { env });
run(zipalign, ["-p", "-f", "4", mergedApk, alignedApk], { env });

let debugKeystore = path.join(os.homedir(), ".android", "debug.keystore");
if (!fs.existsSync(debugKeystore)) {
  debugKeystore = path.join(buildDir, "debug.keystore");
  run(
    keytool,
    [
      "-genkeypair",
      "-v",
      "-keystore",
      debugKeystore,
      "-storepass",
      "android",
      "-alias",
      "androiddebugkey",
      "-keypass",
      "android",
      "-keyalg",
      "RSA",
      "-keysize",
      "2048",
      "-validity",
      "10000",
      "-dname",
      "CN=Android Debug,O=Android,C=US"
    ],
    { env }
  );
}

console.log("[6/6] Signing & verifying APK with apksigner...");
run(
  apksigner,
  [
    "sign",
    "--ks",
    debugKeystore,
    "--ks-pass",
    "pass:android",
    "--key-pass",
    "pass:android",
    "--ks-key-alias",
    "androiddebugkey",
    "--out",
    finalApk,
    alignedApk
  ],
  { env }
);
run(apksigner, ["verify", finalApk], { env });

console.log(`[mobile-android-wallet] Signed APK ready: ${finalApk} (${Math.round(fs.statSync(finalApk).size / 1024)} KB)`);
