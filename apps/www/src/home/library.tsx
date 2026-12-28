import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import {
  ApartBlock,
  AskBlock,
  BackBlock,
  ClashBlock,
  EnvBlock,
  FoldersBlock,
  FunnelBlock,
  HubBlock,
  LaptopBlock,
  PanesBlock,
  PortsBlock,
  QueryBlock,
  RowBlock,
  SchemaBlock,
  StackBlock,
  TableBlock,
  TerminalBlock,
  TreeBlock,
  TwinBlock,
  WindowBlock,
} from "./blocks";
import { Icon, ICON_NAMES } from "./drawing";
import { startPictures } from "./start";

import "./library.css";

/** Add a new block here to see it on the page. `code` is what you paste to use it. */
const BLOCKS: { name: string; use: string; code: string; picture: ReactNode }[] = [
  { name: "Twin", use: "Code and data branch at the same moment.", code: "<TwinBlock />", picture: <TwinBlock /> },
  { name: "Folders", use: "A worktree is a folder with its own database.", code: "<FoldersBlock />", picture: <FoldersBlock /> },
  { name: "Env", use: "The one line that changes.", code: "<EnvBlock />", picture: <EnvBlock /> },
  { name: "Ports", use: "Two versions of your app, side by side.", code: "<PortsBlock />", picture: <PortsBlock /> },
  { name: "Panes", use: "Several agents at once, nobody in the way.", code: "<PanesBlock />", picture: <PanesBlock /> },
  { name: "Ask", use: "The agent asks, you decide.", code: "<AskBlock />", picture: <AskBlock /> },
  { name: "Schema", use: "Your tables, and what the branch added.", code: "<SchemaBlock />", picture: <SchemaBlock /> },
  { name: "Clash", use: "The problem: two migrations, one database.", code: "<ClashBlock />", picture: <ClashBlock /> },
  { name: "Query", use: "The same question, two answers.", code: "<QueryBlock />", picture: <QueryBlock /> },
  { name: "Laptop", use: "It all stays on your machine.", code: "<LaptopBlock />", picture: <LaptopBlock /> },
  { name: "Window", use: "Your app, or anything with a screen.", code: '<WindowBlock icon="lock" />', picture: <WindowBlock /> },
  { name: "Row", use: "More of the same: a database per branch.", code: '<RowBlock icon="database" />', picture: <RowBlock /> },
  {
    name: "Hub",
    use: "One thing in the middle of everything.",
    code: '<HubBlock icon="spark" around="database" />',
    picture: <HubBlock />,
  },
  { name: "Tree", use: "One thing in charge: an agent and its tools.", code: '<TreeBlock icon="prompt" />', picture: <TreeBlock /> },
  { name: "Funnel", use: "Things come together, one comes out.", code: '<FunnelBlock icon="database" />', picture: <FunnelBlock /> },
  { name: "Apart", use: "Two that started the same: drift.", code: "<ApartBlock />", picture: <ApartBlock /> },
  { name: "Stack", use: "Layers with a new one on top: migrations.", code: "<StackBlock missing={false} />", picture: <StackBlock /> },
  { name: "Table", use: "Data, and the one row it is about.", code: "<TableBlock />", picture: <TableBlock /> },
  { name: "Back", use: "Back to how it was: checkpoints.", code: "<BackBlock />", picture: <BackBlock /> },
  {
    name: "Terminal",
    use: "A command, and that it worked.",
    code: '<TerminalBlock command="branchkit new" />',
    picture: <TerminalBlock />,
  },
];

/** Every block at a glance, for whoever works on the website. Only `pnpm dev` has this page, see routes/library.tsx. */
export function LibraryPage() {
  const [round, setRound] = useState(0);

  useEffect(() => {
    const gone = new AbortController();

    startPictures({ reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: gone.signal });

    return () => gone.abort();
  }, [round]);

  return (
    <main className="body library">
      <header>
        <h1>Library</h1>
        <p>Pictures for the cards on the website. This page is only here in development.</p>
        <button className="btn line" type="button" onClick={() => setRound(round + 1)}>
          Play again
        </button>
      </header>
      <ul className="cards" key={round}>
        {BLOCKS.map(({ name, use, code, picture }) => (
          <li key={name} className="cell card">
            {picture}
            <div>
              <h2>{name}</h2>
              <p>{use}</p>
              <code>{code}</code>
            </div>
          </li>
        ))}
        <li className="cell add">
          <h2>Add your own</h2>
          <ol>
            <li>
              Copy the block that comes closest in <code>src/home/blocks.tsx</code>. The shapes are in <code>src/home/drawing.tsx</code>.
            </li>
            <li>One thing is green. Everything around it is quiet, and may run off the edge.</li>
            <li>
              Add it to the list in <code>src/home/library.tsx</code>.
            </li>
          </ol>
        </li>
      </ul>
      <section className="cell icons" aria-labelledby="h-icons">
        <h2 id="h-icons">Icons</h2>
        <ul>
          {ICON_NAMES.map((name) => (
            <li key={name}>
              <svg className="pic in" viewBox="0 0 48 48" aria-hidden="true">
                <Icon name={name} x={24} y={24} size={name === "database" ? 26 : 38} ink="w" />
              </svg>
              <code>{name}</code>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
