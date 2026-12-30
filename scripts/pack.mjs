import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// WebKit can block sibling assets in TREK's sandboxed plugin frame. Inline the
// local client at pack time, leaving the SDK marker and the dev sources intact.
const dir = mkdtempSync(join(tmpdir(), "visa-manager-pack-"));
try {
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
  execFileSync("trek-plugin", ["pack", dir, "--out", "visa-manager.zip"], { stdio: "inherit" });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
