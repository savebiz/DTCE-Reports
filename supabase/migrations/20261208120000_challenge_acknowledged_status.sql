-- ============================================================
-- Non-destructive: Allow 'acknowledged' ("Receiving Attention")
-- status on challenge_resolutions (zero existing rows modified)
-- ============================================================

ALTER TABLE public.challenge_resolutions
  DROP CONSTRAINT IF EXISTS challenge_resolutions_resolution_status_check;

ALTER TABLE public.challenge_resolutions
  ADD CONSTRAINT challenge_resolutions_resolution_status_check
  CHECK (resolution_status IN ('open', 'acknowledged', 'resolved'));
