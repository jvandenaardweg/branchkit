import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";

import { ALL, articlePath, shortDayOf } from "../blog/articles";
import { REPO } from "./commands";
import { useDisclosure } from "./disclosure";
import { Glyph } from "./drawing";
import type { ICONS } from "./drawing";
import { DOCS, External, InstallWays, Logo } from "./parts";
import { AgentsInMenu, BranchesInMenu, MergeInMenu } from "./pictures";

const GUIDES = `${REPO}/blob/main/docs`;

/** An arrow, for a link that opens in a new tab. */
const Out = () => (
  <svg className="out" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M8 16 16 8M9.500 8H16v6.500" />
  </svg>
);

/** For a link to a page of this site, at the end of its line in the menu of a phone. On a large screen the mouse shows what is a link. */
const Sign = () => (
  <span className="sign">
    <Glyph name="next" />
  </span>
);

/** For a link that also has a menu, which is only there where something can hover. */
const More = () => (
  <span className="opens">
    <Glyph name="chevron" />
  </span>
);

/** The parts of the homepage. Their pictures are only there while the menu is open, so no page has to load them with its text. */
const Product = ({ home, open }: { home: boolean; open: boolean }) =>
  [
    { part: "start", name: "A database per branch", text: "Copy your dev database, data included.", picture: <BranchesInMenu /> },
    { part: "agents", name: "AI agents side by side", text: "Every task gets its own copy.", picture: <AgentsInMenu /> },
    { part: "keep", name: "Diff and merge", text: "See what a branch changed, then keep it.", picture: <MergeInMenu /> },
  ].map(({ part, name, text, picture }) => (
    <a href={`${home ? "" : "/"}#${part}`} key={part}>
      {open && picture}
      <b>{name}</b>
      <small>{text}</small>
      <Sign />
    </a>
  ));

const DOC_PAGES: { href: string; icon: keyof typeof ICONS; name: string; text: string }[] = [
  { href: `${GUIDES}/commands.md`, icon: "prompt", name: "Everyday commands", text: "The ones you use all the time, with examples." },
  { href: `${GUIDES}/ai-agents.md`, icon: "bot", name: "With AI agents", text: "What the skill does, and when your agent asks you." },
  { href: `${GUIDES}/merge.md`, icon: "branch", name: "Merge data", text: "Bring the rows of a branch into your dev database." },
  { href: DOCS, icon: "page", name: "Every command", text: "All commands, flags and settings." },
];
const Docs = () =>
  DOC_PAGES.map(({ href, icon, name, text }) => (
    <External href={href} key={name}>
      <Glyph name={icon} />
      <b>{name}</b>
      <small>{text}</small>
    </External>
  ));

/**
 * The two newest articles and the way to all of them. A new article gets here by itself.
 * Their dates are only there while the menu is open: a search engine could take one for the date of the article that the page is about.
 */
const Blog = ({ path, open }: { path: string; open: boolean }) => (
  <>
    {ALL.slice(0, 2).map(({ slug, title, subject, published }) => (
      <a href={articlePath(slug)} aria-current={path === articlePath(slug) ? "page" : undefined} key={slug}>
        <small>
          {subject} {open && <time dateTime={published}>{shortDayOf(published)}</time>}
        </small>
        <b>{title}</b>
      </a>
    ))}
    <a href="/blog" aria-current={path === "/blog" ? "page" : undefined}>
      <b>All articles</b>
      <small>Guides about git branches, migrations and coding agents.</small>
    </a>
  </>
);

/**
 * How far the page is. `scrolled`: something is under the bar, so a line shows where the bar ends. `away`: the large copy buttons at the
 * top of the homepage are out of sight. Next to those, the button in the bar is quiet.
 */
function usePlace(home: boolean) {
  const [scrolled, setScrolled] = useState(false);
  const [away, setAway] = useState(!home);
  useEffect(() => {
    const read = () => {
      setScrolled(scrollY > 8);
      const large = document.querySelector(".hero .duo")?.getBoundingClientRect();
      const middle = large ? large.top + large.height / 2 : 0;
      setAway(middle < 64 || middle > innerHeight);
    };
    read();
    const controller = new AbortController();
    addEventListener("scroll", read, { passive: true, signal: controller.signal });
    addEventListener("resize", read, { signal: controller.signal });
    return () => controller.abort();
  }, []);
  return { scrolled, away };
}

/** How long the mouse rests on a word before its menu opens, and how long it can be away before that closes again. */
const REST = { open: 120, close: 220 };

interface Shown {
  /** The word whose menu is open. */
  name?: string;
  /** On a phone: the whole menu is open, in which every word can open too. */
  all?: boolean;
  /** Somebody asked for it with a click or a key, so it doesn't close when the mouse leaves. */
  stays?: boolean;
  /** Another menu was open right before it, so it doesn't come down again. */
  moved?: boolean;
}

/**
 * The bar on top of every page. Product and the button to install open a menu. Docs and Blog are links, and only show their menu to a mouse that
 * rests on them, or with the arrow down. On a phone the words are all in one menu, which fills the screen. `path` is the page it is on.
 */
export function TopBar({ path }: { path: string }) {
  const home = path === "/";
  const { box, button, open, setOpen } = useDisclosure<HTMLDivElement, HTMLElement>();
  const [shown, setShown] = useState<Shown>({});
  const { name: word, all, stays, moved } = shown;
  const { scrolled, away } = usePlace(home);
  const timer = useRef(0);
  const wait = (ms: number, then: () => void) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(then, ms);
  };
  const place = home ? "header" : "blog-header";

  const show = (next: Shown, opener: HTMLElement) => {
    clearTimeout(timer.current);
    // Escape gives the focus back to it.
    button.current = opener;
    setShown({ ...next, moved: open });
    setOpen(true);
  };
  const isOpen = (name: string) => open && word === name;

  const hover = (name: string) => ({
    "aria-controls": `menu-${name}`,
    onPointerEnter: ({ pointerType, currentTarget }: PointerEvent<HTMLElement>) => {
      if (pointerType === "mouse" && !(open && all) && !isOpen(name)) {
        wait(REST.open, () => show({ name }, currentTarget));
      }
    },
    onPointerLeave: () => clearTimeout(timer.current),
  });
  const link = (name: string) => ({
    ...hover(name),
    // Not when it is closed: where nothing can hover there is no menu, and it would say that there is one.
    "aria-expanded": isOpen(name) || undefined,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "ArrowDown" && !(open && all)) {
        event.preventDefault();
        show({ name, stays: true }, event.currentTarget);
      }
    },
  });
  const drop = (name: string, layout: string, children: ReactNode) => (
    <div className="drop" id={`menu-${name}`} hidden={!isOpen(name)}>
      <div className={layout}>{children}</div>
    </div>
  );
  const menu = (name: string, layout: string, children: ReactNode, look?: string) => (
    <>
      <button
        type="button"
        className={look}
        aria-expanded={isOpen(name)}
        {...hover(name)}
        onClick={({ currentTarget }) => {
          if (open && all && !look) {
            setShown({ all, name: isOpen(name) ? undefined : name });
          } else if (isOpen(name) && stays) {
            setOpen(false);
          } else {
            show({ name, stays: true }, currentTarget);
          }
        }}
      >
        {name}
        <Glyph name="chevron" />
      </button>
      {drop(name, layout, children)}
    </>
  );

  return (
    <div className="top-box" ref={box}>
      <header
        className="top"
        data-away={away}
        data-scrolled={scrolled}
        data-open={open ? (all ? "all" : word) : undefined}
        data-moved={moved}
        // The empty part of the bar closes it too. Not with the click: selecting text in a menu and letting go in the bar ends in one as well.
        onPointerDown={({ target, currentTarget }) => target === currentTarget && setOpen(false)}
        onClick={({ target }) => {
          if ((target as Element).closest("a")) {
            clearTimeout(timer.current);
            setOpen(false);
          }
        }}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={({ pointerType }) => {
          if (pointerType === "mouse" && open && !all && !stays) {
            wait(REST.close, () => setOpen(false));
          }
        }}
      >
        <a className="brand" href={home ? "#top" : "/"} aria-label={home ? "Branchkit, back to top" : "Branchkit, homepage"}>
          <Logo />
          Branchkit
        </a>
        <button
          className="toggle"
          type="button"
          aria-label="Menu"
          aria-expanded={open && Boolean(all)}
          aria-controls="menu"
          onClick={({ currentTarget }) => (open && all ? setOpen(false) : show({ all: true }, currentTarget))}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3.500 8.500h17" />
            <path d="M3.500 15.500h17" />
          </svg>
        </button>
        <nav id="menu" aria-label="Main">
          <ul>
            <li>{menu("Product", "thirds", <Product home={home} open={isOpen("Product")} />)}</li>
            <li>
              <External href={DOCS} {...link("Docs")}>
                Docs
                <More />
                <Out />
              </External>
              {drop("Docs", "quarters", <Docs />)}
            </li>
            <li>
              <a href="/blog" aria-current={path === "/blog" ? "page" : home ? undefined : "true"} {...link("Blog")}>
                Blog
                <More />
                <Sign />
              </a>
              {drop("Blog", "thirds", <Blog path={path} open={isOpen("Blog")} />)}
            </li>
            <li>
              <External href={REPO}>
                GitHub
                <Out />
              </External>
            </li>
          </ul>
        </nav>
        <div className="get">{menu("Install", "ways-in", <InstallWays place={place} />, "btn")}</div>
        {/* Without a script nothing opens. These links, the footer and the page itself still work. */}
        <noscript>
          <External href={DOCS}>Docs</External>
          <a href="/blog">Blog</a>
          <External href={REPO}>GitHub</External>
        </noscript>
      </header>
      {/* The dark layer over the page. It closes the menu with the click and not before, or a tap on it would also be one on what is under it. */}
      {open && !all && <div className="shade" onClick={() => setOpen(false)} />}
    </div>
  );
}
