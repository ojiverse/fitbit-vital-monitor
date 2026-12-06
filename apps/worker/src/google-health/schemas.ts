import { z } from "zod";

// Google Health v4 discovery reference, retrieved 2026-12-04. int64 JSON is a string.
export const int64 = z
  .string()
  .regex(/^-?\d+$/)
  .transform(Number)
  .refine(Number.isSafeInteger);
export const dateSchema = z.object({
  year: z.number().int(),
  month: z.number().int(),
  day: z.number().int(),
});
export const civilTimeSchema = z.object({
  date: dateSchema,
  time: z
    .object({
      hours: z.number().optional(),
      minutes: z.number().optional(),
      seconds: z.number().optional(),
    })
    .optional(),
});
const sampleTime = z.object({ physicalTime: z.string(), civilTime: civilTimeSchema.optional() });
export const dailyRestingHeartRateSchema = z.object({ date: dateSchema, beatsPerMinute: int64 });
export const dailyHrvSchema = z.object({
  date: dateSchema,
  averageHeartRateVariabilityMilliseconds: z.number().optional(),
  deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: z.number().optional(),
});
export const dailyRespiratoryRateSchema = z.object({
  date: dateSchema,
  breathsPerMinute: z.number(),
});
export const dailyOxygenSaturationSchema = z.object({
  date: dateSchema,
  averagePercentage: z.number(),
  lowerBoundPercentage: z.number(),
  upperBoundPercentage: z.number(),
});
export const dailySleepTemperatureSchema = z.object({
  date: dateSchema,
  nightlyTemperatureCelsius: z.number(),
  baselineTemperatureCelsius: z.number().optional(),
});
export const dailyVo2MaxSchema = z.object({ date: dateSchema, vo2Max: z.number() });
export const weightSchema = z.object({ sampleTime, weightGrams: z.number() });
export const bodyFatSchema = z.object({ sampleTime, percentage: z.number() });
export const heightSchema = z.object({ sampleTime, heightMillimeters: int64 });
export const sleepStageSchema = z.object({
  type: z.string(),
  startTime: z.string(),
  endTime: z.string(),
});
export const sleepSchema = z.object({
  interval: z
    .object({
      startTime: z.string(),
      endTime: z.string(),
      endUtcOffset: z
        .string()
        .regex(/^-?\d+(?:\.\d{1,9})?s$/)
        .transform((value) => Number(value.slice(0, -1)))
        .optional(),
      civilEndTime: civilTimeSchema.optional(),
    })
    .refine((interval) => interval.civilEndTime || interval.endUtcOffset !== undefined),
  metadata: z
    .object({
      processed: z.boolean().default(false),
      mainSleep: z.boolean().default(false),
    })
    .optional(),
  summary: z.object({ minutesAsleep: int64, minutesInSleepPeriod: int64 }).optional(),
  stages: z.array(sleepStageSchema).default([]),
});
export const heartRateRollupSchema = z.object({
  startTime: z.string(),
  endTime: z.string(),
  heartRate: z.object({ beatsPerMinuteAvg: z.number().optional() }).optional(),
});
export const activeZoneMinutesSchema = z.object({
  sumInFatBurnHeartZone: int64.optional(),
  sumInCardioHeartZone: int64.optional(),
  sumInPeakHeartZone: int64.optional(),
});
export const dailyRollupSchema = z.object({
  civilStartTime: civilTimeSchema,
  civilEndTime: civilTimeSchema,
  steps: z.object({ countSum: int64.optional() }).optional(),
  distance: z.object({ millimetersSum: int64.optional() }).optional(),
  floors: z.object({ countSum: int64.optional() }).optional(),
  totalCalories: z.object({ kcalSum: z.number().optional() }).optional(),
  activeZoneMinutes: activeZoneMinutesSchema.optional(),
});
export const devicesSchema = z.object({
  pairedDevices: z
    .array(
      z.object({
        name: z.string(),
        deviceType: z.string(),
        batteryLevel: z.number().optional(),
        lastSyncTime: z.string(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});
export function listSchema<S extends z.ZodTypeAny>(key: string, schema: S) {
  return z.object({
    dataPoints: z.array(z.object({ [key]: schema })).default([]),
    nextPageToken: z.string().optional(),
  });
}
export function rollupSchema<S extends z.ZodTypeAny>(schema: S) {
  return z.object({
    rollupDataPoints: z.array(schema).default([]),
    nextPageToken: z.string().optional(),
  });
}
