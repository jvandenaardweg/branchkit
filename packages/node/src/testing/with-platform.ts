/**
 * Run a callback with `process.platform` faked (modules under test read it per call).
 * Keeps platform-branch assertions deterministic on any host: mac dev machines and
 * linux CI both exercise BOTH branches instead of silently skipping one.
 */
export function withPlatform<T>(platform: string, fn: () => T): T {
  const original = process.platform;

  Object.defineProperty(process, "platform", { value: platform, configurable: true });

  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", { value: original, configurable: true });
  }
}
