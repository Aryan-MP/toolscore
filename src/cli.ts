#!/usr/bin/env node
import { Command } from "commander";
import pc from "picocolors";
import { connectStdio } from "./mcp/client.js";
import { createProvider } from "./providers/index.js";
import { buildTaskSet, generateTemplate, generateWithLlm, toolsetHash } from "./taskgen/generate.js";
import { loadTaskSet, saveTaskSet } from "./taskgen/store.js";
import { runTasks } from "./runner.js";
import { scoreResults } from "./scoring.js";
import { printReport } from "./report.js";

const program = new Command();

program
  .name("toolscore")
  .description("See how real models actually use your MCP tools.")
  .version("0.1.0");

program
  .command("scan")
  .description("Benchmark an MCP server's tools against a real model")
  .requiredOption("--stdio <command>", "command that starts the MCP server (stdio transport)")
  .option("--provider <name>", "model provider: anthropic | mock", "anthropic")
  .option("--model <id>", "model id for the provider")
  .option("--tasks-per-tool <n>", "tasks generated per tool", "4")
  .option("--regenerate", "regenerate tasks even if a cached task set exists")
  .option("--json", "print the full result as JSON instead of the report")
  .action(async (opts) => {
    const log = (msg: string) => {
      if (!opts.json) console.error(pc.dim(`  ${msg}`));
    };

    const provider = createProvider(opts.provider, opts.model);

    log(`starting server: ${opts.stdio}`);
    const conn = await connectStdio(opts.stdio);
    try {
      if (conn.tools.length === 0) {
        throw new Error("Server exposed no tools — nothing to score.");
      }
      log(`discovered ${conn.tools.length} tools`);

      const hash = toolsetHash(conn.tools);
      let taskSet = opts.regenerate ? null : loadTaskSet(hash);
      if (taskSet) {
        log(`reusing cached task set ${hash} (${taskSet.tasks.length} tasks) — pass --regenerate to rebuild`);
      } else {
        const perTool = parseInt(opts.tasksPerTool, 10);
        if (provider.name === "mock") {
          log(`generating ${perTool} template tasks per tool (mock mode, deterministic)`);
          taskSet = buildTaskSet(conn.tools, "template", generateTemplate(conn.tools, perTool));
        } else {
          log(`generating ~${perTool} tasks per tool with ${provider.name}/${provider.model}`);
          const tasks = await generateWithLlm(conn.tools, provider, perTool);
          if (tasks.length === 0) throw new Error("Task generation produced no usable tasks.");
          taskSet = buildTaskSet(conn.tools, `${provider.name}/${provider.model}`, tasks);
        }
        const saved = saveTaskSet(taskSet);
        log(`saved task set to ${saved}`);
      }

      log(`running ${taskSet.tasks.length} tasks…`);
      const results = await runTasks(taskSet.tasks, conn.tools, provider, 4, (done, total) => {
        if (!opts.json && (done % 10 === 0 || done === total)) log(`  ${done}/${total}`);
      });

      const scan = scoreResults(results, {
        server: opts.stdio,
        provider: provider.name,
        model: provider.model,
        toolCount: conn.tools.length,
      });

      if (opts.json) {
        console.log(JSON.stringify(scan, null, 2));
      } else {
        printReport(scan);
      }
      process.exitCode = scan.grade === "F" ? 1 : 0;
    } finally {
      await conn.close();
    }
  });

program.parseAsync().catch((err) => {
  console.error(pc.red(`\n  error: ${err instanceof Error ? err.message : String(err)}\n`));
  process.exit(2);
});
