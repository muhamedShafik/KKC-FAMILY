-- ============================================================
-- KKKC Family Website: Birth Order & Sort Order Migration
-- Run this in your Supabase SQL Editor
-- ============================================================

ALTER TABLE family_members
  ADD COLUMN IF NOT EXISTS birth_order INTEGER,
  ADD COLUMN IF NOT EXISTS sort_order INTEGER;

-- Helpful indexes for sorting members and sibling birth order
CREATE INDEX IF NOT EXISTS idx_family_members_sort_order
  ON family_members (sort_order ASC NULLS LAST, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_family_members_birth_order
  ON family_members (birth_order ASC NULLS LAST, dob ASC NULLS LAST);
