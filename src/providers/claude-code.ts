import { spawn } from "node:child_process";
import type { ToolDef } from "../types.js";
import type { Provider, ToolCallResponse } from "./provider.js";

/**
 * Uses the Claude Code CLI (`claude -p`) as the model backend, billed to the
 * user's Claude subscription — no API key required.
 *
 * Honesty note: tool selection here is *prompted* — we show the toolset as JSON
 * and ask for a JSON decision — rather than the native tool-use API. Grades are
 * comparable to other claude-code runs, but not directly to raw-API runs; the
 * report labels the model accordingly.
 */
export class ClaudeCodeProvider implements Provider {
  name = "claude-code";
  model: string;
  private cliModel?: string;

  constructor(model?: string) {
    this.cliModel = model;
    this.model = `${model ?? "default"}-prompted`;
  }

  private async run(prompt: string): Promise<string> {
    // The CLI occasionally exits nonzero on a perfectly good prompt
    // (transient auth/limit hiccups); retry before giving up on the scan.
    let lastErr: Error | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, attempt * 5_000));
      try {
        return await this.runOnce(prompt);
      } catch (e) {
        lastErr = e instanceof Error ? e : new Error(String(e));
        if (lastErr.message.startsWith("Could not run")) throw lastErr;
      }
    }
    throw lastErr;
  }

  private runOnce(prompt: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = ["-p", "--output-format", "text"];
      if (this.cliModel) args.push("--model", this.cliModel);
      // On Windows the CLI is a .cmd shim, which needs a shell; pass a single
      // command string so spawn doesn't concat unescaped args (DEP0190).
      const child =
        process.platform === "win32"
          ? spawn(["claude", ...args].join(" "), { shell: true, stdio: ["pipe", "pipe", "pipe"] })
          : spawn("claude", args, { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("claude CLI timed out after 180s"));
      }, 180_000);
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(
          new Error(
            `Could not run the claude CLI (${e.message}). Is Claude Code installed and logged in?`
          )
        );
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out.trim());
        else
          reject(
            new Error(
              `claude CLI exited ${code}: ${(err.trim() || out.trim() || "(no output)").slice(0, 300)}`
            )
          );
      });
      child.stdin.write(prompt);
      child.stdin.end();
    });
  }

  async selectTool(request: string, tools: ToolDef[]): Promise<ToolCallResponse | null> {
    const prompt = `You are an AI agent. A user sent you the request below, and you have exactly one chance to call one of the available tools to handle it.

Available tools:
${JSON.stringify(tools, null, 2)}

User request:
${request}

Decide which single tool to call and with what arguments (matching the tool's inputSchema property names). If no tool fits, use null.

Reply with ONLY this JSON, no prose, no code fences:
{"tool": "tool_name_or_null", "arguments": {}}`;

    const raw = await this.run(prompt);
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      const parsed = JSON.parse(match[0]) as { tool?: string | null; arguments?: Record<string, unknown> };
      if (!parsed.tool) return null;
      return { toolName: parsed.tool, arguments: parsed.arguments ?? {} };
    } catch {
      return null;
    }
  }

  complete(prompt: string): Promise<string> {
    return this.run(prompt);
  }
}
