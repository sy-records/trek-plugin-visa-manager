import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const [mode, input = ""] = process.argv.slice(2);
const verify = mode === "verify";
if (!verify && mode !== "prepare") throw new Error("Expected prepare or verify");

const version = verify ? input.replace(/^release\/v/, "") : input.trim().replace(/^v/, "");
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
if (!stable.test(version) || (verify && input !== "release/v" + version)) {
  throw new Error("Expected a stable version like 1.2.3 or v1.2.3");
}

// Compare with the first parent on merge, squash and single-commit rebase merges.
const files = {
  "package.json": /^  "version": "([^"]+)"/gm,
  "trek-plugin.json": /^  "version": "([^"]+)"/gm,
  "README.md": /Version \*\*([0-9.]+)\*\* supports TREK/g,
  "README.zh-CN.md": /版本 \*\*([0-9.]+)\*\*，兼容 TREK/g,
};
const read = file => verify ? git("show", "HEAD^1:" + file) : readFileSync(file, "utf8");
const current = JSON.parse(read("package.json")).version;
if (!stable.test(current)) throw new Error("Invalid package.json version");
const previous = current.split(".");
const next = version.split(".");
const index = next.findIndex((part, i) => part !== previous[i]);
if (index < 0 || BigInt(next[index]) <= BigInt(previous[index])) {
  throw new Error("Version must be newer than " + current);
}

// Validate every marker before editing. Keep historical upgrade notes intact.
const updated = new Map();
for (const [file, pattern] of Object.entries(files)) {
  const contents = read(file);
  const matches = [...contents.matchAll(pattern)];
  if (matches.length !== 1 || matches[0][1] !== current) {
    throw new Error(file + " must declare the current version " + current + " exactly once");
  }
  updated.set(file, contents.replace(pattern, marker => marker.replace(current, version)));
}

if (verify) {
  const changed = git("diff", "--name-only", "--no-renames", "HEAD^1", "HEAD").trim().split("\n");
  if (changed.length !== updated.size || changed.some(file => !updated.has(file)) ||
      git("diff", "--summary", "HEAD^1", "HEAD")) {
    throw new Error("The release PR must only update the four version files");
  }
  for (const [file, expected] of updated) {
    if (git("show", "HEAD:" + file) !== expected) throw new Error("Unexpected release changes in " + file);
  }
} else {
  if (git("tag", "--list", "v" + version).trim()) throw new Error("Release tag already exists");
  for (const [file, contents] of updated) writeFileSync(file, contents);
}
console.log(version);
