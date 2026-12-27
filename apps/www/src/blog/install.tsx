import { INSTALLS, WAYS_TO_INSTALL } from "../home/commands";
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

/** `<Install />` in an article: the prompt for a coding agent and the command, each with a button to copy it. */
export const InstallBox = () => (
  <div className="install-box">
    {WAYS_TO_INSTALL.map((kind) => (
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
