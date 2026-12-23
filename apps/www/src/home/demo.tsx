import type { CSSProperties, ReactNode } from "react";

const time = (at: number) => ({ "--at": `${at}s` }) as CSSProperties;

/** What you type. The letters appear one by one, `at` seconds after the moment starts. */
const Command = ({ at = 0, children }: { at?: number; children: string }) => (
  <p className="cmd" style={time(at)}>
    <span className="sigil">$ </span>
    <span className="typed" style={{ "--n": children.length } as CSSProperties}>
      {children}
    </span>
  </p>
);

/** What the terminal answers. */
const Output = ({ at, done, children }: { at: number; done?: boolean; children: ReactNode }) => (
  <p className="out" style={time(at)}>
    {done && <span className="g">✓ </span>}
    {children}
  </p>
);

/** `plays` is how many seconds a moment is shown before the next one starts. */
const MOMENTS = [
  {
    title: "Start with a copy",
    text: "Creates the branch’s database and points your app at it.",
    plays: 3.6,
    terminal: (
      <>
        <Command>branchkit new</Command>
        <Output at={1} done>
          shop_dev_search
        </Output>
        <Output at={1.3} done>
          DATABASE_URL in .env.local
        </Output>
      </>
    ),
  },
  {
    title: "Go back when it breaks",
    text: "Save a checkpoint before a migration, and return to it.",
    plays: 6.2,
    terminal: (
      <>
        <Command>branchkit checkpoint save before</Command>
        <Output at={1.8} done>
          saved
        </Output>
        <Command at={2.4}>branchkit checkpoint restore before</Command>
        <Output at={4.3} done>
          back to before
        </Output>
      </>
    ),
  },
  {
    title: "Clean up when it’s done",
    text: "Drops the branch’s database. Your dev database stays as it is.",
    plays: 3.6,
    terminal: (
      <>
        <Command>branchkit rm</Command>
        <Output at={1}>Drop shop_dev_search? [y/N] y</Output>
        <Output at={1.8} done>
          dropped
        </Output>
      </>
    ),
  },
];

/** The text on the right picks what the terminal shows. start.ts plays all three once. */
export const Demo = () => (
  <div className="demo" id="demo">
    <div className="cell panel">
      <div className="window">
        {MOMENTS.map(({ title, terminal }, i) => (
          <div key={title} className={i ? "shot" : "shot on"}>
            {terminal}
          </div>
        ))}
      </div>
    </div>
    {MOMENTS.map(({ title, text, plays }, i) => (
      <button key={title} className="cell moment" type="button" aria-pressed={!i} style={{ "--plays": `${plays}s` } as CSSProperties}>
        <b>{title}</b> <span>{text}</span>
      </button>
    ))}
  </div>
);
