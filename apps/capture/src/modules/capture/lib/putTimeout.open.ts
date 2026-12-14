// The open build's twin of putTimeout.ts: the same formula as the sync client's,
// copied here because the open build has no sync client.
export function putTimeoutMs(sizeBytes: number): number {
  return 30_000 + Math.ceil(sizeBytes / 50_000) * 1000;
}
