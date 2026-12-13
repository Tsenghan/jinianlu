/**
 * Tiny URL query-state helpers (no router dependency).
 *
 * Ownership convention for query keys so independent components never clobber each other:
 * - App shell:   `tab`, `id` (open achievement), `member` (perspective), `sub` (workbench sub tab)
 * - RecordsView: keys prefixed with `r.` (e.g. `r.cat`, `r.year`, `r.q`, `r.sort`, `r.layout`)
 * - Analytics:   keys prefixed with `a.`
 *
 * Updates use history.replaceState by default (filters), or pushState when `push` is set
 * (navigation such as switching tabs / opening a record, so the browser Back button works).
 */

export const URL_STATE_EVENT = 'jinianlu:urlstate';

export function readQuery(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

export function getQueryParam(key: string): string | null {
  return readQuery().get(key);
}

/**
 * Sets / removes query params. `null`, `undefined`, `''` and the provided default values remove
 * the key to keep URLs short.
 */
export function updateQuery(
  patch: Record<string, string | number | boolean | null | undefined>,
  opts?: { push?: boolean }
): void {
  const params = readQuery();
  let changed = false;
  for (const [key, raw] of Object.entries(patch)) {
    const value = raw === null || raw === undefined || raw === '' || raw === false ? null : String(raw);
    if (value === null) {
      if (params.has(key)) {
        params.delete(key);
        changed = true;
      }
    } else if (params.get(key) !== value) {
      params.set(key, value);
      changed = true;
    }
  }
  if (!changed) return;
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  if (opts?.push) window.history.pushState(null, '', url);
  else window.history.replaceState(window.history.state, '', url);
  window.dispatchEvent(new Event(URL_STATE_EVENT));
}

/** Removes every key starting with `prefix`. */
export function clearQueryPrefix(prefix: string): void {
  const params = readQuery();
  const patch: Record<string, null> = {};
  params.forEach((_v, key) => {
    if (key.startsWith(prefix)) patch[key] = null;
  });
  updateQuery(patch);
}

/** Subscribes to back/forward navigation and programmatic updates. Returns an unsubscribe fn. */
export function onQueryChange(listener: () => void): () => void {
  window.addEventListener('popstate', listener);
  window.addEventListener(URL_STATE_EVENT, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(URL_STATE_EVENT, listener);
  };
}
