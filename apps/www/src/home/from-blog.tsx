import { ALL, articlePath, shortDayOf } from "../blog/articles";
import type { Article } from "../blog/articles";

/** One row on a desktop. The rest is on the blog. */
const SHOWN = 3;

/** The newest articles, above the footer. A new one gets here by itself. */
export function FromBlog({ articles = ALL }: { articles?: Article[] }) {
  return (
    <section className="from-blog" aria-labelledby="h-blog">
      <div className="cell">
        <h2 id="h-blog">From the blog</h2>
        <a href="/blog">{articles.length > SHOWN ? `See all ${articles.length} articles` : "Go to the blog"}</a>
      </div>
      <ul>
        {articles.slice(0, SHOWN).map(({ slug, title, subject, published }) => (
          <li className="cell" key={slug}>
            <a href={articlePath(slug)}>
              <span>
                {subject} <time dateTime={published}>{shortDayOf(published)}</time>
              </span>
              <b>{title}</b>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
