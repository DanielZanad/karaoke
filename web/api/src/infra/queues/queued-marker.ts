/**
 * A key written in the same MULTI as each stream entry. Redis loses both
 * together (emptied, volume replaced, crash before the AOF sync), so a
 * missing marker for a job the database still calls queued means the entry
 * is gone and the job must be sent again. Kept 30 days: a job waiting longer
 * is sent once more, which the workers drop as obsolete if it finished.
 */
export const QUEUED_MARKER_TTL_SECONDS = 30 * 24 * 3600;

export function queuedMarkerKey(
  stream: string,
  jobId: string,
  attempt: number,
): string {
  return `${stream}:queued:${jobId}:${attempt}`;
}
