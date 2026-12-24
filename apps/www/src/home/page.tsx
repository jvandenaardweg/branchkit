import { useEffect } from "react";
import type { ReactNode } from "react";

import { AGENTS } from "./agents";
import { REPO, SITE } from "./commands";
import type { CopyKind } from "./copy";
import { Demo } from "./demo";
import drizzle from "./logos/drizzle.svg?inline";
import prisma from "./logos/prisma.svg?inline";
import {
  AskPicture,
  CheckPicture,
  CodePerBranch,
  DatabasePerBranch,
  DiffPicture,
  InitPicture,
  MergePicture,
  NewPicture,
  OneFailsPicture,
  Overview,
  RunPicture,
  SharedDatabase,
  SideBySidePicture,
  SkillPicture,
} from "./pictures";
import { startHome } from "./start";

const DOCS = `${REPO}/tree/main/apps/cli#readme`;
const SKILL = `${REPO}/blob/main/apps/cli/skill/SKILL.md`;

/** `place` tells the buttons apart when their clicks are counted. */
function CopyButton({ kind, place, className, children }: { kind: CopyKind; place: string; className?: string; children: string }) {
  return (
    <button className={className ? `btn ${className}` : "btn"} type="button" data-copy={kind} data-place={place}>
      {children}
    </button>
  );
}

function External({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    // The referrer stays on: GitHub shows the repo's owner where visitors came from.
    // oxlint-disable-next-line react/jsx-no-target-blank
    <a className={className} target="_blank" rel="noopener" href={href}>
      {children}
    </a>
  );
}

function Section({ id, title, sub, children }: { id: string; title: ReactNode; sub?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`h-${id}`}>
      <div className="sec-head">
        <h2 id={`h-${id}`}>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {children}
    </section>
  );
}

/** A picture with a command under it. */
function Card({ picture, command, children }: { picture: ReactNode; command: string; children: ReactNode }) {
  return (
    <li className="cell card">
      {picture}
      <div>
        <h3>
          <code>{command}</code>
        </h3>
        <p>{children}</p>
      </div>
    </li>
  );
}

function Hero() {
  return (
    <section className="hero" id="top" aria-labelledby="h-hero">
      <div className="hero-in">
        <h1 id="h-hero">
          <span>Git branches your code.</span> <span>Branchkit branches your database.</span>
        </h1>
        <p className="lede">
          <span>
            A free, open source <span className="whole">command-line</span> tool for your local Postgres.
          </span>{" "}
          <span>Give every branch its own copy, so a migration on one can’t break the others.</span>
        </p>
        <div className="duo">
          <CopyButton kind="prompt" place="hero">
            Copy install prompt
          </CopyButton>
          <CopyButton kind="install" place="hero" className="line">
            Copy install command
          </CopyButton>
        </div>
        <div className="agent-line">
          <ul>
            {AGENTS.map(({ name, logo, width, height }) => (
              <li key={name}>
                <img src={logo} alt={name} width={Math.round(width * 0.7)} height={Math.round(height * 0.7)} />
              </li>
            ))}
          </ul>
          <p>Paste the prompt into any AI coding agent.</p>
        </div>
      </div>
    </section>
  );
}

function Step({ picture, title, own, children }: { picture: ReactNode; title: ReactNode; own?: boolean; children: ReactNode }) {
  return (
    <li className={own ? "cell card own" : "cell card"}>
      {picture}
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </li>
  );
}

function Problem() {
  return (
    <section id="problem" aria-labelledby="h-problem">
      <div className="sec-head lead">
        <p className="over">Why Branchkit</p>
        <h2 id="h-problem">
          Your branches aren’t <br />
          as separate as you think.
        </h2>
        <p>Switch branches, or work on three at once with git worktrees. They all share one dev database.</p>
      </div>
      <ul className="cards steps">
        <Step picture={<CodePerBranch />} title="Git splits your code.">
          Every branch has its own files. What you change on one stays on that one.
        </Step>
        <Step picture={<SharedDatabase />} title="Git skips your database.">
          All your branches run on the same one. Run a migration on new-prices, and search and emails can stop working.
        </Step>
        <Step own picture={<DatabasePerBranch />} title="Branchkit branches your database.">
          Every branch can have its own copy, with your data in it. Change what you like, the others keep working.
        </Step>
      </ul>
    </section>
  );
}

function Start() {
  return (
    <Section
      id="start"
      title="Give a branch its database. Run your app on it."
      sub="Database branching on the Postgres you already run, with any ORM. No account, and your data stays on your machine."
    >
      <ul className="cards">
        <Card picture={<InitPicture />} command="branchkit init">
          Once per repo. It finds your dev database and makes the copy that every branch starts from.
        </Card>
        <Card picture={<NewPicture />} command="branchkit new">
          Run it in a worktree or on a branch to give it its own database, data included.
        </Card>
        <Card picture={<RunPicture />} command="branchkit run -- npm run dev">
          Starts your app on the branch’s database.
        </Card>
      </ul>
    </Section>
  );
}

/** In the words `branchkit` uses. `migration` is the one that a branch's database doesn't have. */
const BRANCHES = [
  { name: "new-prices", status: "in sync", ink: "g" },
  { name: "search", migration: "0004_add_discount", status: "1 missing", ink: "r" },
  { name: "emails", migration: "0005_add_inbox", status: "1 pending", ink: "a" },
  { name: "invoices", status: "in sync", ink: "g" },
];

function Migrations() {
  return (
    <section id="migrations" aria-labelledby="h-migrations">
      <div className="beside">
        <div className="cell">
          <h2 id="h-migrations">See which branch is missing a migration.</h2>
          <p>One command compares the migrations in each database with main.</p>
          <p className="orms">
            <img src={prisma} alt="" width={22} height={22} />
            <img src={drizzle} alt="" width={37} height={20} />
            Works with Prisma and Drizzle.
          </p>
        </div>
        <div className="cell panel term">
          <p>
            <span>$ </span>branchkit
          </p>
          <ul>
            {BRANCHES.map(({ name, migration, status, ink }) => (
              <li key={name}>
                <b>{name}</b> {migration && <span>{migration}</span>} <i className={ink}>{status}</i>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="cell row">
        <p>
          Forks, a tree of every database and more are in <External href={DOCS}>the docs</External>.
        </p>
      </div>
    </section>
  );
}

function Keep() {
  return (
    <Section id="keep" title="See what a branch changed. Then merge it." sub="Always be sure which database you’re on.">
      <ul className="cards">
        <Card picture={<CheckPicture />} command="branchkit check">
          Asks Postgres which database your running app uses.
        </Card>
        <Card picture={<DiffPicture />} command="branchkit diff new-prices">
          Shows what the branch changed, down to a single row.
        </Card>
        <Card picture={<MergePicture />} command="branchkit merge new-prices">
          Brings only the rows the branch changed into your dev database. The rest stays.
        </Card>
      </ul>
      <div className="cell row">
        <p>
          <b>Want to keep all of it?</b> <code>branchkit promote</code> makes the branch’s copy your dev database. The old one is kept as a
          backup.
        </p>
      </div>
    </Section>
  );
}

function Cli() {
  return (
    <Section id="cli" title="Everything from your terminal." sub="One tool for every branch database, from create to clean up.">
      <Demo />
    </Section>
  );
}

/** Two texts in one place: the answer to the agent's question decides which one shows. The place fits both, so nothing moves. */
const Either = ({ own, shared }: { own: string; shared: string }) => (
  <span className="either">
    <span className="if-own">{own}</span>
    <span className="if-shared">{shared}</span>
  </span>
);

function Agents() {
  return (
    <section id="agents" aria-labelledby="h-agents">
      <div className="sec-head lead">
        <p className="over">AI agents</p>
        <h2 id="h-agents">
          <span>Three agents at work.</span> <span>None of them waits.</span>
        </h2>
        <p>Give every task its own copy of your database, and start the next one before the first is done.</p>
      </div>
      <ul className="cards steps">
        <Step picture={<AskPicture />} title="It asks first.">
          <Either
            own="Before it changes your database, it asks which one to use. Pick a copy, and this task gets its own."
            shared="Before it changes your database, it asks which one to use. Pick the shared one, and every task changes the same data."
          />
        </Step>
        <Step picture={<SideBySidePicture />} title={<Either own="They work side by side." shared="They share one." />}>
          <Either
            own="Three branches, three databases. Nobody waits and nobody gets in the way."
            shared="Three branches on one database. What one agent changes, the other two have to live with."
          />
        </Step>
        <Step picture={<OneFailsPicture />} title={<Either own="One can fail." shared="One fails, all stop." />}>
          <Either
            own="It goes back to its checkpoint and tries again. The others never notice."
            shared="Going back would also undo the work of the other two."
          />
        </Step>
      </ul>
    </section>
  );
}

function Skill() {
  return (
    <section id="skill" aria-labelledby="h-skill">
      <div className="beside">
        <div className="cell">
          <h2 id="h-skill">Teach your agent once.</h2>
          <p>One skill tells it when to ask you, how to work on its own database, and when to save a checkpoint.</p>
          <p className="more">
            <External href={SKILL}>Read the skill</External>
          </p>
        </div>
        <div className="cell panel">
          <SkillPicture />
          <p className="sr">It works in {AGENTS.map(({ name }) => name).join(", ")}.</p>
        </div>
      </div>
      <div className="cell row">
        <p>
          <b>Paste one prompt.</b> Your agent installs Branchkit and the skill.
        </p>
        <CopyButton kind="prompt" place="skill">
          Copy install prompt
        </CopyButton>
      </div>
    </section>
  );
}

function Install() {
  return (
    <section className="close" id="install" aria-labelledby="h-close">
      <h2 id="h-close">Try it on your next branch.</h2>
      <div className="install">
        <code>
          <span className="sigil">$ </span>
          curl <span className="stay">-fsSL</span> {SITE}/<wbr />
          install.sh <span className="stay">| sh</span>
        </code>
        <CopyButton kind="install" place="end">
          Copy install command
        </CopyButton>
      </div>
      <p className="needs safe">
        No sudo, and it stays in your home folder. <External href={`${REPO}/blob/main/apps/cli/install.sh`}>Read the script</External>{" "}
        first, or <External href={`${REPO}/tree/main/apps/cli#uninstall`}>undo it</External> later.
      </p>
      <p className="needs">
        macOS and Linux. Node 22 or newer. Postgres 13 or newer, in Docker too, with pg_dump and pg_restore on your machine. Free and open
        source, Apache-2.0. No account, no telemetry.
      </p>
    </section>
  );
}

/** The markup is static: `startHome` plays the pictures and handles the buttons, and React never renders it again. */
export function HomePage() {
  useEffect(startHome, []);
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top at-top">
        <a className="brand" href="#top" aria-label="Branchkit, back to top">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2 2 7l10 5 10-5-10-5Z" />
            <path d="m2 12 10 5 10-5" />
            <path d="m2 17 10 5 10-5" />
          </svg>
          Branchkit
        </a>
        <External className="gh docs" href={DOCS}>
          Docs
        </External>
        <External className="gh" href={REPO}>
          <span>View on&nbsp;</span>GitHub
        </External>
        <CopyButton kind="prompt" place="header">
          Copy install prompt
        </CopyButton>
      </header>
      <main id="main">
        <Hero />
        <div className="body">
          <div className="cell panel">
            <Overview />
          </div>
          <Problem />
          <Start />
          <Cli />
          <Keep />
          <Migrations />
          <Agents />
          <Skill />
          <Install />
        </div>
      </main>
      <footer className="cell foot">
        <span>Branchkit</span>
        <External href={REPO}>GitHub</External>
        <External href={DOCS}>Docs</External>
        <External href={`${REPO}/releases`}>Releases</External>
        <External href={`${REPO}/issues/new/choose`}>Report a problem</External>
        <External href={`${REPO}/blob/main/LICENSE`}>License</External>
        <a href="/index.md">Markdown</a>
      </footer>
      <div className="sr" role="status" aria-live="polite" id="live" />
    </>
  );
}
