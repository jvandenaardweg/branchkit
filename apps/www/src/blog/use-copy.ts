import { useEffect, useState } from "react";

import { copyText, say } from "../home/copy";

/** Copies a text, and tells a screen reader how that went. `result` is there for two seconds after it. */
export function useCopy(failed = "Copying did not work.") {
  const [result, setResult] = useState<{ ok: boolean; done: string }>();
  useEffect(() => {
    const timer = setTimeout(() => setResult(undefined), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  const copy = async (text: string, done = "Copied") => {
    const ok = await copyText(text);
    setResult({ ok, done });
    say(ok ? `${done}.` : failed);
  };
  return { result, copy };
}
