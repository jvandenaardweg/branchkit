import { version } from "../../../cli/package.json";
import { REPO } from "../home/commands";

/** The version is the one of the CLI in this repo when the website was built, so a release needs a deploy of the website too. */
export const FACTS: { name: string; value: string; url?: string }[] = [
  { name: "License", value: "Apache-2.0", url: `${REPO}/blob/main/LICENSE` },
  { name: "Runs on", value: "macOS and Linux" },
  { name: "Works with", value: "Postgres 13 to 19", url: `${REPO}/blob/main/apps/cli/README.md#known-limits` },
  { name: "Newest version", value: version, url: `${REPO}/releases` },
];
