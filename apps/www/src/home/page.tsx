import { useEffect } from "react";

import { DOWNLOADS, REPO } from "./commands";
import type { CopyKind } from "./copy";
import { startHome } from "./start";

const DOCS = `${REPO}/tree/main/apps/cli#readme`;
const BRANCHES = ["feature/checkout", "fix/search", "feature/invoices"];

function CopyButton({ kind, line, children }: { kind: CopyKind; line?: boolean; children: string }) {
  return (
    <button className={line ? "btn line" : "btn"} type="button" data-copy={kind}>
      {children}
    </button>
  );
}

function External({ href, className, children }: { href: string; className?: string; children: string }) {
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

function BranchCards() {
  return (
    <ul className="ac-cards">
      {BRANCHES.map((branch) => (
        <li key={branch} className="ac-card">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 3v12M18 9a9 9 0 0 1-9 9" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
          </svg>
          <span className="name">{branch}</span>
          <b className="ac-out">No change.</b>
        </li>
      ))}
    </ul>
  );
}

function Hero() {
  return (
    <section className="hero" id="top" aria-labelledby="h-hero">
      <canvas id="hero-art" aria-hidden="true" />
      <div className="hero-in">
        <h1 id="h-hero">
          <span>Git branches your code.</span> <span>Branchkit branches your database.</span>
        </h1>
        <p className="lede">
          A command-line tool for your local Postgres. Any git worktree can have its own copy of the database, data included.
        </p>
        <div className="duo">
          <CopyButton kind="prompt">Copy the prompt</CopyButton>
          <CopyButton kind="install" line>
            Copy install command
          </CopyButton>
        </div>
        <p className="agent-line">Paste the prompt into your coding agent, or run the command in your terminal.</p>
      </div>
      <PauseButton />
    </section>
  );
}

function Problem() {
  return (
    <section id="problem" aria-labelledby="h-problem">
      <div className="sec-head">
        <h2 id="h-problem">
          Git keeps your files apart. <span>The database is still shared.</span>
        </h2>
      </div>
      <div className="ac" id="story">
        <div className="cell ac-bar" role="group" aria-label="What one branch does">
          <button type="button" aria-pressed="true">
            <span className="name">
              feature/
              <wbr />
              checkout
            </span>
            <b>applies a migration</b>
          </button>
          <button type="button" aria-pressed="false">
            <span className="name">
              fix/
              <wbr />
              search
            </span>
            <b>runs its seed</b>
          </button>
          <button type="button" aria-pressed="false">
            <span className="name">
              feature/
              <wbr />
              invoices
            </span>
            <b>resets the database</b>
          </button>
        </div>
        <div className="ac-split">
          <div className="cell ac-side ac-bad">
            <canvas className="dots" aria-hidden="true" />
            <canvas className="wires" aria-hidden="true" />
            <p className="side-tag">Without Branchkit</p>
            <h3>One shared database</h3>
            <BranchCards />
            <div className="ac-dbs">
              <i className="db" />
            </div>
            <p className="ac-end">What one branch does to it happens to all of them.</p>
          </div>
          <div className="cell ac-side own">
            <canvas className="dots" aria-hidden="true" />
            <canvas className="wires" aria-hidden="true" />
            <p className="side-tag">With Branchkit</p>
            <h3>A database per branch</h3>
            <BranchCards />
            <div className="ac-dbs">
              <i className="db" />
              <i className="db" />
              <i className="db" />
            </div>
            <p className="ac-end">Each one works on its own copy. The others carry on.</p>
            <PauseButton />
          </div>
        </div>
      </div>
    </section>
  );
}

function Start() {
  return (
    <section id="start" aria-labelledby="h-start">
      <div className="sec-head">
        <h2 id="h-start">Create the database and run your app on it.</h2>
      </div>
      <ul className="steps">
        <li className="cell">
          <code>branchkit init</code>
          <p>Once per repo. It finds your dev database and makes an idle copy to clone from.</p>
        </li>
        <li className="cell">
          <code>branchkit new</code>
          <p>Run it in a git worktree to give it its own database. 1.4&nbsp;s&nbsp;for&nbsp;412&nbsp;MB.</p>
        </li>
        <li className="cell">
          <code>branchkit run -- npm run dev</code>
          <p>Starts your app on it.</p>
        </li>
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

function Agents() {
  return (
    <section id="agents" aria-labelledby="h-agents">
      <div className="sec-head">
        <h2 id="h-agents">
          Run several agents in one repo. <span>They learn to ask before they touch your database.</span>
        </h2>
      </div>
      <div className="ag cell is-branched" id="ag">
        <fieldset className="ag-ask">
          <legend>
            <span className="ag-when">Your agent, before the first migration</span>{" "}
            <span className="ag-q">A branched database, or the shared one?</span>
          </legend>
          <label className="ag-opt">
            <input type="radio" name="ag" value="branched" defaultChecked />
            <span className="ag-text">
              <b>Branched</b> <span>A copy for this worktree only.</span>
            </span>
            <code>branchkit new</code>
          </label>
          <label className="ag-opt">
            <input type="radio" name="ag" value="shared" />
            <span className="ag-text">
              <b>Shared</b> <span>Stay on shop_development.</span>
            </span>
            <code>branchkit use-base</code>
          </label>
          <p className="ag-note">
            If your agent forgets to ask, <code>branchkit run</code> stops until you choose.
          </p>
        </fieldset>
        <div className="ag-pic" aria-hidden="true">
          <canvas className="ag-base" />
          <canvas className="ag-copy" />
          <canvas className="ag-wires" />
          <div className="ag-db">
            <i className="db" />
            <span className="name">shop_development</span>
          </div>
          <div className="ag-db ag-own">
            <i className="db" />
            <span className="name">shop_dev_feature_checkout</span>
          </div>
          <div className="ag-node">
            <svg viewBox="0 0 24 24">
              <path d="m5 7 5 5-5 5M12.5 17H19" />
            </svg>
            <span>your agent</span>
          </div>
        </div>
      </div>
      <div className="cell row">
        <p>
          <b>Teach your agent once.</b> <code>branchkit skill install</code> adds a skill for Claude Code, Codex and OpenCode.
        </p>
        <CopyButton kind="skill">Copy the command</CopyButton>
      </div>
    </section>
  );
}

function Install() {
  return (
    <section className="close" id="install" aria-labelledby="h-close">
      <canvas id="close-art" aria-hidden="true" />
      <h2 id="h-close">Give your next branch its own database.</h2>
      <div className="install">
        <code>
          <span className="sigil">$ </span>
          <span className="cut">curl -fsSL {DOWNLOADS}</span>
          <span className="tail">/install.sh</span>
          <span className="flags"> | sh -s -- --yes</span>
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

/** The markup is static: `startHome` draws the pictures and handles the buttons, and React never renders it again. */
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
          View on GitHub
        </External>
        <CopyButton kind="prompt">Copy the prompt</CopyButton>
      </header>
      <main id="main">
        <Hero />
        <div className="body">
          <Problem />
          <Start />
          <Agents />
          <Install />
        </div>
      </main>
      <footer className="foot">
        <span>Branchkit</span>
        <External href={REPO}>GitHub</External>
        <External href={DOCS}>Docs</External>
        <External href={`${REPO}/blob/main/LICENSE`}>License</External>
      </footer>
      <div className="sr" role="status" aria-live="polite" id="live" />
    </>
  );
}
