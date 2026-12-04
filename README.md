# service-order-service

Microsserviço de Ordem de Serviço (OS) do Tech Challenge FIAP, Fase 4. NestJS 11 + TypeScript.

## Visão geral

O serviço é dono do ciclo de vida da OS: abertura, itens, status, histórico e a participação na saga de orçamento, pagamento e execução. Cadastros, catálogo, estoque e login continuam no monolito, consultado por HTTP com circuit breaker.

- PostgreSQL próprio, RabbitMQ com outbox e inbox, e saga **coreografada** com compensações (ver [Saga](#saga)).
- A saga vem desligada (`SAGA_ENABLED=false`) até o Billing e a Execução existirem; com ela desligada, o status muda pela API, como no monolito.
- Traces, logs e métricas por OpenTelemetry; Docker, manifestos Kubernetes e CI prontos, com o deploy desativado.

## Documentação

| Documento | Conteúdo |
| --- | --- |
| [Arquitetura](docs/arquitetura.md) | contexto, containers, camadas, fluxo de abertura, implantação e decisões |
| [Handoff para a infra](docs/infra-handoff.md) | checklist, dependências, configuração, primeira subida e operação |
| [Kubernetes](k8s/README.md) | manifestos, ordem de subida e cluster local |
| [Contratos de eventos](contracts/events) | JSON Schema de cada evento |
| Swagger | `/docs` com a aplicação rodando |

## Requisitos da fase

| Requisito | Onde |
| --- | --- |
| Microsserviço com banco próprio | [Banco de dados](#banco-de-dados) |
| Comunicação assíncrona | [Mensageria](#mensageria) (RabbitMQ) |
| Saga com justificativa e compensações | [Saga](#saga) |
| Cobertura de testes ≥ 80% | [Evidência de cobertura](#evidência-de-cobertura) |
| Fluxo completo em BDD | [`test/bdd/features`](test/bdd/features) |
| Docker e Kubernetes | [`Dockerfile`](Dockerfile), [`k8s/`](k8s/README.md) |
| CI/CD com qualidade de código (Sonar) | [Branch e CI](#branch-e-ci) |
| Resiliência na chamada ao monolito | [Consulta ao monolito](#consulta-ao-monolito) (opossum) |
| Observabilidade | [Observabilidade](#observabilidade) |
| Documentação da arquitetura | [docs/arquitetura.md](docs/arquitetura.md) |

## Mensageria

RabbitMQ com exchange `topic` (`workshop.events`). O tipo do evento é a routing key.

```mermaid
flowchart LR
  subgraph Serviço de OS
    TX[(Postgres: OS + outbox<br/>na mesma transação)] --> R[Relay do outbox]
    C[Consumidor] --> H[Handler + inbox<br/>na mesma transação]
  end
  R -- publica com confirmação --> X{{workshop.events}}
  X -- eventos com handler --> Q[service-order-service.events]
  Q --> C
  C -- falhou --> RT[.retry<br/>espera e volta]
  RT --> Q
  C -- inválida ou esgotou tentativas --> D[.dlq]
```

- **Outbox:** o evento é gravado na mesma transação que a OS. O relay publica em ordem e só marca como publicado depois da confirmação do broker. Um lock no Postgres garante que só uma réplica publique por vez.
- **Inbox:** o `messageId` é registrado em `processed_messages` na mesma transação do handler. Mensagem repetida é ignorada; se o handler falhar, tudo é desfeito e a mensagem é processada de novo.
- **Retry e DLQ:** falha no handler vai para `.retry` e volta depois de `MESSAGING_RETRY_DELAY_MS`. Depois de `MESSAGING_MAX_ATTEMPTS` tentativas, ou se a mensagem for inválida, vai para `.dlq`, com o motivo no header `x-failure-reason`.
- **Broker fora do ar:** a API continua funcionando, os eventos ficam no outbox e o serviço reconecta sozinho, com espera crescente. O `/health/ready` mostra `connected` sem derrubar a réplica.
- **Desligamento:** para de consumir, espera as mensagens em andamento e confirma antes de fechar.
- A entrega é *at-least-once*: quem consome eventos deste serviço também precisa ignorar `messageId` repetido.

Envelope: `{ messageId, type, version, sagaId, correlationId, occurredAt, payload }`.

O driver `memory` não é durável e serve para testes. Mudar `MESSAGING_RETRY_DELAY_MS` depois que a fila `.retry` existe exige apagar essa fila, porque o RabbitMQ não altera os argumentos de uma fila já criada.

## Saga

O fluxo da OS envolve três serviços: **OS** (este), **Billing** (orçamento e pagamento) e **Execução** (diagnóstico e reparo). O pagamento acontece antes da execução.

### Por que coreografia

Optamos por **coreografia**: cada serviço reage aos eventos dos outros, sem um orquestrador central.

- **Poucos participantes e fluxo linear:** são três serviços e um caminho principal. Um orquestrador seria mais um serviço para construir, implantar e manter disponível.
- **Autonomia dos times:** cada grupo evolui o próprio serviço combinando só os contratos dos eventos, que estão versionados em [`contracts/events`](contracts/events).
- **Sem ponto único de falha:** se um serviço cai, os eventos ficam no RabbitMQ e são processados quando ele volta.
- **Custo assumido:** o fluxo completo fica espalhado entre os serviços. Para compensar, ele está documentado aqui, os eventos carregam `sagaId` (o id da OS) e `correlationId`, e esses ids aparecem nos logs e traces.

### Fluxo

```mermaid
sequenceDiagram
  participant OS as OS
  participant EX as Execução
  participant BI as Billing
  OS->>EX: service-order.opened
  EX->>OS: diagnosis.started (em_diagnostico)
  EX->>OS: diagnosis.completed (aguardando_aprovacao, itens travados)
  OS->>BI: service-order.quote-requested
  OS-->>BI: stock.reservation-requested
  BI->>OS: quote.sent
  BI->>OS: quote.approved
  BI->>OS: payment.confirmed (em_execucao)
  EX->>OS: execution.completed (finalizada)
  Note over OS: entregue continua manual
```

| Passo da saga | Status da OS | Espera | Prazo |
| --- | --- | --- | --- |
| `AWAITING_DIAGNOSIS` | `recebida` | `diagnosis.started` ou `diagnosis.completed` | sem prazo (trabalho do mecânico) |
| `IN_DIAGNOSIS` | `em_diagnostico` | `diagnosis.completed` | sem prazo |
| `AWAITING_QUOTE` | `aguardando_aprovacao` | `quote.sent` | `SAGA_QUOTE_TIMEOUT_MS` (1 h) |
| `AWAITING_CUSTOMER` | `aguardando_aprovacao` | `quote.approved` ou `quote.rejected` | `SAGA_APPROVAL_TIMEOUT_MS` (7 dias) |
| `AWAITING_PAYMENT` | `aguardando_aprovacao` | `payment.confirmed` | `SAGA_PAYMENT_TIMEOUT_MS` (1 dia) |
| `IN_EXECUTION` | `em_execucao` | `execution.completed` | sem prazo |
| `COMPLETED` / `COMPENSATED` | final | nada | |

A OS vai para `aguardando_aprovacao` ao receber `diagnosis.completed`, e não no `quote.sent`. Assim os itens ficam travados antes de o Billing calcular o orçamento, e o valor cobrado não muda depois.

### Compensações (rollback)

| Gatilho | O que a OS faz | Eventos publicados |
| --- | --- | --- |
| `diagnosis.failed` | cancela | `service-order.cancelled` |
| `diagnosis.completed` sem itens | cancela | `service-order.cancelled` |
| `quote.rejected` | marca `rejeitada` | `stock.release-requested` |
| `quote.failed` ou `payment.failed` | cancela | `service-order.cancelled` + `stock.release-requested` |
| prazo esgotado (orçamento, cliente ou pagamento) | cancela | `service-order.cancelled` + `stock.release-requested` |
| `execution.failed` | cancela | `service-order.cancelled` com `refundRequired: true` + `stock.release-requested` |
| cancelamento ou remoção via API | cancela | `service-order.cancelled` (com estorno se já estava em execução) + `stock.release-requested` |
| `payment.confirmed` depois do cancelamento | mantém cancelada | `service-order.cancelled` com `refundRequired: true` |

`stock.release-requested` só é publicado quando houve reserva, ou seja, quando a OS tinha peças ou insumos.

### Garantias

- Mudança de status, estado da saga e eventos de saída são gravados na mesma transação (outbox). Não existe OS alterada sem o evento correspondente, nem o contrário.
- Mensagem repetida é ignorada (inbox por `messageId`).
- Payload fora do contrato vai direto para a DLQ, sem novas tentativas.
- Evento que chega **antes** do passo dele (por exemplo, `payment.confirmed` processado antes de `quote.sent`, já que o consumo é paralelo) volta para o retry e é aplicado quando a saga chegar lá. Se nunca chegar, vai para a DLQ com o motivo. Evento **atrasado** (a saga já passou daquele passo) é ignorado.
- Cancelamento via API e evento simultâneos não geram compensação dupla: a OS e a saga são travadas sempre na mesma ordem, o que também evita deadlock.
- O job de prazos roda em todas as réplicas, e cada saga vencida é processada uma vez.

### Contratos

Cada evento tem um JSON Schema versionado em [`contracts/events`](contracts/events), gerado a partir do código com `npm run contracts:export`. Um teste falha se os arquivos ficarem desatualizados.

- **Eventos publicados:** são validados antes de gravar no outbox e não aceitam campos extras.
- **Eventos consumidos:** aceitam campos extras, para o produtor poder evoluir sem quebrar a OS. Uma mudança incompatível exige nova versão (`version` no envelope).
- **Valores:** monetários em texto com duas casas (`"139.80"`); tipos de item `SERVICE`, `PART` e `SUPPLY`.

### `SAGA_ENABLED`

- `false` (padrão, enquanto Billing e Execução não existem): nenhum evento é publicado, a fila não recebe eventos e o status muda pela API, como antes.
- `true`: só os eventos mudam o status. A API recusa com `409` a mudança manual de status e a aprovação, exceto `finalizada → entregue`. Itens, cancelamento e remoção continuam pela API.
- OS abertas com a saga desligada não têm estado de saga, e eventos para elas são ignorados.

### O que os outros serviços precisam saber

- **Billing:** a API de clientes do monolito não devolve e-mail, então o Billing precisa buscar o contato do cliente pelo `customer.id` de `service-order.quote-requested`. A rota de aprovação por e-mail do front (`/aprovacao/...`) passa a ser dele.
- **Estoque:** ninguém consome `stock.reservation-requested` e `stock.release-requested` ainda. Enquanto isso o estoque do monolito não é baixado pelas OS deste serviço.
- **Todos:** a entrega é *at-least-once*, então quem consome precisa ignorar `messageId` repetido.

## Observabilidade

Traces, logs e métricas saem da aplicação via OpenTelemetry. Coletor e dashboards ficam com a infraestrutura.

**Traces**
- Auto-instrumentação de HTTP, Express, Nest e Postgres, como no monolito.
- O trace atravessa a fila: o contexto da requisição é gravado no outbox (`trace_context`), a publicação gera um span `publish <evento>` (PRODUCER) com `traceparent` nos headers e o consumo gera `process <evento>` (CONSUMER) no mesmo trace. Retry e DLQ continuam o trace.
- A query string é removida de todos os spans (a consulta pública recebe o CPF/CNPJ na URL).

**Logs** (pino, JSON em produção)
- Todo log tem `trace.id` e `span.id`. Logs gerados ao tratar uma mensagem também têm `sagaId` (id da OS) e `correlationId`.
- O header `authorization` e a query string não aparecem.

**Métricas**

| Métrica | Tipo | Atributos |
| --- | --- | --- |
| `workshop.requests` | contador | `resource`, `outcome` (`success`, `not_found`, `rejected`, `failure`, `short_circuited`) |
| `workshop.circuit_breaker.state` | gauge | `resource`; 0 fechado, 1 em teste, 2 aberto |
| `messaging.messages.published` | contador | `type` |
| `messaging.messages.consumed` | contador | `type`, `outcome` (`processed`, `duplicate`, `unhandled`, `retried`, `dead_lettered`) |
| `messaging.outbox.pending` | gauge | mensagens ainda não publicadas |
| `saga.events` | contador | `type`, `result` (`applied`, `ignored`, `deferred`) |
| `saga.compensations` | contador | `trigger` (evento, `timeout` ou `manual`) |

Sugestões de alerta para a infra: breaker em `2` por mais de 1 minuto, `messaging.outbox.pending` crescendo, qualquer `dead_lettered` e aumento de `saga.compensations` com `trigger=timeout`.

**Envs**
- Mesmo padrão do monolito: `OTEL_EXPORTER_OTLP_ENDPOINT` envia traces e métricas por OTLP.
- Para ver tudo no stdout: `OTEL_TRACES_EXPORTER=console` e `OTEL_METRICS_EXPORTER=console`.
- O intervalo das métricas é `OTEL_METRIC_EXPORT_INTERVAL` (padrão 30000 ms).

## Domínio

`src/service-order` segue Clean Architecture: `domain` (regras) e `application` (casos de uso e portas) não dependem de NestJS nem de Prisma.

```mermaid
stateDiagram-v2
  [*] --> recebida
  recebida --> em_diagnostico
  em_diagnostico --> aguardando_aprovacao
  aguardando_aprovacao --> em_execucao
  aguardando_aprovacao --> rejeitada
  em_execucao --> finalizada
  finalizada --> entregue
  recebida --> cancelada
  em_diagnostico --> cancelada
  aguardando_aprovacao --> cancelada
  em_execucao --> cancelada
```

- Itens só podem ser alterados em `recebida` e `em_diagnostico`.
- Uma OS sem itens não vai para `aguardando_aprovacao`.
- Cancelar ou remover uma OS em `em_execucao` exige administrador. A saga pode cancelar sem usuário.
- Remover uma OS em andamento também a cancela. Uma OS já encerrada é removida sem mudar de status.
- Nome e preço dos itens são copiados do catálogo no momento da inclusão.
- O estoque é conferido pela quantidade total pedida na OS, sem reserva nem baixa.
- Alterações concorrentes na mesma OS são recusadas pela `version`.

## Banco de dados

PostgreSQL exclusivo deste serviço, acessado com Prisma 7.

| Tabela | Conteúdo |
| --- | --- |
| `service_orders` | OS, com snapshot de mecânico, cliente e veículo |
| `service_order_items` | serviços, peças e insumos, com nome e preço do momento da inclusão |
| `service_order_status_history` | transições de status |
| `outbox_messages` | mensagens a publicar |
| `processed_messages` | mensagens já consumidas |
| `service_order_sagas` | passo atual da saga, prazo e reserva de estoque |

IDs de cliente, veículo, mecânico e catálogo são referências externas ao monolito, sem chave estrangeira: nenhum serviço acessa o banco de outro. `service_orders.version` controla a concorrência: cada gravação é uma transação única (OS, itens e histórico) que só vale para a versão lida.

As restrições `CHECK` ficam na migration, porque o schema do Prisma não as representa.

## API

Mesmas rotas e mesmo JSON do monolito, para o front continuar funcionando. Documentação completa no Swagger (`/docs`).

| Rota | O que faz |
| --- | --- |
| `POST /ordens-servico` | abre a OS |
| `GET /ordens-servico?status=&clienteId=` | lista por prioridade |
| `GET /ordens-servico/metricas/tempo-medio` | tempo médio de execução |
| `GET /ordens-servico/:id` | detalhe com histórico |
| `PATCH /ordens-servico/:id/status` | avança o status |
| `POST /ordens-servico/:id/aprovar-orcamento` | aprova o orçamento |
| `DELETE /ordens-servico/:id` | remove |
| `POST /ordens-servico/:id/{servicos,pecas,insumos}` | inclui item ou altera a quantidade |
| `DELETE /ordens-servico/:id/{servicos,pecas,insumos}/:itemId` | remove item |
| `GET /publico/ordens-servico/:id?numDocumento=` | consulta do cliente, sem JWT |

- Toda rota exige o JWT de acesso emitido pelo monolito (HS256), exceto a consulta pública, o health e o Swagger.
- Erros: `{ statusCode, error, message }`. `409` indica alteração concorrente e `503`, monolito indisponível.
- A query string não vai para logs nem traces, porque a consulta pública recebe o CPF/CNPJ na URL.
- A solicitação de aprovação por e-mail (`POST /aprovacao/:osId/solicitar`) não faz parte deste serviço: será do Billing.

## Consulta ao monolito

Cadastro e catálogo continuam no monolito e são consultados por HTTP, com o JWT de quem fez a requisição. Nome, documento, placa e preço são copiados para a OS, então consultar, cancelar ou avançar uma OS existente não depende do monolito.

| Porta | Rotas do monolito |
| --- | --- |
| `RegistryGateway` | `/usuarios/:id`, `/clientes/:id`, `/veiculos/:id` |
| `CatalogGateway` | `/servico/:id`, `/pecas/:id`, `/insumos/:id` |

Cada recurso tem seu próprio circuit breaker ([opossum](https://github.com/nodeshift/opossum)):

```mermaid
stateDiagram-v2
  [*] --> fechado
  fechado --> aberto: falhas acima do limite
  aberto --> em_teste: após o tempo de espera
  em_teste --> fechado: chamada funcionou
  em_teste --> aberto: chamada falhou
```

| Resposta do monolito | Resultado | Conta como falha |
| --- | --- | --- |
| 200 válido | dados | não |
| 404 de registro | não encontrado | não |
| 401 / 403 | não autenticado / sem permissão | não |
| outros 4xx, inclusive 404 de rota inexistente | indisponível | não |
| 408, 425, 429, 5xx, timeout, conexão, redirecionamento ou resposta malformada | indisponível | sim |

Com o circuito aberto, a chamada falha na hora, sem tocar no monolito. A indisponibilidade do monolito não derruba o `/health/ready`.

## Variáveis de ambiente

| Env | Default | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | porta HTTP |
| `SERVICE_ORDER_DATABASE_URL` | obrigatória | conexão com o PostgreSQL do serviço |
| `JWT_ACCESS_SECRET` | obrigatória | segredo do token de acesso, o mesmo usado pelo monolito |
| `CORS_ORIGIN` | `http://localhost:5173` | origem do front |
| `WORKSHOP_API_BASE_URL` | obrigatória | URL do monolito |
| `WORKSHOP_API_TIMEOUT_MS` | `3000` | tempo limite por chamada ao monolito |
| `WORKSHOP_API_BREAKER_ERROR_PERCENTAGE` | `50` | o circuito abre acima deste percentual de falhas |
| `WORKSHOP_API_BREAKER_MINIMUM_CALLS` | `3` | mínimo de chamadas na janela para abrir o circuito |
| `WORKSHOP_API_BREAKER_RESET_MS` | `10000` | espera antes de testar o monolito de novo |
| `LOG_LEVEL` | `info` | nível de log |
| `APP_ENV` | `development` | ambiente informado nos logs |
| `OTEL_SERVICE_NAME` | `service-order-service` | nome nos logs e traces |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | - | destino OTLP dos traces e métricas |
| `OTEL_TRACES_EXPORTER` | - | `console` imprime os spans no stdout |
| `OTEL_METRICS_EXPORTER` | - | `console` imprime as métricas no stdout |
| `OTEL_METRIC_EXPORT_INTERVAL` | `30000` | intervalo de envio das métricas |
| `OTEL_SDK_DISABLED` | - | `true` desliga traces e métricas |
| `SAGA_ENABLED` | `false` | liga a saga coreografada |
| `SAGA_QUOTE_TIMEOUT_MS` | `3600000` | prazo do Billing para enviar o orçamento |
| `SAGA_APPROVAL_TIMEOUT_MS` | `604800000` | prazo do cliente para responder |
| `SAGA_PAYMENT_TIMEOUT_MS` | `86400000` | prazo para o pagamento |
| `SAGA_TIMEOUT_CHECK_INTERVAL_MS` | `30000` | intervalo de verificação dos prazos |
| `MESSAGING_DRIVER` | `memory` | `rabbitmq` ou `memory` (só testes) |
| `RABBITMQ_URL` | obrigatória com `rabbitmq` | conexão com o RabbitMQ |
| `MESSAGING_EXCHANGE` | `workshop.events` | exchange dos eventos |
| `MESSAGING_PREFETCH` | `10` | mensagens processadas em paralelo |
| `MESSAGING_MAX_ATTEMPTS` | `5` | tentativas antes da DLQ |
| `MESSAGING_RETRY_DELAY_MS` | `5000` | espera entre tentativas |
| `MESSAGING_PUBLISH_TIMEOUT_MS` | `5000` | tempo máximo pela confirmação do broker |
| `MESSAGING_INBOUND_QUEUE` | `service-order-service.events` | fila de entrada |
| `OUTBOX_POLL_INTERVAL_MS` | `1000` | intervalo de publicação do outbox |

## Rodando local

```bash
cp .env.example .env
npm ci
npm run infra:up
npm run db:generate
npm run db:migrate
npm run start:dev
```

Preencha `JWT_ACCESS_SECRET` no `.env` antes de iniciar.

Ou com Docker, já com banco e migrations: `docker compose up --build`. As portas são ajustáveis por `SERVICE_ORDER_DB_PORT` (5434) e `SERVICE_ORDER_API_PORT` (3000).

- Swagger: `http://localhost:3000/docs`
- Health: `GET /health/live` e `GET /health/ready`

## Testes

```bash
npm run lint
npm run build
npm run test:cov
npm run test:e2e
npm run test:e2e:cov
npm run test:bdd
```

O BDD (Cucumber, em português) fica em [`test/bdd/features`](test/bdd/features). Ele roda o fluxo completo pela API real, com Postgres e RabbitMQ, simulando o Billing e a Execução por eventos: caminho feliz até a entrega, bloqueio de mudança manual, quatro compensações, prazo esgotado e pagamento depois do cancelamento. O relatório sai em `reports/bdd/relatorio.html` e, no CI, fica no artefato `bdd-report`.

Cobertura mínima global: 80% (o `test:cov` falha abaixo disso). O domínio tem mínimo de 95%.

O e2e usa Postgres e RabbitMQ reais (`npm run infra:up`) e cria um banco separado, `service_order_test`. `TEST_DATABASE_URL` troca o destino, e o nome do banco precisa terminar com `_test`, porque os testes apagam dados. `TEST_RABBITMQ_URL` troca o broker; os testes criam filas com nomes únicos e as apagam no fim.

### Evidência de cobertura

Execução de 04/12/2026, na branch `develop`:

| Suíte | Resultado |
| --- | --- |
| Unitários (`npm run test:cov`) | 596 testes em 29 suítes |
| E2E (`npm run test:e2e:cov`) | 75 testes em 8 suítes, com Postgres e RabbitMQ reais |
| BDD (`npm run test:bdd`) | 8 cenários e 81 passos |

| Cobertura | Linhas | Statements | Branches | Funções |
| --- | --- | --- | --- | --- |
| Unitários | **96,96%** | 96,42% | 86,10% | 91,66% |
| E2E | 88,92% | 87,85% | 71,77% | 82,86% |
| Unitários + E2E | 100% | 99,76% | 89,12% | 98,19% |

Relatório dos testes unitários:

![Cobertura dos testes unitários](docs/evidencias/cobertura-unitaria.png)

A pasta `persistence` (repositórios Prisma) aparece com 38% no relatório unitário porque é testada no e2e, contra o Postgres real, onde chega a 100% das linhas. Por isso o Sonar recebe as duas coberturas (`coverage/lcov.info` e `coverage-e2e/lcov.info`). No CI, os relatórios ficam nos artefatos `coverage` e `coverage-e2e`.

## Branch e CI

PR obrigatório na `main`. Checks obrigatórios, que não devem ser renomeados: `Lint`, `Build`, `Testes` e `Build da imagem Docker`.

### CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))

Roda em todo PR e em push na `main` e na `develop`. Não publica imagem nem acessa nenhum ambiente.

| Job | O que faz |
| --- | --- |
| `Lint` | ESLint e Prettier |
| `Build` | compilação TypeScript |
| `Testes` | unitários com gate de cobertura (80%), e2e com cobertura e BDD, com Postgres e RabbitMQ reais; publica os artefatos `coverage`, `coverage-e2e` e `bdd-report` |
| `SonarQube` | análise estática e cobertura (unitários + e2e), com espera pelo quality gate; fica pulado até a configuração abaixo existir |
| `Manifestos Kubernetes` | schema dos manifestos (`npm run k8s:validate`) e do `docker-compose.yml` |
| `Build da imagem Docker` | build das duas imagens, a da API e a de migration, sem push |
| `Kubernetes (kind)` | sobe um cluster descartável no próprio runner, aplica os manifestos na ordem do [README de `k8s/`](k8s/README.md) e faz um smoke test: health, Swagger, 401 sem token, listagem com JWT e fila criada no RabbitMQ |

Para ativar o Sonar:

| Tipo | Nome | Valor |
| --- | --- | --- |
| Secret | `SONAR_TOKEN` | token do projeto |
| Variable | `SONAR_HOST_URL` | opcional; padrão `https://sonarcloud.io` |
| Variable | `SONAR_ORGANIZATION` | organização no SonarCloud |

A chave do projeto e as exclusões ficam em [`sonar-project.properties`](sonar-project.properties).

### Deploy ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml))

Estrutura pronta e **desativada**. Enquanto a variable `DEPLOY_ENABLED` não for `true`, o workflow só registra um aviso. Quando ativado, roda depois de um CI verde em push na `main` (ou manualmente) e:

1. publica as duas imagens com a tag do commit;
2. cria o Secret do serviço a partir dos secrets do GitHub;
3. preenche no ConfigMap os endereços do ambiente;
4. recria o Job de migration com a imagem nova e espera terminar;
5. aplica os manifestos da API e acompanha o rollout.

Não depende de nenhum provedor de nuvem: precisa só de um registry e de um kubeconfig.

| Tipo | Nome | Uso |
| --- | --- | --- |
| Variable | `DEPLOY_ENABLED` | `true` liga o deploy |
| Variable | `REGISTRY` | prefixo das imagens, ex.: `ghcr.io/<org>` |
| Secret | `REGISTRY_USERNAME` e `REGISTRY_PASSWORD` | login no registry |
| Secret | `KUBECONFIG` | acesso ao cluster |
| Secret | `SERVICE_ORDER_DATABASE_URL` | banco do serviço |
| Secret | `SERVICE_ORDER_RABBITMQ_URL` | broker |
| Secret | `JWT_ACCESS_SECRET` | o mesmo do monolito |
| Secret | `OTEL_EXPORTER_OTLP_HEADERS` | opcional |
| Variable | `WORKSHOP_API_BASE_URL`, `CORS_ORIGIN`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `SAGA_ENABLED` | opcionais; quando vazias, vale o ConfigMap |

O job usa o environment `production`, onde a equipe pode exigir aprovação manual antes de cada deploy.

## Kubernetes

Os manifestos ficam em [`k8s/`](k8s/README.md): API com probes, HPA e PodDisruptionBudget, Job de migration, e Postgres e RabbitMQ para cluster local. Nenhum ambiente real recebe esses manifestos enquanto o deploy estiver desativado; o CI só os aplica num cluster kind descartável. O [README de `k8s/`](k8s/README.md) lista o que a equipe de infra precisa completar (Secrets, endereços e imagens). `npm run k8s:validate` valida os manifestos sem cluster.

O `Dockerfile` gera duas imagens: a da API (target padrão, sem o Prisma CLI) e a de migration (`--target migrate`).
