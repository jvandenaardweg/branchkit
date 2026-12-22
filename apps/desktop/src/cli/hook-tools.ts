/**
 * The tools `branchkit-desktop hook <tool>` prints a snippet for — one list for the
 * program's argument help, the snippet table, and the unknown-tool error. A leaf
 * module so program.ts can read it without loading the hook commands eagerly.
 */
export const HOOK_TOOLS = ["claude", "codex", "cursor", "conductor"] as const;

export type HookTool = (typeof HOOK_TOOLS)[number];

/** "claude, codex, cursor, or conductor". */
export const HOOK_TOOLS_LABEL = `${HOOK_TOOLS.slice(0, -1).join(", ")}, or ${HOOK_TOOLS.at(-1)}`;

export function isHookTool(tool: string): tool is HookTool {
  return (HOOK_TOOLS as readonly string[]).includes(tool);
}
