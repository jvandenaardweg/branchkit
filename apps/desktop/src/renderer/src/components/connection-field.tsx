import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@pg-worktrees/ui/components/input-group";
import { useState } from "react";

import { copyText } from "../lib/copy-text";
import { CheckIcon, CopyIcon } from "./icons";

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
      <span className="text-muted-foreground text-xs">connection string</span>
      <InputGroup>
        <InputGroupInput
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          spellCheck={false}
          value={value}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton aria-label="Copy connection string" onClick={copy}>
            {copied ? <CheckIcon className="size-4 text-green" /> : <CopyIcon className="size-4" />}
            {copied ? "copied" : "copy"}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
