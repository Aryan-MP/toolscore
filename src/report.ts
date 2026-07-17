import pc from "picocolors";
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
    line(pc.dim("`toolscore fix` (coming in v0.2) will propose and verify rewrites."));
  }
  console.log();
}
