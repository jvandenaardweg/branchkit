import type { ReactNode } from "react";

import { REPO, SITE } from "./commands";
import type { CopyKind } from "./copy";

export const DOCS = `${REPO}/tree/main/apps/cli#readme`;

export function CopyButton({ kind, className, children }: { kind: CopyKind; className?: string; children: string }) {
  return (
    <button className={className ? `btn ${className}` : "btn"} type="button" data-copy={kind}>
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

/** The last thing on a page. `children` goes under the command. */
export function Install({ children }: { children?: ReactNode }) {
  return (
    <section className="close" id="install" aria-labelledby="h-close">
      <h2 id="h-close">Try it on your next branch.</h2>
      <div className="install">
        <code>
          <span className="sigil">$ </span>
          curl <span className="stay">-fsSL</span> {SITE}/<wbr />
          install.sh <span className="stay">| sh</span>
        </code>
        <CopyButton kind="install">Copy install command</CopyButton>
      </div>
      {children}
    </section>
  );
}

export function Footer() {
  return (
    <footer className="cell foot">
      <span>Branchkit</span>
      <External href={REPO}>GitHub</External>
      <External href={DOCS}>Docs</External>
      <a href="/guides">Guides</a>
      <External href={`${REPO}/blob/main/LICENSE`}>License</External>
      <a href="/index.md">Markdown</a>
    </footer>
  );
}
