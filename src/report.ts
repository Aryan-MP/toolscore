import pc from "picocolors";
import type { Comparison } from "./compare.js";
import type { Rewrite } from "./fix.js";
import { isUnreliable } from "./scoring.js";
import type { Pair, Rate, ScanResult } from "./types.js";

const line = (s = "") => console.log(s ? `  ${s}` : "");
const pct = (n: number) => `${Math.round(n * 100)}%`;
const interval = (r: Rate) => pc.dim(`(95% interval ${pct(r.low)} to ${pct(r.high)})`);

function printPairs(title: string, pairs: Pair[], say: (p: Pair) => string): void {
  if (pairs.length === 0) return;
  line();
  line(pc.bold(title));
  for (const p of pairs.slice(0, 6)) line(`  ${say(p)}${pc.dim(`  ×${p.count}`)}`);
  if (pairs.length > 6) line(pc.dim(`  and ${pairs.length - 6} more, see --json`));
}

export function printReport(scan: ScanResult): void {
  const { outcomes: o } = scan;
  const valid = o.exact + o.careful + o.extra + o.unfinished + o.wrong + o.none;
  line();
  line(pc.dim(`${scan.toolCount} tools · ${scan.taskCount} tasks · ${scan.runs} run(s) · ${scan.provider}/${scan.model}`));
  line();
  line(`Clean pick               ${pc.bold(pct(scan.clean.rate))}  ${interval(scan.clean)}`);
  line(`Right tool was in there  ${pc.bold(pct(scan.found.rate))}  ${interval(scan.found)}`);
  if (scan.args.n > 0) line(`Right values             ${pc.bold(pct(scan.args.rate))}  ${interval(scan.args)}`);
  line();
  line(`Calls per task           ${pc.bold(scan.callsPerTask.toFixed(2))}  `);
  if (scan.definitionTokens !== undefined) {
    line(`Tool list                ${pc.bold(String(scan.definitionTokens))} tokens, sent with every request`);
  }

  line();
  line(pc.bold(`What happened in ${valid} attempts`));
  line(`  ${pc.green(String(o.exact).padStart(4))}  the right tool, once`);
  line(`  ${pc.green(String(o.careful).padStart(4))}  looked first, then the right tool`);
  line(`  ${pc.yellow(String(o.extra).padStart(4))}  the right tool, plus calls nobody needed`);
  line(`  ${pc.yellow(String(o.unfinished).padStart(4))}  only looked around, and never made the change`);
  line(`  ${pc.red(String(o.wrong).padStart(4))}  only wrong tools`);
  line(`  ${pc.red(String(o.none).padStart(4))}  no tool at all`);

  printPairs("Overlaps (needed, called as well)", scan.overlaps, (p) =>
    pc.yellow(`${p.expected} + ${p.called}`)
  );
  printPairs("Mix-ups (needed, called instead)", scan.mixups, (p) => pc.red(`${p.expected} → ${p.called}`));

  const badArgs = scan.results.flatMap((r) =>
    r.attempts.filter((a) => a.argsCorrect === false).map((a) => ({ request: r.task.request, a }))
  );
  if (badArgs.length > 0) {
    line();
    line(pc.bold("Wrong values") + pc.dim(`  (${badArgs.length} attempts, first 3 shown)`));
    for (const { request, a } of badArgs.slice(0, 3)) {
      line(pc.dim(`  "${request.slice(0, 70)}${request.length > 70 ? "…" : ""}"`));
      for (const m of a.argMismatches) line(pc.yellow(`    ${m}`));
    }
  }

  if (scan.lexicalBaseline !== undefined) {
    line();
    const text = `A plain word matcher gets ${pct(scan.lexicalBaseline)} of these tasks right.`;
    if (scan.lexicalBaseline < 0.6) line(pc.dim(text));
    else line(pc.yellow(`⚠ ${text} The requests give the answer away, so the numbers above are too good.`));
  }
  if (o.error > 0) {
    line();
    const first = scan.results.flatMap((r) => r.attempts).find((a) => a.error)?.error;
    line(pc.yellow(`⚠ ${o.error} attempt(s) failed at the provider and were left out. First error: ${first}`));
    if (isUnreliable(scan)) line(pc.yellow("  That is too many. Do not use this result."));
  }
  line();
}

export function printComparison(c: Comparison): void {
  const color = c.verdict === "better" ? pc.green : c.verdict === "worse" ? pc.red : pc.yellow;
  line();
  line(`Clean picks              ${pct(c.cleanBefore)} → ${pc.bold(pct(c.cleanAfter))}`);
  line(`Calls per task           ${c.callsBefore.toFixed(2)} → ${pc.bold(c.callsAfter.toFixed(2))}`);
  line();
  line(`${c.tasks} tasks: ${c.better} better, ${c.worse} worse, ${c.tasks - c.better - c.worse} the same`);
  if (c.leftOut > 0) line(pc.yellow(`⚠ ${c.leftOut} tasks are left out: not in both scans, or failed in one.`));
  line(`${color(pc.bold(c.verdict))} ${pc.dim(`(sign test, p = ${c.p < 0.001 ? "< 0.001" : c.p.toFixed(3)})`)}`);
  line();
}

export function printRewrites(rewrites: Rewrite[]): void {
  line(pc.bold("Proposed descriptions") + pc.dim("  (read them before you copy them into your server)"));
  for (const r of rewrites) {
    line();
    line(pc.bold(`  ${r.tool}`));
    line(pc.dim(`  - ${r.before || "(no description)"}`));
    line(pc.green(`  + ${r.after}`));
  }
  line();
}
