-- Apply after schema.sql and schema_recommend.sql. No historical deletes.
CREATE TABLE IF NOT EXISTS match_buffer (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  uploader_name TEXT COLLATE NOCASE NOT NULL,
  sample_detail TEXT NOT NULL, score_rank INTEGER, samples INTEGER NOT NULL,
  due INTEGER NOT NULL, PRIMARY KEY(match_id,uploader_name)
);
CREATE INDEX IF NOT EXISTS buffer_due ON match_buffer(due,match_id);
CREATE TABLE IF NOT EXISTS player_match_index (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_name TEXT COLLATE NOCASE NOT NULL, uploaded_at TEXT NOT NULL,
  PRIMARY KEY(match_id,player_name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS player_recent ON player_match_index(player_name,uploaded_at DESC,match_id DESC);
CREATE INDEX IF NOT EXISTS nick_active_by_id ON nicknames(id,player_name,nickname) WHERE nickname IS NOT NULL AND nickname <> '';
CREATE INDEX IF NOT EXISTS stats_primary_titan ON timeline_titan_stats(match_id,uploader_name COLLATE NOCASE,sample_count DESC);
CREATE TRIGGER IF NOT EXISTS history_add AFTER INSERT ON players BEGIN
  INSERT OR IGNORE INTO player_match_index SELECT NEW.match_id,NEW.name,uploaded_at FROM matches WHERE id=NEW.match_id;
END;
CREATE TRIGGER IF NOT EXISTS history_remove AFTER DELETE ON players BEGIN
  DELETE FROM player_match_index WHERE match_id=OLD.match_id AND player_name=OLD.name
    AND NOT EXISTS(SELECT 1 FROM players WHERE match_id=OLD.match_id AND name=OLD.name COLLATE NOCASE);
END;
INSERT OR IGNORE INTO player_match_index SELECT p.match_id,p.name,m.uploaded_at FROM players p JOIN matches m ON m.id=p.match_id;

CREATE TABLE IF NOT EXISTS ranking_job (
  match_id INTEGER PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  revision TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS timeline_added AFTER INSERT ON timelines BEGIN
  INSERT INTO ranking_job VALUES(NEW.match_id,hex(randomblob(12)))
    ON CONFLICT(match_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER IF NOT EXISTS timeline_changed AFTER UPDATE OF sample_detail ON timelines BEGIN
  INSERT INTO ranking_job VALUES(NEW.match_id,hex(randomblob(12)))
    ON CONFLICT(match_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TABLE IF NOT EXISTS contribution (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  category TEXT NOT NULL, player_name TEXT COLLATE NOCASE NOT NULL, amount REAL NOT NULL,
  PRIMARY KEY(match_id,category,player_name)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ranking_total (
  category TEXT NOT NULL, player_name TEXT COLLATE NOCASE NOT NULL,
  total REAL NOT NULL, games INTEGER NOT NULL,
  PRIMARY KEY(category,player_name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS rank_best ON ranking_total(category,
  (CASE WHEN category='strength:overall' THEN (total+5.0)/(games+5)
    WHEN category LIKE 'playtime:%' THEN total ELSE total/games END) DESC,player_name)
  WHERE games >= CASE WHEN category='strength:overall' THEN 5 ELSE 3 END;
CREATE TABLE IF NOT EXISTS dirty_board(category TEXT PRIMARY KEY);
-- No window over all matches. The outer match_id filter is pushed into each branch.
CREATE VIEW IF NOT EXISTS match_amounts AS
 SELECT match_id,'playtime:'||titan_type category,uploader_name player_name,sample_count*0.5 amount
 FROM timeline_titan_stats WHERE titan_type <> '_none_'
 UNION ALL
 SELECT s.match_id,'strength:overall',s.player_name,s.strength
 FROM player_match_strength s JOIN players p ON p.match_id=s.match_id AND p.name=s.player_name COLLATE NOCASE
 JOIN matches m ON m.id=s.match_id JOIN att_meta a ON a.match_id=m.id
 WHERE coalesce(m.mode,'tdm')='tdm' AND abs(a.final_score_a-a.final_score_b)<=4
 AND NOT(s.weighted_damage=0 AND p.deaths=0) AND p.damage BETWEEN 15000 AND 250000
 UNION ALL
 SELECT t.match_id,k.prefix||t.titan_type,t.uploader_name,
   CASE WHEN k.prefix='strength:' THEN s.strength WHEN p.deaths>0 THEN 1.0*p.damage/p.deaths ELSE p.damage END
 FROM timeline_titan_stats t JOIN matches m ON m.id=t.match_id JOIN att_meta a ON a.match_id=m.id
 JOIN players p ON p.match_id=t.match_id AND p.name=t.uploader_name COLLATE NOCASE
 -- Keep the match_id primary-key prefix; avoid walking all games in idx_pms_player.
 LEFT JOIN player_match_strength s ON s.match_id=t.match_id AND +s.player_name=t.uploader_name COLLATE NOCASE
 CROSS JOIN (SELECT 'strength:' prefix UNION ALL SELECT 'avg_dmg:') k
 WHERE coalesce(m.mode,'tdm')='tdm' AND abs(a.final_score_a-a.final_score_b)<=4
 AND (k.prefix='avg_dmg:' OR (s.strength IS NOT NULL AND NOT(s.weighted_damage=0 AND p.deaths=0)))
 AND t.titan_type=(SELECT x.titan_type FROM timeline_titan_stats x WHERE x.match_id=t.match_id
 AND x.uploader_name=t.uploader_name COLLATE NOCASE AND x.titan_type<>'_none_'
 ORDER BY x.sample_count DESC,x.rowid LIMIT 1);

-- Bootstrap existing derived data once. Use the admin rebuild after historical cleanup.
INSERT INTO contribution SELECT * FROM match_amounts WHERE true ON CONFLICT DO NOTHING;
INSERT INTO ranking_total SELECT category,player_name,sum(amount),count(*) FROM contribution
 GROUP BY category,player_name ON CONFLICT DO NOTHING;
INSERT OR IGNORE INTO dirty_board SELECT DISTINCT category FROM leaderboards;
INSERT OR IGNORE INTO dirty_board SELECT DISTINCT category FROM ranking_total;

CREATE TRIGGER IF NOT EXISTS contribution_add AFTER INSERT ON contribution BEGIN
  INSERT INTO ranking_total VALUES(NEW.category,NEW.player_name,NEW.amount,1)
    ON CONFLICT(category,player_name) DO UPDATE SET total=total+NEW.amount,games=games+1;
  INSERT OR IGNORE INTO dirty_board VALUES(NEW.category);
END;
CREATE TRIGGER IF NOT EXISTS contribution_remove AFTER DELETE ON contribution BEGIN
  UPDATE ranking_total SET total=total-OLD.amount,games=games-1
    WHERE category=OLD.category AND player_name=OLD.player_name;
  DELETE FROM ranking_total WHERE category=OLD.category AND player_name=OLD.player_name AND games=0;
  INSERT OR IGNORE INTO dirty_board VALUES(OLD.category);
END;


CREATE TRIGGER IF NOT EXISTS board_version_INSERT AFTER INSERT ON leaderboards BEGIN
  INSERT INTO lb_state(key,value) VALUES('lb_ver:'||substr(NEW.category,instr(NEW.category,':')+1),hex(randomblob(10)))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS board_version_UPDATE AFTER UPDATE ON leaderboards BEGIN
  INSERT INTO lb_state(key,value) VALUES('lb_ver:'||substr(NEW.category,instr(NEW.category,':')+1),hex(randomblob(10)))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS board_version_DELETE AFTER DELETE ON leaderboards BEGIN
  INSERT INTO lb_state(key,value) VALUES('lb_ver:'||substr(OLD.category,instr(OLD.category,':')+1),hex(randomblob(10)))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;
