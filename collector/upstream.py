"""OpenAI-compatible upstream calls and bundle generation."""

from __future__ import annotations

import json
import re
import socket
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .app_logging import logger
from .archive import archive_index, archive_matches
from .config import BUNDLE_MAX_TOKENS, BUNDLE_PATH, BUNDLE_REQUEST_TIMEOUT
from .providers import PROVIDERS, filter_supported_models


def json_bytes(payload: object) -> bytes:
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def reasoning_profile(model_id: str, item: dict | None = None) -> dict[str, str]:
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
    request = Request(
        url,
        data=json_bytes(payload) if payload is not None else None,
        headers={"Authorization": "Bearer " + key.strip(), "Content-Type": "application/json", "User-Agent": "BorrowedSpark-local/1.0"},
        method="POST" if payload is not None else "GET",
    )
    logger.info("upstream request provider=%s endpoint=%s", provider, endpoint)
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read()
            logger.info("upstream response provider=%s endpoint=%s status=%s bytes=%s", provider, endpoint, response.status, len(raw))
    except HTTPError as exc:
        logger.warning("upstream HTTP error provider=%s endpoint=%s status=%s", provider, endpoint, exc.code)
        detail = exc.read().decode("utf-8", errors="replace")
        if provider == "minimax" and exc.code == 404 and "no longer available" in detail.lower():
            raise RuntimeError(f"该模型已下线；上游原始响应：{detail}") from exc
        raise RuntimeError(f"上游返回 HTTP {exc.code}: {detail[:600]}") from exc
    except (socket.timeout, TimeoutError) as exc:
        logger.warning("upstream timeout provider=%s endpoint=%s timeout=%s", provider, endpoint, timeout)
        raise RuntimeError(f"上游 API 响应超时（{timeout} 秒），可能是模型生成较慢或输出过长") from exc
    except URLError as exc:
        logger.warning("upstream connection error provider=%s endpoint=%s reason=%s", provider, endpoint, exc.reason)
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
        models.append({
            "id": str(item["id"]), "ownedBy": item.get("owned_by", item.get("ownedBy", "")),
            "created": item.get("created"), "reasoning": item.get("reasoning", item.get("reasoning_level", item.get("reasoningLevel", ""))),
        })
    return sorted(filter_supported_models(provider, models), key=lambda item: item["id"].lower())


def discover_models(provider: str, key: str) -> list[dict]:
    from .storage import record_model_snapshot

    models = list_models(provider, key)
    entries = archive_index()
    for model in models:
        matches = archive_matches(model["id"], model["id"], entries)
        model["archived"] = bool(matches)
        model["archiveMatches"] = [entry["path"] for entry in matches]
        model["reasoning"] = reasoning_profile(model["id"], model)
    record_model_snapshot(provider, models)
    return models


def bundle_runtime_metadata(provider: str, model: str, captured_at: str) -> str:
    from .archive import slugify

    provider_name = PROVIDERS.get(provider, {}).get("name", provider) or "[unknown]"
    entry_id = f"spark_{captured_at[:10].replace('-', '_')}_{slugify(model)}"
    return "\n".join([
        "Verified archive metadata:", f"Entry ID: {entry_id}", f"Recorded At: {captured_at}", f"Date Only: {captured_at[:10]}",
        f"Year Folder: {captured_at[:4]}", f"Model Name: {model}", f"Model Provider: {provider_name}",
        f"Model Version / Identity: {model}", "Collection Method: local model collector", "Language: Chinese",
        "Question Set Version: Version 1", "Status: archived", "",
    ])


def validate_bundle_response(content: str) -> str:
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
    try:
        bundle = BUNDLE_PATH.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise RuntimeError("无法读取 questions/SPARK_GENERATION_BUNDLE.md") from exc
    provider_config = PROVIDERS[provider]
    token_parameter = provider_config.get("token_parameter", "max_tokens")
    request_payload = {"model": model, "messages": [{"role": "user", "content": bundle_runtime_metadata(provider, model, captured_at) + bundle}], token_parameter: BUNDLE_MAX_TOKENS}
    # Keep sampling behavior provider-specific. A None setting deliberately
    # omits temperature so model-dependent upstream defaults remain authoritative.
    temperature = PROVIDERS[provider].get("temperature")
    if temperature is not None and not (provider == "deepseek" and "reasoner" in model.lower()):
        request_payload["temperature"] = temperature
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
    # Keep every non-empty upstream response for manual review. Template-shape
    # validation must not discard a response that the user may still want to
    # inspect or archive deliberately.
    return content, finish_reason

