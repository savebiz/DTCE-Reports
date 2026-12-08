-- ============================================================
-- Strictly Read-Only Oversight (Observer) Flag on Profiles
-- ============================================================
-- An oversight account keeps role = 'coordinator' so all existing
-- SELECT RLS policies work immediately, while is_read_only = true
-- blocks all mutations (approvals, reviews, delegations, edits)
-- at both the UI and API guard layers.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_read_only boolean NOT NULL DEFAULT false;
