"""Cấu hình, đọc từ biến môi trường AVE_*. Không chứa secret."""
import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("AVE_DATA_DIR", ROOT / "data")).resolve())
    max_upload_bytes: int = field(
        default_factory=lambda: int(float(os.environ.get("AVE_MAX_UPLOAD_GB", "10")) * 1024**3)
    )
    # Tên máy được phép truy cập (chống trang web lạ gọi vào máy cục bộ).
    allowed_hosts: tuple[str, ...] = field(
        default_factory=lambda: ("localhost", "127.0.0.1")
        + tuple(h.strip() for h in os.environ.get("AVE_ALLOWED_HOSTS", "").split(",") if h.strip())
    )
    frontend_dist: Path = ROOT / "frontend" / "dist"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "app.db"

    def project_dir(self, project_id: str) -> Path:
        return self.data_dir / "projects" / project_id

    def style_dir(self, style_id: str) -> Path:
        return self.data_dir / "styles" / style_id

    @property
    def resources_dir(self) -> Path:
        return self.data_dir / "resources"
