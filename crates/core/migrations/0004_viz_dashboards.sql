-- Dashboards made in Simple Viz and published here (docs/SIMPLE_SUITE_LINK.md, the core's DASHBOARD_PACKAGE.md).
-- Simple Budget shows them itself; Simple Viz isn't needed to view them.

-- The current revision of each. body is the .simpleviz package, checked before it's kept; it never holds data rows.
CREATE TABLE viz_dashboard (
  id TEXT PRIMARY KEY,                -- the package id: republishing updates the same dashboard
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  section TEXT,                       -- a page it's also shown on (placement), or NULL
  home INTEGER NOT NULL DEFAULT 0,    -- shown instead of Overview (one at most)
  user_state TEXT,                    -- the viewer's filter choices, kept when it's republished
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  saved_by TEXT NOT NULL,             -- the app that saved this revision (Simple Viz, Simple Budget)
  deleted_at TEXT
);

-- Earlier revisions, for history and restore (the latest 50 of each dashboard are kept).
CREATE TABLE viz_dashboard_rev (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  PRIMARY KEY (id, revision)
);
