import { useEffect } from "react";
import type { ReactNode } from "react";

import { startCopy } from "../home/copy";
import { Footer, Install } from "../home/parts";
import { startAll } from "../home/stage";
import { TopBar } from "../home/top-bar";
import { markdownPath } from "./articles";

import "./blog.css";

interface LayoutProps {
  children: ReactNode;
  path: string;
  place: "blog" | "docs" | "about";
  /** Starts the pictures, on pages that can have them. */
  pictures?: Parameters<typeof startAll>[0][string];
  /** Where "Skip to content" goes. */
  content?: string;
  /** Ends the page with how to install it. */
  install?: boolean;
}

/** The bar at the top, the footer and the buttons of every page but the homepage. */
export function Layout({ children, path, place, pictures, content = "main", install = true }: LayoutProps) {
  useEffect(() => startAll({ ...(pictures && { pictures }), copy: startCopy }), [pictures]);

  return (
    <div className={place === "docs" ? "blog docs" : "blog"}>
      <a className="skip" href={`#${content}`}>
        Skip to content
      </a>
      <TopBar path={path} />
      <main id="main">
        <div className="body">{children}</div>
      </main>
      {install && <Install place={place} />}
      <Footer markdown={markdownPath(path)} />
      <div className="sr" role="status" aria-live="polite" id="live" />
    </div>
  );
}
