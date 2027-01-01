#!/usr/bin/env node
import { readFileSync } from "node:fs";
import * as clack from "@clack/prompts";
import { Command, CommanderError } from "commander";
import pc from "picocolors";
import { compare } from "./compare.js";
import { loadConfig, saveConfig } from "./config.js";
import { applyRewrites, problemTools, proposeRewrites, splitTasks } from "./fix.js";
import { listTools, targetName } from "./mcp/client.js";
import type { Target } from "./mcp/client.js";
import { createProvider, DEFAULT_MODEL } from "./providers/index.js";
import type { Provider } from "./providers/index.js";
import { MockProvider } from "./providers/mock.js";
import { RECORDER_COMMAND, runRecorder } from "./recorder.js";
import { printComparison, printReport, printRewrites } from "./report.js";
import { runTasks } from "./runner.js";
import { isUnreliable, scoreResults } from "./scoring.js";
import { buildTaskSet, generateTemplate, generateWithLlm, isDeprecated, toolsetHash } from "./taskgen/generate.js";
import { loadTaskSet, readTaskFile, saveTaskSet } from "./taskgen/store.js";
import type { ScanResult, TaskSet, ToolDef } from "./types.js";
import { banner, createUi, MARK } from "./ui.js";
import type { Ui } from "./ui.js";

interface RawOpts {
  stdio?: string;
  http?: string;
  header?: string[];
  provider?: string;
  model?: string;
  writer?: string;
  tasksPerTool?: string;
  runs?: string;
  tasks?: string;
  regenerate?: boolean;
  json?: boolean;
  minClean?: string;
}

interface Session {
  target: Target;
  tools: ToolDef[];
  provider: Provider;
  /** Writes the tasks and the new descriptions. Fixed, so that every model is tested on the same tasks. */
  writer: Provider;
  tasksPerTool: number;
  runs: number;
  ui: Ui;
  opts: RawOpts;
}

function wholeNumber(name: string, value: string): number {
  if (!/^[1-9]\d*$/.test(value.trim())) throw new Error(`${name} must be a whole number above 0, got "${value}".`);
  return Number(value);
}

function parseHeaders(headers: string[]): Record<string, string> {
  return Object.fromEntries(
    headers.map((h) => {
      const colon = h.indexOf(":");
      if (colon < 1) throw new Error('--header must look like "Name: value".');
      const [name, value] = [h.slice(0, colon).trim(), h.slice(colon + 1).trim()];
      try {
        new Headers([[name, value]]);
      } catch {
        throw new Error(`The header "${name}" has a name or value that HTTP does not allow.`); // never show the value
      }
      return [name, value];
    })
  );
}

function pickTarget(opts: RawOpts): Target {
  const config = loadConfig();
  const given = opts.stdio || opts.http ? opts : config;
  if (given.stdio && given.http) throw new Error("Give either --stdio or --http, not both.");
  if (given.stdio) return { stdio: given.stdio };
  if (given.http) return { http: given.http, headers: parseHeaders(opts.header ?? []) };
  throw new Error('No MCP server given. Pass --stdio "..." or --http <url>, or run `toolscore init` to save a default.');
}

async function open(opts: RawOpts, title: string): Promise<Session> {
  const config = loadConfig();
  const target = pickTarget(opts);
  const tasksPerTool = wholeNumber("tasks-per-tool", String(opts.tasksPerTool ?? config.tasksPerTool ?? "6"));
  const runs = wholeNumber("runs", opts.runs ?? "1");
  const name = opts.provider ?? config.provider ?? "anthropic";
  const provider = createProvider(name, opts.model ?? config.model);
  const writer = createProvider(name, opts.writer);
  const ui = createUi(!!opts.json);

  ui.intro(pc.bold(`${title} · ${targetName(target)}`));
  const step = ui.step("Reading the tool list…");
  let tools: ToolDef[];
  try {
    tools = await listTools(target);
    if (tools.length === 0) throw new Error("Server exposed no tools, so there is nothing to test.");
  } catch (err) {
    step.fail("No tool list");
    throw err;
  }
  const old = tools.filter(isDeprecated).length;
  step.done(`${tools.length} tools${old > 0 ? `, ${old} of them deprecated and not tested` : ""}`);
  return { target, tools, provider, writer, tasksPerTool, runs, ui, opts };
}

async function getTasks({ tools, writer, tasksPerTool, ui, opts }: Session): Promise<TaskSet> {
  const hash = toolsetHash(tools);
  if (opts.tasks) {
    const set = readTaskFile(opts.tasks, tools);
    if (set.toolsetHash !== hash) ui.warn("The tools have changed since these tasks were written.");
    return set;
  }
  const isMock = writer.name === "mock";
  const generator = isMock ? "template" : `${writer.name}/${writer.model}`;
  const step = ui.step("Preparing tasks…");
  const cached = opts.regenerate ? null : loadTaskSet(tools, generator, tasksPerTool);
  if (cached) {
    step.done(`${cached.tasks.length} tasks from the last scan (--regenerate for new ones)`);
    return cached;
  }
  step.update(`Writing ${tasksPerTool} tasks per tool…`);
  const { tasks, failedBatches } = isMock
    ? { tasks: generateTemplate(tools, tasksPerTool), failedBatches: 0 }
    : await generateWithLlm(tools, writer, tasksPerTool);
  if (tasks.length === 0) {
    step.fail("No tasks");
    throw new Error("Task generation produced no usable tasks.");
  }
  const set = buildTaskSet(tools, generator, tasks);
  if (failedBatches > 0) {
    step.fail(`${tasks.length} tasks, but ${failedBatches} batch(es) failed, so they are not saved`);
    return set;
  }
  const path = saveTaskSet(set, tasksPerTool);
  step.done(`${tasks.length} tasks, saved in ${path}`);
  return set;
}

async function measure(s: Session, set: TaskSet, tools: ToolDef[], label: string): Promise<ScanResult> {
  const step = s.ui.step(`${label}…`);
  const results = await runTasks(set.tasks, tools, s.provider, s.runs, (done, total) => {
    step.update(`${label} ${done}/${total}…`);
  });
  const scan = scoreResults(results, {
    server: targetName(s.target),
    provider: s.provider.name,
    model: s.provider.model,
    generator: set.generator,
    toolsetHash: toolsetHash(tools),
    toolCount: tools.length,
    runs: s.runs,
  });
  if (s.provider.name !== "mock") {
    const words = await runTasks(set.tasks, tools, new MockProvider());
    scan.lexicalBaseline = words.filter((r) => r.attempts[0].outcome === "exact").length / words.length;
  }
  step.done(`${label}: done`);
  return scan;
}

/** What the tool list adds to a request: the same request with it, minus without it. */
async function definitionTokens({ provider, tools }: Session): Promise<number | undefined> {
  try {
    const [all, none] = await Promise.all([provider.ask("Say hello.", tools), provider.ask("Say hello.", [])]);
    return all.inputTokens && none.inputTokens ? all.inputTokens - none.inputTokens : undefined;
  } catch {
    return undefined; // nice to know, not worth losing the scan for
  }
}

const collect = (value: string, all: string[]) => [...all, value];
const shared = (cmd: Command) =>
  cmd
    .option("--stdio <command>", "command that starts the MCP server")
    .option("--http <url>", "address of a remote MCP server")
    .option("--header <header>", 'header for --http, as "Name: value" (repeatable)', collect, [])
    .option("--provider <name>", "anthropic | claude-code | mock")
    .option("--model <id>", `model to test (default: ${DEFAULT_MODEL})`)
    .option("--writer <id>", `model that writes tasks and descriptions (default: ${DEFAULT_MODEL})`)
    .option("--tasks-per-tool <n>", "tasks written per tool (default: 6)")
    .option("--runs <n>", "attempts per task (default: 1)")
    .option("--tasks <file>", "use the tasks in this file")
    .option("--regenerate", "write new tasks even if there are saved ones")
    .option("--json", "print the full result as JSON");

const program = new Command();
program
  .name("toolscore")
  .description("Find the MCP tools that AI models mix up, and what that costs.")
  .version("1.0.0")
  .addHelpText("beforeAll", banner)
  .exitOverride();

shared(program.command("scan").description("Measure how a model uses the tools of an MCP server"))
  .option("--min-clean <percent>", "exit 1 when the share of clean picks is below this")
  .action(async (opts: RawOpts) => {
    const min = opts.minClean === undefined ? 0 : wholeNumber("min-clean", opts.minClean);
    const s = await open(opts, "toolscore");
    const set = await getTasks(s);
    const [scan, tokens] = await Promise.all([measure(s, set, s.tools, "Testing"), definitionTokens(s)]);
    scan.definitionTokens = tokens;
    if (opts.json) console.log(JSON.stringify(scan, null, 2));
    else {
      s.ui.outro("Done");
      printReport(scan);
    }
    process.exitCode = isUnreliable(scan) ? 2 : scan.clean.rate * 100 < min - 1e-9 ? 1 : 0;
  });

shared(
  program.command("fix").description("Write better descriptions, and test them on tasks the writer has not seen")
).action(async (opts: RawOpts) => {
  if ((opts.provider ?? loadConfig().provider) === "mock") {
    throw new Error("`fix` needs a real model. Use --provider anthropic or claude-code.");
  }
  const s = await open(opts, "toolscore fix");
  const set = await getTasks(s);
  const { practice, heldOut } = splitTasks(set.tasks);
  if (heldOut.length === 0) throw new Error("`fix` needs at least 2 tasks per tool: one half to learn from, one to test on.");

  const learned = await measure(s, { ...set, tasks: practice }, s.tools, "Finding problems");
  const stop = (scan: ScanResult) => {
    if (!isUnreliable(scan)) return;
    const first = scan.results.flatMap((r) => r.attempts).find((a) => a.error)?.error;
    throw new Error(`${scan.outcomes.error} attempts failed at the provider, so there is nothing to compare. First error: ${first}`);
  };
  stop(learned);
  if (problemTools(learned).length === 0) {
    s.ui.outro("Every pick was clean. Nothing to fix.");
    if (opts.json) console.log(JSON.stringify({ rewrites: [], practice: learned }, null, 2));
    return;
  }
  const step = s.ui.step(`Rewriting ${problemTools(learned).length} descriptions…`);
  const rewrites = await proposeRewrites(learned, s.tools, s.writer);
  if (rewrites.length === 0) {
    step.fail("No usable rewrites");
    throw new Error("The model proposed no usable rewrites. Try again.");
  }
  step.done(`${rewrites.length} descriptions rewritten`);

  const test = { ...set, tasks: heldOut };
  const before = await measure(s, test, s.tools, "Testing the old descriptions on new tasks");
  stop(before);
  const after = await measure(s, test, applyRewrites(s.tools, rewrites), "Testing the new descriptions on the same tasks");
  stop(after);
  const comparison = compare(before, after);
  if (opts.json) console.log(JSON.stringify({ comparison, rewrites, practice: learned, before, after }, null, 2));
  else {
    s.ui.outro(`Tested on ${heldOut.length} tasks the writer never saw`);
    printComparison(comparison);
    printRewrites(rewrites);
  }
  process.exitCode = comparison.verdict === "worse" ? 1 : 0;
});

program
  .command("compare <before> <after>")
  .description("Compare two saved scans task by task: two models, or a server before and after a change")
  .option("--json", "print the result as JSON")
  .action((beforePath: string, afterPath: string, opts: { json?: boolean }) => {
    const [before, after] = [beforePath, afterPath].map((path): ScanResult => {
      let scan: ScanResult;
      try {
        scan = JSON.parse(readFileSync(path, "utf8"));
      } catch (err) {
        throw new Error(`Cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (scan?.version !== 2) throw new Error(`${path} is not a scan saved by this version of toolscore.`);
      if (isUnreliable(scan)) throw new Error(`Too many attempts failed in ${path}. Scan again before you compare.`);
      return scan;
    });
    const result = compare(before, after);
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else printComparison(result);
    process.exitCode = result.verdict === "worse" ? 1 : 0;
  });

program
  .command("init")
  .description("Save defaults for this project in .toolscorerc.json")
  .action(async () => {
    clack.intro(`${pc.cyan(MARK)}  ${pc.bold("toolscore init")}`);
    const server = await clack.text({
      message: "Command that starts your MCP server, or its address",
      placeholder: "node ./my-mcp-server.js",
      validate: (v) => (!v || v.trim().length === 0 ? "Required" : undefined),
    });
    if (clack.isCancel(server)) return clack.cancel("Cancelled.");
    const provider = await clack.select({
      message: "Model provider",
      options: [
        { value: "claude-code", label: "claude-code", hint: "your Claude subscription, through Claude Code" },
        { value: "anthropic", label: "anthropic", hint: "the Claude API, needs ANTHROPIC_API_KEY" },
        { value: "mock", label: "mock", hint: "offline word matcher, to try the pipeline" },
      ],
    });
    if (clack.isCancel(provider)) return clack.cancel("Cancelled.");
    const value = server.trim();
    const path = saveConfig({ ...(/^https?:\/\//.test(value) ? { http: value } : { stdio: value }), provider });
    clack.outro(`Saved to ${pc.cyan(path)}. Now run ${pc.bold("toolscore scan")}.`);
  });

program.command(RECORDER_COMMAND, { hidden: true }).argument("<file>").action(runRecorder);

// Node skips the clean-up on exit when a signal ends the process, so end it ourselves.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

program.parseAsync().catch((err) => {
  // Commander has printed its own message. It exits with 1, which means "below the limit" here.
  if (err instanceof CommanderError) process.exit(err.exitCode === 0 ? 0 : 2);
  console.error(pc.red(`\n  error: ${err instanceof Error ? err.message : String(err)}\n`));
  process.exit(2);
});
