import type { CSSProperties, ReactNode } from "react";

/** One thing in the terminal: a command that you type, a question that you answer with y, or what a command prints. */
type Line = { type: string; wait?: number } | { ask: string } | { print: ReactNode };

/** In seconds. A letter takes as long in home.css. */
const TIME = { before: 0.35, letter: 0.034, after: 0.3, line: 0.07, next: 0.7, answer: 0.9, read: 2 };

const at = (seconds: number) => ({ "--at": `${seconds.toFixed(2)}s` }) as CSSProperties;

/** Gives every line its moment. `takes` is how long the step is shown before the next one starts. */
function play(lines: Line[]) {
  let now = 0;
  const terminal = lines.map((line, i) => {
    if ("type" in line) {
      now += i ? (line.wait ?? TIME.next) : 0;
      const start = now;
      now += TIME.before + line.type.length * TIME.letter + TIME.after;
      return (
        <p key={line.type} className={line.type.startsWith("branchkit") ? "cmd" : "cmd yours"} style={at(start)}>
          <span className="sigil">$ </span>
          <span className="typed" style={{ "--n": line.type.length } as CSSProperties}>
            {line.type}
          </span>
        </p>
      );
    }
    const start = now;
    if ("ask" in line) {
      now += TIME.answer + 0.4;
      return (
        <p key={line.ask} className="out" style={at(start)}>
          {line.ask}{" "}
          <span className="yes" style={at(start + TIME.answer)}>
            y
          </span>
        </p>
      );
    }
    now += TIME.line;
    return (
      <p key={start} className="out" style={at(start)}>
        {line.print}
      </p>
    );
  });
  return { terminal, takes: now + TIME.read };
}

const Faint = ({ children }: { children: string }) => <span className="faint">{children}</span>;

/** The same rows in the comparison and in the merge. */
const CHANGED: Line[] = [
  { print: <Faint>{"  TABLE     ROWS"}</Faint> },
  {
    print: (
      <>
        {"  coupons   "}
        <span className="g">3 new</span>
      </>
    ),
  },
  {
    print: (
      <>
        {"  shipping  "}
        <span className="a">1 changed</span>
      </>
    ),
  },
];
const CONTINUE: Line = { ask: "Continue? [y/N]" };

/**
 * One branch, from create to clean up. The commands are real and work one after the other. What they print is shorter than in
 * the CLI: without its progress, hints and longer questions. `on` is the branch in the title bar.
 */
const STEPS: { title: string; text: string; on: string; lines: Line[] }[] = [
  {
    title: "Start with your data",
    text: "The branch gets its own copy of your dev database, and your app runs on it.",
    on: "payments",
    lines: [
      { type: "git checkout -b payments" },
      { type: "branchkit new" },
      { print: "created shop_dev_payments" },
      { print: <Faint>{"  a copy of shop as of just now"}</Faint> },
      { type: "branchkit run -- npm run dev" },
      { print: "npm runs on shop_dev_payments" },
    ],
  },
  {
    title: "Go back when it goes wrong",
    text: "Save a checkpoint before you or your agent try something risky.",
    on: "payments",
    lines: [
      { type: "branchkit checkpoint save coupons" },
      { print: 'saved checkpoint "coupons"' },
      { type: "npm run expire-coupons" },
      {
        print: (
          <>
            240 coupons expired <span className="r">← should be 12</span>
          </>
        ),
      },
      { type: "branchkit checkpoint restore coupons", wait: 1.3 },
      { print: 'restored to checkpoint "coupons"' },
    ],
  },
  {
    title: "See what changed",
    text: "Every row that differs from your dev database, with the old and the new value.",
    on: "payments",
    lines: [
      { type: "branchkit diff" },
      ...CHANGED,
      { type: "branchkit diff shipping express" },
      { print: <Faint>{"  COLUMN  BASE   THIS BRANCH"}</Faint> },
      {
        print: (
          <>
            {"  price   "}
            <span className="r">12.00</span>
            {"  "}
            <span className="g">9.00</span>
          </>
        ),
      },
    ],
  },
  {
    title: "Merge only what changed",
    text: "Git merges the code, Branchkit the rows. The rest of your dev database stays.",
    on: "main",
    lines: [
      { type: "git merge payments" },
      { type: "branchkit merge payments" },
      ...CHANGED,
      CONTINUE,
      { print: "merged shop_dev_payments into shop" },
    ],
  },
  {
    title: "Clean up when it’s done",
    text: "Finds the databases of branches and worktrees you removed, and drops them.",
    on: "main",
    lines: [
      { type: "git branch -d payments" },
      { type: "branchkit prune" },
      { print: "1 database whose branch is gone:" },
      { print: "  shop_dev_payments" },
      CONTINUE,
      { print: "dropped 1 database" },
    ],
  },
];
const PLAYED = STEPS.map((step) => ({ ...step, ...play(step.lines) }));

/** The steps on the right pick what the terminal shows. start.ts plays all of them once. */
export const Demo = () => (
  <div className="demo" id="demo">
    <div className="cell panel">
      <div className="window">
        {PLAYED.map(({ title, on, terminal }, i) => (
          <div key={title} className={i ? "shot" : "shot on"}>
            <p className="folder">
              ~/code/shop (<span className="w">{on}</span>)
            </p>
            {terminal}
          </div>
        ))}
        <button className="hold" type="button" aria-label="Pause" />
      </div>
    </div>
    <div className="moments">
      {PLAYED.map(({ title, text, takes }, i) => (
        <button
          key={title}
          className="cell moment"
          type="button"
          aria-pressed={!i}
          style={{ "--plays": `${takes.toFixed(1)}s` } as CSSProperties}
        >
          <b>{title}</b>
          <span className="fold">
            <span>
              <span>{text}</span>
            </span>
          </span>
        </button>
      ))}
    </div>
  </div>
);
