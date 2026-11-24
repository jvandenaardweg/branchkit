import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@branchkit/ui/components/input-group";
import { LabeledField } from "@branchkit/ui/components/labeled-field";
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
    <LabeledField className="gap-1" label={<span className="font-normal text-muted-foreground text-xs">Connection string</span>}>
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
    </LabeledField>
  );
}
