#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import pc from "picocolors";
import * as clack from "@clack/prompts";
import { connectStdio } from "./mcp/client.js";
import { createProvider } from "./providers/index.js";
import type { Provider } from "./providers/index.js";
import { MockProvider } from "./providers/mock.js";
import { buildTaskSet, generateTemplate, generateWithLlm, toolsetHash } from "./taskgen/generate.js";
import { loadTaskSet, saveTaskSet } from "./taskgen/store.js";
import { runTasks } from "./runner.js";
import { isUnreliable, scoreResults } from "./scoring.js";
import { printFixReport, printReport } from "./report.js";
import { applyRewrites, problemTools, proposeRewrites } from "./fix.js";
import { loadConfig, saveConfig } from "./config.js";
import { banner, createUi, MARK } from "./ui.js";
import type { Ui } from "./ui.js";
import type { ScanResult, TaskSet, ToolDef } from "./types.js";

const program = new Command();

program
  .name("toolscore")
  .description("See how real models actually use your MCP tools.")
  .version("0.1.0")
  .addHelpText("beforeAll", banner)
  .exitOverride();

interface ScanOpts {
  stdio?: string;
  provider?: string;
  model?: string;
  tasksPerTool?: string;
  regenerate?: boolean;
  json?: boolean;
}

interface ResolvedOpts {
  stdio: string;
  provider: string;
  model?: string;
  tasksPerTool: number;
  regenerate?: boolean;
  json?: boolean;
}

function resolveOpts(opts: ScanOpts): ResolvedOpts {
  const config = loadConfig();
  const stdio = opts.stdio ?? config.stdio;
  if (!stdio) {
    throw new Error(
      "No MCP server command given. Pass --stdio \"...\", or run `toolscore init` to save a default."
    );
  }
  const tasksPerTool = String(opts.tasksPerTool ?? config.tasksPerTool ?? "4").trim();
  if (!/^[1-9]\d*$/.test(tasksPerTool)) {
    throw new Error(`tasks-per-tool must be a whole number above 0, got "${tasksPerTool}".`);
  }
  return {
    stdio,
    provider: opts.provider ?? config.provider ?? "anthropic",
    model: opts.model ?? config.model,
    tasksPerTool: Number(tasksPerTool),
    regenerate: opts.regenerate,
    json: opts.json,
  };
}

async function getTaskSet(
  tools: ToolDef[],
  provider: Provider,
  opts: ResolvedOpts,
  ui: Ui
): Promise<TaskSet> {
  const hash = toolsetHash(tools);
  const generator = provider.name === "mock" ? "template" : `${provider.name}/${provider.model}`;
  const cached = opts.regenerate ? null : loadTaskSet(hash, generator, opts.tasksPerTool);

  const step = ui.step("Preparing tasks…");
  if (cached) {
    step.done(`Reusing ${cached.tasks.length} cached tasks (pass --regenerate to rebuild)`);
    return cached;
  }

  const perTool = opts.tasksPerTool;
  let taskSet: TaskSet;
  if (provider.name === "mock") {
    step.update(`Generating ${perTool} template tasks per tool…`);
    taskSet = buildTaskSet(tools, generator, generateTemplate(tools, perTool));
  } else {
    step.update(`Generating ~${perTool} tasks per tool with ${generator}…`);
    const { tasks, failedBatches } = await generateWithLlm(tools, provider, perTool);
    if (tasks.length === 0) {
      step.fail("Task generation produced no usable tasks");
      throw new Error("Task generation produced no usable tasks.");
    }
    taskSet = buildTaskSet(tools, generator, tasks);
    if (failedBatches > 0) {
      step.fail(`${failedBatches} generation batch(es) failed, task set incomplete (${tasks.length} tasks)`);
      return taskSet;
    }
  }
  saveTaskSet(taskSet, opts.tasksPerTool);
  step.done(`${taskSet.tasks.length} tasks ready`);
  return taskSet;
}

async function runAndScore(
  taskSet: TaskSet,
  tools: ToolDef[],
  provider: Provider,
  opts: ResolvedOpts,
  ui: Ui
): Promise<ScanResult> {
  const step = ui.step(`Running 0/${taskSet.tasks.length} tasks…`);
  // CLI-harness providers are slow and rate-limited by the subscription; go gentler.
  const concurrency = provider.name === "claude-code" ? 2 : 4;
  const results = await runTasks(taskSet.tasks, tools, provider, concurrency, (done, total) => {
    step.update(`Running ${done}/${total} tasks…`);
  });
  step.done(`Ran ${taskSet.tasks.length} tasks`);

  const scan = scoreResults(results, {
    server: opts.stdio,
    provider: provider.name,
    model: provider.model,
    toolCount: tools.length,
  });

  // Leakage check: if a bag-of-words matcher solves the task set, the tasks
  // leak tool vocabulary and the model's grade is inflated.
  if (provider.name !== "mock") {
    const baselineStep = ui.step("Computing lexical baseline…");
    const baseline = await runTasks(taskSet.tasks, tools, new MockProvider(), 8);
    scan.lexicalBaseline =
      baseline.filter((r) => r.selectionCorrect).length / Math.max(baseline.length, 1);
    baselineStep.done(`Lexical baseline: ${Math.round(scan.lexicalBaseline * 100)}%`);
  }
  return scan;
}

function sharedOptions(cmd: Command): Command {
  return cmd
    .option("--stdio <command>", "command that starts the MCP server (stdio transport)")
    .option("--provider <name>", "model provider: anthropic | claude-code | mock")
    .option("--model <id>", "model id for the provider")
    .option("--tasks-per-tool <n>", "tasks generated per tool")
    .option("--regenerate", "regenerate tasks even if a cached task set exists")
    .option("--json", "print the full result as JSON instead of the report");
}

program
  .command("init")
  .description("Interactively set up defaults for this project (saved to .toolscorerc.json)")
  .action(async () => {
    clack.intro(`${pc.cyan(MARK)}  ${pc.bold("toolscore init")}`);

    const stdio = await clack.text({
      message: "Command that starts your MCP server (stdio transport)",
      placeholder: "node ./my-mcp-server.js",
      validate: (v) => (!v || v.trim().length === 0 ? "Required" : undefined),
    });
    if (clack.isCancel(stdio)) return clack.cancel("Cancelled.");

    const provider = await clack.select({
      message: "Model provider",
      options: [
        { value: "anthropic", label: "anthropic", hint: "BYOK, uses ANTHROPIC_API_KEY" },
        { value: "claude-code", label: "claude-code", hint: "uses your Claude subscription via the Claude Code CLI" },
        { value: "mock", label: "mock", hint: "offline and deterministic, for trying the pipeline with no API key" },
      ],
    });
    if (clack.isCancel(provider)) return clack.cancel("Cancelled.");

    const tasksPerTool = await clack.text({
      message: "Tasks generated per tool",
      placeholder: "4",
      defaultValue: "4",
    });
    if (clack.isCancel(tasksPerTool)) return clack.cancel("Cancelled.");

    const path = saveConfig({
      stdio: stdio as string,
      provider: provider as string,
      tasksPerTool: (tasksPerTool as string) || "4",
    });

    clack.outro(`Saved to ${pc.cyan(path)}. Run ${pc.bold("toolscore scan")} any time now.`);
  });

sharedOptions(
  program.command("scan").description("Benchmark an MCP server's tools against a real model")
).action(async (rawOpts: ScanOpts) => {
  const opts = resolveOpts(rawOpts);
  const ui = createUi(!!opts.json);
  const provider = createProvider(opts.provider, opts.model);

  ui.intro(pc.bold(`toolscore · ${opts.stdio}`));
  const connectStep = ui.step("Connecting to MCP server…");
  const conn = await connectStdio(opts.stdio);
  try {
    if (conn.tools.length === 0) {
      connectStep.fail("Server exposed no tools");
      throw new Error("Server exposed no tools, nothing to score.");
    }
    connectStep.done(`Discovered ${conn.tools.length} tools`);

    const taskSet = await getTaskSet(conn.tools, provider, opts, ui);
    const scan = await runAndScore(taskSet, conn.tools, provider, opts, ui);

    if (opts.json) {
      console.log(JSON.stringify(scan, null, 2));
    } else {
      ui.outro(`Grade: ${pc.bold(scan.grade)} (${scan.score}/100)`);
      printReport(scan);
    }
    process.exitCode = isUnreliable(scan) ? 2 : scan.grade === "F" ? 1 : 0;
  } finally {
    await conn.close();
  }
});

sharedOptions(
  program
    .command("fix")
    .description("Propose better tool descriptions for the tools models get wrong, and verify them")
).action(async (rawOpts: ScanOpts) => {
  const opts = resolveOpts(rawOpts);
  const ui = createUi(!!opts.json);
  const provider = createProvider(opts.provider, opts.model);
  if (provider.name === "mock") {
    throw new Error("`fix` needs a real model to propose rewrites. Use --provider anthropic or claude-code.");
  }

  ui.intro(pc.bold(`toolscore fix · ${opts.stdio}`));
  const connectStep = ui.step("Connecting to MCP server…");
  const conn = await connectStdio(opts.stdio);
  try {
    if (conn.tools.length === 0) {
      connectStep.fail("Server exposed no tools");
      throw new Error("Server exposed no tools, nothing to fix.");
    }
    connectStep.done(`Discovered ${conn.tools.length} tools`);

    const taskSet = await getTaskSet(conn.tools, provider, opts, ui);
    const before = await runAndScore(taskSet, conn.tools, provider, opts, ui);
    if (isUnreliable(before)) {
      const reason = before.results.find((r) => r.providerError)?.providerError;
      throw new Error(
        `${before.errorCount}/${before.taskCount} tasks failed with a provider error, so there is no baseline to improve on. First error: ${reason}`
      );
    }
    ui.note(`${before.grade} (${before.score}/100)`, "Baseline");

    if (problemTools(before).length === 0) {
      ui.outro("Every task selected the right tool. Nothing to fix.");
      if (opts.json) console.log(JSON.stringify({ before, rewrites: [] }, null, 2));
      else printReport(before);
      return;
    }

    const rewriteStep = ui.step(`Proposing rewrites for ${problemTools(before).length} tool(s)…`);
    const rewrites = await proposeRewrites(before, conn.tools, provider);
    if (rewrites.length === 0) {
      rewriteStep.fail("The model proposed no usable rewrites");
      throw new Error("The model proposed no usable rewrites. Try rerunning.");
    }
    rewriteStep.done(`${rewrites.length} rewrite(s) proposed`);

    const patched = applyRewrites(conn.tools, rewrites);
    const after = await runAndScore(taskSet, patched, provider, opts, ui);
    ui.note(`${after.grade} (${after.score}/100)`, "Verified with rewritten descriptions");

    if (isUnreliable(after)) {
      ui.warn(`${after.errorCount}/${after.taskCount} tasks failed with a provider error. Do not trust this comparison.`);
    }

    if (opts.json) {
      console.log(JSON.stringify({ before, after, rewrites }, null, 2));
    } else {
      const delta = after.score - before.score;
      ui.outro(delta >= 0 ? pc.green(`Improved by ${delta} point(s)`) : pc.red(`Regressed by ${-delta} point(s)`));
      printFixReport(before, after, rewrites);
    }
    process.exitCode = isUnreliable(after) ? 2 : after.score >= before.score ? 0 : 1;
  } finally {
    await conn.close();
  }
});

program.parseAsync().catch((err) => {
  // Commander has already printed its message. It exits 1 on usage errors, but 1 means grade F here.
  if (err instanceof CommanderError) process.exit(err.exitCode === 0 ? 0 : 2);
  console.error(pc.red(`\n  error: ${err instanceof Error ? err.message : String(err)}\n`));
  process.exit(2);
});
