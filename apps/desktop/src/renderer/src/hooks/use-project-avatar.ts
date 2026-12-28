import { useState } from "react";

import { useIpcResult } from "./use-ipc-result";

// Module-level cache so re-rendering or remounting the sidebar (e.g. navigating between
// screens) neither re-flashes avatars nor re-hits IPC. Keyed by projectId; the value is
// the data URI or null (no GitHub remote / unfetchable → monogram fallback). Main also
// caches, so this is purely to keep the UI stable.
const cache = new Map<string, string | null>();

/** A project's GitHub avatar as a `data:` URI, or null while loading / when unavailable. */
export function useProjectAvatar(projectId: string): string | null {
  const [avatar, setAvatar] = useState<string | null>(() => cache.get(projectId) ?? null);

  useIpcResult(
    // A miss fills the cache even when superseded, so the next mount of this project skips IPC.
    () =>
      cache.has(projectId)
        ? Promise.resolve(cache.get(projectId) ?? null)
        : window.api.projects.avatar(projectId).then((uri) => {
            cache.set(projectId, uri);

            return uri;
          }),
    setAvatar,
    () => {},
    [projectId]
  );

  return avatar;
}
