CREATE INDEX IF NOT EXISTS idx_players_name_nocase_match ON players(name COLLATE NOCASE, match_id);
CREATE INDEX IF NOT EXISTS idx_timelines_match_name_nocase ON timelines(match_id, uploader_name COLLATE NOCASE);
