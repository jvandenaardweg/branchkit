import { useEffect, useState } from "react";

import { copyText, say } from "../home/copy";

/** Copies a text, says if that worked, and tells a screen reader. `result` is there for two seconds after it. */
export function useCopy(failed = "Copying did not work.") {
  const [result, setResult] = useState<{ ok: boolean; done: string }>();

  useEffect(() => {
    const timer = setTimeout(() => setResult(undefined), 2000);

    return () => clearTimeout(timer);
  }, [result]);

  const copy = async (text: string | Promise<string>, done = "Copied") => {
    const ok = await copyText(text);

    setResult({ ok, done });
    say(ok ? `${done}.` : failed);

    return ok;
  };

  return { result, copy };
}
