#!/usr/bin/env node
import { Command } from "commander";
import pc from "picocolors";
import { connectStdio } from "./mcp/client.js";
import { createProvider } from "./providers/index.js";
import type { Provider } from "./providers/index.js";
import { MockProvider } from "./providers/mock.js";
import { buildTaskSet, generateTemplate, generateWithLlm, toolsetHash } from "./taskgen/generate.js";
import { loadTaskSet, saveTaskSet } from "./taskgen/store.js";
import { runTasks } from "./runner.js";
import { scoreResults } from "./scoring.js";
import { printFixReport, printReport } from "./report.js";
import { applyRewrites, problemTools, proposeRewrites } from "./fix.js";
import type { ScanResult, TaskSet, ToolDef } from "./types.js";

const program = new Command();

program
  .name("toolscore")
  .description("See how real models actually use your MCP tools.")
  .version("0.1.0");

interface ScanOpts {
  stdio: string;
  provider: string;
  model?: string;
  tasksPerTool: string;
  regenerate?: boolean;
  json?: boolean;
}

function makeLog(opts: ScanOpts): (msg: string) => void {
  return (msg) => {
    if (!opts.json) console.error(pc.dim(`  ${msg}`));
  };
}

async function getTaskSet(
  tools: ToolDef[],
  provider: Provider,
  opts: ScanOpts,
  log: (msg: string) => void
): Promise<TaskSet> {
  const hash = toolsetHash(tools);
  const generator = provider.name === "mock" ? "template" : `${provider.name}/${provider.model}`;
  const cached = opts.regenerate ? null : loadTaskSet(hash, generator);
  if (cached) {
    log(`reusing cached task set ${hash} (${cached.tasks.length} tasks) — pass --regenerate to rebuild`);
    return cached;
  }
  const perTool = parseInt(opts.tasksPerTool, 10);
  let taskSet: TaskSet;
  if (provider.name === "mock") {
    log(`generating ${perTool} template tasks per tool (mock mode, deterministic)`);
    taskSet = buildTaskSet(tools, generator, generateTemplate(tools, perTool));
  } else {
    log(`generating ~${perTool} tasks per tool with ${generator}`);
    const { tasks, failedBatches } = await generateWithLlm(tools, provider, perTool);
    if (tasks.length === 0) throw new Error("Task generation produced no usable tasks.");
    taskSet = buildTaskSet(tools, generator, tasks);
    if (failedBatches > 0) {
      log(
        `${failedBatches} generation batch(es) failed — task set is incomplete (${tasks.length} tasks) and will NOT be cached; re-run to try generating the rest`
      );
      return taskSet;
    }
  }
  const saved = saveTaskSet(taskSet);
  log(`saved task set to ${saved}`);
  return taskSet;
}

async function runAndScore(
  taskSet: TaskSet,
  tools: ToolDef[],
  provider: Provider,
  opts: ScanOpts,
  log: (msg: string) => void
): Promise<ScanResult> {
  log(`running ${taskSet.tasks.length} tasks…`);
  // CLI-harness providers are slow and rate-limited by the subscription; go gentler.
  const concurrency = provider.name === "claude-code" ? 2 : 4;
  const results = await runTasks(taskSet.tasks, tools, provider, concurrency, (done, total) => {
    if (!opts.json && (done % 10 === 0 || done === total)) log(`  ${done}/${total}`);
  });

  const scan = scoreResults(results, {
    server: opts.stdio,
    provider: provider.name,
    model: provider.model,
    toolCount: tools.length,
  });

  // Leakage check: if a bag-of-words matcher solves the task set, the tasks
  // leak tool vocabulary and the model's grade is inflated.
  if (provider.name !== "mock") {
    log("computing lexical baseline…");
    const baseline = await runTasks(taskSet.tasks, tools, new MockProvider(), 8);
    scan.lexicalBaseline =
      baseline.filter((r) => r.selectionCorrect).length / Math.max(baseline.length, 1);
  }
  return scan;
}

function sharedOptions(cmd: Command): Command {
  return cmd
    .requiredOption("--stdio <command>", "command that starts the MCP server (stdio transport)")
    .option("--provider <name>", "model provider: anthropic | claude-code | mock", "anthropic")
    .option("--model <id>", "model id for the provider")
    .option("--tasks-per-tool <n>", "tasks generated per tool", "4")
    .option("--regenerate", "regenerate tasks even if a cached task set exists")
    .option("--json", "print the full result as JSON instead of the report");
}

sharedOptions(
  program.command("scan").description("Benchmark an MCP server's tools against a real model")
).action(async (opts: ScanOpts) => {
  const log = makeLog(opts);
  const provider = createProvider(opts.provider, opts.model);

  log(`starting server: ${opts.stdio}`);
  const conn = await connectStdio(opts.stdio);
  try {
    if (conn.tools.length === 0) throw new Error("Server exposed no tools — nothing to score.");
    log(`discovered ${conn.tools.length} tools`);

    const taskSet = await getTaskSet(conn.tools, provider, opts, log);
    const scan = await runAndScore(taskSet, conn.tools, provider, opts, log);

    if (opts.json) console.log(JSON.stringify(scan, null, 2));
    else printReport(scan);
    const unreliable = scan.errorCount / Math.max(scan.taskCount, 1) >= 0.15;
    process.exitCode = unreliable ? 2 : scan.grade === "F" ? 1 : 0;
  } finally {
    await conn.close();
  }
});

sharedOptions(
  program
    .command("fix")
    .description("Propose better tool descriptions for the tools models get wrong, and verify them")
).action(async (opts: ScanOpts) => {
  const log = makeLog(opts);
  const provider = createProvider(opts.provider, opts.model);
  if (provider.name === "mock") {
    throw new Error("`fix` needs a real model to propose rewrites — use --provider anthropic or claude-code.");
  }

  log(`starting server: ${opts.stdio}`);
  const conn = await connectStdio(opts.stdio);
  try {
    if (conn.tools.length === 0) throw new Error("Server exposed no tools — nothing to fix.");
    log(`discovered ${conn.tools.length} tools`);

    const taskSet = await getTaskSet(conn.tools, provider, opts, log);
    log("baseline scan…");
    const before = await runAndScore(taskSet, conn.tools, provider, opts, log);

    if (problemTools(before).length === 0) {
      if (opts.json) console.log(JSON.stringify({ before, rewrites: [] }, null, 2));
      else {
        printReport(before);
        console.log(pc.green("  Every task selected the right tool — nothing to fix.\n"));
      }
      return;
    }

    log(`proposing rewrites for ${problemTools(before).length} tool(s)…`);
    const rewrites = await proposeRewrites(before, conn.tools, provider);
    if (rewrites.length === 0) throw new Error("The model proposed no usable rewrites — try rerunning.");

    log("verification scan with rewritten descriptions…");
    const patched = applyRewrites(conn.tools, rewrites);
    const after = await runAndScore(taskSet, patched, provider, opts, log);

    if (opts.json) console.log(JSON.stringify({ before, after, rewrites }, null, 2));
    else printFixReport(before, after, rewrites);
    process.exitCode = after.score >= before.score ? 0 : 1;
  } finally {
    await conn.close();
  }
});

program.parseAsync().catch((err) => {
  console.error(pc.red(`\n  error: ${err instanceof Error ? err.message : String(err)}\n`));
  process.exit(2);
});
