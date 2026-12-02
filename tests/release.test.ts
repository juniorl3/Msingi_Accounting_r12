// Guards against release-hygiene slips: stale version labels in the launchers, Windows scripts saved with Unix line endings, CI that skips the tests, tests missing from npm test.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string; scripts: Record<string, string> };
const v = pkg.version, esc = v.replace(/\./g, "\\.");

// launchers sit beside the project folder in a release zip (absent in a bare repository checkout)
for (const f of ["../BUILD_WINDOWS.bat", "../RUN_MINGI.bat"]) {
  if (!existsSync(f)) continue;
  const text = readFileSync(f, "latin1");
  assert.match(text, new RegExp(`v${esc}`), `${f} must name v${v}`);
  const old = text.match(/v0\.\d+\.\d+/g)?.filter(x => x !== `v${v}`) ?? [];
  assert.deepEqual(old, [], `${f} still names another version`);
  const lines = text.split("\n").filter((l, i, a) => i < a.length - 1 || l !== "");
  assert.ok(lines.every(l => l.endsWith("\r")), `${f} must keep Windows (CRLF) line endings or cmd.exe can mis-read its labels`);
}
if (existsSync("../BUILD_Msingi_Accounting.command")) assert.doesNotMatch(readFileSync("../BUILD_Msingi_Accounting.command", "utf8"), /Msingi-Accounting-v\d/, "the Mac DMG name must come from package.json");

// CI must run both test suites before building
if (existsSync(".github/workflows")) for (const f of readdirSync(".github/workflows")) {
  const y = readFileSync(`.github/workflows/${f}`, "utf8");
  if (!/tauri build/.test(y)) continue;
  assert.match(y, /npm test/, `${f} must run npm test`); assert.match(y, /npm run test:e2e/, `${f} must run npm run test:e2e`);
}

// every top-level test file is part of npm test; the database-pool tests need the stub loader and so belong to test:e2e
for (const f of readdirSync("tests").filter(x => x.endsWith(".test.ts"))) assert.ok(pkg.scripts.test.includes(`tests/${f}`), `tests/${f} is not run by npm test`);
assert.ok(pkg.scripts["test:e2e"].includes("tests/e2e/native.test.ts") && pkg.scripts["test:e2e"].includes("tests/e2e/run.test.ts"));
// Windows signing support: off unless the builder is given a certificate, never hard-coded in the committed config
import { signConfig } from "../scripts/make-sign-config.mjs";
assert.equal(signConfig({}), null, "no signing variables must mean an unsigned build, not an error");
const th = "0123456789abcdef0123456789abcdef01234567";
const sc = signConfig({ MSINGI_SIGN_THUMBPRINT: th.match(/.{1,2}/g)!.join(" ") }) as any;
assert.equal(sc.bundle.windows.certificateThumbprint, th.toUpperCase()); assert.equal(sc.bundle.windows.digestAlgorithm, "sha256"); assert.match(sc.bundle.windows.timestampUrl, /^https?:\/\//);
assert.throws(() => signConfig({ MSINGI_SIGN_THUMBPRINT: "12345" }), /40 hexadecimal/);
assert.throws(() => signConfig({ MSINGI_SIGN_COMMAND: "sign.exe file" }), /%1/);
assert.throws(() => signConfig({ MSINGI_SIGN_THUMBPRINT: th, MSINGI_SIGN_COMMAND: "x %1" }), /only one/);
assert.equal((signConfig({ MSINGI_SIGN_COMMAND: "s %1" }) as any).bundle.windows.signCommand, "s %1");
const conf = readFileSync("src-tauri/tauri.conf.json", "utf8");
assert.doesNotMatch(conf, /certificateThumbprint|signCommand/, "a thumbprint or sign command in the committed config would break unsigned builds on other machines");
for (const f of ["scripts/verify-installer.ps1", "scripts/installer-smoke-test.ps1", "scripts/make-sign-config.mjs"]) assert.ok(existsSync(f), `${f} is missing`);
if (existsSync("../BUILD_WINDOWS.bat")) { const b = readFileSync("../BUILD_WINDOWS.bat", "latin1"); assert.match(b, /make-sign-config\.mjs/); assert.match(b, /verify-installer\.ps1/); assert.doesNotMatch(b, /not code-signed; Windows SmartScreen may/); }
// v0.14.6: the database is one Rust-owned connection. The pooled SQL plugin must not come back, and the Rust side must keep its pieces.
assert.equal((pkg as any).dependencies["@tauri-apps/plugin-sql"], undefined, "@tauri-apps/plugin-sql was removed on purpose: its pool cannot pin a transaction");
const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
assert.doesNotMatch(cargo, /tauri-plugin-sql/, "tauri-plugin-sql must not return"); assert.match(cargo, /rusqlite/);
const caps = readFileSync("src-tauri/capabilities/default.json", "utf8");
assert.doesNotMatch(caps, /"sql:/, "a permission for a plugin that is not installed stops the build");
const libRs = readFileSync("src-tauri/src/lib.rs", "utf8");
for (const c of ["db_execute", "db_select", "db_begin", "db_commit", "db_rollback", "db_status"]) { assert.match(libRs, new RegExp(`async fn ${c}\\b`), `${c} missing from lib.rs`); assert.match(libRs, new RegExp(`\\b${c},?\\s*(\\n|\\])`), `${c} is not registered in generate_handler!`); assert.match(readFileSync("src/db.ts", "utf8"), new RegExp(`"${c}"`), `${c} is never called from db.ts`); }
for (const f of readdirSync("src").filter(x => /\.tsx?$/.test(x))) assert.doesNotMatch(readFileSync(`src/${f}`, "utf8"), /plugin-sql/, `${f} still imports the SQL plugin`);
// lockfiles are committed: they must match this release, and the two Tauri halves must be on the same minor version (a mismatch stopped a Mac build)
const plock = JSON.parse(readFileSync("package-lock.json", "utf8")), clock = readFileSync("src-tauri/Cargo.lock", "utf8");
assert.equal(plock.version, (pkg as any).version, "package-lock.json is from another version");
assert.equal(plock.packages["node_modules/@tauri-apps/plugin-sql"], undefined, "package-lock.json still lists the SQL plugin");
assert.match(clock, /name = "rusqlite"/, "Cargo.lock lacks rusqlite: it is from before v0.14.6");
assert.doesNotMatch(clock, /name = "(tauri-plugin-sql|sqlx)"/, "Cargo.lock still lists the SQL plugin");
const tauriBlock = clock
  .split(/\r?\n(?=\[\[package\]\])/)
  .find(block => /^\s*name\s*=\s*"tauri"\s*$/m.test(block));
const crate = tauriBlock?.match(
  /^\s*version\s*=\s*"(\d+\.\d+)\.\d+"\s*$/m
)?.[1];
const api = plock.packages["node_modules/@tauri-apps/api"]
  ?.version.match(/^(\d+\.\d+)\./)?.[1];
assert.ok(crate && api && crate === api, `tauri crate ${crate} and @tauri-apps/api ${api} must share a minor version`);
// fiscal provider key: kept by Rust in the OS store, registered, host-locked, and never readable from the web view
const fiscalRs = readFileSync("src-tauri/src/fiscal.rs", "utf8"), rulesRs = readFileSync("src-tauri/src/fiscal_rules.rs", "utf8");
for (const c of ["fiscal_key_status", "fiscal_key_save", "fiscal_key_clear", "fiscal_http"]) { assert.match(fiscalRs, new RegExp(`fn ${c}\\b`), `${c} missing`); assert.match(libRs, new RegExp(`fiscal::${c}\\b`), `${c} is not registered in generate_handler!`); }
assert.doesNotMatch(fiscalRs, /fn fiscal_key_(get|read|show)/, "the key must not be readable from the web view");
assert.match(rulesRs, /https:\/\/api\.digitax\.tech\/tz\/v1/); assert.match(fiscalRs, /redirect::Policy::none\(\)/, "redirects could send the key elsewhere");
assert.match(cargo, /reqwest[^\n]*rustls-tls/); assert.match(cargo, /keyring/);
for (const f of readdirSync("src").filter(x => /\.tsx?$/.test(x))) { const t = readFileSync(`src/${f}`, "utf8"); assert.doesNotMatch(t, /X-API-Key/i, `${f} must not handle the API key header`); assert.doesNotMatch(t, /localStorage[^\n]*(api.?key|apikey)/i, `${f} must not store the key in the browser`); }
assert.match(readFileSync("vite.config.ts", "utf8"), /ignored:\s*\[\s*"\*\*\/src-tauri\/\*\*"/, "Vite must ignore src-tauri or it crashes with EBUSY on Windows while Rust builds");
if (existsSync("../BUILD_WINDOWS.bat")) { const bb = readFileSync("../BUILD_WINDOWS.bat", "latin1"); assert.doesNotMatch(bb, /LOG_FILE: =0/, "replacing spaces in the whole log path breaks user names that contain a space"); assert.match(bb, /STAMP: =0/); }
console.log("release tests passed");
