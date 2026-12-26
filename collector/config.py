"""Paths and runtime settings for the local collector."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = ROOT / "collector" / "web"
SPARKS_ROOT = ROOT / "sparks"
QUESTION_SET_PATH = ROOT / "questions" / "QUESTION_SET.md"
BUNDLE_PATH = ROOT / "questions" / "SPARK_GENERATION_BUNDLE.md"
KEY_FILE = ROOT / ".env.local"
DATA_ROOT = ROOT / "collector" / "data"
DB_FILE = DATA_ROOT / "borrowedspark.sqlite3"
LOG_ROOT = ROOT / "collector" / "logs"
LOG_FILE = LOG_ROOT / "collector.log"
BUNDLE_MAX_TOKENS = 16000
BUNDLE_REQUEST_TIMEOUT = 600
