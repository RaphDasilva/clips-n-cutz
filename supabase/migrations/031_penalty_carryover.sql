-- ============================================================
-- 031_penalty_carryover.sql
-- Clips N'Cutz Salon CRM — Carry unpaid penalties forward
-- Built by LVD Labs · lvdlabs.io
-- ============================================================
-- When a week's penalties are bigger than what the staff member
-- earned that week, the payout can only take what was earned.
-- The rest used to disappear. Now, when the owner marks that week
-- paid, the leftover is added as a manual penalty in the next
-- unpaid week, with the reason "Carried over …".
--
-- carried_from_payout_id links that penalty to the payout that
-- created it. ON DELETE CASCADE: if the owner unmarks the payout,
-- the carried penalty is removed automatically.
-- ============================================================

ALTER TABLE manual_penalties
  ADD COLUMN IF NOT EXISTS carried_from_payout_id UUID
    REFERENCES staff_payouts(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_manual_penalties_carried
  ON manual_penalties(carried_from_payout_id);
