import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// WebKit can block sibling assets in TREK's sandboxed plugin frame. Inline the
// local client at pack time, leaving the SDK marker and the dev sources intact.
// publish needs the staged files inside the Git checkout to resolve and push the tag.
const stage = process.argv[2] === "--stage" ? process.argv[3] : undefined;
const dir = stage || mkdtempSync(join(tmpdir(), "visa-manager-pack-"));
try {
  if (stage) {
    mkdirSync(dir);
    cpSync("docs/screenshot.png", join(dir, "docs/screenshot.png"));
  }
  for (const entry of ["trek-plugin.json", "package.json", "LICENSE", "README.md", "server", "client/locales"]) {
    cpSync(entry, join(dir, entry), { recursive: true });
  }
  function embed(tag, file) {
    const source = readFileSync(join("client", file), "utf8");
    if (source.toLowerCase().includes(`</${tag}`)) throw new Error(`Cannot inline ${file}`);
    return `<${tag}>\n${source}\n</${tag}>`;
  }
  const html = readFileSync("client/index.html", "utf8")
    .replace(/<link rel="stylesheet" href="\.\/([\w.-]+\.css)">/g, (_, file) => embed("style", file))
    .replace(/<script src="\.\/([\w.-]+\.js)"><\/script>/g, (_, file) => embed("script", file));
  writeFileSync(join(dir, "client/index.html"), html);
  if (!stage) execFileSync("trek-plugin", ["pack", dir, "--out", "visa-manager.zip"], { stdio: "inherit" });
} finally {
  if (!stage) rmSync(dir, { recursive: true, force: true });
}
