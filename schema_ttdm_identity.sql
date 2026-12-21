-- Apply once before deploying the TTDM upload handlers. Existing rows stay unclassified.
ALTER TABLE matches ADD COLUMN ttdm_start INTEGER;
ALTER TABLE matches ADD COLUMN ttdm_roster TEXT;
ALTER TABLE matches ADD COLUMN ttdm_stats TEXT;
CREATE INDEX IF NOT EXISTS idx_ttdm_roster ON matches(ttdm_roster, ttdm_start) WHERE ttdm_roster IS NOT NULL;
