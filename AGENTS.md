# Repository Guidelines

## Project Structure & Module Organization

The repository runs self-hosted GitHub Actions runners with Docker Compose. `docker-compose.yml` defines the organization and personal repository runner services; `.env.example` documents required configuration. The optional Next.js management panel lives in `panel/`, with TypeScript source under `panel/src/`, project settings at the panel root, and its Bun lockfile alongside `package.json`. Panel tests live in `panel/Test/`; the CI workflow is in `.github/workflows/`.

## Build, Test, and Development Commands

- `docker compose up -d` starts both runner services.
- `docker compose up -d --scale org-runner=3` starts three organization runner instances.
- `docker compose logs -f` follows runner logs; `docker compose down` stops the services.
- For panel development, run `bun install` and `bun run dev` from `panel/`.
- `bun run build`, `bun run start`, and `bun run typecheck` in `panel/` build, serve, and type-check the panel respectively.
- `bun run test` in `panel/` runs the test suite; `bun run test:unit` runs only the unit tests.

## Coding Style & Naming Conventions

Keep Compose service and environment names consistent with the existing lowercase, hyphen-separated style (`org-runner`, `RUNNER_SCOPE`). In the panel, use TypeScript and follow the existing Next.js conventions; use two-space indentation and descriptive, lowercase file names where appropriate. Keep dependencies locked through `panel/bun.lock` and update it with dependency changes.

## Testing Guidelines

Panel tests use `bun test` and live in `panel/Test/` (`unit/` for pure modules, `integration/` for full API flows, `support/` for helpers and an in-memory fake Docker Engine served on a Unix socket). Integration tests call the real route handlers against Postgres and only run when `TEST_DATABASE_URL` points to a disposable database, because they truncate it; without it they are skipped. Never point it at the real panel database (`DATABASE_URL`). A throwaway database: `docker run -d --rm --name panel-test-db -e POSTGRES_USER=panel -e POSTGRES_PASSWORD=panel -e POSTGRES_DB=panel_test -p 127.0.0.1:55432:5432 postgres:17-alpine`, then `TEST_DATABASE_URL=postgres://panel:panel@127.0.0.1:55432/panel_test bun run test`. The `Painel - testes` workflow (`.github/workflows/panel-tests.yml`) runs typecheck, tests and build on pushes and pull requests that touch `panel/`. For panel changes, run `bun run typecheck`, `bun run test` and `bun run build` from `panel/`. For runner configuration changes, review the resulting Compose configuration with `docker compose config` and document any required environment variables in `.env.example`.

## Commit & Pull Request Guidelines

The available history uses short, imperative subjects with a type prefix, such as `chore: migrate to docker compose V2...`. Follow that pattern (`feat:`, `fix:`, `docs:`, `chore:`). Pull requests should summarize the operational impact, list configuration changes, link related issues when applicable, and include relevant command output or screenshots for panel UI changes.

## Security & Configuration

Copy `.env.example` to `.env` and keep real tokens out of version control. Self-hosted runners for public repositories can execute untrusted workflows. Mounting `/var/run/docker.sock` grants powerful access to the Docker host; use these runners only in trusted environments and review workflow permissions.

## Agent-Specific Instructions

When available, consult `graphify-out/GRAPH_REPORT.md` for architecture navigation before exploring broadly. After code changes, run `graphify update .`; do not edit generated graph output manually. Exclude `graphify-out/` from broad searches.
