from contextlib import contextmanager
import json
import sqlite3
from pathlib import Path


class AnalysisDatabase:
    def __init__(self, database_path):
        self.database_path = Path(database_path)

    def _connect(self):
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        return connection

    @contextmanager
    def _connection(self):
        connection = self._connect()
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def initialize(self):
        with self._connection() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS analyses (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    image_reference TEXT NOT NULL UNIQUE,
                    capture_time_json TEXT NOT NULL,
                    uploaded_at TEXT NOT NULL,
                    status TEXT NOT NULL,
                    detection_confidence REAL,
                    message TEXT,
                    error_message TEXT
                )
                """
            )
            columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(analyses)")
            }
            if "message" not in columns:
                connection.execute("ALTER TABLE analyses ADD COLUMN message TEXT")

    def insert_analysis(
        self,
        image_reference,
        capture_time,
        uploaded_at,
        status,
        detection_confidence,
        message,
        error_message,
    ):
        with self._connection() as connection:
            cursor = connection.execute(
                """
                INSERT INTO analyses (
                    image_reference,
                    capture_time_json,
                    uploaded_at,
                    status,
                    detection_confidence,
                    message,
                    error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    image_reference,
                    json.dumps(capture_time),
                    uploaded_at,
                    status,
                    detection_confidence,
                    message,
                    error_message,
                ),
            )
            return cursor.lastrowid

    def get_history(self, limit):
        with self._connection() as connection:
            rows = connection.execute(
                """
                SELECT id, image_reference, capture_time_json, uploaded_at,
                       status, detection_confidence, message, error_message
                FROM analyses
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            {
                "id": row["id"],
                "image_reference": row["image_reference"],
                "capture_time": json.loads(row["capture_time_json"]),
                "uploaded_at": row["uploaded_at"],
                "status": row["status"],
                "detection_confidence": row["detection_confidence"],
                "message": row["message"],
                "error": row["error_message"],
            }
            for row in rows
        ]
