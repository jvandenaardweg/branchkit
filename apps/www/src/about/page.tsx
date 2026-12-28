import type { ReactNode } from "react";

import { AUTHOR, AUTHOR_PATH } from "../blog/articles";
import photo from "../blog/author.jpg";
import { Layout } from "../home/layout";
import { External } from "../home/parts";
import { ABOUT } from "./about";
import { FACTS } from "./facts";
import { Floor } from "./floor";
import Story from "./story.mdx";

import "./about.css";

const ELEMENTS = {
  a: External,
  /** The page starts with the story itself, so its title is for screen readers. */
  H2: ({ children }: { children: ReactNode }) => <h2 className="sr">{children}</h2>,
  Floor,
  Rest: ({ children }: { children: ReactNode }) => <div className="rest">{children}</div>,
};

/** What Branchkit is, who makes it and why it exists. */
export const AboutPage = () => (
  <Layout path={ABOUT.path}>
    <div className="cell a-head">
      <h1>{ABOUT.title}</h1>
      <p className="sub">
        {ABOUT.what} {ABOUT.since}
      </p>
      <div className="maker">
        <img src={photo} width={48} height={48} alt="" />
        <p>
          <b>{AUTHOR.name}</b>
          <br />
          {AUTHOR.role}
        </p>
        <a href={AUTHOR_PATH} rel="author">
          More about Jordy
        </a>
      </div>
    </div>
    <dl className="facts">
      {FACTS.map(({ name, value, url }) => (
        <div className="cell" key={name}>
          <dt>{name}</dt>
          <dd>{url ? <External href={url}>{value}</External> : value}</dd>
        </div>
      ))}
    </dl>
    <article className="cell story">
      <Story components={ELEMENTS} />
    </article>
  </Layout>
);
