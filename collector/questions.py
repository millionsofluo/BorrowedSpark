"""Read the canonical question set used by the collector."""

from __future__ import annotations

import re

from .config import QUESTION_SET_PATH, ROOT


def question_set_id(value: str) -> str:
    value = value.strip().lower()
    if value in {"", "default", "version 1", "v1"}:
        return "v1"
    return re.sub(r"[^a-z0-9._-]+", "-", value).strip("-") or "v1"


def parse_question_set(text: str, fallback_id: str = "v1") -> list[tuple[str, str, str]]:
    """Parse a versioned question markdown file without changing its wording."""
    questions: list[tuple[str, str, str]] = []
    blocks = list(re.finditer(r"^###\s+(Q\d{3})\b([\s\S]*?)(?=^###\s+Q\d{3}\b|\Z)", text, re.MULTILINE))
    for match in blocks:
        qid = match.group(1)
        block = match.group(2)
        english_match = re.search(r"(?:^|\n)\*{0,2}(?:Question|English)\s*[:：]\s*\*{0,2}\s*(.+)", block, re.IGNORECASE)
        chinese_match = re.search(r"(?:^|\n)\*{0,2}(?:问题|Chinese|中文)\s*[:：]\s*\*{0,2}\s*(.+)", block, re.IGNORECASE)
        lines = [line.strip().strip("*").strip() for line in block.splitlines() if line.strip() and not line.strip().startswith("#")]
        english = english_match.group(1).strip() if english_match else (lines[0] if lines else "")
        chinese = chinese_match.group(1).strip() if chinese_match else (lines[1] if len(lines) > 1 else "")
        if english and chinese:
            questions.append((qid, english, chinese))
    return questions


def question_sets() -> list[dict]:
    """Return the single canonical question set from questions/QUESTION_SET.md."""
    try:
        parsed = parse_question_set(QUESTION_SET_PATH.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        parsed = []
    if not parsed:
        return []
    return [{
        "id": "v1",
        "label": "Version 1",
        "source": QUESTION_SET_PATH.relative_to(ROOT).as_posix(),
        "questions": [{"id": qid, "english": english, "chinese": chinese} for qid, english, chinese in parsed],
    }]


def get_question_set(version: str = "v1") -> dict:
    versions = question_sets()
    if not versions:
        raise RuntimeError("questions/QUESTION_SET.md 不可读取或没有有效问题")
    wanted = question_set_id(version)
    return next((item for item in versions if item["id"] == wanted), versions[0])
