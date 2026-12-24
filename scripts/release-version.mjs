import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const PACKAGE_JSON = path.join(ROOT, "package.json");
const PACKAGE_LOCK = path.join(ROOT, "package-lock.json");
const TAURI_CONF = path.join(ROOT, "src-tauri", "tauri.conf.json");
const CARGO_TOML = path.join(ROOT, "src-tauri", "Cargo.toml");
const CARGO_LOCK = path.join(ROOT, "src-tauri", "Cargo.lock");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function readOptionalUtf8(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function readVersions() {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"));
  const tauriConf = JSON.parse(fs.readFileSync(TAURI_CONF, "utf8"));
  const cargoToml = fs.readFileSync(CARGO_TOML, "utf8");
  const cargoMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
  if (!cargoMatch) {
    throw new Error("Cannot find `version` in src-tauri/Cargo.toml.");
  }

  const versions = {
    packageJson: String(pkg.version ?? ""),
    tauriConf: String(tauriConf.version ?? ""),
    cargoToml: cargoMatch[1],
  };

  const lockRaw = readOptionalUtf8(PACKAGE_LOCK);
  if (lockRaw !== null) {
    const lock = JSON.parse(lockRaw);
    versions.packageLock = String(lock.version ?? "");
    if (lock.packages && lock.packages[""]) {
      versions.packageLockRoot = String(lock.packages[""].version ?? "");
    }
  }

  return versions;
}

function checkVersions(expectedTag) {
  const versions = readVersions();
  const unique = new Set(Object.values(versions));

  if (unique.size !== 1) {
    console.error("Out-of-sync versions detected:", versions);
    process.exit(1);
  }

  const current = versions.packageJson;
  if (!SEMVER_RE.test(current)) {
    console.error(`Invalid SemVer version: "${current}"`);
    process.exit(1);
  }

  if (expectedTag) {
    const cleanTag = expectedTag.replace(/^v/, "");
    if (cleanTag !== current) {
      console.error(
        `Tag "${expectedTag}" does not match repository version "${current}".`,
      );
      process.exit(1);
    }
  }

  console.log(`Versions in sync: ${current}`);
}

function bumpVersions(nextVersion) {
  const cleaned = nextVersion.replace(/^v/, "").trim();
  if (!SEMVER_RE.test(cleaned)) {
    console.error(
      `Invalid version: "${nextVersion}". Expected format: X.Y.Z (e.g. 0.2.0).`,
    );
    process.exit(1);
  }

  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"));
  pkg.version = cleaned;
  fs.writeFileSync(PACKAGE_JSON, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  const lockRaw = readOptionalUtf8(PACKAGE_LOCK);
  if (lockRaw !== null) {
    const updatedLock = lockRaw.replace(
      /("name": "shiori",\s*"version": )"[^"]+"/g,
      `$1"${cleaned}"`,
    );
    fs.writeFileSync(PACKAGE_LOCK, updatedLock, "utf8");
  }

  const tauriConf = JSON.parse(fs.readFileSync(TAURI_CONF, "utf8"));
  tauriConf.version = cleaned;
  fs.writeFileSync(TAURI_CONF, `${JSON.stringify(tauriConf, null, 2)}\n`, "utf8");

  const cargoRaw = fs.readFileSync(CARGO_TOML, "utf8");
  const updatedCargo = cargoRaw.replace(
    /^version\s*=\s*"[^"]+"/m,
    `version = "${cleaned}"`,
  );
  fs.writeFileSync(CARGO_TOML, updatedCargo, "utf8");

  const cargoLockRaw = readOptionalUtf8(CARGO_LOCK);
  if (cargoLockRaw !== null) {
    const updatedCargoLock = cargoLockRaw.replace(
      /(name = "shiori"\r?\nversion = )"[^"]+"/,
      `$1"${cleaned}"`,
    );
    fs.writeFileSync(CARGO_LOCK, updatedCargoLock, "utf8");
  }

  console.log(
    `Updated version to ${cleaned} across package.json, package-lock.json, tauri.conf.json, Cargo.toml and Cargo.lock.`,
  );
}

const args = process.argv.slice(2);
if (args[0] === "--check") {
  checkVersions(args[1]);
} else if (args[0]) {
  bumpVersions(args[0]);
} else {
  console.error(
    "Usage:\n  node scripts/release-version.mjs --check [vX.Y.Z]\n  node scripts/release-version.mjs <X.Y.Z>",
  );
  process.exit(1);
}
