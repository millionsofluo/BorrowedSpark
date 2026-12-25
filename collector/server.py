#!/usr/bin/env python3
"""Local BorrowedSpark model collector.

This server deliberately binds to localhost. API keys are accepted per request;
only an explicit browser save writes them to the ignored local .env.local file.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import socket
import sys
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, unquote, urlparse
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = ROOT / "collector" / "web"
SPARKS_ROOT = ROOT / "sparks"
QUESTION_SET_PATH = ROOT / "questions" / "QUESTION_SET.md"
BUNDLE_PATH = ROOT / "questions" / "SPARK_GENERATION_BUNDLE.md"
KEY_FILE = ROOT / ".env.local"
DATA_ROOT = ROOT / "collector" / "data"
DB_FILE = DATA_ROOT / "borrowedspark.sqlite3"
BUNDLE_MAX_TOKENS = 16000
BUNDLE_REQUEST_TIMEOUT = 180

DEFAULT_PROVIDERS = {
    "kimi": {
        "name": "Kimi / Moonshot AI",
        "base_url": "https://api.moonshot.cn/v1",
    },
    "deepseek": {
        "name": "DeepSeek",
        "base_url": "https://api.deepseek.com",
    },
    "qwen": {
        "name": "Qwen / DashScope",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    },
    "glm": {
        "name": "GLM / Zhipu AI",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
    },
    "minimax": {
        "name": "MiniMax",
        "base_url": "https://api.minimaxi.com/v1",
    },
}

PROVIDERS_FILE = DATA_ROOT / "providers.json"


def provider_key_env(provider: str) -> str:
    token = re.sub(r"[^A-Za-z0-9]", "_", provider).upper()
    return f"BORROWEDSPARK_{token}_API_KEY"


def load_providers() -> dict[str, dict[str, str]]:
    """Load built-ins plus local OpenAI-compatible providers.

    The local extension file lives under ignored collector/data, so cloning the
    repository remains portable while each computer can add its own provider.
    """
    providers = {key: dict(value) for key, value in DEFAULT_PROVIDERS.items()}
    if PROVIDERS_FILE.is_file():
        try:
            raw = json.loads(PROVIDERS_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for provider, value in raw.items():
                    if not isinstance(value, dict):
                        continue
                    provider_id = str(provider).strip().lower()
                    name = str(value.get("name", "")).strip()
                    base_url = str(value.get("base_url", "")).strip().rstrip("/")
                    if re.fullmatch(r"[a-z0-9_-]+", provider_id) and name and re.match(r"^https?://", base_url):
                        providers[provider_id] = {"name": name, "base_url": base_url}
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            pass
    return providers


PROVIDERS = load_providers()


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
    """Return the single canonical question set from questions/QUESTION_SET.md.

    The repository deliberately keeps the question wording in one document.
    The generation bundle contains the complete output structure sent to the
    model.
    """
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


def json_bytes(payload: object) -> bytes:
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def read_local_keys() -> dict[str, str]:
    """Read the ignored, human-readable local key file without exposing values."""
    keys: dict[str, str] = {}
    if not KEY_FILE.is_file():
        return keys
    try:
        for raw_line in KEY_FILE.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            name, value = line.split("=", 1)
            name = name.strip()
            value = value.strip().strip("\"'")
            for provider in PROVIDERS:
                env_name = provider_key_env(provider)
                if name == env_name and value:
                    keys[provider] = value
    except (OSError, UnicodeDecodeError):
        return {}
    return keys


def mask_key(value: str) -> str:
    if len(value) < 8:
        return "已配置"
    return value[:4] + "…" + value[-4:]


def save_local_keys(updates: dict[str, str], clear: list[str]) -> dict[str, str]:
    current = read_local_keys()
    for provider in clear:
        if provider in PROVIDERS:
            current.pop(provider, None)
    for provider, value in updates.items():
        if provider not in PROVIDERS:
            continue
        if isinstance(value, str) and value.strip():
            cleaned = value.strip()
            if "\n" in cleaned or "\r" in cleaned:
                raise ValueError("API key 不能包含换行")
            current[provider] = cleaned
    lines = [
        "# BorrowedSpark local API keys. This file is ignored by Git.",
        "# Keep this file private; the local web server reads it on localhost only.",
        "",
    ]
    for provider in PROVIDERS:
        value = current.get(provider)
        if value:
            lines.append(f"{provider_key_env(provider)}={value}")
    KEY_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    return current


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


def quota_info(provider: str) -> dict[str, str]:
    # There is no portable balance endpoint in the OpenAI-compatible API shape.
    # Returning an explicit unknown is safer than presenting a guessed balance.
    return {"status": "unknown", "label": "上游未提供统一额度接口", "detail": "请到厂商控制台查看余额或用量"}


def provider_catalog() -> list[dict]:
    keys = read_local_keys()
    result = []
    for provider, info in PROVIDERS.items():
        snapshot = latest_model_snapshot(provider)
        result.append(
            {
                "id": provider,
                "name": info["name"],
                "baseUrl": info["base_url"],
                "builtIn": provider in DEFAULT_PROVIDERS,
                "configured": provider in keys,
                "keyHint": mask_key(keys[provider]) if provider in keys else "",
                "checkedAt": snapshot["checkedAt"],
                "modelCount": snapshot["modelCount"],
                "models": snapshot["models"],
                "quota": quota_info(provider),
            }
        )
    return result


def save_custom_provider(provider: str, name: str, base_url: str) -> None:
    global PROVIDERS
    provider = provider.strip().lower()
    name = name.strip()
    base_url = base_url.strip().rstrip("/")
    if not re.fullmatch(r"[a-z0-9_-]+", provider):
        raise ValueError("提供方 ID 只能包含字母、数字、下划线和连字符")
    if provider in DEFAULT_PROVIDERS:
        raise ValueError("内置提供方不能覆盖，请直接配置它的 API key")
    if not name:
        raise ValueError("提供方名称不能为空")
    parsed = urlparse(base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password:
        raise ValueError("API 根地址必须是 http(s) URL，且不能包含账号或密码")
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    custom: dict[str, dict[str, str]] = {}
    if PROVIDERS_FILE.is_file():
        try:
            loaded = json.loads(PROVIDERS_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                custom = loaded
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            custom = {}
    custom[provider] = {"name": name, "base_url": base_url}
    PROVIDERS_FILE.write_text(json.dumps(custom, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    PROVIDERS = load_providers()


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


def record_run(
    provider: str,
    model: str,
    captured_at: str,
    answers: dict[str, str],
    status: str = "completed",
    error: str = "",
    question_set: str = "v1",
    content: str = "",
) -> int:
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
            result.append(
                {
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
                }
            )
        return result
    finally:
        connection.close()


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
    """Normalize provider naming without merging different variants."""
    value = value.lower().replace("k2", "2")
    value = re.sub(r"\b(kimi|moonshot|deepseek|model|ai)\b", "", value)
    return re.sub(r"[^a-z0-9]+", "", value)


def archive_index() -> list[dict[str, str]]:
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
            # Keep older files discoverable even if they predate the metadata style.
            model = path.stem
        date_match = re.search(r"(20\d{2}-\d{2}-\d{2})", recorded if re.search(r"20\d{2}-\d{2}-\d{2}", recorded or "") else path.name)
        question_ids = {item["id"] for version in question_sets() for item in version["questions"]}
        question_count = len(set(re.findall(r"^(?:###\s+)?(Q\d{3})\b", text, re.MULTILINE)) & question_ids)
        entries.append(
            {
                "path": path.relative_to(ROOT).as_posix(),
                "model": model,
                "provider": provider or "unknown",
                "recordedAt": recorded or "unknown",
                "date": date_match.group(1) if date_match else "unknown",
                "questionCount": str(question_count),
                "questionSet": question_version,
                "bytes": str(path.stat().st_size),
            }
        )
    return sorted(entries, key=lambda entry: (entry.get("recordedAt", ""), entry["path"]), reverse=True)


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


def reasoning_profile(model_id: str, item: dict | None = None) -> dict[str, str]:
    """Return an explicit, conservative reasoning label.

    OpenAI-compatible model listing APIs rarely expose a shared reasoning-level
    schema. The label is therefore marked as an ID heuristic unless the upstream
    response provides a reasoning field.
    """
    item = item or {}
    raw = item.get("reasoning") or item.get("reasoning_level") or item.get("reasoningLevel")
    if isinstance(raw, str) and raw.strip():
        return {"level": "deep" if raw.lower() in {"deep", "high", "reasoning", "thinking"} else "standard", "label": raw.strip(), "source": "上游字段"}
    value = model_id.lower()
    if re.search(r"(?:thinking|reason(?:er|ing)|deep[-_]?seek|\br1\b|\bo[13](?:[-_]|$)|qwq|k2\.5)", value):
        return {"level": "deep", "label": "深度思考", "source": "模型 ID 推断"}
    if re.search(r"(?:flash|mini|lite|turbo|fast|haiku)", value):
        return {"level": "standard", "label": "快速 / 轻量", "source": "模型 ID 推断"}
    return {"level": "unknown", "label": "未知", "source": "上游未提供"}


def api_json(provider: str, key: str, endpoint: str, payload: dict | None = None, timeout: int = 90) -> object:
    if provider not in PROVIDERS:
        raise ValueError("不支持的提供方")
    if not key or not key.strip():
        raise ValueError("API key 不能为空")
    url = PROVIDERS[provider]["base_url"] + endpoint
    headers = {
        "Authorization": "Bearer " + key.strip(),
        "Content-Type": "application/json",
        "User-Agent": "BorrowedSpark-local/1.0",
    }
    request = Request(url, data=json_bytes(payload) if payload is not None else None, headers=headers, method="POST" if payload is not None else "GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"上游返回 HTTP {exc.code}: {detail[:600]}") from exc
    except socket.timeout as exc:
        raise RuntimeError(f"上游 API 响应超时（{timeout} 秒），可能是模型生成较慢或输出过长") from exc
    except TimeoutError as exc:
        raise RuntimeError(f"上游 API 响应超时（{timeout} 秒），可能是模型生成较慢或输出过长") from exc
    except URLError as exc:
        raise RuntimeError(f"无法连接上游 API: {exc.reason}") from exc
    try:
        return json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise RuntimeError("上游返回的不是 JSON") from exc


def list_models(provider: str, key: str) -> list[dict]:
    result = api_json(provider, key, "/models")
    data = result.get("data", []) if isinstance(result, dict) else []
    models = []
    for item in data:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        models.append(
            {
                "id": str(item["id"]),
                "ownedBy": item.get("owned_by", item.get("ownedBy", "")),
                "created": item.get("created"),
                "reasoning": item.get("reasoning", item.get("reasoning_level", item.get("reasoningLevel", ""))),
            }
        )
    return sorted(models, key=lambda item: item["id"].lower())


def discover_models(provider: str, key: str) -> list[dict]:
    models = list_models(provider, key)
    entries = archive_index()
    for model in models:
        matches = archive_matches(model["id"], model["id"], entries)
        model["archived"] = bool(matches)
        model["archiveMatches"] = [entry["path"] for entry in matches]
        model["reasoning"] = reasoning_profile(model["id"], model)
    record_model_snapshot(provider, models)
    return models


def _bundle_runtime_metadata(provider: str, model: str, captured_at: str) -> str:
    """Supply verified local metadata without telling the model which transport was used."""
    provider_name = PROVIDERS.get(provider, {}).get("name", provider) or "[unknown]"
    entry_id = f"spark_{captured_at[:10].replace('-', '_')}_{slugify(model)}"
    return "\n".join(
        [
            "Verified archive metadata:",
            f"Entry ID: {entry_id}",
            f"Recorded At: {captured_at}",
            f"Date Only: {captured_at[:10]}",
            f"Year Folder: {captured_at[:4]}",
            f"Model Name: {model}",
            f"Model Provider: {provider_name}",
            f"Model Version / Identity: {model}",
            "Collection Method: local model collector",
            "Language: Chinese",
            "Question Set Version: Version 1",
            "Status: archived",
            "",
        ]
    )


def _validate_bundle_response(content: str) -> str:
    # Validate the model's response in place.  Do not strip code fences or
    # whitespace here: a successful archive must preserve the returned bytes.
    value = content
    if not value.startswith("# Spark Entry Template"):
        raise RuntimeError("模型返回格式错误：结果没有从 '# Spark Entry Template' 开始")
    missing = [qid for qid in (f"Q{i:03}" for i in range(1, 8)) if not re.search(rf"^###\s+{qid}\b", value, re.MULTILINE)]
    if missing:
        raise RuntimeError("模型返回不完整：缺少 " + ", ".join(missing))
    if "## Archival Note" not in value:
        raise RuntimeError("模型返回不完整：缺少 ## Archival Note")
    if re.search(r"{{[A-Z0-9_]+}}|\[Insert (?:full response|在此填写)|<RESOLVE_", value, re.IGNORECASE):
        raise RuntimeError("模型返回仍含未填充模板占位符")
    return value


def bundle_completion(provider: str, key: str, model: str, captured_at: str) -> tuple[str, str]:
    """Send the complete bundle once and return the model's complete Markdown entry."""
    try:
        bundle = BUNDLE_PATH.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise RuntimeError("无法读取 questions/SPARK_GENERATION_BUNDLE.md") from exc
    user_content = _bundle_runtime_metadata(provider, model, captured_at) + bundle
    request_payload = {
        "model": model,
        "messages": [{"role": "user", "content": user_content}],
        "max_tokens": BUNDLE_MAX_TOKENS,
    }
    # DeepSeek's reasoning endpoint does not accept all sampling parameters.
    if not (provider == "deepseek" and "reasoner" in model.lower()):
        request_payload["temperature"] = 0.7
    result = api_json(provider, key, "/chat/completions", request_payload, timeout=BUNDLE_REQUEST_TIMEOUT)
    choices = result.get("choices", []) if isinstance(result, dict) else []
    if not choices:
        raise RuntimeError("上游没有返回 choices")
    choice = choices[0] if isinstance(choices[0], dict) else {}
    finish_reason = str(choice.get("finish_reason") or "unknown")
    message = choice.get("message", {})
    content = message.get("content", "") if isinstance(message, dict) else ""
    if not isinstance(content, str) or not content.strip():
        raise RuntimeError("模型返回空内容")
    if finish_reason in {"length", "max_tokens", "token_limit"}:
        raise RuntimeError(f"模型输出达到上限（max_tokens={BUNDLE_MAX_TOKENS}），请提高输出上限后重试")
    return _validate_bundle_response(content), finish_reason



def write_archive_content(provider: str, model: str, content: str, captured_at: str) -> dict[str, str]:
    """Write the validated model Markdown unchanged, preserving the original response."""
    content = _validate_bundle_response(content)
    year = captured_at[:4]
    target_dir = SPARKS_ROOT / year
    target_dir.mkdir(parents=True, exist_ok=True)
    base = f"{captured_at[:10]}_{slugify(model)}"
    path = target_dir / f"{base}.md"
    index = 2
    while path.exists():
        path = target_dir / f"{base}-{index:02d}.md"
        index += 1
    relative_path = path.relative_to(ROOT).as_posix()
    path.write_text(content, encoding="utf-8", newline="\n")
    return {"path": relative_path, "bytes": str(path.stat().st_size)}


class Handler(BaseHTTPRequestHandler):
    server_version = "BorrowedSparkLocal/1.0"

    def log_message(self, format: str, *args: object) -> None:
        sys.stderr.write("[BorrowedSpark] " + (format % args) + "\n")

    def send_json(self, status: int, payload: object) -> None:
        data = json_bytes(payload)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length > 2_000_000:
            raise ValueError("请求过大")
        raw = self.rfile.read(length)
        value = json.loads(raw.decode("utf-8"))
        if not isinstance(value, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return value

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/providers":
            self.send_json(200, {"providers": provider_catalog()})
            return
        if parsed.path == "/api/questions":
            self.send_json(200, {"versions": question_sets()})
            return
        if parsed.path == "/api/keys":
            keys = read_local_keys()
            self.send_json(
                200,
                {
                    "file": str(KEY_FILE.relative_to(ROOT)).replace("\\", "/"),
                    "ignoredByGit": ".env.local" in (ROOT / ".gitignore").read_text(encoding="utf-8"),
                    "providers": {provider: {"configured": provider in keys, "hint": mask_key(keys[provider]) if provider in keys else ""} for provider in PROVIDERS},
                },
            )
            return
        if parsed.path == "/api/entries":
            self.send_json(200, {"entries": archive_index()})
            return
        if parsed.path == "/api/entry":
            query = parse_qs(parsed.query)
            relative_path = query.get("path", [""])[0]
            if not relative_path:
                self.send_json(400, {"error": "缺少档案路径"})
                return
            try:
                content = read_archive_entry(relative_path)
            except (ValueError, RuntimeError) as exc:
                self.send_json(400, {"error": str(exc)})
                return
            self.send_json(200, {"path": relative_path, "content": content})
            return
        if parsed.path == "/api/runs":
            self.send_json(200, {"runs": recent_runs()})
            return
        if parsed.path == "/api/health":
            self.send_json(200, {"ok": True, "providers": PROVIDERS, "questions": len(question_sets()[0]["questions"]) if question_sets() else 0, "questionVersions": len(question_sets()), "database": str(DB_FILE.relative_to(ROOT)).replace("\\", "/")})
            return
        if parsed.path.startswith("/sparks/"):
            try:
                content = read_archive_entry(parsed.path.removeprefix("/"))
            except (ValueError, RuntimeError):
                self.send_error(404, "Archive not found")
                return
            data = content.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/markdown; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        if parsed.path == "/" or parsed.path == "/index.html":
            requested = WEB_ROOT / "index.html"
        elif parsed.path.startswith("/static/"):
            requested = WEB_ROOT / unquote(parsed.path.removeprefix("/static/"))
        else:
            self.send_error(404, "Not found")
            return
        try:
            requested = requested.resolve()
            if WEB_ROOT not in requested.parents or not requested.is_file():
                raise FileNotFoundError
            data = requested.read_bytes()
        except (OSError, ValueError):
            self.send_error(404, "Not found")
            return
        content_type = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}.get(requested.suffix, "application/octet-stream")
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            body = self.read_json()
            if parsed.path == "/api/providers":
                provider = str(body.get("id", ""))
                name = str(body.get("name", ""))
                base_url = str(body.get("baseUrl", body.get("base_url", "")))
                save_custom_provider(provider, name, base_url)
                self.send_json(201, {"saved": True, "providers": provider_catalog()})
                return
            if parsed.path == "/api/check":
                provider = str(body.get("provider", ""))
                supplied_key = str(body.get("key", "")).strip()
                key = supplied_key or read_local_keys().get(provider, "")
                started = time.perf_counter()
                models = discover_models(provider, key)
                latency_ms = round((time.perf_counter() - started) * 1000)
                self.send_json(
                    200,
                    {
                        "provider": provider,
                        "reachable": True,
                        "apiUsable": True,
                        "latencyMs": latency_ms,
                        "modelCount": len(models),
                        "models": models,
                        "quota": quota_info(provider),
                        "checkedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
                    },
                )
                return
            if parsed.path == "/api/keys":
                updates = body.get("keys", {})
                clear = body.get("clear", [])
                if not isinstance(updates, dict) or not isinstance(clear, list):
                    raise ValueError("keys 必须是对象，clear 必须是数组")
                keys = save_local_keys({str(k): str(v) for k, v in updates.items()}, [str(v) for v in clear])
                self.send_json(
                    200,
                    {
                        "saved": True,
                        "file": str(KEY_FILE.relative_to(ROOT)).replace("\\", "/"),
                        "providers": {provider: {"configured": provider in keys, "hint": mask_key(keys[provider]) if provider in keys else ""} for provider in PROVIDERS},
                    },
                )
                return
            if parsed.path == "/api/models":
                provider = str(body.get("provider", ""))
                supplied_key = str(body.get("key", "")).strip()
                key = supplied_key or read_local_keys().get(provider, "")
                models = discover_models(provider, key)
                self.send_json(200, {"provider": provider, "models": models})
                return
            if parsed.path == "/api/generate":
                provider = str(body.get("provider", ""))
                model = str(body.get("model", "")).strip()
                selected_set = get_question_set(str(body.get("questionSet", "v1")))
                supplied_key = str(body.get("key", "")).strip()
                key = supplied_key or read_local_keys().get(provider, "")
                if not model:
                    raise ValueError("请选择模型")
                captured_at = datetime.now().astimezone().isoformat(timespec="seconds")
                try:
                    content, finish_reason = bundle_completion(provider, key, model, captured_at)
                except (ValueError, RuntimeError) as exc:
                    error = str(exc)
                    run_id = record_run(provider, model, captured_at, {}, status="failed", error=error, question_set=selected_set["id"])
                    self.send_json(
                        502,
                        {
                            "error": error,
                            "runId": run_id,
                            "status": "failed",
                            "provider": provider,
                            "model": model,
                            "capturedAt": captured_at,
                            "questionSet": selected_set["id"],
                            "maxTokens": BUNDLE_MAX_TOKENS,
                        },
                    )
                    return
                run_id = record_run(provider, model, captured_at, {}, question_set=selected_set["id"], content=content)
                self.send_json(
                    200,
                    {
                        "runId": run_id,
                        "provider": provider,
                        "model": model,
                        "capturedAt": captured_at,
                        "questionSet": selected_set["id"],
                        "content": content,
                        "finishReason": finish_reason,
                        "maxTokens": BUNDLE_MAX_TOKENS,
                    },
                )
                return
            if parsed.path == "/api/archive":
                provider = str(body.get("provider", ""))
                model = str(body.get("model", "")).strip()
                content = body.get("content")
                selected_set = get_question_set(str(body.get("questionSet", "v1")))
                if not model:
                    raise ValueError("缺少 model")
                captured_at = str(body.get("capturedAt") or datetime.now().astimezone().isoformat(timespec="seconds"))
                if isinstance(content, str) and content.strip():
                    result = write_archive_content(provider, model, content, captured_at)
                else:
                    raise ValueError("缺少完整的 content。请先生成并检查 bundle 返回的 Markdown 条目")
                if body.get("runId") is not None:
                    try:
                        attach_archive_to_run(int(body["runId"]), result["path"])
                    except (TypeError, ValueError):
                        pass
                self.send_json(201, result)
                return
            self.send_error(404, "Not found")
        except (ValueError, RuntimeError) as exc:
            self.send_json(400, {"error": str(exc)})
        except Exception as exc:  # Keep the browser informed without leaking credentials.
            self.send_json(500, {"error": f"服务器错误: {type(exc).__name__}"})


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the local BorrowedSpark model collector")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: localhost)")
    parser.add_argument("--port", type=int, default=8765, help="Port (default: 8765)")
    args = parser.parse_args()
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit("为避免 API key 暴露，只允许绑定 localhost")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"BorrowedSpark local collector: http://{args.host}:{args.port}")
    print(f"API keys are written only to {KEY_FILE.name} after an explicit browser save.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
