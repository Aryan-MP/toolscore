import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ToolscoreConfig {
  stdio?: string;
  provider?: string;
  model?: string;
  tasksPerTool?: string;
}

const CONFIG_FILE = ".toolscorerc.json";

export function configPath(cwd = process.cwd()): string {
  return join(cwd, CONFIG_FILE);
}

export function loadConfig(cwd = process.cwd()): ToolscoreConfig {
  const path = configPath(cwd);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export function saveConfig(config: ToolscoreConfig, cwd = process.cwd()): string {
  const path = configPath(cwd);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  return path;
}
