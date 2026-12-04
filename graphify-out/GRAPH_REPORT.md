# Graph Report - docker-github-runners  (2026-12-04)

## Corpus Check
- 81 files · ~31,110 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 8 file(s) not represented in the graph (top: (none) 4, .example 1, .lock 1)

## Summary
- 487 nodes · 1318 edges · 21 communities (17 shown, 2 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 4 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `3e7fbf85`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- runners.ts
- package.json
- TeamManager.tsx
- HttpError
- docker.ts
- compilerOptions
- Painel de Runners multi-tenant (`panel/`)
- Repository Guidelines
- panel/AGENTS.md
- postcss.config.mjs
- api.ts
- accounts.ts
- AppShell.tsx
- schema.ts
- db
- Dashboard.tsx
- AdminPanel.tsx
- api
- client.ts

## God Nodes (most connected - your core abstractions)
1. `db()` - 51 edges
2. `HttpError` - 36 edges
3. `platformRoute()` - 32 edges
4. `audit()` - 28 edges
5. `tenantRoute()` - 28 edges
6. `api()` - 26 edges
7. `updateRunner()` - 17 edges
8. `adoptLegacy()` - 17 edges
9. `runnerAction()` - 16 edges
10. `compilerOptions` - 16 edges

## Surprising Connections (you probably didn't know these)
- `userId()` --calls--> `db()`  [EXTRACTED]
  panel/Test/integration/03-team.test.ts → panel/src/lib/db.ts
- `runnerContainers()` --calls--> `db()`  [EXTRACTED]
  panel/Test/integration/05-admin-runners-legacy.test.ts → panel/src/lib/db.ts
- `AccountPage()` --calls--> `requirePage()`  [EXTRACTED]
  panel/src/app/account/page.tsx → panel/src/lib/guard.ts
- `AdminPage()` --calls--> `requirePage()`  [EXTRACTED]
  panel/src/app/admin/page.tsx → panel/src/lib/guard.ts
- `POST()` --calls--> `adoptLegacy()`  [EXTRACTED]
  panel/src/app/api/admin/legacy/[name]/adopt/route.ts → panel/src/lib/runners.ts

## Import Cycles
- None detected.

## Communities (21 total, 2 thin omitted)

### Community 0 - "runners.ts"
Cohesion: 0.10
Nodes (51): dynamic, GET(), encryptSecret(), adoptLegacy(), assertQuota(), baseLabels(), buildDind(), buildRunner() (+43 more)

### Community 1 - "package.json"
Cohesion: 0.05
Nodes (37): nextConfig, dependencies, next, postgres, react, react-dom, zod, devDependencies (+29 more)

### Community 2 - "TeamManager.tsx"
Cohesion: 0.21
Nodes (13): Peek, AuditRow, Loaded, TeamEndpoints, ErrorBox(), Field(), LinkModal(), InviteView (+5 more)

### Community 3 - "HttpError"
Cohesion: 0.10
Nodes (36): attempts, fail(), LIMITS, locked(), POST(), POST(), POST(), Ctx (+28 more)

### Community 4 - "docker.ts"
Cohesion: 0.14
Nodes (11): ContainerInspect, ContainerSummary, CreateContainerBody, docker, DockerError, json(), ok(), request() (+3 more)

### Community 5 - "compilerOptions"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 6 - "Painel de Runners multi-tenant (`panel/`)"
Cohesion: 0.12
Nodes (16): Como Executar, Configuração Inicial, Dados e segredos, Desenvolvimento local, Escalar (Rodar múltiplos runners), GitHub Actions Runners - Docker Setup, Isolamento entre tenants, Monitoramento (+8 more)

### Community 7 - "Repository Guidelines"
Cohesion: 0.22
Nodes (8): Agent-Specific Instructions, Build, Test, and Development Commands, Coding Style & Naming Conventions, Commit & Pull Request Guidelines, Project Structure & Module Organization, Repository Guidelines, Security & Configuration, Testing Guidelines

### Community 11 - "api.ts"
Cohesion: 0.06
Nodes (51): POST(), dynamic, GET(), dynamic, GET(), POST(), DELETE(), DELETE() (+43 more)

### Community 12 - "accounts.ts"
Cohesion: 0.11
Nodes (29): POST(), Ctx, DELETE(), PATCH(), dynamic, GET(), dynamic, GET() (+21 more)

### Community 13 - "AppShell.tsx"
Cohesion: 0.14
Nodes (21): AccountPage(), dynamic, AdminPage(), dynamic, dynamic, Home(), dynamic, TeamPage() (+13 more)

### Community 14 - "schema.ts"
Cohesion: 0.16
Nodes (13): acceptInviteSchema, changePasswordSchema, email, InstanceView, loginSchema, passwordSchema, PublicRunnerConfig, quota (+5 more)

### Community 15 - "db"
Cohesion: 0.11
Nodes (35): bootstrap(), db(), g, migrate(), MIGRATIONS, userId(), containers(), L (+27 more)

### Community 16 - "Dashboard.tsx"
Cohesion: 0.17
Nodes (12): Dashboard(), Meta, SCOPE_LABEL, target(), url(), LogsModal(), DEFAULTS, Fields (+4 more)

### Community 17 - "AdminPanel.tsx"
Cohesion: 0.18
Nodes (12): AdminPanel(), Tab, STATE_STYLE, TeamManager(), act(), invite(), reset(), Modal() (+4 more)

### Community 18 - "api"
Cohesion: 0.23
Nodes (12): InvitePage(), submit(), LoginPage(), submit(), AccountForm(), submit(), TenantForm(), submit() (+4 more)

### Community 19 - "client.ts"
Cohesion: 0.29
Nodes (4): ApiResult, calls, Recorded, w

## Knowledge Gaps
- **138 isolated node(s):** `L`, `L`, `g`, `Failure`, `Send` (+133 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 164 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **2 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `zod` connect `api.ts` to `package.json`, `schema.ts`?**
  _High betweenness centrality (0.075) - this node is a cross-community bridge._
- **Why does `db()` connect `db` to `api.ts`, `runners.ts`, `HttpError`, `accounts.ts`?**
  _High betweenness centrality (0.051) - this node is a cross-community bridge._
- **Why does `api()` connect `api` to `TeamManager.tsx`, `AppShell.tsx`, `Dashboard.tsx`, `AdminPanel.tsx`, `client.ts`?**
  _High betweenness centrality (0.038) - this node is a cross-community bridge._
- **What connects `L`, `L`, `g` to the rest of the system?**
  _138 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `runners.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.10202655485674354 - nodes in this community are weakly interconnected._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.04878048780487805 - nodes in this community are weakly interconnected._
- **Should `HttpError` be split into smaller, more focused modules?**
  _Cohesion score 0.09855072463768116 - nodes in this community are weakly interconnected._