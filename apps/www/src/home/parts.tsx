import type { ReactNode } from "react";

import { INSTALL, REPO } from "./commands";
import type { CopyKind } from "./commands";

export const DOCS = `${REPO}/tree/main/apps/cli#readme`;

interface CopyButtonProps {
  kind: CopyKind;
  place: string;
  className?: string;
  children: string;
}

/** `place` tells the buttons apart when their clicks are counted. */
export function CopyButton({ kind, place, className, children }: CopyButtonProps) {
  return (
    <button className={className ? `btn ${className}` : "btn"} type="button" data-copy={kind} data-place={place}>
      {children}
    </button>
  );
}

export function External({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    // The referrer stays on: GitHub shows the repo's owner where visitors came from.
    // oxlint-disable-next-line react/jsx-no-target-blank
    <a className={className} target="_blank" rel="noopener" href={href}>
      {children}
    </a>
  );
}

export function Logo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2 2 7l10 5 10-5-10-5Z" />
      <path d="m2 12 10 5 10-5" />
      <path d="m2 17 10 5 10-5" />
    </svg>
  );
}

/** The install command. Inside its address, it only goes on at the next line after the last slash. */
export function Command() {
  const [program, flag, address, ...rest] = INSTALL.split(" ");
  const file = address.lastIndexOf("/") + 1;
  return (
    <>
      <span className="program">{program}</span> <span className="stay flag">{flag}</span> {address.slice(0, file)}
      <wbr />
      {address.slice(file)} <span className="stay">{rest.join(" ")}</span>
    </>
  );
}

/** How to install it, near the end of every page. */
export function Install({ place }: { place: string }) {
  return (
    <section className="close" id="install" aria-labelledby="h-close">
      <h2 id="h-close">Try it on your next branch.</h2>
      <div className="install">
        <code>
          <span className="sigil">$ </span>
          <Command />
        </code>
        <CopyButton kind="install" place={place}>
          Copy install command
        </CopyButton>
      </div>
      <p className="needs">
        Works on macOS and Linux with the Postgres you already run, in Docker too.
        <br />
        Free and open source (Apache-2.0), with no account and no telemetry.
      </p>
    </section>
  );
}

/** `markdown` is the address of the page it is on, in plain markdown. */
export function Footer({ markdown = "/index.md" }: { markdown?: string }) {
  return (
    <footer className="cell foot">
      <span>Branchkit</span>
      <External href={REPO}>GitHub</External>
      <External href={DOCS}>Docs</External>
      <a href="/blog">Blog</a>
      <External href={`${REPO}/releases`}>Releases</External>
      <External href={`${REPO}/issues/new/choose`}>Report a problem</External>
      <External href={`${REPO}/blob/main/LICENSE`}>License</External>
      <a href={markdown}>Markdown</a>
    </footer>
  );
}
