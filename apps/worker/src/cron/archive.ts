import { selectIntradayOlderThan } from "../db/vitals";
import type { Env } from "../types";

export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
type ArchiveSample = {
  readonly timestamp: string;
  readonly metricType: string;
  readonly value: number;
};

// Shared by the retention sweep and historical HR ingestion. Existing keys win:
// replaying a sample must not rewrite a measurement already in the archive.
export async function mergeArchive(
  bucket: R2Bucket,
  samples: ReadonlyArray<ArchiveSample>,
): Promise<void> {
  const grouped = new Map<string, ArchiveSample[]>();
  for (const sample of samples) {
    const day = sample.timestamp.slice(0, 10);
    const rows = grouped.get(day) ?? [];
    rows.push(sample);
    grouped.set(day, rows);
  }
  for (const [day, incoming] of grouped) {
    const key = `archive/${day}.jsonl`;
    const existing = await bucket.get(key);
    const rows = new Map<string, ArchiveSample>();
    for (const row of incoming) rows.set(`${row.metricType}/${row.timestamp}`, row);
    if (existing) {
      for (const line of (await existing.text()).split("\n")) {
        if (!line.trim()) continue;
        const row = JSON.parse(line) as ArchiveSample;
        rows.set(`${row.metricType}/${row.timestamp}`, row);
      }
    }
    const sorted = [...rows.values()].sort(
      (a, b) => a.timestamp.localeCompare(b.timestamp) || a.metricType.localeCompare(b.metricType),
    );
    const written = await bucket.put(
      key,
      `${sorted.map((row) => JSON.stringify(row)).join("\n")}\n`,
      {
        httpMetadata: { contentType: "application/jsonl" },
        onlyIf: existing ? { etagMatches: existing.etag } : { etagDoesNotMatch: "*" },
      },
    );
    // The sweep and backfill can overlap. A stale read must never overwrite a
    // concurrent merge; leave D1 intact and let a later cron try again.
    if (!written) throw new Error("Archive changed during merge");
  }
}

export async function runArchive(env: Env): Promise<void> {
  const cutoffIso = new Date(Date.now() - RETENTION_MS).toISOString();
  const rows = await selectIntradayOlderThan(env.DB, cutoffIso, 3);
  if (rows.length === 0) return;
  await mergeArchive(env.ARCHIVE, rows);
  // A collector can insert expired rows while R2 is being written. Delete only
  // persisted snapshot keys, not their whole day, so those late rows survive.
  const batchSize = 100;
  const statement = env.DB.prepare("DELETE FROM vitals WHERE metric_type = ? AND timestamp = ?");
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    await env.DB.batch(
      rows
        .slice(offset, offset + batchSize)
        .map((row) => statement.bind(row.metricType, row.timestamp)),
    );
  }
}
