"""HTTP transport for the local collector.

Business operations live in sibling modules so this file only handles HTTP
request parsing, response formatting, and static-file delivery.
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, unquote, urlparse

from .archive import archive_index, read_archive_entry, write_archive_content
from .app_logging import all_log_lines, logger
from .config import BUNDLE_MAX_TOKENS, BUNDLE_REQUEST_TIMEOUT, DB_FILE, KEY_FILE, LOG_FILE, ROOT, WEB_ROOT
from .providers import PROVIDERS, provider_catalog, read_local_keys, save_custom_provider, save_local_keys, mask_key
from .questions import get_question_set, question_sets
from .storage import attach_archive_to_run, failed_runs, recent_runs, record_run
from .upstream import bundle_completion, discover_models, json_bytes
from .providers import quota_info


class Handler(BaseHTTPRequestHandler):
    server_version = "BorrowedSparkLocal/1.0"

    def log_message(self, format: str, *args: object) -> None:
        message = format % args
        sys.stderr.write("[BorrowedSpark] " + message + "\n")
        logger.info("http %s", message)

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
        if parsed.path == "/api/logs":
            self.send_json(200, {"file": str(LOG_FILE.relative_to(ROOT)).replace("\\", "/"), "lines": all_log_lines(), "failedRuns": failed_runs()})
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
                console_url = str(body.get("consoleUrl", body.get("console_url", "")))
                save_custom_provider(provider, name, base_url, console_url)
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
                    logger.warning("generation failed provider=%s model=%s run_id=%s error=%s", provider, model, run_id, error)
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
                            "timeoutSeconds": BUNDLE_REQUEST_TIMEOUT,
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
            logger.warning("request rejected path=%s error_type=%s", parsed.path, type(exc).__name__)
            self.send_json(400, {"error": str(exc)})
        except Exception as exc:  # Keep the browser informed without leaking credentials.
            logger.exception("request failed path=%s error_type=%s", parsed.path, type(exc).__name__)
            self.send_json(500, {"error": f"服务器错误: {type(exc).__name__}"})

