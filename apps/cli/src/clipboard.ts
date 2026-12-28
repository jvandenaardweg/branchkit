/**
 * Copy text to the system clipboard: the platform's own tool when there is one
 * (pbcopy, clip, wl-copy, xclip, xsel), else the OSC 52 escape sequence, which most
 * modern terminals (iTerm2, kitty, WezTerm, Windows Terminal, tmux with set-clipboard)
 * turn into a clipboard write — also over SSH, where no local tool can reach.
 */
import { spawn } from "node:child_process";

interface Tool {
  args: string[];
  command: string;
}

export function clipboardTools(platform: NodeJS.Platform, env: Record<string, string | undefined>): Tool[] {
  if (platform === "darwin") {
    return [{ args: [], command: "pbcopy" }];
  }

  if (platform === "win32") {
    return [{ args: [], command: "clip" }];
  }

  return [
    ...(env.WAYLAND_DISPLAY ? [{ args: [], command: "wl-copy" }] : []),
    ...(env.DISPLAY
      ? [
          { args: ["-selection", "clipboard"], command: "xclip" },
          { args: ["--clipboard", "--input"], command: "xsel" },
        ]
      : []),
  ];
}

function pipeTo(tool: Tool, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(tool.command, tool.args, { stdio: ["pipe", "ignore", "ignore"] });

    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    // A tool that ends before it has read everything. Without this the write error would end the CLI.
    child.stdin.on("error", () => resolve(false));
    child.stdin.end(text);
  });
}

export function osc52(text: string): string {
  return `\u001B]52;c;${Buffer.from(text, "utf8").toString("base64")}\u0007`;
}

/** Copy `text`; returns how it was copied. `writeTerminal` receives the OSC 52 sequence when no tool worked. */
export async function copyToClipboard(
  text: string,
  writeTerminal: (sequence: string) => void,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): Promise<"terminal" | "tool"> {
  for (const tool of clipboardTools(platform, env)) {
    if (await pipeTo(tool, text)) {
      return "tool";
    }
  }

  writeTerminal(osc52(text));

  return "terminal";
}
