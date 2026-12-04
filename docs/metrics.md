# Prometheus metrics and collection semantics

The exporter keeps the `fitbit_` prefix for compatibility even after switching to Google Health API v4. It serves latest stored measurements only; scraping does not call Google. A 30–60 second scrape interval is reasonable, but measurement freshness depends on device sync and collection cadence, not scrape frequency.

## Measurement catalog

All emitted measurements below are gauges. Missing values are omitted rather than synthesized as zero.

| Metric | Unit | Source / labels |
| :-- | :-- | :-- |
| `fitbit_heart_rate_bpm` | bpm | Latest minute rollup average |
| `fitbit_heart_rate_resting_bpm` | bpm | Daily resting heart rate |
| `fitbit_hrv_rmssd_milliseconds` | ms | Daily HRV |
| `fitbit_hrv_deep_rmssd_milliseconds` | ms | Deep-sleep HRV |
| `fitbit_breathing_rate_per_minute` | breaths/min | Daily respiratory rate |
| `fitbit_spo2_percent` | % | Daily average oxygen saturation |
| `fitbit_skin_temperature_relative_celsius` | °C | Nightly temperature minus baseline |
| `fitbit_cardio_score` | mL/kg/min | Daily VO2 max |
| `fitbit_steps_today` | steps | Daily rollup |
| `fitbit_distance_today_meters` | m | Daily rollup, millimeters converted to meters |
| `fitbit_calories_today` | kcal | Total calories including basal metabolism |
| `fitbit_floors_today` | floors | Daily rollup |
| `fitbit_active_zone_minutes_today` | min | `zone="fat_burn\|cardio\|peak\|total"` |
| `fitbit_sleep_duration_seconds` | s | Processed main sleep period |
| `fitbit_sleep_efficiency_percent` | % | Derived asleep minutes / sleep-period minutes |
| `fitbit_sleep_stage_seconds` | s | `stage="rem\|light\|deep\|wake"` |
| `fitbit_sleep_start_timestamp_seconds` | Unix seconds | Main sleep start |
| `fitbit_sleep_end_timestamp_seconds` | Unix seconds | Main sleep end |
| `fitbit_weight_kilograms` | kg | Latest daily weight |
| `fitbit_body_fat_percent` | % | Latest daily body fat |
| `fitbit_bmi` | kg/m² | Derived weight / height² |
| `fitbit_device_battery_percent` | % | `device_id`, `device_type` |
| `fitbit_device_last_sync_timestamp_seconds` | Unix seconds | `device_id`, `device_type` |
| `fitbit_data_freshness_seconds` | s | Age of stored measurement; `metric` label |
| `fitbit_token_expires_at_timestamp_seconds` | Unix seconds | Access-token metadata (oauth_state after serving-layer cutover) |

Daily accumulation metrics are gauges because their civil-day values reset at midnight and may be revised by the provider. They must not be interpreted as monotonically increasing counters. Sleep rows retain the **local wake-up date**, not the date sleep began. Sleep score has never been collected and is not newly provided by this migration.

## Upstream cutover differences

The operator must record the first successful Google Health collection timestamp during deployment verification; implementation date is not evidence of a production cutover. Existing Fitbit history remains unchanged, but definitions on the Google side differ:

- Sleep efficiency is derived from minutesAsleep / minutesInSleepPeriod × 100, not copied from Fitbit's efficiency field.
- Relative skin temperature is nightlyTemperatureCelsius − baselineTemperatureCelsius. Omit it when baseline is absent.
- Cardio score is an exact daily VO2 max rather than a Fitbit range midpoint; do not assume a 0–100 score scale.
- SpO2 metadata keys are `lowerBound`/`upperBound`, representing confidence bounds, not old `min`/`max` extrema. The exported average retains its name/unit.
- BMI requires a height record. Without height, weight and body fat may still be present but BMI is omitted.
- Google provides no Fitbit-style rate-limit headers. `fitbit_api_rate_limit_remaining`, `fitbit_api_rate_limit_total`, and `fitbit_api_rate_limit_reset_seconds` cannot be updated from this collector and are removed by the separate serving-layer cutover. The old rate_limit_state table is not updated or deleted.

See [Google Health mapping and limits](google-health-api.md) for field-level details. Existing measurement names/labels are preserved; absence of a metric means no stored measurement, not a zero measurement.

## Schedule and health

| Schedule | Measurements | Requests per run |
| :-- | :-- | --: |
| Every 15 minutes | Today's HR and five activity sources | 6 |
| Hourly | Devices; today and yesterday's ten daily health/sleep/body sources | 21 |
| Every four hours | Archive only | 0 |

This is approximately 1,100 upstream calls/day, excluding OAuth and later gap backfill. Google quota is 300/minute/user. There is no public webhook receiver or daily fallback job. Empty successful upstream responses still mark the source healthy. Transient failures back off to future ticks; consent/permanent failures gate sources without repeated requests.

`collector_status` records the per-source collection state independently of measurement age. The serving-layer status change adds `fitbit_collector_last_success_timestamp_seconds{source}` and `fitbit_collector_up{source}` (1 only for `ok`) and uses `oauth_state` for token expiry. These display/export changes are separate from the collection implementation. Healthy collectors with old samples indicate delayed upstream/device sync; failed or overdue collectors indicate unavailability. Device last-sync time helps distinguish these cases.

## Retention and interpretation

D1 retains daily summaries indefinitely and intraday samples for seven days. R2 archives preserve UTC-day JSONL history. Heart-rate keys are UTC minute starts, daily keys use USER_TIMEZONE, and sleep keys use wake-up civil date. Per-source retries and repeated polling do not create duplicate D1 records. Historical gap replay and idempotent archive merging are implemented separately; see the README's backfilling section before replaying data.

Useful alerts include heart-rate sample age (`fitbit_data_freshness_seconds{metric="heart_rate"} > 3600`), collector up=0 after serving-layer cutover, and device battery below 20%. Consider sync behavior before treating old measurements as an upstream failure. Physiological alerts require individual judgment; this service is not a medical device. Do not expose stage timelines or GPS as high-cardinality Prometheus labels.
