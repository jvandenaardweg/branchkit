import { useEffect } from "react";
import type { ReactNode } from "react";

import { AGENTS } from "./agents";
import { REPO, SITE } from "./commands";
import type { CopyKind } from "./copy";
import drizzle from "./logos/drizzle.svg?inline";
import prisma from "./logos/prisma.svg?inline";
import {
  CheckPicture,
  DatabasePerBranch,
  DiffPicture,
  EveryBranch,
  InitPicture,
  NewPicture,
  Overview,
  PromotePicture,
  Question,
  RunPicture,
  SharedDatabase,
} from "./pictures";
import { startHome } from "./start";

const DOCS = `${REPO}/tree/main/apps/cli#readme`;
const SKILL = `${REPO}/blob/main/apps/cli/skill/SKILL.md`;

function CopyButton({ kind, className, children }: { kind: CopyKind; className?: string; children: string }) {
  return (
    <button className={className ? `btn ${className}` : "btn"} type="button" data-copy={kind}>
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

function PauseButton() {
  return (
    <button className="motion" type="button" data-motion aria-label="Pause motion">
      <svg className="pause" viewBox="0 0 18 18" aria-hidden="true">
        <path d="M4 3h3.5v12H4zM10.5 3H14v12h-3.5z" />
      </svg>
      <svg className="play" viewBox="0 0 18 18" aria-hidden="true">
        <path d="M5 2.5v13L15.5 9z" />
      </svg>
    </button>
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
          A command-line tool for your local Postgres. Any git worktree can have its own copy of the database, data included.
        </p>
        <div className="duo">
          <CopyButton kind="prompt">Copy the prompt</CopyButton>
          <CopyButton kind="install" className="line">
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
          <p>Works with any AI coding agent.</p>
        </div>
      </div>
    </section>
  );
}

function Problem() {
  return (
    <section id="problem" aria-labelledby="h-problem">
      <div className="sec-head">
        <h2 id="h-problem">
          Git keeps your files apart. <br />
          The database is still shared.
        </h2>
      </div>
      <div className="split">
        <div className="cell">
          <SharedDatabase />
          <h3>One shared database</h3>
          <p>One branch migrates, the other breaks.</p>
        </div>
        <div className="cell own">
          <DatabasePerBranch />
          <h3>A database per branch</h3>
          <p>Same migration. The other carries on.</p>
        </div>
      </div>
    </section>
  );
}

function Start() {
  return (
    <section id="start" aria-labelledby="h-start">
      <div className="sec-head">
        <h2 id="h-start">Create it and run your app on it.</h2>
      </div>
      <ul className="cards">
        <Card picture={<InitPicture />} command="branchkit init">
          Once per repo. It finds your dev database and makes an idle copy to clone from.
        </Card>
        <Card picture={<NewPicture />} command="branchkit new">
          Run it in a git worktree to give it its own database. 1.4&nbsp;s&nbsp;for&nbsp;412&nbsp;MB.
        </Card>
        <Card picture={<RunPicture />} command="branchkit run -- npm run dev">
          Starts your app on it.
        </Card>
      </ul>
      <div className="cell row after">
        <p>
          Checkpoints, forks and a tree of every database are in <External href={DOCS}>the docs</External>.
        </p>
        <p className="note">1.4 s measured on an Apple M5 Max with PostgreSQL 18.</p>
      </div>
    </section>
  );
}

function Migrations() {
  return (
    <section id="migrations" aria-labelledby="h-migrations">
      <div className="sec-head">
        <h2 id="h-migrations">See which branch is missing a migration.</h2>
        <p>One command checks them all.</p>
      </div>
      <div className="cell panel">
        <EveryBranch />
      </div>
      <div className="cell row">
        <p>
          Run <code>branchkit</code> in any worktree.
        </p>
        <p className="orms">
          <img src={prisma} alt="" width={22} height={22} />
          <img src={drizzle} alt="" width={37} height={20} />
          Works with Prisma and Drizzle.
        </p>
      </div>
    </section>
  );
}

function Keep() {
  return (
    <section id="keep" aria-labelledby="h-keep">
      <div className="sec-head">
        <h2 id="h-keep">Check&nbsp;it. Diff&nbsp;it. Promote&nbsp;it.</h2>
        <p>See what a branch did to its database before you keep it.</p>
      </div>
      <ul className="cards">
        <Card picture={<CheckPicture />} command="branchkit check">
          Asks Postgres which database your running app uses.
        </Card>
        <Card picture={<DiffPicture />} command="branchkit diff">
          Shows what the branch changed, down to a single row.
        </Card>
        <Card picture={<PromotePicture />} command="branchkit promote">
          Makes the branch’s copy your dev database. The old one is kept as a backup.
        </Card>
      </ul>
    </section>
  );
}

function Agents() {
  return (
    <section id="agents" aria-labelledby="h-agents">
      <div className="sec-head">
        <h2 id="h-agents">Your agent asks first.</h2>
        <p>Before it touches your schema or your data.</p>
      </div>
      <div className="cell panel" id="question">
        <Question />
        <PauseButton />
      </div>
      <div className="cell row">
        <p>
          <b>Teach your agent once.</b> <code>branchkit skill install</code> adds a skill for Claude Code, Codex and OpenCode.{" "}
          <External className="see" href={SKILL}>
            Read the skill
          </External>
        </p>
        <CopyButton kind="skill">Copy the command</CopyButton>
      </div>
    </section>
  );
}

function Install() {
  return (
    <section className="close" id="install" aria-labelledby="h-close">
      <h2 id="h-close">Give your next branch its own database.</h2>
      <div className="install">
        <code>
          <span className="sigil">$ </span>
          curl <span className="stay">-fsSL</span> {SITE}/<wbr />
          install.sh <span className="stay">| sh</span>
        </code>
        <CopyButton kind="install">Copy install command</CopyButton>
      </div>
      <p className="needs">
        macOS and Linux. Node 22 or newer. Postgres 13 or newer, with pg_dump and pg_restore. Free and open source, AGPL-3.0. No account, no
        telemetry.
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
        <External className="gh" href={REPO}>
          <span>View on&nbsp;</span>GitHub
        </External>
        <CopyButton kind="prompt">Copy the prompt</CopyButton>
      </header>
      <main id="main">
        <Hero />
        <div className="body">
          <div className="cell panel">
            <Overview />
          </div>
          <Problem />
          <Start />
          <Migrations />
          <Keep />
          <Agents />
        </div>
        <Install />
      </main>
      <footer className="foot">
        <span>Branchkit</span>
        <External href={REPO}>GitHub</External>
        <External href={DOCS}>Docs</External>
        <External href={`${REPO}/blob/main/LICENSE`}>License</External>
        <a href="/index.md">Markdown</a>
      </footer>
      <div className="sr" role="status" aria-live="polite" id="live" />
    </>
  );
}
