CREATE TABLE vector_spaces (space TEXT PRIMARY KEY, family TEXT NOT NULL, model TEXT NOT NULL, dim INTEGER NOT NULL, format TEXT NOT NULL, norm TEXT NOT NULL, metric TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE passage_vectors (text_sha TEXT NOT NULL, space TEXT NOT NULL, vec BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (text_sha, space));
