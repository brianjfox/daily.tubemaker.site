-- Pictures the app makes or keeps: the owner's background and one picture per scene. A D1 row holds
-- at most about 2 MB, so each image is stored in pieces of base64 text (about 1 MB each).
CREATE TABLE images (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  pieces INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX images_by_kind ON images (kind, created_at);

CREATE TABLE image_chunks (
  image_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (image_id, idx)
);
