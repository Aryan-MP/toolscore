# Contributing to toolscore

## Setup

```bash
npm install
npm run build
npm test
npm run demo
```

Requires Node 22.12 or later. [Bun](https://bun.sh) is only needed if you are building standalone binaries.

## Project layout

See the "Project structure" section of the [README](README.md) for what each file does.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Run `npm run typecheck`, `npm run build`, `npm test` and `npm run demo` before opening a pull request; all must pass.
3. Keep pull requests focused. A bug fix should not carry an unrelated refactor.
4. Describe the change and the reasoning behind it in the pull request description.

## Reporting a bug

Open an issue with the command you ran, the output you got, and the output you expected. If the bug depends on a specific MCP server, include a minimal repro server if you can, or note whether it reproduces against the bundled `demo/flawed-server.ts`.

## Style

- TypeScript, strict mode. `npm run build` must produce no errors.
- No em dashes in code, comments, or documentation. Use a period, colon, or comma instead.
- Prefer small, single-purpose modules over large ones. See the existing `src/` layout for the expected grain.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
