# Graph Report - docker-github-runners  (2026-12-03)

## Corpus Check
- 66 files · ~18,457 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 7 file(s) not represented in the graph (top: (none) 4, .example 1, .lock 1)

## Summary
- 420 nodes · 1143 edges · 16 communities (12 shown, 4 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 3 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `c668ea5f`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- runners.ts
- package.json
- schema.ts
- auth.ts
- docker.ts
- compilerOptions
- GitHub Actions Runners - Docker Setup
- Repository Guidelines
- panel/AGENTS.md
- postcss.config.mjs
- tenantRoute
- accounts.ts
- AppShell.tsx
- password/route.ts
- layout.tsx

## God Nodes (most connected - your core abstractions)
1. `db()` - 41 edges
2. `HttpError` - 37 edges
3. `platformRoute()` - 32 edges
4. `next` - 30 edges
5. `audit()` - 28 edges
6. `tenantRoute()` - 28 edges
7. `api()` - 25 edges
8. `updateRunner()` - 18 edges
9. `adoptLegacy()` - 18 edges
10. `runnerAction()` - 16 edges

## Surprising Connections (you probably didn't know these)
- `logout()` --calls--> `api()`  [EXTRACTED]
  panel/src/components/AppShell.tsx → panel/src/lib/client.ts
- `AccountPage()` --calls--> `AccountForm()`  [EXTRACTED]
  panel/src/app/account/page.tsx → panel/src/components/AccountForm.tsx
- `AdminPage()` --calls--> `AdminPanel()`  [EXTRACTED]
  panel/src/app/admin/page.tsx → panel/src/components/AdminPanel.tsx
- `POST()` --calls--> `adoptLegacy()`  [EXTRACTED]
  panel/src/app/api/admin/legacy/[name]/adopt/route.ts → panel/src/lib/runners.ts
- `GET()` --calls--> `platformRoute()`  [EXTRACTED]
  panel/src/app/api/admin/legacy/route.ts → panel/src/lib/api.ts

## Import Cycles
- None detected.

## Communities (16 total, 4 thin omitted)

### Community 0 - "runners.ts"
Cohesion: 0.08
Nodes (59): dynamic, GET(), dynamic, GET(), dynamic, GET(), decryptSecret(), encryptSecret() (+51 more)

### Community 1 - "package.json"
Cohesion: 0.06
Nodes (32): dependencies, next, postgres, react, react-dom, zod, devDependencies, tailwindcss (+24 more)

### Community 2 - "schema.ts"
Cohesion: 0.07
Nodes (58): InvitePage(), submit(), Peek, LoginPage(), submit(), AccountForm(), submit(), AdminPanel() (+50 more)

### Community 3 - "auth.ts"
Cohesion: 0.10
Nodes (26): attempts, fail(), LIMITS, locked(), POST(), POST(), Ctx, dynamic (+18 more)

### Community 4 - "docker.ts"
Cohesion: 0.21
Nodes (10): ContainerInspect, ContainerSummary, CreateContainerBody, docker, DockerError, json(), ok(), request() (+2 more)

### Community 5 - "compilerOptions"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 6 - "GitHub Actions Runners - Docker Setup"
Cohesion: 0.12
Nodes (16): Como Executar, Configuração Inicial, Dados e segredos, Desenvolvimento local, Escalar (Rodar múltiplos runners), GitHub Actions Runners - Docker Setup, Isolamento entre tenants, Monitoramento (+8 more)

### Community 7 - "Repository Guidelines"
Cohesion: 0.22
Nodes (8): Agent-Specific Instructions, Build, Test, and Development Commands, Coding Style & Naming Conventions, Commit & Pull Request Guidelines, Project Structure & Module Organization, Repository Guidelines, Security & Configuration, Testing Guidelines

### Community 11 - "tenantRoute"
Cohesion: 0.15
Nodes (16): dynamic, GET(), Ctx, DELETE(), dynamic, GET(), PUT(), dynamic (+8 more)

### Community 12 - "accounts.ts"
Cohesion: 0.07
Nodes (69): nextConfig, POST(), POST(), DELETE(), DELETE(), POST(), Ctx, DELETE() (+61 more)

### Community 13 - "AppShell.tsx"
Cohesion: 0.17
Nodes (19): AccountPage(), dynamic, AdminPage(), dynamic, dynamic, Home(), dynamic, TeamPage() (+11 more)

### Community 14 - "password/route.ts"
Cohesion: 0.32
Nodes (6): dynamic, GET(), POST(), run(), userRoute(), changePasswordSchema

## Knowledge Gaps
- **7 isolated node(s):** `react-dom`, `@tailwindcss/postcss`, `@types/node`, `@types/react`, `@types/react-dom` (+2 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 138 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `next` connect `accounts.ts` to `package.json`, `auth.ts`, `tenantRoute`, `AppShell.tsx`, `password/route.ts`, `layout.tsx`?**
  _High betweenness centrality (0.123) - this node is a cross-community bridge._
- **What connects `react-dom`, `@tailwindcss/postcss`, `@types/node` to the rest of the system?**
  _7 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `runners.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.08283730158730158 - nodes in this community are weakly interconnected._
- **Why does `api()` connect `schema.ts` to `AppShell.tsx`?**
  _High betweenness centrality (0.036) - this node is a cross-community bridge._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.058823529411764705 - nodes in this community are weakly interconnected._
- **Why does `HttpError` connect `accounts.ts` to `tenantRoute`, `runners.ts`, `auth.ts`, `docker.ts`?**
  _High betweenness centrality (0.035) - this node is a cross-community bridge._
- **Should `schema.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.06924882629107981 - nodes in this community are weakly interconnected._