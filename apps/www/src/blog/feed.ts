/** The RSS feed: https://www.rssboard.org/rss-specification */
import { SITE } from "../home/commands";
import { articlePath, AUTHOR, BLOG, BLOG_NAME, FEED_PATH } from "./articles";
import type { Article } from "./articles";

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** `<author>` in RSS has to be an email address, so the name is in `<dc:creator>`. The format of a date is the one of `toUTCString`. */
function itemOf({ slug, title, description, subject, published }: Article) {
  const url = SITE + articlePath(slug);

  return `    <item>
      <title>${escape(title)}</title>
      <link>${url}</link>
      <guid>${url}</guid>
      <description>${escape(description)}</description>
      <category>${escape(subject)}</category>
      <dc:creator>${escape(AUTHOR.name)}</dc:creator>
      <pubDate>${new Date(published).toUTCString()}</pubDate>
    </item>`;
}

export const feedOf = (articles: Article[]) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${BLOG_NAME}</title>
    <link>${SITE}/blog</link>
    <description>${escape(BLOG.description)}</description>
    <language>en</language>
    <atom:link href="${SITE}${FEED_PATH}" rel="self" type="application/rss+xml"/>
${articles.map(itemOf).join("\n")}
  </channel>
</rss>
`;
