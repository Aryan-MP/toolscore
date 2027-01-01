import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Provider, Reply } from "../src/providers/index.js";
import { judge } from "../src/runner.js";
import { scoreResults } from "../src/scoring.js";
import type { ScanResult, Task, TaskResult, ToolDef } from "../src/types.js";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const TSX = import.meta.resolve("tsx");

/** --stdio values. Absolute and quoted, so they work from any folder and with any PATH. */
export const DEMO_SERVER = `"${process.execPath}" --import "${TSX}" "${path("../demo/flawed-server.ts")}"`;
export const fixtureServer = (mode: string, pidFile = "") =>
  `"${process.execPath}" "${path("fixtures/server.mjs")}" ${mode}${pidFile && ` "${pidFile}"`}`;

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "toolscore-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the real CLI in `cwd`, without an API key and without colours, which CI services turn on. */
export function runCli(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", ...env };
    delete childEnv.ANTHROPIC_API_KEY;
    const child = spawn(process.execPath, ["--import", TSX, path("../src/cli.ts"), ...args], {
      cwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * Writes a fake `claude` executable and returns its folder. Use that folder as
 * the whole PATH, so the real CLI (and a paid model) can never be reached.
 * `body` is CommonJS code; `require` is available.
 */
export function stubClaude(t: TestContext, body: string): string {
  const dir = tempDir(t);
  const file = join(dir, "claude");
  writeFileSync(file, `#!${process.execPath}\n${body}\n`);
  chmodSync(file, 0o755);
  return dir;
}

/** True once the process whose pid is in `pidFile` is gone; waits up to two seconds. */
export async function processGone(pidFile: string): Promise<boolean> {
  const pid = Number(readFileSync(pidFile, "utf8"));
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

export function makeTool(name: string, description = "", properties: Record<string, unknown> = {}): ToolDef {
  return { name, description, inputSchema: { type: "object", properties } };
}

export function makeTask(expectedTool: string, expectedParams: Task["expectedParams"] = {}, id = "t"): Task {
  return { id, request: `request for ${expectedTool}`, expectedTool, expectedParams };
}

/** A task with one attempt per entry: the names of the tools called, or "error". */
export function makeResult(expected: string, attempts: Array<string[] | "error">, id = "t"): TaskResult {
  const task = makeTask(expected, {}, id);
  return {
    task,
    attempts: attempts.map((names) =>
      names === "error"
        ? { outcome: "error", calls: [], callsPerReply: [], argsCorrect: null, argMismatches: [], error: "timeout" }
        : judge(task, { steps: [names.map((name) => ({ name, args: {} }))] }, [])
    ),
  };
}

export const scanOf = (results: TaskResult[]): ScanResult =>
  scoreResults(results, {
    server: "s", provider: "p", model: "m", generator: "g", toolsetHash: "h", toolCount: 3, runs: 1,
  });

export function fakeProvider(ask: (request: string) => Promise<Reply>, extra: Partial<Provider> = {}): Provider {
  return { name: "fake", model: "fake", concurrency: 2, ask, complete: async () => "", ...extra };
}
