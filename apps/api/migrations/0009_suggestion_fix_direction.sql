-- P3.5 — blueprint, "Fix a finding: same as improve one bullet, the finding's
-- fix direction is added to the prompt". Kept on the row so "Try another"
-- still fixes the same thing.
ALTER TABLE suggestions ADD COLUMN fix_direction text;
