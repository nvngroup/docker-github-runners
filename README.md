# GitHub Actions Runners - Docker Setup

Este projeto permite rodar múltiplos runners do GitHub Actions localmente usando Docker, com suporte para escalabilidade e isolamento.

## Painel de Runners multi-tenant (`panel/`)

Aplicação Next.js (App Router) + Bun + Postgres para criar e gerenciar runners do GitHub Actions pelo navegador, para **vários tenants**, cada um com **vários usuários**.

### Subir

```bash
cp .env.example .env     # defina POSTGRES_PASSWORD, SECRETS_KEY (openssl rand -hex 32), ADMIN_EMAIL e ADMIN_PASSWORD
docker compose up -d --build db panel   # só o painel e o banco (sem os runners fixos mais abaixo)
# abra http://localhost:3000 e entre com ADMIN_EMAIL / ADMIN_PASSWORD
```

O painel roda em container e fala com o Docker da máquina pelo `/var/run/docker.sock` (Docker Desktop ou Linux). Os runners são containers irmãos no mesmo Docker e continuam rodando se o painel for recriado. A porta é publicada só em `127.0.0.1` (`PANEL_BIND=0.0.0.0` libera a rede; use HTTPS na frente e `COOKIE_SECURE=true`). Se a 3000 estiver ocupada, defina `PANEL_PORT`.

### Papéis

| Papel | Pode |
|---|---|
| **Admin da plataforma** | Criar/desativar/excluir tenants, definir quotas, convidar o 1º owner, ver e parar/excluir qualquer runner, importar runners legados. Não opera runners "dentro" de um tenant. |
| **Owner** (do tenant) | Tudo do operador + convidar/remover usuários, mudar papéis, gerar link de redefinição de senha, ver a atividade do tenant. |
| **Operador** | Criar, editar, escalar, iniciar/pausar/parar/excluir runners do tenant. |
| **Leitor** | Só visualizar runners e logs. |

Não há cadastro aberto: o admin cria o tenant (com o e-mail do owner) e o painel gera um **link de convite** (válido por 7 dias, uso único). O painel não envia e-mail: copie o link e envie à pessoa. O owner convida a equipe do mesmo jeito. Cada usuário pertence a um único tenant.

### Isolamento entre tenants

Os runners **não montam o `docker.sock` do host**. Cada instância é um conjunto isolado:

- **Docker-in-Docker próprio** (`docker:dind`, privilegiado, só ele): os jobs que usam Docker rodam dentro dele e não enxergam o host nem outros tenants.
- **Rede privada** por instância (`gh-net-…`): um runner só alcança o próprio dind, nunca o de outro tenant (nem de outra instância).
- **Volume de trabalho** próprio (`gh-work-…`), compartilhado só entre o runner e o dind da instância.
- **Limites de CPU e memória** por instância (definidos pelo admin em cada tenant), aplicados ao dind, onde os jobs executam.
- O tenant **não escolhe** pastas do host, imagens arbitrárias nem variáveis reservadas (`ACCESS_TOKEN`, `DOCKER_*`…). Todo runner usa a imagem `myoung34/github-runner:latest` com Docker-in-Docker isolado.
- Toda rota deriva o tenant da **sessão**, nunca da requisição: pedir o runner de outro tenant devolve 404.

> O dind é privilegiado (necessário para rodar Docker dentro de um container). Ele isola os tenants entre si e do socket do host, mas não é uma fronteira tão forte quanto uma VM por tenant: use o painel com tenants em que você confia minimamente, ou rode-o numa máquina dedicada.

### Quotas e scale

O admin define por tenant: máx. de runners, máx. de instâncias (total) e CPU/memória por instância. Cada runner tem de 1 a **5 instâncias** (scale); mudar só o scale adiciona/remove instâncias sem tocar nas existentes (botões −/+ no card), e mudar qualquer outra config recria os runners um a um (rolling), preservando o cache de imagens do dind. Cada instância se registra no GitHub com nome único (`<nome>`, `<nome>-2`, …).

### Dados e segredos

- **Postgres** guarda tenants, usuários, convites, runners e auditoria. O volume `panel-db` mantém os dados; faça backup dele **e da `SECRETS_KEY`**.
- Os PATs são cifrados no banco (AES-256-GCM com `SECRETS_KEY`); a API nunca os devolve ao navegador, e ao editar, deixar o token em branco mantém o atual.
- Senhas usam scrypt; sessões ficam no banco (desativar um usuário ou tenant derruba a sessão na hora); convites e links de senha são guardados só como hash e valem uma vez.
- Parar e excluir enviam `SIGTERM` com 30 s de tolerância, para o runner se desregistrar do GitHub.
- Esqueceu a senha do admin? Defina `ADMIN_FORCE_PASSWORD=true` com o `ADMIN_EMAIL`/`ADMIN_PASSWORD` desejados e reinicie o painel.

### Runners criados antes do multi-tenant

Containers criados pela versão anterior do painel (sem tenant) aparecem para o admin na aba **Legados**. **Importar** lê a config e o token dos containers, grava no banco dentro do tenant escolhido e recria o runner no novo modelo (com Docker isolado); ele fica offline por alguns segundos.

### Desenvolvimento local

```bash
docker compose up -d db          # Postgres em 127.0.0.1:5433
cd panel
bun install
# panel/.env: DATABASE_URL=postgres://panel:<POSTGRES_PASSWORD>@127.0.0.1:5433/panel, SECRETS_KEY, ADMIN_EMAIL, ADMIN_PASSWORD
bun run dev
```

## Configuração Inicial

Os runners fixos abaixo (`org-runner` e `personal-runner`) continuam funcionando como antes e são independentes do painel.

1. **Crie o arquivo `.env`**:

    ```bash
    cp .env.example .env
    ```

2. **Configure suas credenciais**:
    Edite o arquivo `.env` e preencha com:
    - `GITHUB_PAT`: Seu Personal Access Token (necessita escopos `repo`, `admin:org`, `workflow`).
    - `ORG_NAME`: Nome da sua organização no GitHub.
    - `PERSONAL_REPO_URL`: URL do repositório pessoal que deseja atender.

## Como Executar

### Subir um runner de cada tipo

```bash
docker compose up -d
```

### Escalar (Rodar múltiplos runners)

Para rodar, por exemplo, 3 instâncias do runner de organização:

```bash
docker compose up -d --scale org-runner=3
```

### Parar tudo

```bash
docker compose down
```

## Monitoramento

Você pode ver os logs dos runners em tempo real com:

```bash
docker compose logs -f
```

E conferir no painel do GitHub:

- **Org**: Settings > Actions > Runners
- **Repo**: Settings > Actions > Runners

## Observações de Segurança

- Runners "Self-hosted" em repositórios **públicos** são um risco de segurança. Use apenas em repositórios **privados**.
- O uso do `docker.sock` permite que os runners executem comandos Docker, mas dá ao container privilégios de root no host Docker.
