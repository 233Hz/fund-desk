# AGENTS.md

## Stack and commands

- Python 3.10+ (dev env 3.12); no build step. Runtime: `pip install -r requirements.txt`; tests: `pip install -r requirements-dev.txt`.
- Run everything from the repo root:
  - `python -m fund_fetcher sync --all`
  - `python -m fund_fetcher status`
  - `python -m fund_fetcher web`
- `python -m fund_fetcher static-export --out site` (public GitHub Pages build)
- Global flags must precede the subcommand: `python -m fund_fetcher --config config.yaml -v sync --all`.
- Tests: `python -m pytest -q`. Focused: `python -m pytest tests/test_parsers.py -q` or `python -m pytest tests/test_parsers.py::test_name -q`.
- No lint/typecheck/formatter config; pytest is the verification step. The GitHub Actions workflow only syncs data and deploys Pages; it does not run tests.
- Optional screenshot import: `pip install -r requirements-ocr.txt` (large PaddleOCR deps).

## Layout

- `fund_fetcher/cli.py` — argparse entrypoints; `sync.py` — orchestration/concurrency; `storage.py` — SQLite persistence; `sources/` — one adapter per data source; `webapp/` — Flask app factory and vanilla-JS UI; `static_export.py` — GitHub Pages snapshot generator.
- Each source owns a separate database: `data/<source>.db`. Local Flask portfolio fallback is `data/portfolio.db`; static/Pages portfolio is Supabase. UI settings are `data/settings.json`. `data/` is gitignored — never commit it or delete it during normal work.
- NAV values (`nav`, `acc_nav`, `change_pct`) are stored as TEXT to preserve values like `1.0460`. Use `CAST(... AS REAL)` for calculations in SQL.
- Upserts use `COALESCE`, so a `None` from a later fetch does not erase an existing field.
- Keep docstrings, comments, CLI output, API messages, and UI text in Chinese, matching the existing codebase.

## Sources

- Implement `Source.iter_nav` (yield pages newest-to-oldest; honor `stop_when`) and `fetch_info`, then register the class in `fund_fetcher/sources/__init__.py:REGISTRY`.
- Per-source page sizes live under `incremental.page_size` in `config.yaml`.
- Incremental sync rewinds `overlap_days` (default 7) and trims points before the computed boundary; this is intentional, not a duplicate-write bug.

## Config and data gotchas

- Relative `data_dir`/`log_dir` resolve against the config file's directory, not the current working directory.
- Fund codes must be 6-digit strings. Quote them in YAML so `000001` doesn't become integer `1`; the loader tolerates the integer form but rejects invalid lengths.
- `update_config_funds` / `PUT /api/config/funds` rewrites only the `funds` list, preserves comments and the rest of the file, and leaves one `config.yaml.bak` on first write. Do not regenerate the config wholesale.
- `SourceStore` creates tables with `CREATE TABLE IF NOT EXISTS` and only tracks `SCHEMA_VERSION`; there is no migration code. Changing the schema requires adding a migration/version bump, and an existing DB with a higher `user_version` is rejected.
- Web writes are limited to: changing the fund pool, starting/cancelling sync, deleting data, editing portfolio transactions, and (when logged in) syncing local portfolio/config to Supabase. Sync runs in a background thread and only one job may run at a time; `/api/sync` returns 409 while busy.

## Testing and web

- Tests are fully offline. Parser/OCR tests use snapshots in `tests/fixtures/`; sync and web tests use temporary `AppConfig(data_dir=tmp_path)` plus fake sources registered via `monkeypatch.setitem(REGISTRY, ...)`. Do not add live network calls or touch the real `data/` directory.
- Web tests use `create_app(cfg).test_client()`. For background sync assertions, follow the existing polling helper in `tests/test_web_admin.py`.
- `fund_fetcher/ocr.py` imports Pillow at module load, so the web app and OCR parser tests need Pillow even when PaddleOCR is not installed.
- The frontend is a single vanilla-JS app (`webapp/static/app.js`) with vendored ECharts and Supabase JS; there is no npm build or bundler.
- Static mode is selected by `window.FUND_STATIC` (injected by `static_export.py`). It uses relative `api/*.json` paths and Supabase Auth login for portfolio; users are created by an admin, and registration is not exposed. Static mode supports CSV transaction import (login required, writes Supabase) but not screenshot OCR. Local Flask mode keeps `/api/*` and SQLite portfolio.
- `supabase/migrations/20261202000000_portfolio.sql` owns the production portfolio schema/RLS; it has been applied to the `apps-db` project. `supabase/migrations/20261204000000_user_settings.sql` owns the cloud fund-pool config (`user_settings`) and is also applied there. Never put `SUPABASE_SERVICE_ROLE_KEY` in frontend/static files; only `SUPABASE_URL` and `SUPABASE_ANON_KEY` are public. Local web reads `.env` for the public keys.
- `static-export` must not export `data/portfolio.db` or any personal holdings. CI builds the public site only; portfolio data lives in Supabase.
- `seed/*.db` are committed market-data snapshots (no portfolio) and are the fallback when the Actions cache is cold. Refresh them locally with `python scripts/export_seed_dbs.py --out seed` after a full sync; do not add `portfolio.db` or WAL files to `seed/`.
