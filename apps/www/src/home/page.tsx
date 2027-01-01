import { useEffect } from "react";
import type { ReactNode } from "react";

import { AGENTS } from "./agents";
import { HERO, REPO } from "./commands";
import { Demo } from "./demo";
import { FromBlog } from "./from-blog";
import drizzle from "./logos/drizzle.svg?inline";
import prisma from "./logos/prisma.svg?inline";
import { CopyButton, External, Footer, Install } from "./parts";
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
import { TopBar } from "./top-bar";

const SKILL = `${REPO}/blob/main/apps/cli/skills/branchkit/SKILL.md`;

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

/** A picture with a command under it. `more` is a link to the page of the docs about it. */
function Card({ picture, command, more, children }: { picture: ReactNode; command: string; more?: ReactNode; children: ReactNode }) {
  return (
    <li className="cell card">
      {picture}
      <div>
        <h3>
          <code>{command}</code>
        </h3>
        <p>{children}</p>
        {more && <p className="more">{more}</p>}
      </div>
    </li>
  );
}

function Hero() {
  return (
    <section className="hero" id="top" aria-labelledby="h-hero">
      <div className="hero-in">
        <h1 id="h-hero">
          <span>{HERO.title[0]}</span> <span>{HERO.title[1]}</span>
        </h1>
        <p className="lede">
          <span>{HERO.sentence}</span>{" "}
          <span>Give every branch or git worktree its own copy, so one AI agent can’t break the others’ work.</span>
        </p>
        <div className="duo">
          <CopyButton kind="prompt" place="hero" />
          <CopyButton kind="install" place="hero" className="line" />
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

interface StepProps {
  picture: ReactNode;
  title: ReactNode;
  own?: boolean;
  more?: ReactNode;
  children: ReactNode;
}

function Step({ picture, title, own, more, children }: StepProps) {
  return (
    <li className={own ? "cell card own" : "cell card"}>
      {picture}
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
        {more && <p className="more">{more}</p>}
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
        <p>Give every AI agent its own git worktree, or switch branches yourself. They all still share one dev database.</p>
      </div>
      <ul className="cards steps">
        <Step picture={<CodePerBranch />} title="Git splits your code.">
          Every branch has its own files. What you change on one stays on that one.
        </Step>
        <Step picture={<SharedDatabase />} title="Git skips your database.">
          An agent renames <code>price</code> to <code>net_price</code> on one branch. The other two still ask for <code>price</code>, so
          they stop working.
        </Step>
        <Step own picture={<DatabasePerBranch />} title="Branchkit branches your database.">
          Every branch can have its own copy, with your data in it. Whatever you or an agent changes, the others keep working.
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
      {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- without it, Safari hides from screen readers that this is a list */}
      <ol className="cards" role="list">
        <Card picture={<InitPicture />} command="branchkit init">
          Once per repo. It finds the dev database your main branch uses, and makes the copy that every branch starts from.
        </Card>
        <Card picture={<NewPicture />} command="branchkit new">
          Run it in a worktree or on a branch. It clones your dev database, data included.
        </Card>
        <Card picture={<RunPicture />} command="branchkit run -- npm run dev">
          Starts your app on the branch’s database.
        </Card>
      </ol>
    </Section>
  );
}

/** In the words `branchkit` uses. `migration` is the one that a branch's database doesn't have. */
const BRANCHES = [
  { name: "add-sale", status: "same migrations", ink: "g" },
  { name: "fix-tax", migration: "0005_rename_price", status: "1 not on main", ink: "r" },
  { name: "new-cart", migration: "0004_add_stock", status: "1 missing", ink: "r" },
  { name: "add-login", status: "same migrations", ink: "g" },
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
            Works with Prisma 7 and 8, and with Drizzle.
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
          Forks, a tree of every database and more are in <a href="/docs">the docs</a>.
        </p>
      </div>
    </section>
  );
}

function Keep() {
  return (
    <Section id="keep" title="See what a branch changed. Then merge it." sub="Review the data your agent changed, just like its code.">
      <ul className="cards">
        <Card
          picture={<CheckPicture />}
          command="branchkit status"
          more={<a href="/docs/find-branches#check-which-database-your-app-really-uses">How to check your app</a>}
        >
          Asks Postgres which database your running app uses.
        </Card>
        <Card
          picture={<DiffPicture />}
          command="branchkit diff add-sale"
          more={<a href="/docs/compare-databases">How to compare a branch</a>}
        >
          Shows what the branch changed, down to a single row.
        </Card>
        <Card picture={<MergePicture />} command="branchkit merge add-sale" more={<a href="/docs/merge">How to merge a branch’s data</a>}>
          Experimental. Brings only the rows the branch changed into your dev database. The rest stays.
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
    <Section
      id="cli"
      title="A CLI for you and your agents."
      sub="AI agents work in the terminal, just like you. So you use the same commands."
    >
      <Demo />
    </Section>
  );
}

/**
 * Two texts in one place: the answer to the agent's question decides which one shows. The place fits both, so nothing moves.
 * The space between them doesn't show. It is for programs that read only the text of the page, which get both.
 */
const Either = ({ own, shared }: { own: string; shared: string }) => (
  <span className="either">
    <span className="if-own">{own}</span> <span className="if-shared">{shared}</span>
  </span>
);

function Agents() {
  return (
    <section id="agents" aria-labelledby="h-agents">
      <div className="sec-head lead">
        <p className="over">AI agents</p>
        <h2 id="h-agents">
          <span>All AI agents at work.</span> <span>None of them waits.</span>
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
            own="Every branch has its own database. Nobody waits and nobody gets in the way."
            shared="Every branch on one database. What one agent changes, the others have to live with."
          />
        </Step>
        <Step
          picture={<OneFailsPicture />}
          title={<Either own="One can fail." shared="One fails, all stop." />}
          more={<a href="/docs/checkpoints">How to save a checkpoint</a>}
        >
          <Either
            own="It goes back to its checkpoint and tries again. The others never notice."
            shared="Going back would also undo the work of the others."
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
        <CopyButton kind="prompt" place="skill" />
      </div>
    </section>
  );
}

/** The markup under the top bar is static: `startHome` plays the pictures and handles the buttons, and React never renders it again. */
export function HomePage() {
  useEffect(startHome, []);

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <TopBar path="/" />
      <main id="main">
        <Hero />
        <div className="body">
          <div className="cell panel">
            <Overview />
          </div>
          <Problem />
          <Start />
          <Cli />
          <Agents />
          <Skill />
          <Keep />
          <Migrations />
          <Install place="end" />
        </div>
      </main>
      <FromBlog />
      <Footer />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </>
  );
}
