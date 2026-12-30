import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// WebKit can block sibling assets inside the plugin frame. Keep the SDK marker
// for trek-plugin pack, which expands it when it writes the archive.
function inlineClient() {
  function embed(tag, file) {
    const source = readFileSync(join("client", file), "utf8");
    if (source.toLowerCase().includes(`</${tag}`)) throw new Error(`Cannot inline ${file}`);
    return `<${tag}>\n${source}\n</${tag}>`;
  }
  const html = readFileSync("client/index.html", "utf8")
    .replace(/<link rel="stylesheet" href="\.\/([\w.-]+\.css)">/g, (_, file) => embed("style", file))
    .replace(/<script src="\.\/([\w.-]+\.js)"><\/script>/g, (_, file) => embed("script", file));
  if (/<script\b[^>]*\bsrc\s*=|<link\b[^>]*\brel\s*=\s*["']?stylesheet/i.test(html)) {
    throw new Error("Unresolved script or stylesheet in client/index.html");
  }
  return html;
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--stage" || !args[1]?.trim())) {
  throw new Error("Usage: node scripts/pack.mjs [--stage <new-directory>]");
}
const stage = args[1];
const html = inlineClient();
// Publish needs a directory inside the Git checkout. Never reuse a previous build.
if (stage) {
  mkdirSync(dirname(stage), { recursive: true });
  mkdirSync(stage);
}
const dir = stage || mkdtempSync(join(tmpdir(), "visa-manager-pack-"));
let ready = false;
try {
  for (const entry of ["trek-plugin.json", "package.json", "LICENSE", "README.md", "server", "client/locales"]) {
    cpSync(entry, join(dir, entry), { recursive: true });
  }
  writeFileSync(join(dir, "client/index.html"), html);
  if (stage) {
    cpSync("docs/screenshot.png", join(dir, "docs/screenshot.png"));
  } else {
    execFileSync("trek-plugin", ["pack", dir, "--out", "visa-manager.zip"], { stdio: "inherit" });
  }
  ready = true;
} finally {
  if (!stage || !ready) rmSync(dir, { recursive: true, force: true });
}
