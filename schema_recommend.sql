-- Schema definition for recommendation leaderboard caching
-- Apply with: wrangler d1 execute DB --local --file=schema_recommend.sql

CREATE TABLE IF NOT EXISTS timeline_titan_stats (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  uploader_name TEXT NOT NULL,
  titan_type TEXT NOT NULL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  damage INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  has_damage_data INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (match_id, uploader_name, titan_type)
);

CREATE TABLE IF NOT EXISTS leaderboards (
  category TEXT NOT NULL,
  rank INTEGER NOT NULL,
  player_name TEXT NOT NULL,
  value REAL NOT NULL,
  sample_size INTEGER NOT NULL,
  PRIMARY KEY (category, rank)
);

CREATE TABLE IF NOT EXISTS lb_state (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS player_match_strength (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_name TEXT NOT NULL,
  weighted_damage REAL NOT NULL DEFAULT 0,
  effective_deaths REAL NOT NULL DEFAULT 1,
  strength REAL NOT NULL DEFAULT 0,
  is_legacy INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (match_id, player_name)
);

CREATE INDEX IF NOT EXISTS idx_tts_uploader ON timeline_titan_stats(uploader_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tts_titan ON timeline_titan_stats(titan_type);
CREATE INDEX IF NOT EXISTS idx_leaderboards_category ON leaderboards(category);
CREATE INDEX IF NOT EXISTS idx_pms_player ON player_match_strength(player_name COLLATE NOCASE);
