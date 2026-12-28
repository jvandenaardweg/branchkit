/**
 * Stands in for the terminal behind `process.stdin`, `stdout` and `stderr`. It keeps what is written and passes on what
 * is typed. What only a real one does, such as giving the screen back, is tested in terminal.integration.test.ts.
 */
import { PassThrough, Writable } from "node:stream";

const NAMES = ["stdin", "stdout", "stderr"] as const;

type Name = (typeof NAMES)[number];

export interface FakeTty {
  /** What was written, both streams in order. */
  written(): string;
  /** Whether keys come in one by one. */
  isRaw(): boolean;
  resize(columns: number, rows: number): void;
  restore(): void;
  type(text: string): void;
}

/** `terminals`: which of the three are one; the others are a pipe or a file. */
export function fakeTty({ columns = 80, rows = 24, terminals = NAMES as readonly Name[] } = {}): FakeTty {
  let [isRaw, written] = [false, ""];

  const screen = () =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        written += chunk.toString("utf8");
        done();
      },
    });

  const streams = { stderr: screen(), stdin: new PassThrough(), stdout: screen() };

  const setRawMode = (on: boolean): void => {
    isRaw = on;
  };

  for (const name of terminals) {
    Object.assign(streams[name], { isTTY: true }, name === "stdin" ? { setRawMode } : { columns, rows });
  }

  const own = NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(process, name) as PropertyDescriptor] as const);

  for (const name of NAMES) {
    Object.defineProperty(process, name, { configurable: true, value: streams[name] });
  }

  return {
    isRaw: () => isRaw,
    resize(width, height) {
      Object.assign(streams.stdout, { columns: width, rows: height });
      streams.stdout.emit("resize");
    },
    restore() {
      for (const [name, descriptor] of own) {
        Object.defineProperty(process, name, descriptor);
      }
    },
    type: (text) => void streams.stdin.write(text),
    written: () => written,
  };
}
