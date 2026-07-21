import pc from "picocolors";
import type { Rewrite } from "./fix.js";
import type { ScanResult } from "./types.js";

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function gradeColor(grade: string): (s: string) => string {
  if (grade.startsWith("A")) return pc.green;
  if (grade.startsWith("B")) return pc.cyan;
  if (grade.startsWith("C")) return pc.yellow;
  return pc.red;
}

export function printReport(result: ScanResult): void {
  const color = gradeColor(result.grade);
  const line = (s = "") => console.log(`  ${s}`);

  console.log();
  line(pc.bold(`toolscore · ${result.server}`));
  line(pc.dim(`${result.toolCount} tools · ${result.taskCount} tasks · ${result.provider}/${result.model}`));
  console.log();
  line(color(pc.bold(`  Grade: ${result.grade}  (${result.score}/100)`)));
  console.log();
  line(`├─ Tool selection       ${pc.bold(pct(result.selectionAccuracy))}`);
  line(`└─ Parameter accuracy   ${pc.bold(pct(result.parameterAccuracy))}  ${pc.dim("(when the right tool was chosen)")}`);

  if (result.errorCount > 0) {
    console.log();
    const ratio = result.errorCount / Math.max(result.taskCount, 1);
    const msg = `⚠ ${result.errorCount}/${result.taskCount} task(s) failed with a provider error (timeout/rate limit), not a model mistake — excluded from the grade above.`;
    line(pc.yellow(msg));
    if (ratio >= 0.15) {
      line(pc.yellow("  That's a large enough share that this scan should be treated as unreliable. Re-run once the provider is healthy."));
    }
  }

  if (result.lexicalBaseline !== undefined) {
    console.log();
    const b = result.lexicalBaseline;
    const leaky = b >= 0.6;
    const msg = `Lexical baseline: ${pct(b)}  ${pc.dim("(bag-of-words matcher on the same tasks)")}`;
    line(leaky ? pc.yellow(msg) : pc.dim(msg));
    if (leaky) {
      line(pc.yellow("⚠ tasks leak tool vocabulary — the grade above is likely inflated."));
      line(pc.yellow("  Regenerate with --regenerate, or treat this scan as an upper bound."));
    }
  }

  if (result.noCallCount > 0) {
    console.log();
    line(pc.yellow(`⚠ model called no tool at all on ${result.noCallCount} task(s)`));
  }

  if (result.confusionPairs.length > 0) {
    console.log();
    line(pc.bold("Confusion pairs") + pc.dim("  (expected → actually called)"));
    for (const p of result.confusionPairs.slice(0, 5)) {
      line(pc.red(`  ${p.expected} → ${p.actual}`) + pc.dim(`  ×${p.count}`));
    }
  }

  const paramFails = result.results.filter((r) => r.selectionCorrect && !r.paramsCorrect);
  if (paramFails.length > 0) {
    console.log();
    line(pc.bold("Parameter failures") + pc.dim(`  (${paramFails.length} task(s), first 3 shown)`));
    for (const r of paramFails.slice(0, 3)) {
      line(pc.dim(`  "${r.task.request.slice(0, 70)}${r.task.request.length > 70 ? "…" : ""}"`));
      for (const m of r.paramMismatches) line(pc.yellow(`    ${m}`));
    }
  }

  console.log();
  if (result.grade === "A") {
    line(pc.green("Nothing urgent. Ship it."));
  } else {
    line(pc.dim("Worst offenders above are usually fixable by rewriting tool descriptions."));
    line(pc.dim("Run `toolscore fix` to propose and verify rewrites."));
  }
  console.log();
}

export function printFixReport(before: ScanResult, after: ScanResult, rewrites: Rewrite[]): void {
  const line = (s = "") => console.log(`  ${s}`);
  const delta = after.score - before.score;
  const deltaStr = `${delta >= 0 ? "+" : ""}${delta}`;
  const color = delta > 0 ? pc.green : delta < 0 ? pc.red : pc.yellow;

  console.log();
  line(pc.bold(`toolscore fix · ${before.server}`));
  line(pc.dim(`${rewrites.length} description(s) rewritten · verified on the same ${after.taskCount} tasks`));
  console.log();
  line(color(pc.bold(`  ${before.grade} (${before.score}/100)  →  ${after.grade} (${after.score}/100)   ${deltaStr}`)));
  console.log();
  line(`├─ Tool selection       ${pct(before.selectionAccuracy)} → ${pc.bold(pct(after.selectionAccuracy))}`);
  line(`└─ Parameter accuracy   ${pct(before.parameterAccuracy)} → ${pc.bold(pct(after.parameterAccuracy))}`);

  if (after.lexicalBaseline !== undefined && before.lexicalBaseline !== undefined) {
    const jumped = after.lexicalBaseline - before.lexicalBaseline >= 0.2;
    console.log();
    const msg = `Lexical baseline: ${pct(before.lexicalBaseline)} → ${pct(after.lexicalBaseline)}`;
    line(jumped ? pc.yellow(msg) : pc.dim(msg));
    if (jumped) {
      line(pc.yellow("⚠ the new descriptions echo the task vocabulary — part of this gain may be leakage."));
    }
  }

  const resolved = before.confusionPairs.filter(
    (p) => !after.confusionPairs.some((q) => q.expected === p.expected && q.actual === p.actual)
  );
  if (resolved.length > 0) {
    console.log();
    line(pc.bold("Resolved confusion pairs"));
    for (const p of resolved) line(pc.green(`  ✓ ${p.expected} → ${p.actual}`));
  }
  if (after.confusionPairs.length > 0) {
    console.log();
    line(pc.bold("Still confused"));
    for (const p of after.confusionPairs.slice(0, 5)) {
      line(pc.red(`  ${p.expected} → ${p.actual}`) + pc.dim(`  ×${p.count}`));
    }
  }

  console.log();
  line(pc.bold("Proposed descriptions") + pc.dim("  (copy into your server)"));
  for (const r of rewrites) {
    console.log();
    line(pc.bold(`  ${r.tool}`));
    line(pc.dim(`  - ${r.before}`));
    line(pc.green(`  + ${r.after}`));
  }
  console.log();
}
