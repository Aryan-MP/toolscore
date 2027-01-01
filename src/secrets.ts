/** Variables that keep the Claude Code sign-in working. */
const SIGN_IN = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * The environment for child processes. The API key must not reach them: Claude Code
 * would bill it instead of the subscription. Settings such as the effort level
 * must not either, or the same scan measures something else on every machine.
 */
export function envWithoutClaude(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        (SIGN_IN.includes(entry[0]) || !/^(ANTHROPIC_|CLAUDE|MAX_THINKING_TOKENS$|ENABLE_TOOL_SEARCH$|MCP_)/.test(entry[0]))
    )
  );
}

/** A server command or address without the secrets people put in them. Scans are printed, saved and shared. */
export function withoutSecrets(target: string): string {
  return target
    .replace(/(https?:\/\/)[^\s/@"]+@/gi, "$1***@")
    .replace(/(https?:\/\/[^\s?#"]+)[?#][^\s"]*/gi, "$1?***")
    .replace(/(--?[\w-]*(?:key|token|secret|pass|auth|credential|header)[\w-]*(?:=|\s+))("[^"]*"|[^\s-]\S*)/gi, "$1***")
    .replace(/(\b\w*(?:KEY|TOKEN|SECRET|PASS|AUTH|CREDENTIAL)\w*=)("[^"]*"|\S+)/gi, "$1***")
    .replace(/\b(Bearer|Basic)\s+[^\s"]+/gi, "$1 ***")
    .replace(/\b(sk-|gh[pousr]_|github_pat_|glpat-|npm_|xox[a-z]-)[\w-]+/g, "$1***");
}
