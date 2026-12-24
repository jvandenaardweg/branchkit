import { createFileRoute } from "@tanstack/react-router";

import { WorktreeCover } from "../guides/cover";
import { GUIDES } from "../guides/guides";
import { guideHead } from "../guides/head";
import { GuidePage } from "../guides/page";
import * as text from "../guides/postgres-database-per-git-worktree.mdx";

export const Route = createFileRoute("/guides_/postgres-database-per-git-worktree")({
  head: () => guideHead(GUIDES.worktrees),
  component: () => <GuidePage guide={GUIDES.worktrees} cover={<WorktreeCover />} text={text} />,
});
