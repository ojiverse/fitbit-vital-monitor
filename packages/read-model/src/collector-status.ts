import type { CollectorStatus } from "@fitbit-vital-monitor/contract";

export async function listCollectorStatus(db: D1Database): Promise<CollectorStatus[]> {
  return (await db.prepare("SELECT * FROM collector_status ORDER BY source").all<CollectorStatus>())
    .results;
}
