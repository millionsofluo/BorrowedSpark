"""Local diagnostic logging for the collector.

Logs stay under ``collector/logs`` and intentionally never include request
bodies or API keys.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta
from logging.handlers import TimedRotatingFileHandler

from .config import LOG_FILE, LOG_ROOT

LOGGER_NAME = "borrowedspark.collector"
LOG_RETENTION_DAYS = 14
_ROTATED_NAME = re.compile(r"^collector\.log\.(\d{4}-\d{2}-\d{2})$")


def _remove_expired_logs(now: datetime | None = None) -> None:
    cutoff = (now or datetime.now()).date() - timedelta(days=LOG_RETENTION_DAYS - 1)
    for path in LOG_ROOT.iterdir():
        match = _ROTATED_NAME.fullmatch(path.name)
        if not match or not path.is_file():
            continue
        try:
            log_date = datetime.strptime(match.group(1), "%Y-%m-%d").date()
        except ValueError:
            continue
        if log_date < cutoff:
            path.unlink(missing_ok=True)


def get_logger() -> logging.Logger:
    logger = logging.getLogger(LOGGER_NAME)
    if logger.handlers:
        return logger
    LOG_ROOT.mkdir(parents=True, exist_ok=True)
    _remove_expired_logs()
    handler = TimedRotatingFileHandler(
        LOG_FILE, when="midnight", interval=1, backupCount=LOG_RETENTION_DAYS,
        encoding="utf-8", delay=False, utc=False,
    )
    handler.suffix = "%Y-%m-%d"
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s", datefmt="%Y-%m-%dT%H:%M:%S%z"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return logger


logger = get_logger()


def all_log_lines() -> list[str]:
    """Return all complete lines from retained daily files, oldest first."""
    paths = []
    if LOG_ROOT.exists():
        paths = [path for path in LOG_ROOT.iterdir() if path.is_file() and (path == LOG_FILE or _ROTATED_NAME.fullmatch(path.name))]
    paths.sort(key=lambda path: (path.name == LOG_FILE.name, path.name))
    lines: list[str] = []
    for path in paths:
        try:
            lines.extend(path.read_text(encoding="utf-8").splitlines())
        except (OSError, UnicodeDecodeError):
            continue
    return lines


def recent_log_lines(limit: int = 500) -> list[str]:
    """Return the newest local log lines for compatibility callers."""
    return all_log_lines()[-max(1, min(limit, 2000)):]
