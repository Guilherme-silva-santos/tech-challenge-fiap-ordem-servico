# service-order-service

Microsserviço de Ordem de Serviço (OS) do Tech Challenge FIAP, Fase 4. NestJS 11 + TypeScript.

## Estado atual

Em construção. Esta versão contém a base do serviço: health check, logs, traces e a estrutura de mensageria com driver em memória. O domínio de OS, o PostgreSQL e o RabbitMQ ainda não foram implementados.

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

## Variáveis de ambiente

| Env | Default | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | porta HTTP |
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
npm ci
npm run start:dev
```

Ou com Docker: `docker compose up --build`.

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

## Branch e CI

PR obrigatório na `main`. Checks obrigatórios, que não devem ser renomeados: `Lint`, `Build`, `Testes` e `Build da imagem Docker`.

O CI não publica imagem nem faz deploy. Os manifestos em `k8s/` são a estrutura que a equipe de infra completa.
