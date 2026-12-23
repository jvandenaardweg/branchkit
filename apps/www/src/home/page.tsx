import { useEffect } from "react";
import type { ReactNode } from "react";

import { AGENTS } from "./agents";
import { REPO, SITE } from "./commands";
import type { CopyKind } from "./copy";
import { startHome } from "./start";

const DOCS = `${REPO}/tree/main/apps/cli#readme`;
const SKILL = `${REPO}/blob/main/apps/cli/skill/SKILL.md`;
/** Phones leave out the part before the slash. */
const BRANCHES = [
  { prefix: "feature/", name: "checkout", action: "applies a migration" },
  { prefix: "fix/", name: "search", action: "runs its seed" },
  { prefix: "feature/", name: "invoices", action: "resets the database" },
];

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

function BranchName({ prefix, name }: { prefix: string; name: string }) {
  return (
    <span className="name">
      <span className="pre">{prefix}</span>
      {name}
    </span>
  );
}

function BranchCards() {
  return (
    <ul className="ac-cards">
      {BRANCHES.map(({ prefix, name }) => (
        <li key={name} className="ac-card">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 3v12M18 9a9 9 0 0 1-9 9" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
          </svg>
          <BranchName prefix={prefix} name={name} />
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
          {BRANCHES.map(({ prefix, name, action }, i) => (
            <button key={name} type="button" aria-pressed={i === 0}>
              <span className="say">
                <BranchName prefix={prefix} name={name} />
                <b>{action}</b>
              </span>
              {/* The same words in reverse, uncovered from left to right while the action plays. */}
              <span className="over" aria-hidden="true">
                <BranchName prefix={prefix} name={name} />
                <b>{action}</b>
              </span>
            </button>
          ))}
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
          </div>
        </div>
        <PauseButton />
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

function DiffLine({ mark, item, total }: { mark: "+" | "-"; item: string; total: string }) {
  return (
    <span className={mark === "+" ? "pr-line add" : "pr-line del"}>
      <i>{mark}</i>
      <span>{item}</span>
      <span>{total}</span>
    </span>
  );
}

function Promote() {
  return (
    <section id="promote" aria-labelledby="h-promote">
      <div className="sec-head">
        <h2 id="h-promote">
          See what the branch changed. <span>Then make it your dev database.</span>
        </h2>
      </div>
      <div className="cell pr" id="rows">
        <p className="sr">
          <code>branchkit diff</code> shows what differs from your dev database. <code>branchkit promote</code> makes the branch’s copy your
          dev database.
        </p>
        <div aria-hidden="true">
          <div className="pr-cmd">
            <code>
              <span className="sigil">$ </span>
              branchkit <b>diff</b>
              <i />
            </code>
            <p>
              <span>
                <strong>3</strong> of <span className="pr-total">1,292</span> rows differ
              </span>
              <span className="pr-done">The new values are in your dev database.</span>
            </p>
          </div>
          <div className="pr-pic">
            <canvas />
            <div className="pr-field" />
            <div className="pr-tag off">
              <DiffLine mark="+" item="Gift card" total="25.00" />
            </div>
            <div className="pr-tag off">
              <DiffLine mark="-" item="Notebook" total="12.00" />
              <DiffLine mark="+" item="Notebook" total="15.00" />
            </div>
            <div className="pr-tag off">
              <DiffLine mark="-" item="Old mug" total="8.00" />
            </div>
          </div>
          <div className="pr-key">
            <p>Every line is one row.</p>
            <div>
              <ul>
                <li>same</li>
                <li className="add">added</li>
                <li className="del">removed</li>
              </ul>
              <ul className="pr-after">
                <li>new from the branch</li>
              </ul>
            </div>
          </div>
        </div>
        <PauseButton />
      </div>
      <div className="cell row pr-more">
        <p>
          <b>Promote replaces your dev database with the branch’s copy.</b> The old one is kept as a backup.
        </p>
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
      <div className="ag cell is-branched" id="ag" role="radiogroup" aria-labelledby="ag-title">
        <div className="ag-ask">
          <div id="ag-title">
            <span className="ag-when">Your agent, before the first migration</span>{" "}
            <span className="ag-q">A branched database, or the shared one?</span>
          </div>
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
        </div>
        <div className="ag-pic" aria-hidden="true">
          <canvas className="ag-base" />
          <canvas className="ag-copy" />
          <canvas className="ag-wires" />
          <div className="ag-db">
            <i className="db" />
            <span className="name">
              shop_
              <wbr />
              development
            </span>
          </div>
          <div className="ag-db ag-own">
            <i className="db" />
            <span className="name">
              shop_dev_
              <wbr />
              <span className="pre">feature_</span>
              checkout
            </span>
          </div>
          <div className="ag-node">
            <i className="ag-box">
              <i className="ag-one on">
                <svg viewBox="0 0 24 24">
                  <path d="m5 7 5 5-5 5M12.5 17H19" />
                </svg>
              </i>
              {AGENTS.map(({ name, logo, width, height }) => (
                <i key={name} className="ag-one">
                  <img src={logo} alt="" width={width} height={height} />
                </i>
              ))}
            </i>
            <span className="ag-who">your agent</span>
          </div>
        </div>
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
      <canvas id="close-art" aria-hidden="true" />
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
          <span>View on&nbsp;</span>GitHub
        </External>
        <CopyButton kind="prompt">Copy the prompt</CopyButton>
      </header>
      <main id="main">
        <Hero />
        <div className="body">
          <Problem />
          <Start />
          <Promote />
          <Agents />
          <Install />
        </div>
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
