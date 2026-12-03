# service-order-service

Microsserviço de Ordem de Serviço (OS) do Tech Challenge FIAP, Fase 4. NestJS 11 + TypeScript.

## Estado atual

Em construção. Esta versão contém a base do serviço: health check, logs, traces, banco e a estrutura de mensageria com driver em memória. O banco PostgreSQL está modelado, com migrations e health check. A API de ordens de serviço está pronta, com regras de negócio, banco e consulta ao monolito. A mensageria com RabbitMQ (outbox, inbox, retry e DLQ) também está pronta; os eventos da saga entram na próxima etapa.

Decisões do projeto: PostgreSQL próprio, RabbitMQ e saga **coreografada**. A justificativa e os contratos de eventos serão documentados aqui junto com a implementação.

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

IDs de cliente, veículo, mecânico e catálogo são referências externas ao monolito, sem chave estrangeira: nenhum serviço acessa o banco de outro. `service_orders.version` controla a concorrência: cada gravação é uma transação única (OS, itens e histórico) que só vale para a versão lida. As tabelas de mensagens serão usadas a partir da integração com o RabbitMQ.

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
| `OTEL_EXPORTER_OTLP_ENDPOINT` | - | destino OTLP dos traces |
| `OTEL_TRACES_EXPORTER` | - | `console` imprime os spans no stdout |
| `OTEL_SDK_DISABLED` | - | `true` desliga os traces |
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
```

Cobertura mínima global: 80%.

O e2e usa Postgres e RabbitMQ reais (`npm run infra:up`) e cria um banco separado, `service_order_test`. `TEST_DATABASE_URL` troca o destino, e o nome do banco precisa terminar com `_test`, porque os testes apagam dados. `TEST_RABBITMQ_URL` troca o broker; os testes criam filas com nomes únicos e as apagam no fim.

## Branch e CI

PR obrigatório na `main`. Checks obrigatórios, que não devem ser renomeados: `Lint`, `Build`, `Testes` e `Build da imagem Docker`.

O CI não publica imagem nem faz deploy. Os manifestos em `k8s/` são a estrutura que a equipe de infra completa.
