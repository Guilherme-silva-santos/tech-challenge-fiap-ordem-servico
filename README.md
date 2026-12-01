# service-order-service

Microsserviço de Ordem de Serviço (OS) do Tech Challenge FIAP, Fase 4. NestJS 11 + TypeScript.

## Estado atual

Em construção. Esta versão contém a base do serviço: health check, logs, traces, banco e a estrutura de mensageria com driver em memória. O banco PostgreSQL está modelado, com migrations e health check. As regras de negócio e os casos de uso da OS também estão prontos, mas ainda não são acessíveis: faltam os repositórios, as rotas HTTP e o RabbitMQ.

Decisões do projeto: PostgreSQL próprio, RabbitMQ e saga **coreografada**. A justificativa e os contratos de eventos serão documentados aqui junto com a implementação.

## Mensageria

| Porta | Para que serve | Implementação atual |
| --- | --- | --- |
| `MessagePublisher` | publica um envelope em um destino | `InMemoryMessageBus` |
| `OutboxStore` | guarda mensagens a publicar | `InMemoryOutboxStore` |
| `ProcessedMessageStore` | registra mensagens já processadas | `InMemoryProcessedMessageStore` |
| `MessageHandler` | trata um tipo de mensagem | registrado com `MessagingModule.forFeature([...])` |

Envelope: `{ messageId, type, version, sagaId, correlationId, occurredAt, payload }`.

O driver em memória não é durável: serve para desenvolvimento e testes.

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

IDs de cliente, veículo, mecânico e catálogo são referências externas ao monolito, sem chave estrangeira: nenhum serviço acessa o banco de outro. `service_orders.version` é reservada para controle de concorrência. As tabelas de mensagens serão usadas a partir da integração com o RabbitMQ.

As restrições `CHECK` ficam na migration, porque o schema do Prisma não as representa.

## Variáveis de ambiente

| Env | Default | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | porta HTTP |
| `SERVICE_ORDER_DATABASE_URL` | obrigatória | conexão com o PostgreSQL do serviço |
| `LOG_LEVEL` | `info` | nível de log |
| `APP_ENV` | `development` | ambiente informado nos logs |
| `OTEL_SERVICE_NAME` | `service-order-service` | nome nos logs e traces |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | - | destino OTLP dos traces |
| `OTEL_TRACES_EXPORTER` | - | `console` imprime os spans no stdout |
| `OTEL_SDK_DISABLED` | - | `true` desliga os traces |
| `MESSAGING_DRIVER` | `memory` | único valor aceito por enquanto |
| `MESSAGING_INBOUND_QUEUE` | `service-order-service.events` | fila de entrada |
| `OUTBOX_POLL_INTERVAL_MS` | `1000` | intervalo de publicação do outbox |

## Rodando local

```bash
cp .env.example .env
npm ci
npm run db:up
npm run db:generate
npm run db:migrate
npm run start:dev
```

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

O e2e usa um Postgres real (`npm run db:up`) e cria um banco separado, `service_order_test`. `TEST_DATABASE_URL` troca o destino, e o nome do banco precisa terminar com `_test`, porque os testes apagam dados.

## Branch e CI

PR obrigatório na `main`. Checks obrigatórios, que não devem ser renomeados: `Lint`, `Build`, `Testes` e `Build da imagem Docker`.

O CI não publica imagem nem faz deploy. Os manifestos em `k8s/` são a estrutura que a equipe de infra completa.
