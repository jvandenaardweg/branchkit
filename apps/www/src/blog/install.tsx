import { INSTALLS } from "../home/commands";
import type { CopyKind } from "../home/commands";
import { Command, CopyButton } from "../home/parts";

const ICONS = {
  prompt:
    "M12 8V5.500M13.300 4.200a1.300 1.300 0 1 1-2.600 0a1.300 1.300 0 0 1 2.600 0M6.500 8h11a2 2 0 0 1 2 2v7.500a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM9 12.500v2.500M15 12.500v2.500M2 12.500v2.500M22 12.500v2.500",
  install: "M5 7l5 5-5 5M13 17h6",
};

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
    {INSTALLS.filter(({ kind }) => !only || kind === only).map(({ kind, name, text, button }) => (
      <div key={kind}>
        <p>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={ICONS[kind]} />
          </svg>
          {name}
        </p>
        <code>{kind === "prompt" ? <Prompt text={text} /> : <Command />}</code>
        <CopyButton kind={kind} place="article" className={kind === "install" ? "line" : undefined}>
          {button}
        </CopyButton>
      </div>
    ))}
  </div>
);
