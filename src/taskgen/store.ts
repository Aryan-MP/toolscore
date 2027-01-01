import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { TaskSet, ToolDef } from "../types.js";
import { toolsetHash } from "./generate.js";

const DIR = ".toolscore";

// The key holds who wrote the tasks and how many were asked for, so changing either
// gives new tasks. The model under test is not part of it: all models get the same tasks.
function cacheKey(toolsetHash: string, generator: string, tasksPerTool: number): string {
  return createHash("sha256").update(`${toolsetHash}:${generator}:${tasksPerTool}`).digest("hex").slice(0, 12);
}

function pathFor(toolsetHash: string, generator: string, tasksPerTool: number): string {
  return join(DIR, `tasks-${cacheKey(toolsetHash, generator, tasksPerTool)}.json`);
}

/** Persisted task sets make grades reproducible: same toolset, generator and task count -> same tasks. */
export function loadTaskSet(tools: ToolDef[], generator: string, tasksPerTool: number): TaskSet | null {
  const hash = toolsetHash(tools);
  const p = pathFor(hash, generator, tasksPerTool);
  if (!existsSync(p)) return null;
  try {
    const set = readTaskFile(p, tools);
    return set.toolsetHash === hash && set.generator === generator ? set : null;
  } catch {
    return null; // Cut off or corrupt: the caller regenerates and overwrites it.
  }
}

export function saveTaskSet(set: TaskSet, tasksPerTool: number): string {
  mkdirSync(DIR, { recursive: true });
  const p = pathFor(set.toolsetHash, set.generator, tasksPerTool);
  writeFileSync(p, JSON.stringify(set, null, 2));
  return p;
}

/** Reads a task file named by the user. Unlike the cache, a problem here is an error. */
export function readTaskFile(path: string, tools: ToolDef[]): TaskSet {
  let set: TaskSet;
  try {
    set = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err) {
    throw new Error(`Cannot read task file ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(set?.tasks) || set.tasks.length === 0) throw new Error(`${path} holds no tasks.`);
  const names = new Set(tools.map((t) => t.name));
  const ids = new Set<string>();
  for (const task of set.tasks) {
    if (typeof task?.id !== "string" || typeof task.request !== "string") {
      throw new Error(`${path}: every task needs an "id" and a "request".`);
    }
    if (ids.has(task.id)) throw new Error(`${path}: two tasks have the id "${task.id}".`);
    if (!names.has(task.expectedTool)) {
      throw new Error(`${path}: task ${task.id} expects the tool "${task.expectedTool}", which the server does not have.`);
    }
    ids.add(task.id);
    task.expectedParams ??= {};
  }
  return set;
}
