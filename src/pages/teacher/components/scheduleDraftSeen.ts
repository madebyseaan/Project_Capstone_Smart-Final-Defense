/**
 * Local "seen" memory for proposed schedules.
 *
 * The ATLAS draft marker (`runId:draftVersion`) is the cache validator, so it
 * is also the cleanest "has the teacher opened this proposal?" key. Stored per
 * school year + term in localStorage; a storage failure only costs the dot.
 */
const PREFIX = "smart.schedule.proposedSeen.v1";

function storageKey(schoolYear: string | null, termIndex: number | null): string | null {
  if (!schoolYear || termIndex == null) return null;
  return `${PREFIX}:${schoolYear}:${termIndex}`;
}

export function readSeenMarker(schoolYear: string | null, termIndex: number | null): string | null {
  const key = storageKey(schoolYear, termIndex);
  if (!key) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function markProposalSeen(
  schoolYear: string | null,
  termIndex: number | null,
  marker: string | null,
): void {
  const key = storageKey(schoolYear, termIndex);
  if (!key || !marker) return;
  try {
    window.localStorage.setItem(key, marker);
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
