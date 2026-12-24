"""SQLite: mỗi thao tác mở một kết nối ngắn, an toàn khi dùng từ nhiều luồng."""
import sqlite3
from contextlib import contextmanager
from pathlib import Path

# Chỉ thêm vào cuối danh sách, không sửa mục cũ: PRAGMA user_version nhớ mục đã chạy.
MIGRATIONS = [
    """
    CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        aspect_ratio TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE assets (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('presenter', 'house', 'reference')),
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        metadata TEXT,
        created_at TEXT NOT NULL
    );
    CREATE INDEX assets_by_project ON assets(project_id, role, created_at);
    -- Mỗi dự án chỉ có một video người dẫn và một video mẫu.
    CREATE UNIQUE INDEX one_presenter_one_reference
        ON assets(project_id, role) WHERE role IN ('presenter', 'reference');
    """,
    """
    CREATE TABLE styles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        source_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
        stage TEXT NOT NULL DEFAULT '',
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        dna TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    ALTER TABLE projects ADD COLUMN style_id TEXT REFERENCES styles(id) ON DELETE SET NULL;
    """,
    """
    -- Phân tích nội dung: lời dẫn cho video người dẫn, danh sách cảnh cho clip căn nhà.
    ALTER TABLE assets ADD COLUMN content_status TEXT CHECK (content_status IN ('queued', 'processing', 'ready', 'failed'));
    ALTER TABLE assets ADD COLUMN content_stage TEXT NOT NULL DEFAULT '';
    ALTER TABLE assets ADD COLUMN content_progress REAL NOT NULL DEFAULT 0;
    ALTER TABLE assets ADD COLUMN content_error TEXT;
    ALTER TABLE assets ADD COLUMN content TEXT;
    ALTER TABLE projects ADD COLUMN speech_model TEXT NOT NULL DEFAULT 'accurate';
    -- Lựa chọn cảnh của người dùng cho từng câu; phần còn lại luôn được tính lại từ lời dẫn và nhãn cảnh.
    ALTER TABLE projects ADD COLUMN scene_choices TEXT NOT NULL DEFAULT '{}';
    """,
    """
    -- Mỗi lần sửa timeline là một phiên bản mới; hoàn tác chỉ dời con trỏ projects.timeline_version.
    CREATE TABLE timelines (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        label TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, version)
    );
    ALTER TABLE projects ADD COLUMN timeline_version INTEGER;
    -- Việc nặng của timeline: dựng từ kịch bản, bản xem nhanh, bản xuất. payload là đầu vào tại lúc bấm.
    CREATE TABLE renders (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('build', 'preview', 'export')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
        stage TEXT NOT NULL DEFAULT '',
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        payload TEXT NOT NULL,
        version INTEGER,
        size_bytes INTEGER,
        created_at TEXT NOT NULL
    );
    CREATE INDEX renders_by_project ON renders(project_id, created_at);
    """,
    """
    CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'app')),
        text TEXT NOT NULL,
        -- done: đã làm; pending: chờ xác nhận; refused: không làm; dropped: người dùng bỏ qua hoặc đã quá cũ.
        status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'pending', 'refused', 'dropped')),
        commands TEXT,
        version INTEGER,
        selected TEXT,
        created_at TEXT NOT NULL
    );
    CREATE INDEX messages_by_project ON messages(project_id, id);
    """,
]


class Database:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as c:
            c.execute("PRAGMA journal_mode = WAL")
            version = c.execute("PRAGMA user_version").fetchone()[0]
        for number, script in enumerate(MIGRATIONS[version:], start=version + 1):
            with self.connect() as c:
                c.executescript(f"BEGIN; {script}; PRAGMA user_version = {number}; COMMIT;")

    @contextmanager
    def connect(self):
        c = sqlite3.connect(self.path, timeout=15)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys = ON")
        try:
            with c:
                yield c
        finally:
            c.close()
