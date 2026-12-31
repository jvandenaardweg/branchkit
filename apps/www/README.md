# @branchkit/www

Marketing landing page for **Branchkit**, built with [TanStack Start](https://tanstack.com/start)
(React 19 + Vite), styled with plain CSS (the text of an article
with the `prose` classes of Tailwind on top), and deployed to **Cloudflare Workers**.

The site is **statically prerendered** at build time (`tanstackStart({ prerender })` in
`vite.config.ts`): every route is crawled from `/` and emitted as HTML, then served from
Workers static assets. The Worker picks the HTML or [the Markdown](#the-markdown-version-for-agents) of a page, and
renders anything not prerendered, so we can add dynamic routes later without changing the deploy model.

The page is in `src/home`. `page.tsx` is static markup, `home.css` its styles, and `start.ts`
plays the pictures and handles the buttons once the page has loaded. The pictures are SVG line
drawings in `pictures.tsx`, made of the shapes in `drawing.tsx`. Without a script, or for visitors
who asked for less motion, they are simply finished. `parts.tsx` has what the other pages use too, such as the
copy buttons, and `from-blog.tsx` shows the newest articles, with a smaller version of the blog's green squares.

`not-found.tsx` is what visitors see at an address that doesn't exist. One line draws the 404 and goes on to three links. The Worker
makes this page for every such visit, with status 404. Who asks for markdown gets a short text instead, with a link to the list of pages.

`top-bar.tsx` is the bar on top of every page. Product and the button to install open a menu. The other
words are links. Docs has a menu too, which only shows to a mouse that hovers over it, so nothing may be only in there. On
a phone the button stays in the bar, and the words are in one menu that fills the screen. The texts and links of the menus
are in that file: when a part of the homepage or of the docs gets another name, change them there too.

`/library` shows twenty more pictures to pick from, with the code to use each of them. They are in
`blocks.tsx`, and the page also says how to add one. It is only there on the dev server.

The image in link previews, `public/og.png`, has the title and the first sentence of the page, which are `HERO` in
`commands.ts`, next to a drawing from `scripts/drawings.mjs`. After changing those texts, run `pnpm article-images home`, look at the new
image and commit it. It is made in the same way as [the image of an article](#the-image-of-an-article), which a page of the docs
has too. GitHub's social preview is the same image, and has to be uploaded by hand in the settings of the repository.

## The page about Branchkit

`/about` says what Branchkit is, who makes it and why it exists. The footer of every page links to it. It's in
`src/about`: the title is in `about.ts`, the four facts are in `facts.ts` and the story is in `story.mdx`. The page and
its markdown version, `/about.md`, both come from those. The drawing in `floor.tsx` is worked out from a camera and the
places of the databases, in two sizes, for a phone and for a desktop.

The newest version on the page is the one in `apps/cli/package.json` when the site is built. So after a release it's
the old one until the next deploy.

Its image for link previews is `public/og/about.png`. After changing the title or the first sentence, run
`pnpm article-images about`, as for [an article](#the-image-of-an-article).

## The blog

`/blog` lists the articles in `src/blog/articles.ts`, newest first. An article with `first` is one to begin
with, so it is on top. From six articles on, visitors can filter them by subject. Below an article are at most
three others, first those about the same subject.

Each article is an `.mdx` file in `src/blog`. It exports its contents, links to its sources in
the text itself, and uses these:

- `<H2 id>` and `<H3 id>`: a heading with a link to itself. The first one is “Key takeaways”, with a few bullets.
  Every heading is also in `contents`, where `inside` makes it a part of the one before it.
- ` ```sh `: commands, with a copy button. ` ```text ` is what Branchkit prints, without any codes: `terminal.ts` finds what
  gets a color by how it is written. ` ```ansi ` is for what another program prints, where `\e[31m` starts red text and
  `\e[0m` ends it. When an output comes right after its commands, with no text in between, both are one window in which every
  command has its own copy button. [Shiki](https://shiki.style) colors all of it while the site is built, with the colors in
  `highlight.ts`.
- `<Figure of title>`: a drawing from `figures.tsx`, with a sentence or two that say the same without the picture.
  Each drawing has the tables and names of the shop, and is there in two sizes, for a phone and for a desktop.
- `<Install />`: how to install Branchkit, with the prompt for a coding agent and the command, and a button to copy
  each. Every article has it. Both texts come from `src/home/commands.ts`, also on the homepage, so don't type them in an
  article: a test fails when you do.
- `<Table caption firstColumn head rows>`: such as causes with their fixes, or two ways of working next to each other. The first cell of
  a row says what the row is about, and `firstColumn` is the name of that column. The caption says what the table is for. Only phones
  and screen readers have it, and there it comes first.
- `<Ways>`: right after the introduction, two links to the parts that do the job by hand and with Branchkit. Their
  small pictures are in `ways.tsx`.
- `<Opening>`: around the heading `branchkit` and its first paragraph. Solid green is for Branchkit only, as on
  the homepage.

Figures draw themselves when they come into view. An article can also have a `cover` in `articles.ts`: the picture
on its card and at the top of its page, which never moves. It is data: things, the lines between them, and the
number of each thing. No article has one now. Without it, both places have green squares in the corner, as in the
image for link previews. They come from the article's slug, so there is nothing to draw (`green-squares.tsx`).

`/blog/author` says who writes the articles and lists all of them, newest first. The author's name in every article links
to it. Its text is `AUTHOR` in `articles.ts`, and its green squares come off the photo and become the line behind it.

Every page under `/blog` is also there in plain markdown, at its own address with `.md` behind it. Both
versions of an article come from its `.mdx` file, and `markdown.ts` writes the plain one. That's also what the button
“Copy page” copies. It ends with the same articles under “Read next” as the page, and a link to `/blog.md`. A new
component needs its own lines in `markdown.ts`: the tests fail when the markdown misses some of the text.

To add an article, write the file, add it at the top of `articles.ts`, give it two routes next to the others in `src/routes`,
the page and its `.md`, and link to it in `public/index.md`. The build fails when that link is missing. The sitemap has
every article by itself, and so does the feed. Then make its image. Run every command before you publish it.

After a real change to the text of an article, set its `updated` in `articles.ts`. The sitemap has that date for
the article. `/blog` and `/blog/author` get a new date when there is a new article.

### The feed

`/feed.xml` is an RSS feed of all articles, with their title, description and date. Every page has a link to it in its head, so someone
can give a feed reader the address of any page. It comes from `articles.ts` (`src/routes/feed[.]xml.ts`). A reader knows an article by its
address and shows one with a new address again, so don't change a slug.

### The image of an article

Link previews show `public/og/<slug>.png` for an article: its title, the logo, the author and green pixels.
The overview has `public/og/blog.png`, with its description and without the author. The author's page has
`public/og/author.png`, and the page about Branchkit has `public/og/about.png`, each with a drawing. The drawings are in
`scripts/drawings.mjs`, with the boxes, lines and icons of the pictures on the homepage.
`pnpm article-images` makes them all, and the one of the homepage (it needs Google Chrome). With the name of an image, such as
`pnpm article-images author`, it makes only that one. Run it after adding an article or changing a title or the overview's
description, look at the new image and commit it. The build fails when an image is missing or has another text. The design is in
`scripts/article-images.mjs`. It also makes one for each page of the docs, `public/og/docs-<name>.png`, with the first heading of the file
and the command that the page is about, from `COMMANDS` in the script.

## The docs

`/docs` and the pages under it are the Markdown files in [`docs/`](../../docs), at the top of the repo. GitHub shows the same
files, so their text is in one place. `src/docs/pages.ts` has what the file doesn't say: its address, its name in the menu,
the title and description for search engines, and when it last changed. Set `updated` after a real change to the text, with the
time and its time zone.

`docs-md.ts` turns a file into a page while the site is built:

- The first heading is the one at the top of the page, and the others are its contents. Their ids are the same as on GitHub. HTML in a file stops the build, as the website would leave it out.
- A link to another file in `docs/` goes to its page. One to any other file in the repo goes to GitHub.
- ` ```bash ` is a block of commands with a copy button, and ` ```text ` is what a terminal prints. They get their colors, and
  become one window, as [in an article](#the-blog). A line of an output with two spaces or
  more between words, or of a tree, keeps its columns and scrolls sideways where it doesn't fit. Any other line goes on below
  itself. ` ```markdown ` is a prompt to paste into a coding agent, with a copy button.
- A picture is `![what it shows, in words](images/merge.svg "The caption")` on a line of its own. The page draws the file from
  `docs/images/` itself, and `merge-phone.svg` where there is less than 600 pixels for it. The site also has the file at
  `/docs/images/merge.svg`, for the Markdown version.
- A row of a table with only a first cell is a heading for the rows below it.

The green squares at the top are those of the blog. Every page has its own.

Every page is also there in Markdown, with `.md` behind its address, and “Copy page” copies that. To add a page, write the file,
add it to `pages.ts`, give it a route next to the others in `src/routes` and list it in `public/index.md`. Then add its command to
`COMMANDS` in `scripts/article-images.mjs` and run `pnpm article-images` for its image. The
tests fail when a file has no page, or when a link or its heading doesn't exist.

## Fonts

Headings are in Host Grotesk, all other text is in Geist, and code is in Geist Mono. The files in
`src/assets/fonts` have only the characters that the website uses, and of Geist and Geist Mono only the
weights it uses. `pnpm build` fails when a page has a character that isn't in them. Add it to
the list in `scripts/fonts.mjs`, run `pnpm fonts` and commit the new fonts.

## The markdown version for agents

Coding agents such as Claude Code ask for `text/markdown`. For them, `src/worker.ts` answers every page with its Markdown
version, at the address of the page itself. For `/` that is [`public/index.md`](./public/index.md), which is also at
`/index.md`, linked in the footer, and at `/llms.txt`. It is written by hand: change it along with the page or the CLI's
commands. The build fails when its install command or license differs from the page, or when it misses an article or a page
of the docs.

```bash
curl -H "Accept: text/markdown" https://branchkit.dev/docs/merge
```

Every new page needs a Markdown version, with a route of its own next to that of the page. Only the pages under `/docs` share
one. A page that isn't under `/blog` or `/docs` also needs a place in the sitemap, a line in `runWorkerFirst` in
`cloudflare.config.ts` and one with `Vary: Accept` in `public/_headers`. The build or the tests fail when one of these is missing.

The homepage also has `Link` response headers, in [`public/_headers`](./public/_headers), that point agents to `/llms.txt`
(`describedby`) and to the docs in Markdown (`service-doc`).

[`public/.well-known/security.txt`](./public/.well-known/security.txt) says where to report a security problem. It has an
end date, at most a year ahead: move it before it passes, or the file no longer counts.

The Worker runs for every visit to a page and for every address that doesn't exist, and those count towards the limit of the
Cloudflare account's Workers plan. On the free plan that is 100,000 requests a day, and past that the pages answer with an
error until the next day. On the paid plan it is 10 million a month, and more costs a little extra.

## Counting clicks on the copy buttons

Each click on a copy button also asks for a small file at an address of its own. It starts with `/c/prompt-` or
`/c/install-`, for what was copied, and ends with where the button is:

| Address ends with | Where the button is |
|---|---|
| `header` | the top bar of the homepage, and its menus |
| `hero`, `skill`, `end` | the homepage: at the top, in the part about the skill and at the end |
| `blog-header` | the top bar of the pages under `/blog` and `/docs`, and of the page about Branchkit, and its menus. Until December 2026 this was `prompt-blog` |
| `lost-header` | the top bar of the page for an address that doesn't exist, and its menus |
| `article` | the text of an article |
| `blog`, `docs`, `about` | the end of the pages under `/blog`, of the first page of the docs (until 29 December 2026 of all of them), and of the page about Branchkit |

Cloudflare counts the requests to every address, so its analytics for branchkit.dev, by path, show the clicks. The
Free plan keeps those for about a month. It sets no cookies, and it counts clicks, not people.

## Counting visits

Cloudflare's Web Analytics shows page views, which sites visitors come from and how fast the pages load for them. It is turned on
in the Cloudflare dashboard, not in this repo: Cloudflare adds its script to every page on the way to the visitor, so it isn't
in the build. It sets no cookies. Ad blockers stop it, so it misses some visitors.

Chrome and Edge get a page as soon as someone points at a link to it (`PREFETCH` in `src/routes/__root.tsx`). Cloudflare's own count of
requests has those too, also when nobody opens the page. Such a request has `prefetch` in its `Sec-Purpose` header, and asks for the page without its
scripts. Web Analytics counts a page only once it is opened.

## Keeping our own tests out of the numbers

Everything we run against branchkit.dev ourselves has `branchkit-test` in its user agent: page checks,
speed tests and install tests. The local dev server and preview don't need it.

```bash
curl -fsSL -A branchkit-test https://branchkit.dev/install.sh | sh
```

In Playwright, add it to the end of the browser's normal user agent, with the `userAgent` option of
`browser.newContext()`. In Lighthouse, do the same with `--emulated-user-agent`.

To leave the tests out, query Cloudflare's GraphQL API for `httpRequestsAdaptiveGroups` with
`userAgent_notlike: "%branchkit-test%"` in the filter. The Free plan allows one day per query.
Web Analytics can't filter on the user agent, so a test in a real browser counts there as a visit.

## Develop

From the repo root:

```bash
pnpm install
pnpm www            # start the dev server (vite dev)
```

Or from this directory:

```bash
pnpm dev            # dev server with HMR
pnpm build          # prerender + build the Worker bundle into .cloudflare/output/
pnpm article-images # remake the link preview images
pnpm fonts          # remake the fonts, after adding a character or a weight
pnpm preview        # preview the built app in the Workers runtime (workerd)
pnpm type-check     # tsc --noEmit
pnpm lint           # oxlint --fix
pnpm format         # oxfmt
```

`routeTree.gen.ts` is generated by the TanStack Router plugin on `dev`/`build` and is
committed (matching `apps/desktop`).

## Deploy to branchkit.dev

The site is one Cloudflare Worker, `branchkit-www`. Its settings, including the domain, are in
[`cloudflare.config.ts`](./cloudflare.config.ts), and Cloudflare's
[`cf` CLI](https://developers.cloudflare.com/cf/) builds and deploys it. Every deploy is public
right away.

From this directory:

```bash
pnpm exec cf deploy --dry-run   # build and check, without an account
pnpm exec cf auth login         # once, in the browser
pnpm run deploy                 # build and put it live (`pnpm deploy` is a different, built-in command)
```

A deploy takes up to a minute to reach every server of Cloudflare. In that time a new page can ask a server for a script that only
the new version has. `src/client.tsx` starts a page only once all of its scripts are there, so a reader keeps the prerendered page. A
page that is new itself can still answer with a 404 in that minute.

### Telling search engines

A deploy also tells Bing and other search engines which pages have a new text, through
[IndexNow](https://www.indexnow.org). [`scripts/deploy.mjs`](./scripts/deploy.mjs) compares the pages of the sitemap with what
is live, so a deploy that only changes the design sends nothing. Google doesn't take part and finds changes by itself.
When it can't reach IndexNow, it says so and the deploy goes on.

The long name in `public` that ends in `.txt` is the key that shows the site is ours. It isn't a secret, and it has to stay
there. To see what a deploy would send, after a build:

```bash
node scripts/deploy.mjs --dry-run
```

### GitHub Actions

[`deploy-www.yml`](../../.github/workflows/deploy-www.yml) runs the same deploy. Until the launch
it only runs by hand, from the Actions tab. It needs two secrets in the `production`
environment, which only `main` can use:

| Secret | Where to get it |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare dashboard → My Profile → API Tokens → *Edit Cloudflare Workers* template, limited to the `branchkit.dev` zone |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID |
