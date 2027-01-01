import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ToolscoreConfig {
  stdio?: string;
  http?: string;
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
  // Ignoring a broken file would silently switch to the default, paid provider.
  let config: ToolscoreConfig;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new Error(`${path} must contain a JSON object.`);
  }
  for (const key of ["stdio", "http", "provider", "model"] as const) {
    if (config[key] !== undefined && typeof config[key] !== "string") {
      throw new Error(`"${key}" in ${path} must be a string.`);
    }
  }
  return config;
}

export function saveConfig(config: ToolscoreConfig, cwd = process.cwd()): string {
  const path = configPath(cwd);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  return path;
}
