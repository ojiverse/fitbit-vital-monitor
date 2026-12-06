import type { DeviceRow } from "@fitbit-vital-monitor/contract";

export async function selectDevices(db: D1Database): Promise<ReadonlyArray<DeviceRow>> {
  const rows = await db
    .prepare("SELECT id, type, battery_level, last_sync_at, updated_at FROM devices")
    .all<{
      id: string;
      type: string;
      battery_level: number | null;
      last_sync_at: string;
      updated_at: string;
    }>();
  return rows.results.map((r) => ({
    id: r.id,
    type: r.type,
    batteryLevel: r.battery_level,
    lastSyncAt: r.last_sync_at,
    updatedAt: r.updated_at,
  }));
}
