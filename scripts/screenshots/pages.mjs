// The website and the window of the desktop app, each from its own dev server.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** What `name` exports, as the app in `folder` has it. */
const from = (folder, name) => import(pathToFileURL(createRequire(join(folder, "package.json")).resolve(name)).href);

/** Take pictures until two are the same: then everything is loaded and has come to rest. */
async function shootAtRest(page, path) {
  let before = Buffer.alloc(0);

  for (let tries = 0; tries < 40; tries++) {
    const now = await page.screenshot({ animations: "disabled", path });

    if (now.equals(before)) {
      return;
    }

    before = now;
    await page.waitForTimeout(250);
  }

  throw new Error(`${path} keeps changing`);
}

async function shoot(browser, { height, path, url, width }) {
  const page = await browser.newPage({ deviceScaleFactor: 2, reducedMotion: "reduce", viewport: { height, width } });

  const errors = [];

  page.on("pageerror", (error) => errors.push(error));
  const response = await page.goto(url, { waitUntil: "networkidle" });

  if (!response.ok() || errors.length > 0) {
    throw new Error(`${url} answers ${response.status()}. ${errors.join("\n")}`);
  }

  await page.evaluate(() => document.fonts.ready);
  await shootAtRest(page, path);
  await page.close();
}

async function serve(folder, config, work) {
  const { createServer } = await from(folder, "vite");
  const server = await createServer({ logLevel: "error", ...config, server: { port: 0 } });

  try {
    await server.listen();
    await work(`http://localhost:${server.httpServer.address().port}`);
  } finally {
    await server.close();
  }
}

/** A page of the website, as on a computer and as on a phone. */
export async function shootWebsite(browser, { path, root, where }) {
  const folder = join(root, "apps/www");

  // The plugins of the website look for their files from here.
  process.chdir(folder);

  await serve(folder, { root: folder }, async (origin) => {
    await shoot(browser, { height: 800, path: `${path}-1280.png`, url: `${origin}${where}`, width: 1280 });
    await shoot(browser, { height: 844, path: `${path}-390.png`, url: `${origin}${where}`, width: 390 });
  });
}

/** A screen of the desktop app, opened as its browser tests do: with a main process that is made up, and the shop as its project. */
export async function shootDesktop(browser, { path, root, where }) {
  const folder = join(root, "apps/desktop");

  const [{ default: react }, { default: tailwindcss }] = await Promise.all([
    from(folder, "@vitejs/plugin-react"),
    from(folder, "@tailwindcss/vite"),
  ]);

  const page = {
    configureServer(server) {
      server.middlewares.use("/screen", async (_, response) => {
        response.setHeader("Content-Type", "text/html");

        response.end(
          await server.transformIndexHtml(
            "/screen",
            `<!doctype html><html class="dark"><body><script type="module">
              import "/src/styles/globals.css";
              import { openScreen, SCREENS } from "/src/testing/screens.ts";
              if (!SCREENS.includes(${JSON.stringify(where)})) throw new Error("It has to be one of these:\\n" + SCREENS.join("\\n"));
              await openScreen(${JSON.stringify(where)});
            </script></body></html>`
          )
        );
      });
    },
    name: "one-screen",
  };

  await serve(
    folder,
    {
      configFile: false,
      plugins: [react(), tailwindcss(), page],
      resolve: { alias: { "@renderer": join(folder, "src/renderer/src"), "@shared": join(folder, "src/shared") } },
      root: join(folder, "src/renderer"),
    },
    (origin) => shoot(browser, { height: 800, path: `${path}.png`, url: `${origin}/screen`, width: 1280 })
  );
}
