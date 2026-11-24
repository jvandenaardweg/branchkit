import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@branchkit/ui/components/input-group";
import { LabeledField } from "@branchkit/ui/components/labeled-field";

import { useCopiedFlash } from "../hooks/use-copied-flash";
import { CheckIcon, CopyIcon } from "./icons";

export function ConnectionField({ value }: { value: string }) {
  const { copied, copy } = useCopiedFlash();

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
          <InputGroupButton aria-label="Copy connection string" onClick={() => copy(value)}>
            {copied ? <CheckIcon className="size-4 text-green" /> : <CopyIcon className="size-4" />}
            {copied ? "copied" : "copy"}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </LabeledField>
  );
}
