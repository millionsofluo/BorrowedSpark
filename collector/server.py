#!/usr/bin/env python3
"""Start the local BorrowedSpark collector.

The implementation is split by responsibility. This module remains the stable
CLI and import surface for existing launch scripts.
"""

from __future__ import annotations

import argparse
import sys
from http.server import ThreadingHTTPServer
from pathlib import Path

# ``python collector/server.py`` is the documented Windows launch form.
if __package__ in {None, ""}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from collector.archive import archive_index, archive_matches, canonical_model, first_metadata, read_archive_entry, slugify, write_archive_content
from collector.app_logging import logger
from collector.config import BUNDLE_MAX_TOKENS, BUNDLE_PATH, BUNDLE_REQUEST_TIMEOUT, DATA_ROOT, DB_FILE, KEY_FILE, QUESTION_SET_PATH, ROOT, SPARKS_ROOT, WEB_ROOT
from collector.http_server import Handler
from collector.providers import DEFAULT_PROVIDERS, PROVIDERS, PROVIDERS_FILE, load_providers, mask_key, provider_catalog, provider_key_env, quota_info, read_local_keys, save_custom_provider, save_local_keys
from collector.questions import get_question_set, parse_question_set, question_set_id, question_sets
from collector.storage import attach_archive_to_run, db_connection, latest_model_snapshot, recent_runs, record_model_snapshot, record_run
from collector.upstream import api_json, bundle_completion, bundle_runtime_metadata, discover_models, json_bytes, list_models, reasoning_profile, validate_bundle_response

# Keep the two former private helper names available to local integrations.
_bundle_runtime_metadata = bundle_runtime_metadata
_validate_bundle_response = validate_bundle_response


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the local BorrowedSpark model collector")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: localhost)")
    parser.add_argument("--port", type=int, default=8765, help="Port (default: 8765)")
    args = parser.parse_args()
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit("为避免 API key 暴露，只允许绑定 localhost")
    logger.info("collector starting host=%s port=%s", args.host, args.port)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"BorrowedSpark local collector: http://{args.host}:{args.port}")
    print(f"API keys are written only to {KEY_FILE.name} after an explicit browser save.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()
        logger.info("collector stopped")


if __name__ == "__main__":
    main()
