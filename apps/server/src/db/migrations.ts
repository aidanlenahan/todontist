/**
 * Append-only list of migrations. Never edit a shipped migration; add a new one.
 * Applied in order inside a transaction; progress is tracked with PRAGMA user_version.
 */
export const MIGRATIONS: string[] = [
  /* 1: initial schema */ `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT,
    description TEXT NOT NULL DEFAULT '',
    parent_id TEXT,
    order_key TEXT NOT NULL,
    is_inbox INTEGER NOT NULL DEFAULT 0,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    is_collapsed INTEGER NOT NULL DEFAULT 0,
    view_style TEXT NOT NULL DEFAULT 'list',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX projects_owner_seq ON projects(owner_id, seq);
  CREATE INDEX projects_parent ON projects(parent_id);

  CREATE TABLE sections (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    order_key TEXT NOT NULL,
    is_collapsed INTEGER NOT NULL DEFAULT 0,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX sections_owner_seq ON sections(owner_id, seq);
  CREATE INDEX sections_project ON sections(project_id);

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    project_id TEXT NOT NULL,
    section_id TEXT,
    parent_id TEXT,
    content TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    order_key TEXT NOT NULL,
    day_order_key TEXT,
    priority INTEGER NOT NULL DEFAULT 4,
    labels TEXT NOT NULL DEFAULT '[]',
    due TEXT,
    deadline TEXT,
    duration TEXT,
    is_collapsed INTEGER NOT NULL DEFAULT 0,
    checked INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX tasks_owner_seq ON tasks(owner_id, seq);
  CREATE INDEX tasks_project ON tasks(project_id, checked);
  CREATE INDEX tasks_parent ON tasks(parent_id);
  CREATE INDEX tasks_section ON tasks(section_id);

  CREATE TABLE labels (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    order_key TEXT NOT NULL,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX labels_owner_seq ON labels(owner_id, seq);
  CREATE UNIQUE INDEX labels_owner_name ON labels(owner_id, name COLLATE NOCASE) WHERE deleted_at IS NULL;

  CREATE TABLE filters (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    query TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    order_key TEXT NOT NULL,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX filters_owner_seq ON filters(owner_id, seq);

  CREATE TABLE reminders (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    task_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('absolute', 'relative')),
    due TEXT,
    minute_offset INTEGER,
    is_urgent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX reminders_owner_seq ON reminders(owner_id, seq);
  CREATE INDEX reminders_task ON reminders(task_id);

  CREATE TABLE comments (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    task_id TEXT,
    project_id TEXT,
    content TEXT NOT NULL DEFAULT '',
    attachment TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE INDEX comments_owner_seq ON comments(owner_id, seq);
  CREATE INDEX comments_task ON comments(task_id);

  CREATE TABLE view_options (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    view_key TEXT NOT NULL,
    options TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    seq INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX view_options_owner_key ON view_options(owner_id, view_key);
  CREATE INDEX view_options_owner_seq ON view_options(owner_id, seq);

  CREATE TABLE settings (
    owner_id TEXT PRIMARY KEY REFERENCES users(id),
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    seq INTEGER NOT NULL
  );

  CREATE TABLE uploads (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    file_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE completed_occurrences (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    task_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    section_id TEXT,
    content TEXT NOT NULL,
    due_date TEXT,
    completed_at TEXT NOT NULL
  );
  CREATE INDEX completed_owner_time ON completed_occurrences(owner_id, completed_at);
  CREATE INDEX completed_task ON completed_occurrences(task_id);

  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL REFERENCES users(id),
    object_type TEXT NOT NULL,
    object_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    parent_project_id TEXT,
    parent_task_id TEXT,
    extra_data TEXT,
    event_date TEXT NOT NULL
  );
  CREATE INDEX activity_owner_date ON activity(owner_id, event_date);
  CREATE INDEX activity_object ON activity(object_type, object_id);

  CREATE TABLE processed_commands (
    uuid TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );

  CREATE TABLE temp_ids (
    temp_id TEXT PRIMARY KEY,
    real_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  /* 2: notifications */ `
  CREATE TABLE push_subscriptions (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    device TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    last_error TEXT
  );

  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL,
    key TEXT NOT NULL UNIQUE,
    task_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    urgent INTEGER NOT NULL DEFAULT 0,
    fire_at TEXT NOT NULL,
    sent_at TEXT,
    channels TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX notifications_owner_fire ON notifications(owner_id, fire_at);
  CREATE INDEX notifications_pending ON notifications(sent_at) WHERE sent_at IS NULL;
  `,
  /* 3: full-text search over tasks (used for completed and archived tasks) */ `
  CREATE VIRTUAL TABLE tasks_fts USING fts5(
    content, description,
    content='tasks', content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER tasks_fts_ai AFTER INSERT ON tasks BEGIN
    INSERT INTO tasks_fts(rowid, content, description) VALUES (new.rowid, new.content, new.description);
  END;
  CREATE TRIGGER tasks_fts_ad AFTER DELETE ON tasks BEGIN
    INSERT INTO tasks_fts(tasks_fts, rowid, content, description) VALUES ('delete', old.rowid, old.content, old.description);
  END;
  CREATE TRIGGER tasks_fts_au AFTER UPDATE OF content, description ON tasks BEGIN
    INSERT INTO tasks_fts(tasks_fts, rowid, content, description) VALUES ('delete', old.rowid, old.content, old.description);
    INSERT INTO tasks_fts(rowid, content, description) VALUES (new.rowid, new.content, new.description);
  END;
  INSERT INTO tasks_fts(tasks_fts) VALUES ('rebuild');
  `,
  /* 4: personal API tokens (only a hash is kept) */ `
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );
  `,
  /* 5: integrations — calendar feeds and email-in addresses, webhooks, import id map */ `
  CREATE TABLE feed_tokens (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('ical', 'email')),
    project_id TEXT,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );
  CREATE UNIQUE INDEX feed_tokens_scope ON feed_tokens (owner_id, kind, IFNULL(project_id, ''));
  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    last_at TEXT,
    last_status INTEGER,
    last_error TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    cursor INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE import_map (
    owner_id TEXT NOT NULL,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    source_id TEXT NOT NULL,
    local_id TEXT NOT NULL,
    PRIMARY KEY (owner_id, source, kind, source_id)
  );
  `,
  /* 6: error reports from browsers (newest 200 kept) */ `
  CREATE TABLE client_errors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL,
    at TEXT NOT NULL,
    message TEXT NOT NULL,
    stack TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX client_errors_owner ON client_errors(owner_id, id);
  `,
  /* 7: speed with many tasks — the end of a list (new task position) is one index lookup */ `
  CREATE INDEX tasks_siblings ON tasks(project_id, section_id, parent_id, order_key);
  `,
  /* 8: a one-off snapshot of stats kept by another app (e.g. karma when moving over) */ `
  CREATE TABLE imported_stats (
    owner_id TEXT NOT NULL,
    source TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (owner_id, source)
  );
  `,
];
