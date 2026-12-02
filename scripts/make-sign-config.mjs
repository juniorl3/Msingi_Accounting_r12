// Builds an optional Tauri config override that turns on Windows code signing.
// Nothing is written unless you set a signing variable, so unsigned builds keep working.
//   MSINGI_SIGN_THUMBPRINT  SHA-1 thumbprint of a code-signing certificate in the Windows certificate store (works with hardware tokens)
//   MSINGI_TIMESTAMP_URL    optional RFC 3161 timestamp server (default: DigiCert)
//   MSINGI_SIGN_COMMAND     alternative: your own signing command, with %1 where the file path goes (for cloud signing services)
import { writeFileSync } from "node:fs";

export function signConfig(env) {
  const thumb = (env.MSINGI_SIGN_THUMBPRINT ?? "").replace(/[\s:]/g, "");
  const cmd = (env.MSINGI_SIGN_COMMAND ?? "").trim();
  if (thumb && cmd) throw new Error("Set only one of MSINGI_SIGN_THUMBPRINT or MSINGI_SIGN_COMMAND");
  if (thumb) {
    if (!/^[0-9a-fA-F]{40}$/.test(thumb)) throw new Error("MSINGI_SIGN_THUMBPRINT must be 40 hexadecimal characters (the certificate's SHA-1 thumbprint)");
    return { bundle: { windows: { certificateThumbprint: thumb.toUpperCase(), digestAlgorithm: "sha256", timestampUrl: (env.MSINGI_TIMESTAMP_URL ?? "").trim() || "http://timestamp.digicert.com" } } };
  }
  if (cmd) {
    if (!cmd.includes("%1")) throw new Error("MSINGI_SIGN_COMMAND must contain %1 where the file to sign is passed");
    return { bundle: { windows: { signCommand: cmd } } };
  }
  return null;
}

if (process.argv[1]?.endsWith("make-sign-config.mjs")) {
  const out = process.argv[2];
  try {
    const cfg = signConfig(process.env);
    if (!cfg) { console.log("UNSIGNED"); process.exit(0); }
    if (!out) throw new Error("Pass the output file path");
    writeFileSync(out, JSON.stringify(cfg, null, 2));
    console.log("SIGNED");
  } catch (e) { console.error(`SIGNING SETUP ERROR: ${e.message}`); process.exit(2); }
}
