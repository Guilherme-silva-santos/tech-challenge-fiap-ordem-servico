# Arquitetura do service-order-service

> [← Voltar ao README](../README.md)

O serviço de Ordem de Serviço (OS) é o primeiro pedaço extraído do monolito da oficina na Fase 4. Ele é dono do ciclo de vida da OS: abertura, itens, status, histórico e a participação na saga de orçamento, pagamento e execução.

Os diagramas estão em Mermaid, que o GitHub desenha direto na página.

## 1. Contexto

Quem usa o serviço e com quem ele conversa.

```mermaid
flowchart TB
  funcionario([Funcionário / Mecânico / Admin])
  cliente([Cliente])
  front[Front-end da oficina]
  os[[service-order-service<br/>ciclo de vida da OS]]
  mono[Monolito<br/>usuários, clientes, veículos,<br/>catálogo, estoque e login]
  billing[Billing<br/>orçamento e pagamento]
  exec[Execução<br/>diagnóstico e reparo]
  mq{{RabbitMQ<br/>exchange workshop.events}}
  otel[(Coletor OpenTelemetry)]

  funcionario --> front
  cliente -- consulta pública da OS --> front
  front -- REST + JWT --> os
  front -- login, cadastros --> mono
  os -- REST com o JWT do usuário<br/>circuit breaker --> mono
  os <-->|eventos| mq
  billing <-->|eventos| mq
  exec <-->|eventos| mq
  os -- traces e métricas OTLP --> otel
```

- **Monolito:** continua dono de usuários, clientes, veículos, catálogo e estoque, e é quem emite o JWT. A OS consulta esses dados por HTTP e guarda uma cópia (nome, documento, placa, preço) no momento do uso.
- **Billing e Execução:** são de outros membros do grupo e ainda não existem. A integração está pronta do lado da OS e desligada por `SAGA_ENABLED=false`.
- **Nenhum serviço acessa o banco de outro.** IDs externos (cliente, veículo, mecânico, catálogo) são só referências, sem chave estrangeira.

## 2. Containers

O que roda dentro do serviço.

```mermaid
flowchart LR
  subgraph svc[service-order-service · NestJS 11]
    api[API REST<br/>controllers + Swagger]
    uc[Casos de uso<br/>e domínio da OS]
    relay[Relay do outbox<br/>uma réplica publica por vez]
    consumer[Consumidor<br/>inbox + retry + DLQ]
    timeouts[Verificador de prazos<br/>da saga]
    breaker[Cliente do monolito<br/>opossum por recurso]
  end
  db[(PostgreSQL 16<br/>exclusivo do serviço)]
  mq{{RabbitMQ}}
  mono[Monolito]

  api --> uc
  consumer --> uc
  timeouts --> uc
  uc --> breaker --> mono
  uc -- OS + histórico + saga + outbox<br/>numa transação --> db
  relay -- lê o outbox --> db
  relay -- publica com confirmação --> mq
  mq --> consumer
```

| Container | Tecnologia | Responsabilidade |
| --- | --- | --- |
| API | NestJS 11, `@nestjs/swagger` | rotas `/ordens-servico`, consulta pública, health e `/docs` |
| Banco | PostgreSQL 16, Prisma 7 | OS, itens, histórico, estado da saga, outbox e inbox |
| Relay do outbox | processo dentro da API | publica eventos na ordem, só marca como publicado depois da confirmação do broker |
| Consumidor | amqplib | processa eventos de Billing e Execução, com inbox, retry e DLQ |
| Verificador de prazos | `setInterval` dentro da API | compensa sagas paradas além do prazo |
| Job de migration | imagem separada com o Prisma CLI | `prisma migrate deploy` uma vez por release |

## 3. Componentes e camadas

`src/service-order` segue Clean Architecture. As setas apontam para quem é conhecido: o domínio não conhece ninguém, e a infraestrutura conhece tudo.

```mermaid
flowchart TB
  subgraph infra[infrastructure]
    http[http<br/>controllers, DTOs, presenter]
    persistence[persistence<br/>repositório Prisma, unit of work]
    workshop[workshop<br/>gateways do monolito, breaker]
    sagainfra[saga<br/>contratos, handlers, publisher,<br/>scheduler, métricas]
  end
  subgraph app[application]
    usecases[use-cases<br/>abrir, itens, status, aprovar,<br/>cancelar, remover, consultar]
    saga[saga<br/>ChoreographedSaga, estados,<br/>SagaCoordinator]
    ports[ports<br/>RegistryGateway, CatalogGateway,<br/>UnitOfWork]
  end
  subgraph domain[domain]
    entity[ServiceOrder<br/>status, itens, Money,<br/>regras de transição]
  end

  http --> usecases
  sagainfra --> saga
  usecases --> entity
  usecases --> ports
  usecases --> saga
  saga --> entity
  persistence -. implementa .-> entity
  workshop -. implementa .-> ports
  sagainfra -. implementa .-> saga
```

- **domain** e **application** não importam NestJS, Prisma, amqplib nem OpenTelemetry. As portas são classes abstratas, e os casos de uso são montados nos módulos Nest com `useFactory`.
- Fora de `service-order`, as pastas são infraestrutura compartilhada: `messaging` (outbox, inbox, broker), `observability` (métricas, propagação de trace), `auth` (validação do JWT), `health`, `database` e `saga-context` (ids da saga nos logs).

## 4. Exemplo de fluxo: abrir uma OS

```mermaid
sequenceDiagram
  actor U as Funcionário
  participant API as API (OS)
  participant M as Monolito
  participant DB as Postgres (OS)
  participant R as Relay
  participant MQ as RabbitMQ

  U->>API: POST /ordens-servico (JWT)
  API->>M: GET /usuarios/:id, /clientes/:id (mesmo JWT)
  M-->>API: mecânico, cliente e veículos
  API->>DB: BEGIN · OS + histórico + saga + outbox · COMMIT
  API-->>U: 201 com a OS
  R->>DB: lê o outbox em ordem
  R->>MQ: service-order.opened (confirmado)
  R->>DB: marca como publicado
```

Se o monolito estiver fora, o breaker abre e a API responde `503` na hora. Se o RabbitMQ estiver fora, a OS é criada normalmente e o evento espera no outbox.

O fluxo completo da saga, as compensações e as garantias estão no [README, seção Saga](../README.md#saga).

## 5. Implantação

```mermaid
flowchart TB
  subgraph ns[namespace tech-challenge]
    subgraph deploy[Deployment service-order-service · 2 a 4 réplicas · HPA + PDB]
      init[init: wait-migrate] --> pod[API]
    end
    job[Job service-order-migrate] --> pg[(service-order-postgres)]
    pod --> pg
    pod --> rmq{{rabbitmq}}
    svc[Service ClusterIP :3000] --> pod
    mono[Monolito: Service api]
  end
  pod --> mono
```

- O Job aplica as migrations e os pods da API só sobem depois que ele termina.
- Todas as réplicas podem rodar juntas: o outbox usa advisory lock para ter um único publicador, os consumidores dividem a fila e a inbox descarta mensagens repetidas, e o verificador de prazos trava cada saga antes de compensar.
- Detalhes em [`k8s/README.md`](../k8s/README.md). O que falta para subir num ambiente real está no [handoff para a infra](infra-handoff.md).

## 6. Decisões

| Decisão | Motivo | Alternativa descartada |
| --- | --- | --- |
| Extrair só a OS | É o centro do fluxo de orçamento, pagamento e execução; cadastros e catálogo mudam pouco e continuam no monolito | extrair cadastros junto, o que aumentaria o escopo sem ganho para a saga |
| PostgreSQL próprio | Dados relacionais (OS, itens, histórico) com transação única para OS + outbox | banco compartilhado com o monolito, que acopla os serviços |
| RabbitMQ | Combinado com o grupo; roteamento por tipo de evento, retry com TTL e DLQ nativos | SQS do template, que exigiria AWS |
| Saga coreografada | Três participantes e fluxo linear; cada time evolui o seu serviço combinando só contratos | orquestrador, que seria mais um serviço para manter no ar ([justificativa completa](../README.md#por-que-coreografia)) |
| Pagamento antes da execução | Regra combinada com o grupo: só se executa o que foi pago | executar e cobrar depois |
| Outbox + inbox | Garante que status e eventos andam juntos e que eventos repetidos não têm efeito | publicar direto do caso de uso, que perde eventos se o broker cair |
| Cópia dos dados do monolito na OS | Consultar, cancelar e avançar uma OS não dependem do monolito | consultar o monolito a cada leitura |
| Circuit breaker por recurso (opossum) | Uma falha em `/clientes` não bloqueia `/pecas`; resposta rápida com o monolito fora | timeout simples, que segura a requisição a cada chamada |
| API em português, código em inglês | O front já consome as rotas e o JSON do monolito em português | renomear a API e mudar o front |
| Sem migração dos dados antigos | Decisão do grupo; o banco novo começa vazio | copiar as OS do monolito |
| Imagem de migration separada | A imagem da API fica cerca de 320 MB menor, sem o Prisma CLI | uma imagem só |
| Contratos em JSON Schema | Cada evento tem contrato versionado e validado na entrada e na saída | contratos só em documentação |
