import * as clack from "@clack/prompts";
import pc from "picocolors";

/** Filled-hex brand mark. The outline/filled pair from the logo reduces to this one glyph in a terminal. */
export const MARK = "⬢";

/** Two-tile brand lockup for the --help banner: hollow tile, filled tile, wordmark. */
export function banner(): string {
  return `\n  ${pc.dim("⬡")}${pc.cyan(MARK)}  ${pc.bold("tool")}${pc.cyan(pc.bold("score"))}\n`;
}

export interface Step {
  update(msg: string): void;
  done(msg: string): void;
  fail(msg: string): void;
}

export interface Ui {
  intro(title: string): void;
  step(msg: string): Step;
  note(msg: string, title?: string): void;
  warn(msg: string): void;
  outro(msg: string): void;
}

const noopStep: Step = { update() {}, done() {}, fail() {} };
const silentUi: Ui = {
  intro() {},
  step: () => noopStep,
  note() {},
  warn() {},
  outro() {},
};

export function createUi(quiet: boolean): Ui {
  if (quiet) return silentUi;

  return {
    intro: (title) => clack.intro(`${pc.cyan(MARK)}  ${title}`),
    step: (msg) => {
      const s = clack.spinner();
      s.start(msg);
      return {
        update: (m) => s.message(m),
        done: (m) => s.stop(m),
        fail: (m) => s.stop(pc.red(m)),
      };
    },
    note: (msg, title) => clack.note(msg, title),
    warn: (msg) => clack.log.warn(msg),
    outro: (msg) => clack.outro(msg),
  };
}
