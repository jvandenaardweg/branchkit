import { useState } from "react";
import { copyText } from "../lib/copy-text";
import { CheckIcon, CopyIcon } from "./icons";
import { Input, InputGroup } from "./ui/input";

export function ConnectionField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted text-xs">connection string</span>
      <InputGroup>
        <Input onFocus={(event) => event.currentTarget.select()} readOnly value={value} variant="bare" />
        <button
          aria-label="Copy connection string"
          className="flex shrink-0 items-center gap-1 border-line border-l px-2 text-muted text-xs hover:bg-panel-2 hover:text-text"
          onClick={copy}
          type="button"
        >
          {copied ? <CheckIcon className="size-4 text-green" /> : <CopyIcon className="size-4" />}
          {copied ? "copied" : "copy"}
        </button>
      </InputGroup>
    </div>
  );
}
