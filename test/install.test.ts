import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers.js";

const SCRIPT = fileURLToPath(new URL("../install.sh", import.meta.url));
const BINARY = "pretend this is a binary";
const SHA256 = createHash("sha256").update(BINARY).digest("hex");

interface Setup {
  os?: string;
  hashTool?: "sha256sum" | "shasum";
  checksums?: string;
}

/** Runs install.sh offline. PATH holds only a few basic tools plus stubs for uname, curl and the hash tool. */
function install(t: TestContext, { os = "Darwin", hashTool, checksums = `${SHA256}  toolscore-macos-arm64\n` }: Setup) {
  const root = tempDir(t);
  const bin = join(root, "bin");
  const target = join(root, "target");
  mkdirSync(bin);
  for (const name of ["mktemp", "rm", "grep", "cut", "mkdir", "chmod", "mv"]) {
    const dir = ["/bin", "/usr/bin"].find((d) => existsSync(join(d, name)));
    assert.ok(dir, `${name} not found`);
    symlinkSync(join(dir, name), join(bin, name));
  }
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("uname", `console.log(process.argv[2] === "-s" ? ${JSON.stringify(os)} : "arm64");`);
  stub(
    "curl",
    `const args = process.argv.slice(2);
    const url = args.find((a) => a.startsWith("https://"));
    const body = url.includes("api.github.com") ? '{"tag_name": "v9.9.9"}'
      : url.endsWith("checksums.txt") ? ${JSON.stringify(checksums)} : ${JSON.stringify(BINARY)};
    const out = args.indexOf("-o");
    if (out < 0) process.stdout.write(body); else require("node:fs").writeFileSync(args[out + 1], body);`
  );
  if (hashTool) {
    stub(
      hashTool,
      `const args = process.argv.slice(2);
      if (${JSON.stringify(hashTool)} === "shasum" && args.splice(0, 2).join(" ") !== "-a 256") process.exit(1);
      const data = require("node:fs").readFileSync(args[0]);
      console.log(require("node:crypto").createHash("sha256").update(data).digest("hex") + "  " + args[0]);`
    );
  }
  const run = spawnSync("/bin/bash", [SCRIPT], {
    env: { PATH: bin, HOME: root, TMPDIR: root, TOOLSCORE_INSTALL_DIR: target },
    encoding: "utf8",
  });
  const file = join(target, "toolscore");
  return { code: run.status, stderr: run.stderr, installed: existsSync(file) ? readFileSync(file, "utf8") : null };
}

test("install.sh works with sha256sum, and with only shasum", (t) => {
  for (const hashTool of ["sha256sum", "shasum"] as const) {
    const result = install(t, { hashTool });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.installed, BINARY);
  }
});

test("install.sh installs nothing when the checksum cannot be confirmed", (t) => {
  const cases: Array<[Setup, RegExp]> = [
    [{ hashTool: "shasum", checksums: `${"0".repeat(64)}  toolscore-macos-arm64\n` }, /checksum mismatch/],
    [{ hashTool: "shasum", checksums: `${SHA256}  toolscore-linux-x64\n` }, /no checksum published for toolscore-macos-arm64/],
    [{}, /needs sha256sum or shasum/],
  ];
  for (const [setup, message] of cases) {
    const result = install(t, setup);
    assert.equal(result.code, 1);
    assert.match(result.stderr, message);
    assert.equal(result.installed, null);
  }
});

test("install.sh names the real npm package on an unsupported system", (t) => {
  const result = install(t, { os: "MINGW64_NT" });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /npm install -g @aryan_mangod\/toolscore/);
});
