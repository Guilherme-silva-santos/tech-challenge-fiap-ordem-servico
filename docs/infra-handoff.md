# Handoff para a infraestrutura

> [← Voltar ao README](../README.md)

O que a equipe de infra precisa para colocar o service-order-service num ambiente real. Este repositório não provisiona nada nem faz deploy sozinho: os manifestos, as imagens e o workflow de deploy estão prontos, mas o deploy vem desativado.

## Checklist

- [ ] Banco PostgreSQL 16 exclusivo do serviço
- [ ] Usuário no RabbitMQ compartilhado, com as permissões abaixo
- [ ] Endereço do monolito acessível de dentro do cluster
- [ ] `JWT_ACCESS_SECRET` igual ao do monolito
- [ ] Rotas de OS do front apontando para este serviço
- [ ] Endpoint OTLP (opcional, mas sem ele não há traces nem métricas)
- [ ] Registry e kubeconfig cadastrados no GitHub
- [ ] Variable `DEPLOY_ENABLED=true`

## Imagens

| Imagem | Como gerar | Uso |
| --- | --- | --- |
| `service-order-service` | `docker build .` | API (Deployment) |
| `service-order-service-migrate` | `docker build --target migrate .` | migrations (Job) |

O workflow [`deploy.yml`](../.github/workflows/deploy.yml) gera e publica as duas com a tag do commit.

## Dependências

### PostgreSQL

- Versão 16, banco exclusivo do serviço (nenhum outro serviço lê ou escreve nele).
- As migrations são aplicadas pelo Job `service-order-migrate` a cada release. Elas só acrescentam estrutura, então voltar a imagem da API para a versão anterior não exige desfazer migration.
- Para cluster local existe [`k8s/local/20-postgres.yaml`](../k8s/local/20-postgres.yaml); em nuvem, o esperado é um banco gerenciado.

### RabbitMQ

O broker é compartilhado com Billing e Execução. Na subida, o serviço cria o que precisa (se ainda não existir):

| Recurso | Nome |
| --- | --- |
| Exchange `topic` | `workshop.events` |
| Fila de entrada | `service-order-service.events` |
| Fila de retry (TTL que devolve para a entrada) | `service-order-service.events.retry` |
| DLQ | `service-order-service.events.dlq` |

Permissões mínimas do usuário do serviço no vhost:

| Permissão | Regex |
| --- | --- |
| configure | `^(workshop\.events\|service-order-service\.events.*)$` |
| write | `^(workshop\.events\|service-order-service\.events.*\|amq\.default)$` |
| read | `^(workshop\.events\|service-order-service\.events.*)$` |

`amq.default` é necessário porque o envio para retry e DLQ usa a exchange padrão. Para mudar `MESSAGING_RETRY_DELAY_MS` depois da primeira subida, é preciso apagar a fila `.retry`: o RabbitMQ não altera argumentos de uma fila existente.

### Monolito

- `WORKSHOP_API_BASE_URL` precisa apontar para a API do monolito. Se os dois estiverem no mesmo namespace, pelo manifesto do monolito o endereço seria `http://api:3000`. **A confirmar com o grupo.**
- O serviço repassa o JWT do usuário nas chamadas ao monolito (`/usuarios`, `/clientes`, `/veiculos`, `/servico`, `/pecas`, `/insumos`).
- `JWT_ACCESS_SECRET` precisa ser **exatamente** o do monolito, porque o token é emitido por ele e validado aqui (HS256).

### Front-end

- As rotas `/ordens-servico/*` e `/publico/ordens-servico/*` passam a ser deste serviço, com o mesmo contrato do monolito. O front (ou o gateway na frente dele) precisa mandar essas rotas para cá.
- `CORS_ORIGIN` recebe o endereço do front.
- O Service é `ClusterIP`. A exposição externa (Ingress, gateway ou LoadBalancer) fica a critério da infra.

## Configuração

Secrets (o deploy cria o Secret `service-order-service-secrets` a partir dos secrets do GitHub):

| Chave no cluster | Secret no GitHub | Obrigatória |
| --- | --- | --- |
| `SERVICE_ORDER_DATABASE_URL` | `SERVICE_ORDER_DATABASE_URL` | sim |
| `RABBITMQ_URL` | `SERVICE_ORDER_RABBITMQ_URL` | sim |
| `JWT_ACCESS_SECRET` | `JWT_ACCESS_SECRET` | sim |
| `OTEL_EXPORTER_OTLP_HEADERS` | `OTEL_EXPORTER_OTLP_HEADERS` | não |

Endereços (variables do GitHub que o deploy grava no ConfigMap; vazias mantêm o valor do manifesto):

| Variable | Valor no manifesto |
| --- | --- |
| `WORKSHOP_API_BASE_URL` | `http://workshop-api.invalid` |
| `CORS_ORIGIN` | `http://front.invalid` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | ausente |
| `SAGA_ENABLED` | `false` |

Acesso do deploy: variable `REGISTRY`, secrets `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` e `KUBECONFIG`. O job usa o environment `production`, que pode exigir aprovação manual.

As demais envs (prazos da saga, mensageria, breaker) têm valores padrão no [`ConfigMap`](../k8s/10-configmap.yaml) e estão descritas no [README](../README.md#variáveis-de-ambiente).

## Primeira subida

1. Cadastrar os secrets e variables acima no GitHub.
2. Ligar `DEPLOY_ENABLED=true`.
3. Rodar o workflow **Deploy** manualmente (ou fazer merge na `main` com o CI verde).
4. Conferir:
   - `kubectl -n tech-challenge get job service-order-migrate` concluído;
   - `kubectl -n tech-challenge rollout status deployment/service-order-service`;
   - `GET /health/ready` com `database` e `messaging` em `up`;
   - `GET /docs` abrindo o Swagger.

## Observabilidade

- Traces e métricas vão por OTLP para `OTEL_EXPORTER_OTLP_ENDPOINT`. Logs saem em JSON no stdout, com `trace.id`, `span.id` e, ao tratar mensagens, `sagaId` e `correlationId`.
- Métricas e sugestões de alerta: [README, seção Observabilidade](../README.md#observabilidade).
- Health: `/health/live` (processo) e `/health/ready` (banco e RabbitMQ). A queda do monolito não derruba o ready, porque o breaker já responde `503` nas rotas que precisam dele.

## Ligar a saga

Só quando o Billing e a Execução estiverem publicando e consumindo os eventos dos [contratos](../contracts/events):

1. Confirmar com os dois times a versão dos contratos (`v1`).
2. `SAGA_ENABLED=true` e novo deploy.
3. A partir daí, o status da OS muda só por eventos (exceto `finalizada → entregue`). OS abertas antes não têm saga e seguem pela API.

## Operação

| Situação | O que fazer |
| --- | --- |
| Mensagens na DLQ | ver o motivo no header `x-failure-reason`; depois de corrigir a causa, mover de volta para `service-order-service.events` |
| `messaging.outbox.pending` crescendo | broker fora ou sem permissão de publicar; ver os logs do relay |
| Breaker aberto por muito tempo | monolito fora ou `WORKSHOP_API_BASE_URL` errada |
| Reaplicar a migration | apagar e recriar o Job (o deploy já faz isso) |

## Pendências conhecidas

- Ninguém consome `stock.reservation-requested` e `stock.release-requested` ainda; até lá, o estoque do monolito não é baixado pelas OS deste serviço.
- O Billing precisa buscar o e-mail do cliente no monolito, porque a API de clientes não o devolve no formato que a OS recebe.
- `npm audit` aponta vulnerabilidades em dependências (uma crítica em `cross-spawn`, com correção simples); não há gate de audit no CI.
