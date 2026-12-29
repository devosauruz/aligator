CREATE TABLE instance_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  preferences TEXT CHECK(preferences IS NULL OR json_valid(preferences))
);
INSERT INTO instance_settings (id) VALUES (1);
