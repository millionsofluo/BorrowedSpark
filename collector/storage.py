"""SQLite persistence for model snapshots and collection runs."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from .config import DATA_ROOT, DB_FILE


def db_connection() -> sqlite3.Connection:
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_FILE)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS model_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL,
            discovered_at TEXT NOT NULL,
            models_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            captured_at TEXT NOT NULL,
            status TEXT NOT NULL,
            answers_json TEXT NOT NULL,
            archive_path TEXT,
            error TEXT,
            question_set TEXT NOT NULL DEFAULT 'v1'
        );
        """
    )
    columns = {row[1] for row in connection.execute("PRAGMA table_info(runs)").fetchall()}
    if "question_set" not in columns:
        connection.execute("ALTER TABLE runs ADD COLUMN question_set TEXT NOT NULL DEFAULT 'v1'")
    connection.commit()
    return connection


def latest_model_snapshot(provider: str) -> dict:
    connection = db_connection()
    try:
        row = connection.execute(
            "SELECT discovered_at, models_json FROM model_snapshots WHERE provider = ? ORDER BY id DESC LIMIT 1",
            (provider,),
        ).fetchone()
    finally:
        connection.close()
    if not row:
        return {"checkedAt": "", "models": [], "modelCount": 0}
    try:
        models = json.loads(row["models_json"])
    except (TypeError, json.JSONDecodeError):
        models = []
    return {"checkedAt": row["discovered_at"], "models": models if isinstance(models, list) else [], "modelCount": len(models) if isinstance(models, list) else 0}


def record_model_snapshot(provider: str, models: list[dict]) -> None:
    connection = db_connection()
    try:
        connection.execute(
            "INSERT INTO model_snapshots(provider, discovered_at, models_json) VALUES (?, ?, ?)",
            (provider, datetime.now().astimezone().isoformat(timespec="seconds"), json.dumps(models, ensure_ascii=False)),
        )
        connection.commit()
    finally:
        connection.close()


def record_run(provider: str, model: str, captured_at: str, answers: dict[str, str], status: str = "completed", error: str = "", question_set: str = "v1", content: str = "") -> int:
    from .questions import question_set_id

    stored_answers = {"__markdown": content} if content else answers
    connection = db_connection()
    try:
        cursor = connection.execute(
            "INSERT INTO runs(provider, model, captured_at, status, answers_json, error, question_set) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (provider, model, captured_at, status, json.dumps(stored_answers, ensure_ascii=False), error, question_set_id(question_set)),
        )
        connection.commit()
        return int(cursor.lastrowid)
    finally:
        connection.close()


def attach_archive_to_run(run_id: int, archive_path: str) -> None:
    connection = db_connection()
    try:
        connection.execute("UPDATE runs SET archive_path = ? WHERE id = ?", (archive_path, run_id))
        connection.commit()
    finally:
        connection.close()


def recent_runs(limit: int = 50) -> list[dict]:
    connection = db_connection()
    try:
        rows = connection.execute(
            "SELECT id, provider, model, captured_at, status, answers_json, archive_path, error, question_set FROM runs ORDER BY id DESC LIMIT ?",
            (max(1, min(limit, 200)),),
        ).fetchall()
        result = []
        for row in rows:
            try:
                answers = json.loads(row["answers_json"])
            except (TypeError, json.JSONDecodeError):
                answers = {}
            content = answers.pop("__markdown", "") if isinstance(answers, dict) else ""
            result.append({
                "id": row["id"],
                "provider": row["provider"],
                "model": row["model"],
                "capturedAt": row["captured_at"],
                "status": row["status"],
                "answers": answers,
                "content": content,
                "archivePath": row["archive_path"] or "",
                "error": row["error"] or "",
                "questionSet": row["question_set"] or "v1",
            })
        return result
    finally:
        connection.close()


def failed_runs(limit: int = 200) -> list[dict]:
    """Return failed run records with their stored upstream error details."""
    return [run for run in recent_runs(limit) if run["status"] == "failed"]
