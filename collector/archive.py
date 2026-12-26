"""Archive indexing and validated spark file writes."""

from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import unquote

from .config import ROOT, SPARKS_ROOT


def slugify(value: str) -> str:
    value = value.strip().lower()
    value = re.sub(r"[^a-z0-9._-]+", "-", value)
    return re.sub(r"-+", "-", value).strip("-") or "model"


def first_metadata(text: str, label: str) -> str:
    bullet = re.search(rf"^[-*]\s*\*\*{re.escape(label)}:\*\*\s*`?([^`\r\n]+)", text, re.MULTILINE)
    if bullet:
        return bullet.group(1).strip()
    table = re.search(rf"^\|\s*\*\*{re.escape(label)}\*\*\s*\|\s*`?([^`|\r\n]+)", text, re.MULTILINE)
    if table:
        return table.group(1).strip()
    plain = re.search(rf"^{re.escape(label)}\s*:\s*`?([^`\r\n]+)", text, re.MULTILINE | re.IGNORECASE)
    return plain.group(1).strip() if plain else ""


def canonical_model(value: str) -> str:
    value = value.lower().replace("k2", "2")
    value = re.sub(r"\b(kimi|moonshot|deepseek|model|ai)\b", "", value)
    return re.sub(r"[^a-z0-9]+", "", value)


def archive_index() -> list[dict[str, str]]:
    from .questions import question_sets

    entries: list[dict[str, str]] = []
    if not SPARKS_ROOT.exists():
        return entries
    for path in sorted(SPARKS_ROOT.rglob("*.md")):
        if path.name.lower() == "readme.md":
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        model = first_metadata(text, "Model Name")
        provider = first_metadata(text, "Model Provider")
        recorded = first_metadata(text, "Recorded At")
        question_version = first_metadata(text, "Question Set Version") or "unknown"
        if model.strip().lower() in {"unknown", "[unknown]"}:
            model = ""
        if provider.strip().lower() in {"unknown", "[unknown]"}:
            provider = ""
        if recorded.strip().lower() in {"unknown", "[unknown]"}:
            recorded = ""
        if not model and not re.search(r"^#+\s+Spark Entry", text, re.MULTILINE):
            continue
        if not model:
            model = path.stem
        date_match = re.search(r"(20\d{2}-\d{2}-\d{2})", recorded if re.search(r"20\d{2}-\d{2}-\d{2}", recorded or "") else path.name)
        question_ids = {item["id"] for version in question_sets() for item in version["questions"]}
        question_count = len(set(re.findall(r"^(?:###\s+)?(Q\d{3})\b", text, re.MULTILINE)) & question_ids)
        entries.append({
            "path": path.relative_to(ROOT).as_posix(), "model": model, "provider": provider or "unknown",
            "recordedAt": recorded or "unknown", "date": date_match.group(1) if date_match else "unknown",
            "questionCount": str(question_count), "questionSet": question_version, "bytes": str(path.stat().st_size),
        })
    # Missing metadata is stored as "unknown" for display, but must sort below
    # real dates. Use the resolved archive date first (frontmatter when valid,
    # otherwise filename), then a real timestamp and finally the path.
    return sorted(
        entries,
        key=lambda entry: (
            entry.get("date", "") if re.fullmatch(r"20\d{2}-\d{2}-\d{2}", entry.get("date", "")) else "",
            entry.get("recordedAt", "") if entry.get("recordedAt", "").lower() != "unknown" else "",
            entry["path"],
        ),
        reverse=True,
    )


def archive_matches(model_id: str, model_name: str, entries: list[dict[str, str]]) -> list[dict[str, str]]:
    needles = {canonical_model(model_id), canonical_model(model_name)} - {""}
    return [entry for entry in entries if canonical_model(entry["model"]) in needles]


def read_archive_entry(relative_path: str) -> str:
    requested = (ROOT / unquote(relative_path)).resolve()
    sparks_root = SPARKS_ROOT.resolve()
    if sparks_root not in requested.parents or not requested.is_file() or requested.suffix.lower() != ".md":
        raise ValueError("无效的档案路径")
    try:
        return requested.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise RuntimeError("无法读取档案文件") from exc


def write_archive_content(provider: str, model: str, content: str, captured_at: str) -> dict[str, str]:
    # Archive the exact non-empty model response. Template conformance is a
    # review hint, not a save gate; the user decides whether it is acceptable.
    if not isinstance(content, str) or not content.strip():
        raise ValueError("不能保存空的模型返回结果")
    target_dir = SPARKS_ROOT / captured_at[:4]
    target_dir.mkdir(parents=True, exist_ok=True)
    base = f"{captured_at[:10]}_{slugify(model)}"
    path = target_dir / f"{base}.md"
    index = 2
    while path.exists():
        path = target_dir / f"{base}-{index:02d}.md"
        index += 1
    path.write_text(content, encoding="utf-8", newline="\n")
    return {"path": path.relative_to(ROOT).as_posix(), "bytes": str(path.stat().st_size)}
