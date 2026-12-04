# Google Health API v4 collection reference

Reference checked 2026-12-04: [migration](https://developers.google.com/health/migration), [data types](https://developers.google.com/health/data-types), [endpoints](https://developers.google.com/health/endpoints), [scopes](https://developers.google.com/health/scopes), [rate limits](https://developers.google.com/health/rate-limits).

## Authentication and limits

Base: `https://health.googleapis.com/v4/users/me/`. OAuth authorization: `https://accounts.google.com/o/oauth2/v2/auth`; refresh/code exchange: `https://oauth2.googleapis.com/token`.

Use a **Desktop app** OAuth client, PKCE S256, loopback redirect and offline access. Configure External audience, the four scopes below and publishing status **In production** in Google Auth Platform. An unverified single-user app can remain unverified (100-user cap and consent warning); Testing refresh tokens expire after seven days. Client creation/consent publishing require the Console, not `gcloud iam oauth-clients`.

Read-only scopes, prefixed with `https://www.googleapis.com/auth/`:

- `googlehealth.activity_and_fitness.readonly`
- `googlehealth.health_metrics_and_measurements.readonly`
- `googlehealth.sleep.readonly`
- `googlehealth.settings.readonly`

The account must be linked in the Google Health mobile app. Bootstrap checks identity and granted scopes. Legacy Fitbit tokens cannot be migrated. Google access tokens last about an hour; refresh tokens do not normally rotate on every refresh.

Quota: 300 requests/minute/user, 120,000/minute/project. Google sends no Fitbit-style rate-limit headers. No in-run retries are made; transient failures defer to a future Cron tick. See [DESIGN](DESIGN.md) for gate behavior.

## Metric mapping

| Stored metric | Google data type and mapping |
| :-- | :-- |
| `heart_rate` | `heart-rate` rollUp, `windowSize: "60s"`, beatsPerMinuteAvg, UTC minute-start keys |
| `heart_rate_resting` | `daily-resting-heart-rate`, beatsPerMinute |
| `hrv_rmssd`, `hrv_deep_rmssd` | `daily-heart-rate-variability`, averageHeartRateVariabilityMilliseconds / deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds |
| `breathing_rate` | `daily-respiratory-rate`, breathsPerMinute |
| `spo2` | `daily-oxygen-saturation`, averagePercentage; meta lowerBound/upperBound from confidence bounds |
| `skin_temperature_relative` | `daily-sleep-temperature-derivations`, nightlyTemperatureCelsius − baselineTemperatureCelsius; omit without baseline |
| `cardio_score` | `daily-vo2-max`, numeric vo2Max |
| `steps`, `distance`, `floors`, `calories` | dailyRollUp on steps, distance, floors, total-calories; millimeters → meters; includes basal calories |
| `azm_fat_burn`, `azm_cardio`, `azm_peak`, `azm_total` | active-zone-minutes dailyRollUp; sumInFatBurnHeartZone / sumInCardioHeartZone / sumInPeakHeartZone and their sum |
| `sleep_duration`, `sleep_start`, `sleep_end`, `sleep_efficiency` | Processed main sleep session, keyed by interval.civilEndTime.date; duration minutesInSleepPeriod × 60; efficiency minutesAsleep / minutesInSleepPeriod × 100 |
| Sleep stage meta | AWAKE/RESTLESS → wake; LIGHT/ASLEEP → light; DEEP → deep; REM → rem; unknown stages omitted |
| `weight`, `body_fat`, `bmi` | Latest daily weight (grams → kg), body-fat percentage; BMI from weight and latest available height (mm → m) |
| Devices | pairedDevices: last path component as ID, deviceType, batteryLevel, lastSyncTime; replace whole set |

List responses use dataPoints with typed camelCase payload keys. Rollups use rollupDataPoints. int64 JSON values are strings and are validated before conversion. Omitted values on unworn days do not become zero. Sleep is filtered by civil **end** time to preserve historic local wake-up keys.

## Differences that cannot be carried over unchanged

- The three `fitbit_api_rate_limit_*` gauges cannot be generated from Google responses. The serving-layer cutover removes them; the old D1 table is history only.
- Sleep efficiency is derived rather than Fitbit's reported value.
- Relative skin temperature is nightly minus baseline; its definition may differ from Fitbit's relative value.
- Cardio score becomes exact daily VO2 max, not the midpoint of a Fitbit range.
- SpO2 meta `lowerBound`/`upperBound` are confidence bounds, not the old `min`/`max` extrema.
- BMI is omitted without height. Sleep score has never been ingested and remains absent.

Record the actual first successful Google collection timestamp during operator cutover; **no production cutover has been performed by this implementation**. Preserve that timestamp with operational verification so definition changes can be interpreted on charts.

## History and backfill limits

Google imposes no history-age limit, but available history depends on what migrated from Fitbit and device sync. Rollup spans are capped at 14 days for heart-rate, total-calories, active-minutes and calories-in-heart-rate-zone, 90 days for other types. One-day requests avoid these limits. List page sizes are at most 10,000 (sleep: 25). A next-page token is currently treated as an incomplete transient response instead of silently dropping pages.

Gap backfill from 2026-11-02 and idempotent archive merging are a separate implementation step. Do not replay old intraday rows through the append-only archive sweep before that change. Dates before the gap must remain untouched. Google SpO2 minute data is filtered more strictly than Fitbit; this monitor uses daily SpO2 only.

Google Health webhooks require subscriber IAM and verification; this implementation deliberately uses Cron only. There is no subscriber setup or inbound webhook secret.
