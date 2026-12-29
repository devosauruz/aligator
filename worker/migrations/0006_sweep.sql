CREATE TABLE scheduler (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lastSweep INTEGER NOT NULL
);

CREATE INDEX alert_delivery_time ON alerts(sent) WHERE sent IS NOT NULL;
