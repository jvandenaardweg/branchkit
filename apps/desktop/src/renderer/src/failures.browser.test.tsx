/**
 * Presses everything on every screen, to find out which calls to the main process that makes. Then lets each of those calls fail, and
 * looks for the error on the screen. So a new button is in here by itself, and so is a new method: one that nothing here calls fails too.
 */
import { afterEach, expect, it, vi } from "vitest";

import { fakeApi } from "./testing/fake-api";
import { closeScreen, controls, openScreen, press, SCREENS, watchedApi } from "./testing/screens";

import "./styles/globals.css";

/** Methods that can fail without a word, and why. */
const SILENT = new Map([
  ["backupBehindMain", "the restore itself warns too, in the log of the action"],
  ["projects.avatar", "the project has a letter then"],
  ["projects.previewInjection", "the text below the setting says what the rules are then"],
  ["runAction button Continue", "the first snapshot is made in the background, and the project's screen says what became of it"],
  ["topology.refresh", "a server that can't be reached is in the next graph"],
]);

/** Methods that nothing on these screens calls, and why. */
const NOT_CALLED = new Map([
  ["cancelAction", "only while an action runs"],
  ["update.check", "only when there is no update"],
  ["update.install", "only once the update is downloaded"],
]);

/** One way to a call: the screen, and what to press there. */
interface Way {
  method: string;
  path: string[];
  screen: string;
}

const METHODS = Object.entries(fakeApi()).flatMap(([name, value]) =>
  typeof value === "object" ? Object.keys(value).map((key) => `${name}.${key}`) : typeof value === "function" ? [name] : []
);

const routeOf = (screen: string): string => screen.split("?")[0];
const lastOf = ({ path, screen }: Pick<Way, "path" | "screen">): string => path.at(-1) ?? routeOf(screen);

afterEach(closeScreen);

/** Every way to every call, going on with what a press brings up: a menu, a dialog, the next step. Another address is another screen. */
async function findWays(): Promise<Way[]> {
  const ways = new Map<string, Way>();
  const seen = new Set<string>();

  const visit = async (screen: string, path: string[]): Promise<void> => {
    const called = new Set<string>();
    let before = new Set<string>();

    const api = watchedApi((method, answer) => {
      called.add(method);

      return answer();
    });

    await openScreen(screen, api);
    const address = location.hash;

    for (const name of path) {
      before = new Set(controls().keys());
      called.clear();
      await press(name);
    }

    for (const method of called) {
      const way = { method, path, screen };

      ways.set(`${method} ${lastOf(way)}`, ways.get(`${method} ${lastOf(way)}`) ?? way);
    }

    expect(document.body.textContent, [screen, ...path].join(" > ")).not.toMatch(SAYS_SO);
    const next = location.hash === address && path.length < 4 ? [...controls().keys()].filter((name) => !before.has(name)) : [];

    closeScreen();

    for (const name of next) {
      // One other option than the chosen one, which its combobox has in its name, says enough about the rest.
      const isOption = name.startsWith("option ");
      const key = `${routeOf(screen)} ${isOption ? "option" : name}`;

      if (isOption && lastOf({ path, screen }).includes(name.slice(7))) {
        continue;
      }

      if (!seen.has(key) && !seen.has(`${key} ${lastOf({ path, screen })}`)) {
        seen.add(path.length === 0 ? key : `${key} ${lastOf({ path, screen })}`);
        await visit(screen, [...path, name]);
      }
    }
  };

  for (const screen of SCREENS) {
    await visit(screen, []);
  }

  return [...ways.values()];
}

/** Text that tells somebody that something went wrong. */
const SAYS_SO = /could(?:n't| not)|did not work/i;

/** Whether the app says so when `method` fails. */
async function tellsOf({ method, path, screen }: Way): Promise<boolean> {
  const error = `${method} did not work`;

  const api = watchedApi((called, answer) => {
    if (called !== method) {
      return answer();
    }

    switch (method) {
      case "runAction":
        return { cancel: () => {}, done: Promise.resolve({ code: 1, error }) };
      case "dataDiff":
        return { cancel: () => {}, done: Promise.reject(new Error(error)) };
      default:
        return Promise.reject(new Error(error));
    }
  });

  await openScreen(screen, api);

  for (const name of path) {
    await press(name);
  }

  const isTold = SAYS_SO.test(document.body.textContent);

  closeScreen();

  return isTold;
}

it("says so when a call to the main process fails", { timeout: 300_000 }, async () => {
  // Each failure is there too, hundreds of them.
  vi.spyOn(console, "error").mockReturnValue();
  const ways = (await findWays()).filter(({ method }) => !/(?:^|\.)on[A-Z]/.test(method));
  const silent: string[] = [];

  for (const way of ways) {
    if (!(SILENT.has(way.method) || SILENT.has(`${way.method} ${lastOf(way)}`) || (await tellsOf(way)))) {
      silent.push([way.method, way.screen, ...way.path].join(" > "));
    }
  }

  const called = new Set(ways.map(({ method }) => method));

  expect.soft(silent).toEqual([]);
  expect(METHODS.filter((method) => !called.has(method) && !/\.on[A-Z]/.test(method))).toEqual([...NOT_CALLED.keys()]);
});
