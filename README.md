<picture>
  <source media="(prefers-reduced-motion: reduce) and (max-width: 600px)" srcset="assets/banner-phone-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/banner-still.webp">
  <source media="(max-width: 600px)" srcset="assets/banner-phone.webp">
  <img src="assets/banner.webp" width="100%" alt="toolscore: finds the tools that AI models mix up, and what that costs. 33 clean picks of 42, up from 18. Forty-two glass beads: 18 are green, 15 more light up one by one, 9 stay dark red.">
</picture>

<p align="center">
  <a href="https://github.com/Aryan-MP/toolscore/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Aryan-MP/toolscore/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-informational.svg"></a>
</p>

When two MCP tools have similar descriptions, a good model often doesn't pick the wrong one. It calls both, and you pay for the extra call every time.

toolscore gives a real model realistic requests and your real tool list, and records every call it makes. It shows which tools overlap, rewrites their descriptions, and tests the new ones on requests the writer has never seen. Your tools never run.

## What it found

Seven tools with vague descriptions ([the demo server](demo/flawed-server.ts)), 84 requests that each need one tool:

| Model | Clean pick | 95% interval | Right tool plus extra calls | Only wrong tools, or none | Calls per request |
|---|---|---|---|---|---|
| Haiku 5.5 | 38% | 28 to 49 | 49 | 3 | 1.96 |
| Sonnet 5.6 | 68% | 57 to 77 | 26 | 1 | 1.56 |
| Opus 5.6 | 64% | 54 to 74 | 28 | 2 | 1.82 |

**The right tool was among the calls at least 96% of the time, for all three models.** A test that only asks "did it find the right tool?" would call this server fine.

Then `toolscore fix`, judged on the 42 requests that the writer of the new descriptions had not seen:

| Model | Clean pick | Calls per request | Requests better / worse | Sign test |
|---|---|---|---|---|
| Haiku 5.5 | 43% → 79% | 2.00 → 1.21 | 16 / 1 | p < 0.001 |
| Opus 5.6 | 62% → 93% | 1.93 → 1.00 | 14 / 1 | p < 0.001 |

The demo server is bad on purpose. So here is one that isn't: the official [filesystem server](https://www.npmjs.com/package/@modelcontextprotocol/server-filesystem) 2.6.0, 18 tools, 102 requests. To see if it matters who writes the test, two models got a second set of 102 requests, written by Opus instead of Sonnet.

| Model | Clean pick (95% interval) | Calls per request | Clean pick, requests by Opus |
|---|---|---|---|
| Haiku 5.5 | 64% (54 to 72) | 2.22 | not run |
| Sonnet 5.6 | 94% (88 to 97) | 1.29 | 99% (95 to 100) |
| Opus 5.6 | 82% (74 to 89) | 1.58 | 91% (84 to 95) |

- **Good descriptions work.** Sonnet rarely makes a needless call here, with 18 tools to choose from.
- **Opus does more than it was asked**, on both sets of requests. It never missed the right tool on the first set. Some of its extra calls are useful, such as creating the target folder before moving a file. toolscore counts them, and you decide whether you want to pay for them.
- **Haiku gave up 15 times** after it had looked at the files, without making the change. That isn't confusion between tools, so it is counted apart.
- **The tool list costs about 6,100 tokens**, and it goes along with every request.

All of this was measured on 1 January 2027 through Claude Code, with one attempt per request. Sonnet 5.6 wrote the descriptions, and the requests unless the table says otherwise. Every request, every call and its arguments are in [`results/`](results/).

## Quick start

You need Node 22.12 or later.

```bash
curl -fsSL https://raw.githubusercontent.com/Aryan-MP/toolscore/main/install.sh | bash
```

That installs the 1.0 binary for Linux or macOS and checks it. For Windows, take it from the [release](https://github.com/Aryan-MP/toolscore/releases/latest). The npm package, `@aryan_mangod/toolscore`, is still 0.1.0 and works differently.

Your own server, with a real model:

```bash
# With your Claude subscription, through Claude Code
toolscore scan --stdio "node ./my-server.js" --provider claude-code

# With an API key (ANTHROPIC_API_KEY), and a server on the network
toolscore scan --http https://example.com/mcp --header "Authorization: Bearer $TOKEN"

# Better descriptions, tested before you see them
toolscore fix --stdio "node ./my-server.js" --provider claude-code
```

To see it work first, without a key, run the demo from a clone. A simple word matcher takes the place of the model.

```bash
git clone https://github.com/Aryan-MP/toolscore && cd toolscore
npm ci && npm run demo
```

Version 1.0 works differently from 0.1, so don't compare their results.

<details>
<summary>What a scan prints (Haiku 5.5 on the demo server)</summary>

```
  7 tools · 84 tasks · 1 run(s) · claude-code/claude-haiku-5-5

  Clean pick               38%  (95% interval 28% to 49%)
  Right tool was in there  96%  (95% interval 90% to 99%)
  Right values             99%  (95% interval 93% to 100%)

  Calls per task           1.96
  Tool list                1130 tokens, sent with every request

  What happened in 84 attempts
      32  the right tool, once
       0  looked first, then the right tool
      49  the right tool, plus calls nobody needed
       0  only looked around, and never made the change
       2  only wrong tools
       1  no tool at all

  Overlaps (needed, called as well)
    find_content + search_docs  ×12
    find_content + search_kb  ×12
    search_docs + search_kb  ×11
    search_docs + find_content  ×11
    search_kb + search_docs  ×11
    get_user + fetch_account  ×8
    and 5 more, see --json

  Mix-ups (needed, called instead)
    add_document → create_note  ×1
    add_document → find_content  ×1
    get_user → fetch_account  ×1
    get_user → find_content  ×1

  Wrong values  (1 attempts, first 3 shown)
    "A customer on the phone keeps hitting "ERR_TLS_CERT_ALTNAME_INVALID" w…"
      query: got "ERR_TLS_CERT_ALTNAME_INVALID troubleshooting", expected "ERR_TLS_CERT_ALTNAME_INVALID"

  A plain word matcher gets 0% of these tasks right.
```

</details>

## How it works

```mermaid
flowchart TB
    S["Your MCP server"] -- "tool list, nothing else" --> W["Writer model<br/>writes requests with a known answer"]
    W --> M["Model under test"]
    M <-- "real tool calls" --> R["Stand-in<br/>same tools, runs nothing"]
    R --> J["Every call is judged"]
    J --> P["Report"]
    J -- "fix: failures from one half" --> D["Writer model<br/>rewrites descriptions"]
    D -- "tested on the other half" --> M
```

1. **Read.** It asks your server for its tool list and disconnects.
2. **Write.** For each tool, a writer model invents requests that need exactly that tool, without using its words. So the right answer is known before the test starts. Deprecated tools get no requests, because a model is right to avoid them. Half of the requests for a tool with a close neighbour are written to look like a job for the neighbour.
3. **Record.** The model under test gets the full tool list and one request, and calls whatever it wants, in up to five steps. With Claude Code, the calls go to a stand-in server. With the API, toolscore answers them itself. In both cases no tool runs, so a scan can't delete, send or buy anything.
4. **Judge.** Each attempt is one of these:

| Outcome | Meaning | Clean? |
|---|---|---|
| exact | the right tool, once | yes |
| careful | only looked around with read-only tools, then made the one right change | yes |
| extra | the right tool, plus calls nobody needed | no |
| unfinished | the task needs a change, and the model only looked around | no |
| wrong | only other tools | no |
| none | no tool at all | no |
| error | the provider failed. Left out, never counted against the model | |

`careful` and `unfinished` need your server to mark its read-only tools with `readOnlyHint`. Without the mark, a look before a change counts as an extra or a wrong call.

## How it fails

A test tool can give a good score that means nothing. These are the ways I know, and what happens:

| What goes wrong | What toolscore does |
|---|---|
| **The test forces one answer.** Version 0.1 told the model to choose one tool. Opus 5.6 got 28 of 28, an "A". On the [same 28 requests](results/demo-v0.1-opus-5-6.json) with real tool calls, it was exactly right on 20 and made 42 calls. | 1.0 uses real tool calls, and the model is free to make as many as it wants. The letter grades are gone. |
| **The request gives the answer away**, such as "search the docs" for `search_docs`. | A plain word matcher takes the same test. If it gets 60% or more, the report says that the numbers are too good. On the original descriptions above it got between 0% and 17%, and up to 29% on the rewritten ones. |
| **The answer key is wrong.** My first run said that Sonnet and Opus failed every request for `read_file`. They were right: the server calls that tool deprecated. I only saw it by reading the failures. | Deprecated tools get no requests. For the rest: read the failures before you believe the score. |
| **The fix learns the test by heart.** | The writer sees one half of the requests and is judged on the other half. |
| **Luck.** | Every rate has a 95% interval, and `fix` and `compare` only say "better" when a sign test agrees. |
| **The provider fails.** | The attempt is an error, not a wrong pick, also when it fails halfway. At 15% errors or more, the exit code is 2 and the result should not be used. |
| **Your own Claude Code settings change the result.** | The scan runs without your settings, memory, plugins, other servers and API key, in an empty folder. |

The offline tests cover these with a fake Claude Code, a local stand-in for the API and a server that misbehaves: `npm test`.

### Known limits

- **One attempt per request** in the results above. The interval covers the choice of requests, not how much a model changes its mind. Use `--runs 3` for that.
- **The right answer comes from a model.** Sonnet 5.6 wrote most requests and is also one of the models under test. Its lead over Opus on the filesystem server holds on the requests that Opus wrote (p = 0.02), but when two tools do nearly the same job, "right" stays a matter of opinion.
- **Tools give no real answer.** After a look, the model is told to go on as if it had worked. A model that needs the real content may stop there, and that is probably why Haiku did.
- **The writer can guess wrong.** In the demo, it decided that `find_content` also searches calendar entries, because that fits the requests. The new text works better in the test and may still not be true for your server. Read it before you copy it.
- **The demo is an easy win.** Its descriptions are bad on purpose. Don't expect 43% → 79% on a server that is already good.
- **Secrets:** keys in a server command or address are hidden in results when they look like keys. Put them in environment variables to be safe.
- **Claude Code adds a little context of its own**, which I can't switch off. One model used part of my account's email address in a path, so it seems to see that address. I replaced it with `<user>` in the results. Look through a saved scan before you publish it.
- **Values are compared strictly.** A correct but different search pattern can count as a wrong value.
- **The model can tell that it is a test** after its first call, because the stand-in says so.
- **Not tested:** Windows, lists with hundreds of tools, and the API provider against the real API (only against a local stand-in). Only Claude models are supported.

## Commands

```
toolscore scan                       measure how a model uses the tools of a server
toolscore fix                        write better descriptions and test them
toolscore compare <before> <after>   compare two saved scans, request by request
toolscore init                       save defaults in .toolscorerc.json

  --stdio <command>      command that starts the server
  --http <url>           address of a remote server
  --header <header>      header for --http, as "Name: value" (repeatable)
  --provider <name>      anthropic | claude-code | mock      (default: anthropic)
  --model <id>           model to test                       (default: claude-sonnet-5-6)
  --writer <id>          model that writes                   (default: claude-sonnet-5-6)
  --tasks-per-tool <n>   requests per tool                   (default: 6)
  --runs <n>             attempts per request                (default: 1)
  --tasks <file>         use the requests in this file
  --regenerate           write new requests
  --min-clean <percent>  scan only: exit 1 below this share of clean picks
  --json                 the full result as JSON
```

Exit codes: 0 is fine, 1 is below `--min-clean` or a change that made things worse, 2 is an error or an unreliable result.

Requests are saved in `.toolscore/`, so the next scan of the same tool list uses the same ones. To guard your descriptions in CI, commit that file and a scan, and run:

```bash
toolscore scan --tasks tasks.json --json > now.json
toolscore compare main.json now.json     # exits 1 when it got worse
```

### Repeat the measurements

```bash
toolscore scan --stdio "npx tsx demo/flawed-server.ts" --tasks results/tasks/demo.json \
  --provider claude-code --model claude-haiku-5-5

mkdir -p /tmp/empty
toolscore scan --stdio "npx -y @modelcontextprotocol/server-filesystem@2.6.0 /tmp/empty" \
  --tasks results/tasks/filesystem.json --provider claude-code --model claude-opus-5-6
```

Models don't answer the same way twice, so expect numbers near these, not equal to them.

## How it is built

TypeScript, about 1,800 lines, on the official MCP and Anthropic SDKs.

```
src/
  cli.ts          the commands
  mcp/client.ts   reads the tool list, over stdio or HTTP
  taskgen/        writes the requests, finds close neighbours, saves the set
  providers/      anthropic (API), claude-code (CLI), mock (word matcher)
  recorder.ts     the stand-in server
  secrets.ts      keeps keys out of results and child processes
  runner.ts       runs the requests and judges the calls
  scoring.ts      rates, overlaps, mix-ups
  stats.ts        the interval and the sign test
  fix.ts          splits the requests, rewrites descriptions
  compare.ts      two scans, request by request
```

Decisions:

- **No grade.** An "A" hid the result that mattered. Shares and counts can be checked.
- **Requests are the sample, not attempts.** Ten runs of one request say little about other requests, so they don't make the interval smaller.
- **The writer is fixed.** All models get the same requests, so their rows can be compared.
- **The attempt ends when the right tool is called.** What a model does after that depends on real results, and here there are none.
- **The sign test.** It only asks "better or worse?" per request and assumes nothing else about the numbers.

## Similar tools

I am not the first here. [toolright](https://github.com/ab-rar-6024/toolright), [mispick](https://github.com/msc35/mispick) and [toolfit](https://github.com/sreshtalluri/toolfit) also test tool descriptions against real models, and are worth a look. I built toolscore to learn how to measure this well. Its focus is the cost of overlap: extra calls, tokens per request, and a fair split between a careful model and a confused one.

## Development

```bash
npm run typecheck && npm run build && npm test && npm run demo
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Standalone binaries are built with [Bun](https://bun.sh): `bun run compile`.

## License

[MIT](LICENSE)
