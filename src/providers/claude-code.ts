import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recorderCommand } from "../recorder.js";
import { envWithoutClaude } from "../secrets.js";
import type { ToolCall, ToolDef } from "../types.js";
import { MAX_STEPS, withSafeNames } from "./provider.js";
import type { Provider, Reply } from "./provider.js";

const SERVER = "tools";
const PREFIX = `mcp__${SERVER}__`;
const TIMEOUT_MS = 180_000;

const workDirs: string[] = [];
const children = new Set<ChildProcess>();
process.once("exit", () => {
  for (const child of children) child.kill();
  for (const dir of workDirs) rmSync(dir, { recursive: true, force: true });
});

/** Nothing from the user's own setup may reach the model, or every machine measures something else. */
const ISOLATED = [
  "--tools", "",
  "--strict-mcp-config",
  "--setting-sources", "",
  "--no-session-persistence",
  "--disable-slash-commands",
];

interface StreamEvent {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  mcp_servers?: Array<{ name: string; status: string }>;
  message?: {
    id: string;
    model: string;
    content: Array<{ type: string; name?: string; text?: string; input?: Record<string, unknown> }>;
    usage?: Record<string, unknown>;
  };
}

/**
 * Runs the real Claude Code client, billed to the user's Claude subscription.
 * The client gets the tool list from the recorder and makes real tool calls.
 */
export class ClaudeCodeProvider implements Provider {
  name = "claude-code";
  concurrency = 4;
  private dir?: string;
  private configs = new Map<string, string>();

  constructor(
    public model: string,
    private retryDelayMs = 5_000
  ) {}

  async ask(request: string, tools: ToolDef[], goal?: string): Promise<Reply> {
    const safe = withSafeNames(tools);
    const args = [
      "-p",
      "--model", this.model,
      "--output-format", "stream-json",
      "--verbose",
      "--max-turns", String(MAX_STEPS),
      "--system-prompt", "You are a helpful assistant.",
      ...ISOLATED,
      ...(tools.length > 0
        ? ["--mcp-config", this.mcpConfig(safe.tools), "--allowedTools", `mcp__${SERVER}`]
        : []),
    ];
    return this.withRetries(async () => {
      const isGoal = (c: ToolCall) => safe.original(c.name) === goal;
      // Once a new reply starts after the one with the right tool, the rest is of no interest.
      const reachedGoal = (stdout: string) => {
        try {
          return readEvents(stdout).steps.slice(0, -1).some((calls) => calls.some(isGoal));
        } catch {
          return false; // no reply yet, or a failure that is reported when the CLI ends
        }
      };
      const { stdout, stderr } = await this.run(args, request, reachedGoal);
      const { ended, failure, inputTokens, ...read } = readEvents(stdout);
      const end = read.steps.findIndex((calls) => calls.some(isGoal));
      // What happens after the right call no longer matters. Before it, a run that broke off says nothing about the model.
      if (end < 0 && (failure !== undefined || !ended || inputTokens === undefined)) {
        throw new Error(`claude CLI gave no full reply: ${(failure || stderr || "(no output)").slice(0, 300)}`);
      }
      const steps = end < 0 ? read.steps : read.steps.slice(0, end + 1);
      return { inputTokens, steps: steps.map((calls) => calls.map((c) => ({ ...c, name: safe.original(c.name) }))) };
    });
  }

  complete(prompt: string): Promise<string> {
    const args = ["-p", "--model", this.model, "--output-format", "json", ...ISOLATED];
    return this.withRetries(async () => {
      const { stdout, stderr } = await this.run(args, prompt);
      let reply: StreamEvent;
      try {
        reply = JSON.parse(stdout);
      } catch {
        throw new Error(`claude CLI gave no readable reply: ${(stderr || stdout || "(no output)").slice(0, 300)}`);
      }
      if (reply.is_error || typeof reply.result !== "string") {
        throw new Error(`claude CLI failed: ${String(reply.result ?? reply.subtype).slice(0, 300)}`);
      }
      return reply.result;
    });
  }

  private mcpConfig(tools: ToolDef[]): string {
    const list = JSON.stringify(tools);
    const known = this.configs.get(list);
    if (known) return known;
    const dir = this.workDir();
    const toolsFile = join(dir, `tools-${this.configs.size}.json`);
    const config = join(dir, `mcp-${this.configs.size}.json`);
    writeFileSync(toolsFile, list);
    writeFileSync(config, JSON.stringify({ mcpServers: { [SERVER]: recorderCommand(toolsFile) } }));
    this.configs.set(list, config);
    return config;
  }

  /** An empty folder to run in, so that no CLAUDE.md is picked up on the way. */
  private workDir(): string {
    if (!this.dir) {
      this.dir = mkdtempSync(join(tmpdir(), "toolscore-"));
      workDirs.push(this.dir);
    }
    return this.dir;
  }

  private async withRetries<T>(attempt: () => Promise<T>): Promise<T> {
    for (let i = 1; ; i++) {
      try {
        return await attempt();
      } catch (err) {
        if (i === 3 || (err instanceof Error && err.message.startsWith("Could not run"))) throw err;
        await new Promise((r) => setTimeout(r, i * this.retryDelayMs));
      }
    }
  }

  private run(
    args: string[],
    input: string,
    enough: (stdout: string) => boolean = () => false
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const cwd = this.workDir();
      // On Windows the CLI is a .cmd shim, which needs a shell, and a shell needs quotes.
      const child =
        process.platform === "win32"
          ? spawn(["claude", ...args.map((a) => `"${a}"`)].join(" "), { shell: true, cwd, env: envWithoutClaude() })
          : spawn("claude", args, { cwd, env: envWithoutClaude() });
      children.add(child);
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`claude CLI timed out after ${TIMEOUT_MS / 1000}s`));
      }, TIMEOUT_MS);
      child.stdout.setEncoding("utf8").on("data", (d) => {
        stdout += d;
        if (enough(stdout)) child.kill();
      });
      child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
      child.on("error", (e) => {
        clearTimeout(timer);
        children.delete(child);
        reject(new Error(`Could not run the claude CLI (${e.message}). Is Claude Code installed and logged in?`));
      });
      // The exit code is not checked: reaching the limit on turns, which we set, also exits with 1.
      child.on("close", () => {
        clearTimeout(timer);
        children.delete(child);
        resolve({ stdout, stderr: stderr.trim() });
      });
      child.stdin.on("error", () => {}); // the CLI may exit before it has read everything; "close" reports that
      child.stdin.end(input);
    });
  }
}

/** Collects the calls of each reply. The CLI prints one event per block, so one reply spans several events. */
function readEvents(stdout: string): Reply & { ended: boolean; failure?: string } {
  const steps = new Map<string, ToolCall[]>();
  let first: StreamEvent["message"];
  let ended = false;
  let failure: string | undefined;
  for (const line of stdout.split("\n")) {
    let event: StreamEvent;
    try {
      event = JSON.parse(line);
    } catch {
      continue; // blank, or not an event
    }
    const broken = event.mcp_servers?.find((s) => s.name === SERVER && s.status !== "connected");
    // Without its tools the model calls nothing, and that would look like its own choice.
    if (broken) throw new Error(`The recorder did not start (status: ${broken.status}).`);
    if (event.type === "result") {
      ended = true;
      // Reaching the limit on steps, which we set, is how a long attempt ends. It is not a failure.
      if (event.is_error && event.subtype !== "error_max_turns") failure = event.result ?? event.subtype ?? "unknown error";
    }
    if (event.type !== "assistant" || !event.message) continue;
    if (event.message.model === "<synthetic>") {
      // Limits and sign-in problems arrive as a message that no model wrote.
      throw new Error(`claude CLI: ${event.message.content.map((c) => c.text ?? "").join(" ").slice(0, 300)}`);
    }
    first ??= event.message;
    for (const block of event.message.content) {
      if (block.type === "tool_use" && block.name) {
        const calls = steps.get(event.message.id) ?? [];
        calls.push({ name: block.name.replace(PREFIX, ""), args: block.input ?? {} });
        steps.set(event.message.id, calls);
      }
    }
  }
  const tokens = (key: string) => Number(first?.usage?.[key] ?? 0);
  return {
    steps: [...steps.values()],
    inputTokens: first && tokens("input_tokens") + tokens("cache_creation_input_tokens") + tokens("cache_read_input_tokens"),
    ended,
    failure,
  };
}
