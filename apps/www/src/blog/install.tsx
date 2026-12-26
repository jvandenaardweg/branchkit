import { INSTALLS, waysToInstall } from "../home/commands";
import type { CopyKind } from "../home/commands";
import { Glyph } from "../home/drawing";
import { Command, CopyButton } from "../home/parts";

/** A flag in the prompt stays in one piece. */
const Prompt = ({ text }: { text: string }) =>
  text.split(/(-fsSL)/).map((part, i) =>
    i % 2 ? (
      <span className="stay" key={part}>
        {part}
      </span>
    ) : (
      part
    )
  );

/** `<Install />` in an article: the prompt for a coding agent and the command, each with a button to copy it. `only` leaves out the other one. */
export const InstallBox = ({ only }: { only?: CopyKind }) => (
  <div className="install-box">
    {waysToInstall(only).map((kind) => (
      <div key={kind}>
        <p>
          <Glyph name={kind === "prompt" ? "bot" : "prompt"} />
          {INSTALLS[kind].name}
        </p>
        <code>{kind === "prompt" ? <Prompt text={INSTALLS.prompt.text} /> : <Command />}</code>
        <CopyButton kind={kind} place="article" className={kind === "install" ? "line" : undefined} />
      </div>
    ))}
  </div>
);
