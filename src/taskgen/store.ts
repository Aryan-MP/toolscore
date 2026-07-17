import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { TaskSet } from "../types.js";

const DIR = ".toolscore";

function pathFor(hash: string): string {
  return join(DIR, `tasks-${hash}.json`);
}

/** Persisted task sets make grades reproducible: same toolset -> same tasks. */
export function loadTaskSet(hash: string): TaskSet | null {
  const p = pathFor(hash);
  if (!existsSync(p)) return null;
  const parsed = JSON.parse(readFileSync(p, "utf-8")) as TaskSet;
  return parsed.toolsetHash === hash ? parsed : null;
}

export function saveTaskSet(set: TaskSet): string {
  mkdirSync(DIR, { recursive: true });
  const p = pathFor(set.toolsetHash);
  writeFileSync(p, JSON.stringify(set, null, 2));
  return p;
}
