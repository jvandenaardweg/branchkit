import { AUTHOR, AUTHOR_PATH, markdownPath } from "../blog/articles";
import { join, partsOf } from "../blog/markdown";
import { SITE } from "../home/commands";
import { ABOUT } from "./about";
import { FACTS } from "./facts";
import * as story from "./story.mdx";

const PAGE = SITE + ABOUT.path;

/** The page about Branchkit in plain markdown, from the same texts as the page itself. */
export const aboutMarkdown = () =>
  join([
    `# ${ABOUT.title}`,
    `${ABOUT.what} ${ABOUT.since}`,
    `By [${AUTHOR.name}](${SITE}${markdownPath(AUTHOR_PATH)}), creator of Branchkit`,
    `From ${PAGE}`,
    FACTS.map(({ name, value, url }) => `- ${name}: ${url ? `[${value}](${new URL(url, SITE).href})` : value}`).join("\n"),
    ...partsOf(story, PAGE),
  ]);
