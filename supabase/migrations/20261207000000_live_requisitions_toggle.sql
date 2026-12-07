-- ============================================================
-- Per-Event On/Off Toggle for Online Live Store Requisitions (HOD Portal)
-- ============================================================
-- Defaults to false so editions running manual store requisitions
-- (e.g., Congress 2026) hide the online requisition flow from HODs
-- until explicitly enabled by a Super Admin in Settings -> Events & Windows.
-- Historical non-current events with during_event requests are backfilled
-- to true so historical records stay intact.

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS live_requisitions_enabled boolean NOT NULL DEFAULT false;

UPDATE public.events e
SET live_requisitions_enabled = true
WHERE COALESCE(e.is_current, false) = false
  AND EXISTS (
    SELECT 1
    FROM public.store_requests sr
    WHERE sr.event_id = e.id
      AND COALESCE(sr.request_type, 'during_event') = 'during_event'
  );
