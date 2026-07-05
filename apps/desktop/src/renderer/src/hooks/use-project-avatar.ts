import { useEffect, useState } from "react";

// Module-level cache so re-rendering or remounting the sidebar (e.g. navigating between
// screens) neither re-flashes avatars nor re-hits IPC. Keyed by projectId; the value is
// the data URI or null (no GitHub remote / unfetchable → monogram fallback). Main also
// caches, so this is purely to keep the UI stable.
const cache = new Map<string, string | null>();

/** A project's GitHub avatar as a `data:` URI, or null while loading / when unavailable. */
export function useProjectAvatar(projectId: string): string | null {
  const [avatar, setAvatar] = useState<string | null>(() => cache.get(projectId) ?? null);

  useEffect(() => {
    if (cache.has(projectId)) {
      setAvatar(cache.get(projectId) ?? null);
      return;
    }
    let active = true;
    window.api.projects
      .avatar(projectId)
      .then((uri) => {
        cache.set(projectId, uri);
        if (active) {
          setAvatar(uri);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId]);

  return avatar;
}
