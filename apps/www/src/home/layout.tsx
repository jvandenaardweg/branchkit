import { useEffect } from "react";
import type { ReactNode } from "react";

import { markdownPath } from "../blog/articles";
import { startCopy } from "./copy";
import { Footer, Install } from "./parts";
import { startAll } from "./stage";
import { startPictures } from "./start";
import { sectionOf, TopBar } from "./top-bar";

import "./layout.css";

const start = () => startAll({ pictures: startPictures, copy: startCopy });

/** What is around every page except the homepage: the bar at the top, how to install it, the footer and what the buttons do. */
export function Layout({ children, path }: { children: ReactNode; path: string }) {
  useEffect(start, []);
  const section = sectionOf(path);

  return (
    <div className={`page ${section}`}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <TopBar path={path} />
      <main id="main">
        <div className="body">{children}</div>
      </main>
      <Install place={section} />
      <Footer markdown={markdownPath(path)} />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}
