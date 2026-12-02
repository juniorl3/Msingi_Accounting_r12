import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const stub = new URL("./stub-core.mjs", import.meta.url).href;
export async function resolve(spec, ctx, next) {
  if (spec === "@tauri-apps/api/core") return { url: stub, shortCircuit: true };
  if (spec.startsWith(".") && ctx.parentURL && !/\.[a-z]+$/.test(spec)) {
    const base = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec);
    for (const e of [".ts", ".tsx"]) if (existsSync(base + e)) return { url: pathToFileURL(base + e).href, shortCircuit: true };
  }
  return next(spec, ctx);
}
