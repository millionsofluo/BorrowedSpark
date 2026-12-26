"""Provider registry and local API-key management."""

from __future__ import annotations

import json
import re
from urllib.parse import urlparse

from .config import DATA_ROOT, KEY_FILE


MINIMAX_OFFICIAL_MODELS = (
    "MiniMax-M4",
    "MiniMax-M4-Highspeed",
    "MiniMax-M3.1-Flash",
    "DeepSeek-Flash",
    "MiniMax-M3",
)


DEFAULT_PROVIDERS = {
    "kimi": {"name": "Kimi / Moonshot AI", "base_url": "https://api.moonshot.cn/v1", "console_url": "https://platform.moonshot.cn/console", "temperature": 1, "token_parameter": "max_tokens", "parameter_note": "temperature=1，max_tokens=16000（官方示例约定）", "docs_url": "https://platform.moonshot.cn/docs/guide/use-kimi-api-examples"},
    "deepseek": {"name": "DeepSeek", "base_url": "https://api.deepseek.com", "console_url": "https://platform.deepseek.com/", "temperature": 1, "token_parameter": "max_tokens", "parameter_note": "temperature=1，max_tokens=16000；reasoner 不发送 temperature", "docs_url": "https://api-docs.deepseek.com/api/create-chat-completion"},
    "qwen": {"name": "Qwen / DashScope", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "console_url": "https://bailian.console.aliyun.com/", "temperature": None, "token_parameter": "max_tokens", "parameter_note": "不发送 temperature，沿用官方模型/思考模式默认值，max_tokens=16000", "docs_url": "https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions"},
    "glm": {"name": "GLM / Zhipu AI", "base_url": "https://open.bigmodel.cn/api/paas/v4", "console_url": "https://bigmodel.cn/console/overview", "temperature": None, "token_parameter": "max_tokens", "parameter_note": "不发送 temperature，沿用具体模型默认值，max_tokens=16000", "docs_url": "https://docs.bigmodel.cn/cn/guide/start/concept-param"},
    "minimax": {"name": "MiniMax", "base_url": "https://api.minimax.cn/v1", "console_url": "https://platform.minimax.cn/console/home", "temperature": 1, "token_parameter": "max_completion_tokens", "parameter_note": "temperature=1，max_completion_tokens=16000（官方 Chat Completions 字段）", "docs_url": "https://platform.minimax.cn/docs/api-reference/text-chat-openai", "model_allowlist": MINIMAX_OFFICIAL_MODELS},
    "hunyuan": {"name": "腾讯混元 / Hunyuan", "base_url": "https://tokenhub.tencentmaas.com/v1", "console_url": "https://console.cloud.tencent.com/hunyuan/start", "temperature": None, "token_parameter": "max_tokens", "parameter_note": "不主动传 temperature，max_tokens=16000", "docs_url": "https://cloud.tencent.com/document/product/1729"},
}
PROVIDERS_FILE = DATA_ROOT / "providers.json"


def provider_key_env(provider: str) -> str:
    token = re.sub(r"[^A-Za-z0-9]", "_", provider).upper()
    return f"BORROWEDSPARK_{token}_API_KEY"


def load_providers() -> dict[str, dict[str, str]]:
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
                    console_url = str(value.get("console_url", "")).strip()
                    if re.fullmatch(r"[a-z0-9_-]+", provider_id) and name and re.match(r"^https?://", base_url):
                        merged = dict(providers.get(provider_id, {}))
                        merged.update({"name": name, "base_url": base_url})
                        providers[provider_id] = merged
                        if console_url and urlparse(console_url).scheme in {"http", "https"} and urlparse(console_url).netloc:
                            providers[provider_id]["console_url"] = console_url
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            pass
    return providers


PROVIDERS = load_providers()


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
                if name == provider_key_env(provider) and value:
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


def quota_info(provider: str) -> dict[str, str]:
    return {"status": "unknown", "label": "上游未提供统一额度接口", "detail": "请到厂商控制台查看余额或用量"}


def save_custom_provider(provider: str, name: str, base_url: str, console_url: str = "") -> None:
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
    console_url = console_url.strip()
    if console_url:
        parsed_console = urlparse(console_url)
        if parsed_console.scheme not in {"http", "https"} or not parsed_console.netloc or parsed_console.username or parsed_console.password:
            raise ValueError("控制台地址必须是有效的 http(s) URL，且不能包含账号或密码")
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    custom: dict[str, dict[str, str]] = {}
    if PROVIDERS_FILE.is_file():
        try:
            loaded = json.loads(PROVIDERS_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                custom = loaded
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            custom = {}
    custom[provider] = {"name": name, "base_url": base_url, **({"console_url": console_url} if console_url else {})}
    PROVIDERS_FILE.write_text(json.dumps(custom, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    PROVIDERS.clear()
    PROVIDERS.update(load_providers())


def provider_catalog() -> list[dict]:
    # Imported lazily to keep the provider registry independent from SQLite.
    from .storage import latest_model_snapshot

    keys = read_local_keys()
    result = []
    for provider, info in PROVIDERS.items():
        snapshot = latest_model_snapshot(provider)
        models = filter_supported_models(provider, snapshot["models"])
        result.append({
            "id": provider,
            "name": info["name"],
            "baseUrl": info["base_url"],
            "consoleUrl": info.get("console_url", ""),
            "temperature": info.get("temperature"),
            "tokenParameter": info.get("token_parameter", "max_tokens"),
            "parameterNote": info.get("parameter_note", "使用上游默认生成参数"),
            "docsUrl": info.get("docs_url", ""),
            "builtIn": provider in DEFAULT_PROVIDERS,
            "configured": provider in keys,
            "keyHint": mask_key(keys[provider]) if provider in keys else "",
            "checkedAt": snapshot["checkedAt"],
            "modelCount": len(models),
            "models": models,
            "quota": quota_info(provider),
        })
    return result


def filter_supported_models(provider: str, models: list[dict]) -> list[dict]:
    """Filter stale upstream entries when a provider publishes a fixed catalog."""
    allowlist = PROVIDERS.get(provider, {}).get("model_allowlist")
    if not allowlist:
        return models
    allowed = {str(model_id) for model_id in allowlist}
    return [model for model in models if str(model.get("id", "")) in allowed]

