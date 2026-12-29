/** How long to wait before each try, in milliseconds. */
const TRIES = [0, 2000, 5000, 10_000, 20_000, 30_000];

const load = (file: string): Promise<unknown> => import(/* @vite-ignore */ file);

/**
 * Starts the page once all of its scripts are there, and leaves it as it is when they don't come.
 *
 * A deploy takes up to a minute to reach every server of Cloudflare. Until then a new page can ask a server for a script that only the
 * new version has. Chrome gets it on a later try. Safari doesn't ask again for a script that another one needs, so there the
 * buttons don't work until the next page.
 */
export async function whenLoaded(start: () => void, tries = TRIES, loadOne = load): Promise<void> {
  const files = [...document.querySelectorAll<HTMLLinkElement>("link[rel=modulepreload]")].map(({ href }) => href);

  for (const wait of tries) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    const loaded = await Promise.allSettled(files.map(loadOne));

    if (loaded.every(({ status }) => status === "fulfilled")) {
      return start();
    }
  }
}
