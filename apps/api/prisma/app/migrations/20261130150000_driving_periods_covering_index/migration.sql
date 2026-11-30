-- Two read-path indexes on motive_driving_periods. IF NOT EXISTS because both
-- were built CONCURRENTLY on production on 2026-11-30 to measure them.

-- Per-driver miles reads (scorecard, safety, driver utilization): 11s to 0.1s.
CREATE INDEX IF NOT EXISTS "motive_driving_periods_clerk_org_id_date_driver_id_distance_idx" ON "motive_driving_periods"("clerk_org_id", "date", "driver_id", "distance");

-- Latest odometer for one unit page: 2.9s to under 1ms.
CREATE INDEX IF NOT EXISTS "motive_driving_periods_clerk_org_id_vin_end_time_idx" ON "motive_driving_periods"("clerk_org_id", "vin", "end_time");
