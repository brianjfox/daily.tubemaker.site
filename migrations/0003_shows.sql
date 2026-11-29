-- Shows (topic profiles). Safe to run more than once: nothing is created twice, nothing is deleted,
-- and the saved keys and settings (the docs table) are not touched.
--
-- The "AI Daily" show itself is made by the app on its first start after this update, from the
-- settings as they are then (prompt, sources, avatar, voice, engine, visibility), with the fixed id
-- 'ai-daily', so it is made once however often the app or this file runs (src/shows/store.ts).
CREATE TABLE IF NOT EXISTS shows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

-- Every earlier episode belongs to the AI Daily show. Only episodes with no show yet are labelled.
UPDATE runs
SET summary = json_set(summary, '$.showId', 'ai-daily', '$.showName', 'AI Daily'),
    data = json_set(data, '$.showId', 'ai-daily', '$.showName', 'AI Daily')
WHERE json_extract(summary, '$.showId') IS NULL;
