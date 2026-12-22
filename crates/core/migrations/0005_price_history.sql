-- One live price per ticker per trading day, recorded while the app fetches quotes: the history
-- behind the Investments charts. Nothing is fetched for past days.
CREATE TABLE price (
  ticker TEXT NOT NULL,
  date TEXT NOT NULL,                 -- the day of the last trade, UTC (same day as a US session)
  price REAL NOT NULL,                -- dollars, for charts only
  PRIMARY KEY (ticker, date)
);
