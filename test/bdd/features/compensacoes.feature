# language: pt
Funcionalidade: Compensações da saga
  Como oficina
  Quero que cada falha desfaça o que já foi feito
  Para não cobrar o cliente nem prender estoque de uma OS que não vai ser executada

  Contexto:
    Dado que a saga está ativa
    E que o atendente abriu uma OS com 2 unidades da peça "Filtro" e 1 serviço "Troca de óleo"

  Esquema do Cenário: <situação>
    Dado que a OS chegou à etapa "<etapa>"
    Quando o <serviço> publica "<evento>" com o motivo "<motivo>"
    Então a OS fica "<status>"
    E o cancelamento publicado <cancelamento>
    E o estoque reservado é liberado

    Exemplos:
      | situação                         | etapa               | serviço  | evento           | motivo          | status    | cancelamento    |
      | Billing não consegue orçar       | orçamento           | Billing  | quote.failed     | erro interno    | cancelada | não pede estorno |
      | Cliente rejeita o orçamento      | resposta do cliente | Billing  | quote.rejected   | caro demais     | rejeitada | não existe       |
      | Pagamento recusado               | pagamento           | Billing  | payment.failed   | cartão recusado | cancelada | não pede estorno |
      | Execução falha depois de pago    | execução            | Execução | execution.failed | peça danificada | cancelada | pede estorno     |

  @prazo-curto
  Cenário: Cliente não responde dentro do prazo
    Dado que a OS chegou à etapa "resposta do cliente"
    Quando o prazo de resposta do cliente se esgota
    Então a OS fica "cancelada"
    E o cancelamento publicado tem o motivo "Tempo esgotado aguardando a resposta do cliente"
    E o estoque reservado é liberado

  Cenário: Pagamento chega depois do cancelamento
    Dado que o atendente cancelou a OS
    Quando o Billing publica "payment.confirmed"
    Então a OS removida continua cancelada
    E o Billing recebe um pedido de estorno
