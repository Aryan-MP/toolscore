# toolscore

**See how real models actually use your MCP tools** — selection accuracy, parameter accuracy, confusion pairs, graded A–F.

Static linters check that your tool descriptions *exist*. toolscore checks that they *work*: it generates realistic tasks for your toolset (with ground-truth labels built in by construction), runs them against a real model, and tells you which tools the model confuses, which parameters it gets wrong, and what to fix.

## Why

Agent toolsets fail silently. Research on production agents shows tool-selection accuracy collapses as toolsets grow (down to ~13% on large tool menus), and a wrong parameter cascades into a wrong final answer most of the time. Audits of the MCP ecosystem grade the overwhelming majority of published tools **F** — mostly for descriptions a model can't disambiguate.

The teams who fix this today do it by hand: building custom eval harnesses, iterating on tool descriptions until selection accuracy climbs. One documented case took tool selection from 60% to 100% *purely by rewriting descriptions*. toolscore turns that loop into one command.

## Quick start

```bash
# Scan your MCP server (BYOK — uses your ANTHROPIC_API_KEY)
npx toolscore scan --stdio "node ./my-mcp-server.js"

# No API key? Try the pipeline against the bundled flawed demo server
npm run demo
```

Example output:

```
  toolscore · tsx demo/flawed-server.ts
  7 tools · 28 tasks · mock/mock-lexical

    Grade: C+  (78/100)

  ├─ Tool selection       86%
  └─ Parameter accuracy   67%  (when the right tool was chosen)

  Confusion pairs  (expected → actually called)
    search_kb → search_docs  ×4

  Parameter failures  (8 task(s), first 3 shown)
    "I need you to create note for "deployment checklist", …"
      body: got "deployment checklist", expected "quarterly report"
```

## How it works

1. **Discover** — connects to your MCP server over stdio and lists its tools.
2. **Generate** — creates realistic user tasks *from* each tool, so the correct answer is known by construction: pick tool T, write a request that objectively requires T with concrete parameter values embedded in the text. Extra tasks deliberately target your most confusable tool pairs (ranked by description similarity) — hunting where failures actually live instead of sampling randomly.
3. **Run** — presents the **full** toolset and each task to the model, records which tool it picks and with what arguments.
4. **Score** — selection accuracy (60% weight) + parameter accuracy among correct selections (40% weight) → a 0–100 score and an A–F grade, plus a confusion-pair diagnosis pointing at the exact tools to fix.

### Reproducibility

Generated task sets are cached in `.toolscore/`, keyed by a hash of your toolset's schemas. Same server + same task set + same model → comparable grades run to run, which is what makes regression-gating in CI meaningful. Pass `--regenerate` after changing your tools.

## CLI reference

```
toolscore scan --stdio "<command>"

  --stdio <command>      command that starts your MCP server (stdio transport)   [required]
  --provider <name>      anthropic | mock                     (default: anthropic)
  --model <id>           model id for the provider            (default: provider's default)
  --tasks-per-tool <n>   tasks generated per tool             (default: 4)
  --regenerate           rebuild the cached task set
  --json                 machine-readable output for scripting/CI
```

Exit codes: `0` grade D or better · `1` grade F · `2` error. Usable in CI as-is.

## Project structure

```
src/
  cli.ts             command-line entry point
  mcp/client.ts      stdio MCP connection + tool discovery
  providers/         model backends behind one interface (anthropic, mock)
  taskgen/           task generation, confusable-pair targeting, cached task sets
  runner.ts          executes tasks against the provider, checks calls
  scoring.ts         metrics, weights, A–F grading, confusion pairs
  report.ts          terminal report
demo/
  flawed-server.ts   deliberately bad MCP server — overlapping tools, vague
                     descriptions — so you can see a failing grade in 60 seconds
```

## Design principles

- **Zero-config.** Point it at a server, get a grade. No test files, no YAML, no scorer code.
- **Prescriptive.** A score without a diagnosis is trivia. Confusion pairs and parameter mismatches name the exact thing to fix.
- **BYOK.** Your keys, your data, your machine. Nothing leaves your environment.
- **Provider-pluggable.** A model backend is one small interface — raw APIs, CLI harnesses, or local models all fit.

## Roadmap

- **`toolscore fix`** — proposed description rewrites, re-benchmarked automatically to prove the delta
- **Providers:** `claude-code` (use your Claude subscription — no API key), `ollama` (local, keyless), OpenAI, Gemini
- **`toolscore ci`** — baseline comparison and regression gating on every commit
- **Distractor scaling** — accuracy vs. toolset-size curves, to answer "which tools should I even expose?"
- **Embedding-based pair targeting** — replace lexical similarity for sharper adversarial tasks
- **HTML report** — shareable scan reports

## Development

```bash
npm install
npm run build     # compile TypeScript to dist/
npm run demo      # end-to-end scan of the flawed demo server, no API key needed
npx tsx src/cli.ts scan --stdio "..." --provider anthropic
```

Requires Node 20+.

## License

MIT
