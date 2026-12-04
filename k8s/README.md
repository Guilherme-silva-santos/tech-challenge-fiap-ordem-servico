# Manifestos Kubernetes do service-order-service

Estrutura para rodar o serviço de OS em Kubernetes, no mesmo namespace do monolito (`tech-challenge`). O provisionamento, os Secrets reais e a ativação do deploy ficam com a equipe de infra. O CI aplica estes manifestos num cluster kind descartável a cada PR (job `Kubernetes (kind)`), e o workflow `deploy.yml` já faz a sequência de release, mas vem desativado (ver o README principal).

Todos os nomes começam com `service-order-` para não colidir com os recursos do monolito (`api`, `migrate`, `postgres`, `api-secrets`).

## Layout

`k8s/*.yaml` é o que vai em todo release (`kubectl apply -f k8s/`, que não é recursivo). `jobs/` e `local/` ficam fora desse apply de propósito, como no monolito.

| Arquivo | O que faz |
| --- | --- |
| `00-namespace.yaml` | Namespace `tech-challenge`, compartilhado com o monolito. |
| `05-rbac.yaml` | ServiceAccount `service-order-service` e permissão de leitura **só** no Job `service-order-migrate`, usada pelo init container que espera as migrations. |
| `10-configmap.yaml` | Envs não sensíveis (saga, mensageria, circuit breaker, monolito). |
| `40-deployment.yaml` | API com 2 réplicas, probes, preStop, rolling update sem indisponibilidade e init container `wait-migrate`. |
| `41-service.yaml` | Service `ClusterIP` na porta 3000. |
| `50-hpa.yaml` | HPA por CPU (2 a 4 réplicas, alvo de 70%). |
| `55-pdb.yaml` | PodDisruptionBudget: pelo menos 1 réplica durante manutenção de nó. |
| `jobs/30-migrate-job.yaml` | Job `service-order-migrate`, que roda `prisma migrate deploy` uma vez por release. |
| `local/11-secret.example.yaml` | Secrets de exemplo, só para cluster local. |
| `local/20-postgres.yaml` | Postgres 16 próprio do serviço (StatefulSet com volume) e NetworkPolicy que só aceita conexões da API e do Job de migration. |
| `local/21-rabbitmq.yaml` | RabbitMQ 4.1 (StatefulSet com volume), para cluster local. |

## Imagens

O `Dockerfile` gera duas imagens:

| Imagem | Target | Conteúdo |
| --- | --- | --- |
| `service-order-service` | `production` (padrão) | só a API, sem o Prisma CLI |
| `service-order-service-migrate` | `migrate` | Prisma CLI e as migrations |

```bash
docker build -t service-order-service:latest .
docker build --target migrate -t service-order-service-migrate:latest .
```

Separar as duas tira cerca de 320 MB da imagem da API, que é a que escala no HPA.

## Segurança dos pods

- Todos os containers rodam sem root, sem capabilities, sem escalada de privilégio, com seccomp `RuntimeDefault` e sistema de arquivos só leitura. A API e a migration foram testadas com essas restrições.
- O token da ServiceAccount não é montado na API. Ele vai só para o init container `wait-migrate`, que precisa consultar o Job, e a Role só enxerga esse Job.
- O banco do serviço aceita conexões apenas da API e do Job de migration (NetworkPolicy). Isso exige um CNI com suporte a NetworkPolicy.

## Ordem de subida

1. O Job `service-order-migrate` espera o banco responder (`pg_isready`) e aplica as migrations.
2. Cada pod da API espera o Job terminar (`kubectl wait`) antes de subir.
3. A API só recebe tráfego quando `/health/ready` confirma banco e RabbitMQ.

O Job não tem `ttlSecondsAfterFinished`, de propósito: se ele sumisse, todo pod novo (HPA, evicção, restart) travaria no `wait-migrate`. A cada release ele é apagado e recriado com a imagem nova:

```bash
kubectl -n tech-challenge delete job service-order-migrate --ignore-not-found
kubectl apply -f k8s/jobs/30-migrate-job.yaml
kubectl -n tech-challenge rollout restart deployment/service-order-service
```

Mais de uma réplica é seguro: o outbox usa advisory lock para ter um único publicador, os consumidores dividem a fila e a inbox descarta duplicadas, e a verificação de prazos da saga trava a linha antes de compensar.

## O que a infra precisa completar

| Item | Onde | Observação |
| --- | --- | --- |
| Secret `service-order-service-secrets` | fora do repositório | chaves `SERVICE_ORDER_DATABASE_URL`, `RABBITMQ_URL`, `JWT_ACCESS_SECRET` e, opcional, `OTEL_EXPORTER_OTLP_HEADERS` |
| `JWT_ACCESS_SECRET` | Secret | precisa ser **o mesmo** do monolito, porque o token é emitido por ele |
| Banco | Secret | Postgres próprio do serviço; em nuvem, um banco gerenciado no lugar de `local/20-postgres.yaml` |
| RabbitMQ | Secret | broker compartilhado com Billing e Execução; `local/21-rabbitmq.yaml` serve só para cluster local |
| `WORKSHOP_API_BASE_URL` | ConfigMap | endereço do monolito |
| `CORS_ORIGIN` | ConfigMap | endereço do front |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | ConfigMap | sem ela o serviço não exporta traces nem métricas |
| Imagens | Deployment e Job | os manifestos usam `:latest` como estado inicial; o deploy troca pela tag da release |
| Exposição | Service | `ClusterIP`; o acesso externo (Ingress, gateway ou LoadBalancer) é decisão da infra |
| `SAGA_ENABLED` | ConfigMap | fica `false` até o Billing e a Execução estarem no ar |

## Validação sem cluster

```bash
npm run k8s:validate
```

Valida todos os manifestos (inclusive `jobs/` e `local/`) contra o schema do Kubernetes 1.33 com o [kubeconform](https://github.com/yannh/kubeconform) em modo estrito, que recusa campos desconhecidos. Precisa de Docker e de acesso à internet para baixar os schemas.

## Cluster local (kind)

Só para quem quiser testar localmente. Nada disso é deploy.

```bash
kind create cluster --name tech-challenge
docker build -t service-order-service:latest .
docker build --target migrate -t service-order-service-migrate:latest .
kind load docker-image service-order-service:latest service-order-service-migrate:latest --name tech-challenge

kubectl apply -f k8s/00-namespace.yaml -f k8s/05-rbac.yaml -f k8s/10-configmap.yaml
cp k8s/local/11-secret.example.yaml k8s/local/11-secret.yaml
kubectl apply -f k8s/local/11-secret.yaml
kubectl apply -f k8s/local/20-postgres.yaml -f k8s/local/21-rabbitmq.yaml
kubectl apply -f k8s/jobs/30-migrate-job.yaml
kubectl apply -f k8s/40-deployment.yaml -f k8s/41-service.yaml -f k8s/50-hpa.yaml -f k8s/55-pdb.yaml
kubectl -n tech-challenge rollout status deployment/service-order-service
kubectl -n tech-challenge port-forward svc/service-order-service 3000:3000
```

Antes de aplicar o `11-secret.yaml`, troque `JWT_ACCESS_SECRET` pelo segredo do monolito e as senhas de exemplo. O arquivo copiado não deve ser commitado.
