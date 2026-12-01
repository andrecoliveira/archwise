/*
 * The revision timeline (Phase 7c, spec 2026-11-30 sandbox §6): `/api/v1/revisions`, newest
 * first, each labelled by the server from its scan record. Read-only.
 */

export interface TimelineEntry {
  readonly id: string;
  readonly parentRevisionId: string | null;
  readonly createdAt: string;
  readonly current: boolean;
  readonly label: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function isTimelineEntry(value: unknown): value is TimelineEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    (value.parentRevisionId === null || typeof value.parentRevisionId === 'string') &&
    typeof value.createdAt === 'string' &&
    typeof value.current === 'boolean' &&
    typeof value.label === 'string'
  );
}

/** The timeline, or an empty list (no store, an older server, or an error). */
export async function fetchTimeline(signal?: AbortSignal): Promise<readonly TimelineEntry[]> {
  try {
    const response = await fetch('/api/v1/revisions', {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(body) || !Array.isArray(body.revisions)) return [];
    return body.revisions.filter(isTimelineEntry);
  } catch {
    return [];
  }
}

/** "30 Nov, 14:02 · 1 added · reanalyzed 1 of 7" for the chip's history list. */
export function timelineLine(entry: TimelineEntry, locale?: string): string {
  const when = new Date(entry.createdAt).toLocaleString(locale ?? 'en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${when} · ${entry.label}${entry.current ? ' (current)' : ''}`;
}
