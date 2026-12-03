import type { AverageExecutionTime } from '../../application/use-cases/get-average-execution-time.use-case';
import type { ServiceOrder } from '../../domain/service-order.entity';
import type { StatusHistoryEntry } from '../../domain/service-order.repository';
import { PUBLIC_STATUS } from '../../domain/service-order-status';
import type {
  AverageExecutionTimeResponse,
  ServiceOrderDetailResponse,
  ServiceOrderResponse,
  StatusHistoryResponse,
} from './dtos/service-order.response';

export function presentOrder(order: ServiceOrder): ServiceOrderResponse {
  return {
    osId: order.id,
    usuarioId: order.mechanic.id,
    clienteId: order.customer.id,
    veiculoId: order.vehicle.id,
    status: PUBLIC_STATUS[order.status],
    valorFinal: order.total().toNumber(),
    criadoEm: order.createdAt,
    atualizadoEm: order.updatedAt,
    deletadoEm: order.deletedAt,
    mecanico: { idUsuario: order.mechanic.id, nome: order.mechanic.name },
    cliente: {
      clienteId: order.customer.id,
      nome: order.customer.name,
      numDocumento: order.customer.document,
    },
    veiculo: {
      veiculoId: order.vehicle.id,
      placa: order.vehicle.plate,
      marca: order.vehicle.brand,
      modelo: order.vehicle.model,
    },
    servicosRealizados: order.itemsOfType('SERVICE').map((item) => ({
      servicoId: item.catalogItemId,
      descricao: item.name,
      quantidade: item.quantity,
      valor: item.unitPrice.toNumber(),
    })),
    pecasUtilizadas: order.itemsOfType('PART').map((item) => ({
      pecaId: item.catalogItemId,
      nome: item.name,
      qtd: item.quantity,
      valor: item.unitPrice.toNumber(),
    })),
    insumosConsumidos: order.itemsOfType('SUPPLY').map((item) => ({
      insumoId: item.catalogItemId,
      nome: item.name,
      qtdConsumida: item.quantity,
      valor: item.unitPrice.toNumber(),
    })),
  };
}

export function presentOrderDetail(
  order: ServiceOrder,
  history: readonly StatusHistoryEntry[],
): ServiceOrderDetailResponse {
  return {
    ...presentOrder(order),
    historicoStatus: history.map((entry) => presentEntry(order.id, entry)),
  };
}

export function presentPublicOrder(
  order: ServiceOrder,
  history: readonly StatusHistoryEntry[],
): ServiceOrderDetailResponse {
  return presentOrderDetail(
    order,
    history.map((entry) => ({ ...entry, userId: null })),
  );
}

export function presentAverageTime(
  time: AverageExecutionTime,
): AverageExecutionTimeResponse {
  return {
    tempoMedioMs: time.milliseconds,
    tempoMedioMinutos: time.minutes,
    tempoMedioHoras: time.hours,
  };
}

function presentEntry(
  orderId: string,
  entry: StatusHistoryEntry,
): StatusHistoryResponse {
  return {
    id: Number(entry.id),
    osId: orderId,
    statusAnterior: entry.previousStatus && PUBLIC_STATUS[entry.previousStatus],
    statusNovo: PUBLIC_STATUS[entry.newStatus],
    usuarioId: entry.userId,
    criadoEm: entry.occurredAt,
  };
}
