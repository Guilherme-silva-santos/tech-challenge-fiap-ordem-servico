# language: pt
Funcionalidade: Ciclo de vida da ordem de serviço com a saga coreografada
  Como oficina
  Quero que a OS avance conforme os eventos do Billing e da Execução
  Para que o cliente pague antes da execução e nenhuma falha deixe o processo pela metade

  Contexto:
    Dado que a saga está ativa
    E que o atendente abriu uma OS com 2 unidades da peça "Filtro" e 1 serviço "Troca de óleo"

  Cenário: Caminho feliz, do diagnóstico à entrega
    Então o evento "service-order.opened" é publicado
    Quando a Execução publica "diagnosis.started"
    Então a OS fica "em_diagnostico"
    Quando a Execução publica "diagnosis.completed"
    Então a OS fica "aguardando_aprovacao"
    E o Billing recebe o pedido de orçamento no valor de "139.80"
    E o estoque recebe o pedido de reserva de 2 unidades da peça 1
    E os itens da OS não podem mais ser alterados
    Quando o Billing publica "quote.sent"
    E o Billing publica "quote.approved"
    E o Billing publica "payment.confirmed"
    Então a OS fica "em_execucao"
    Quando a Execução publica "execution.completed"
    Então a OS fica "finalizada"
    Quando o atendente marca a OS como entregue
    Então a OS fica "entregue"
    E o histórico da OS é "recebida, em_diagnostico, aguardando_aprovacao, em_execucao, finalizada, entregue"

  Cenário: Com a saga ativa, o status não muda manualmente
    Quando o atendente tenta mover a OS para "em_diagnostico"
    Então a API recusa com o status 409
    E a OS continua "recebida"
