# GitHub Actions Runners - Docker Setup

Este projeto permite rodar múltiplos runners do GitHub Actions localmente usando Docker, com suporte para escalabilidade e isolamento.

## Painel de Runners multi-tenant (`panel/`)

Aplicação Next.js (App Router) + Bun + Postgres para criar e gerenciar runners do GitHub Actions pelo navegador, para **vários tenants**, cada um com **vários usuários**.

### Subir

```bash
cp .env.example .env     # defina POSTGRES_PASSWORD, SECRETS_KEY (openssl rand -hex 32), ADMIN_EMAIL e ADMIN_PASSWORD
docker compose up -d --build db panel   # só o painel e o banco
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

- **Docker-in-Docker próprio** (`docker:dind`, privilegiado, só ele): os jobs que usam Docker apontam para esse daemon. Ele não monta o socket do host, mas o modo privilegiado não é uma fronteira de segurança forte.
- **Rede bridge dedicada** por instância (`gh-net-…`) separa a descoberta e as conexões diretas entre daemons por padrão; não é firewall completo nem impede acesso a serviços de rede acessíveis pelo host.
- **Volume de trabalho** próprio (`gh-work-…`), compartilhado só entre o runner e o dind da instância.
- **Limites de CPU, RAM, RAM+swap e PIDs** em cada container: o runner executa os passos shell e o DinD executa os containers do job. Ambos têm limites; não trate a quota do DinD como limite do Runner.Worker. O painel contabiliza os dois no orçamento.
- O tenant **não escolhe** pastas do host, imagens arbitrárias nem variáveis reservadas (`ACCESS_TOKEN`, `DOCKER_*`…). Todos usam a imagem `myoung34/github-runner:latest`; é possível escolher DinD ou somente shell, sem daemon/socket Docker.
- Toda rota deriva o tenant da **sessão**, nunca da requisição: pedir o runner de outro tenant devolve 404.

> O DinD é privilegiado. Não execute PRs públicos, forks ou código não confiável nesses runners, mesmo em modo shell/efêmero. O PAT de registro existe no ambiente do container e a workspace pode persistir. Um runner efêmero significa um job por registro, não uma VM descartável nem limpeza garantida. Use GitHub-hosted ou VM realmente descartável sem credenciais permanentes para código não confiável. O painel controla o socket do host e continua sendo um componente privilegiado.

### Quotas e scale

O admin define por tenant: máx. de runners, máx. de instâncias (total) e CPU/memória **por container**. Cada runner tem de 1 a **10 instâncias** (scale); mudar só o scale adiciona/remove instâncias sem tocar nas existentes quando a configuração já está reconciliada (botões −/+ no card). A alteração de configuração recria os slots necessários, um a um. Cada instância se registra no GitHub com nome único (`<nome>`, `<nome>-2`, …). Não reutilize nomes no mesmo escopo GitHub, inclusive em outro painel ou runner manual.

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

## Dimensionamento e manutenção segura

O `docker-compose.yml` atual sobe banco, painel e túnel; os runners são gerenciados pelo painel, não por `docker compose --scale org-runner`. Os serviços existentes permanecem; não é necessário criar novos serviços no Compose para escalar runners.

### Capacidade de CPU e RAM

1. Observe primeiro a capacidade do **host Docker** (inclusive quando Docker Desktop usa uma VM), RAM disponível, processos e serviços já ativos. Defina `RUNNER_HOST_CPU_BUDGET` e `RUNNER_HOST_MEMORY_BUDGET_MB` no `.env` abaixo da capacidade do Docker, considerando os demais serviços. Sem valores explícitos, o painel usa 80% da capacidade total informada pelo Docker. Não é garantia de recursos livres.
2. Defina os limites por container nas quotas do tenant, considerando a maior etapa do job e a memória do próprio listener. Cada slot DinD reserva **dois** limites (runner + daemon); shell sem DinD reserva um. Por exemplo, uma quota de 2 CPU/2 GiB por container significa teto agregado de 4 CPU/4 GiB por slot DinD, antes da margem do host. A escala considera todos os slots configurados, inclusive parados; ela não presume que os jobs usarão pouco recurso.
3. O painel bloqueia crescimento acima do orçamento e início de configuração superalocada. Reduções continuam permitidas; pare os runners afetados antes de reduzir a quota de CPU/RAM por container. O lock de capacidade serializa alterações entre tenants no painel e usa um advisory lock de sessão no Postgres local; não use pooler em modo transaction pooling para essa conexão. Não depende do GitHub Actions para reservar recursos.
4. Quando a leitura local Linux de `/proc/meminfo`, `/proc/loadavg` e `pid_max` é compatível com o Docker, o painel também recusa crescimento/início sob pressão. Ajuste `RUNNER_HOST_MIN_AVAILABLE_MEMORY_MB` e `RUNNER_HOST_MAX_TASKS` conforme a operação; por padrão, usa margem de 15% da RAM e 80% de pid_max. A contagem do loadavg é número estimado de tarefas/threads, **não** número de zumbis. Em ambiente onde /proc não representa o host Docker, a pressão não é medida de forma confiável: o orçamento agregado segue valendo; se limites explícitos de pressão forem configurados, a admissão falha fechada. Não há garantia contra picos de processos ou RAM de outros serviços nem contra OOM dentro do limite de um job.
5. O runner e o DinD recebem `init:true` (repassa sinais e recolhe filhos órfãos), teto de PIDs (`RUNNER_CONTAINER_PIDS_LIMIT`, ajustável, padrão 2048 por container) e rotação de logs. O daemon DinD também pede init para os containers internos. O init **não** recolhe zumbis cujo processo-pai ainda está vivo e não executou wait; corrija o processo-pai identificado. Não mate processos automaticamente. PIDs incluem threads; ajuste o limite a workloads como navegadores e testes em paralelo. DinD privilegiado não é fronteira contra código malicioso.

### Coordenação dos workflows

- Mantenha labels de pools coerentes: `docker,linux,x64` continua disponível como padrão para os slots DinD. Para shell sem daemon, use labels distintos (por exemplo `shell,linux,x64`) e atualize os jobs correspondentes; o formulário não permite anunciar `docker` no modo shell.
- Use grupos de runners restritos aos repositórios/workflows confiáveis. Não compartilhe grupo Docker privilegiado com código de terceiros. As PRs deste repo público usam GitHub-hosted; o push em main e o disparo manual conservam seleção self-hosted. A configuração do grupo no GitHub é defesa indispensável, pois uma PR pode alterar um workflow.
- Um job coordenador não deve ocupar o único slot capaz de executar jobs de que ele está aguardando (ex.: dispatch + polling síncrono). Use um slot/grupo separado para coordenação ou dispatch assíncrono com verificação por `workflow_run` e SHA. Garanta capacidade para os jobs simultâneos realmente necessários; distribuir jobs de memória intensiva em lotes/shards pode ser melhor que aumentar a escala sem RAM.
- Antes de editar, reduzir escala ou trocar o DinD, drene os jobs. O painel checa o estado busy fresco do GitHub nos slots afetados e recusa mudanças quando há execução conhecida ou consulta indisponível. É uma proteção de melhor esforço: o GitHub ainda pode atribuir um job entre a consulta e a parada. Parar/reiniciar/excluir explicitamente pode interromper jobs. Não use a interface para forçar reinício de um runner ocupado.
- As mudanças de limites só entram nos containers quando forem reconciliados (Iniciar ou Salvar) após a atualização do painel. Planeje uma janela e faça uma instância por vez; não reinicie todos automaticamente.

### Diagnóstico passivo no host

Código 137 significa término por SIGKILL; sozinho não comprova OOM. Observe sem alterar processos ou containers:

```sh
free -m
cat /proc/sys/kernel/pid_max
cat /proc/loadavg
# agrupar processos zumbis por PPID (sem imprimir linha de comando, que pode conter segredos)
ps -eo stat,ppid | awk '$1 ~ /^Z/ {n[$2]++} END {for (p in n) print n[p], p}' | sort -nr | head
# para investigar o pai identificado (substitua PID localmente)
ps -p PID -o pid,ppid,stat,comm
cat /proc/PID/cgroup
docker stats --no-stream
docker inspect --format '{{.State.OOMKilled}} {{.State.ExitCode}}' CONTAINER
```

Verifique os logs do kernel/cgroup e o job correspondente antes de atribuir causa. Um subprocesso pode sofrer OOM sem que o container inteiro marque `OOMKilled`. A pressão de PIDs pode existir mesmo com CPU ociosa. Não publique saídas contendo identificadores ou infraestrutura privada.

### Atualização e rollback

- Faça backup do banco e da chave de segredos conforme acima; salve a configuração atual. Valide sem exibir valores secretos: `docker compose config --quiet`.
- Atualize o painel em janela de manutenção. Os runners existentes são containers irmãos e não são recriados ao reiniciar apenas o painel. Drene/pare os slots que pretende reconciliar, ajuste os orçamentos e limites, depois inicie gradualmente.
- Confira que o GitHub registra cada slot correto e execute primeiro um job sintético de baixo risco (sem secrets/produção). Só depois aumente carga. Verifique OOM, PID pressure, uso de CPU/memória, logs e tempo de fila.
- Em rollback, volte à versão anterior do painel e à configuração anterior aprovada; isso não apaga o banco nem recria automaticamente os runners. Se optar por reconciliar containers com a versão antiga, drene-os novamente. Não faça `docker compose down -v` como rollback.

## Monitoramento

```bash
docker compose logs -f panel
```

A atividade de registro/execução aparece no painel e em **Settings > Actions > Runners** da organização ou repositório. A visibilidade de um container não prova que um runner registrou corretamente.

## Observações de segurança

O socket do Docker montado no **painel** equivale a controle privilegiado do host. Mantenha o bind padrão localhost, admin restrito, TLS e tokens com escopo mínimo. Não use o painel para executar código público ou não confiável. O Docker daemon próprio só reduz exposição do socket do host; não substitui isolamento por VM.
