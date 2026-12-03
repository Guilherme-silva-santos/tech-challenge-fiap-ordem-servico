import { ApiProperty } from '@nestjs/swagger';
import { PUBLIC_STATUSES, type PublicStatus } from '../public-status';

export class MechanicResponse {
  @ApiProperty() idUsuario: number;
  @ApiProperty() nome: string;
}

export class CustomerResponse {
  @ApiProperty() clienteId: string;
  @ApiProperty() nome: string;
  @ApiProperty() numDocumento: string;
}

export class VehicleResponse {
  @ApiProperty() veiculoId: string;
  @ApiProperty() placa: string;
  @ApiProperty() marca: string;
  @ApiProperty() modelo: string;
}

export class ServiceItemResponse {
  @ApiProperty() servicoId: number;
  @ApiProperty() descricao: string;
  @ApiProperty() quantidade: number;
  @ApiProperty({ example: 49.9 }) valor: number;
}

export class PartItemResponse {
  @ApiProperty() pecaId: number;
  @ApiProperty() nome: string;
  @ApiProperty() qtd: number;
  @ApiProperty({ example: 49.9 }) valor: number;
}

export class SupplyItemResponse {
  @ApiProperty() insumoId: number;
  @ApiProperty() nome: string;
  @ApiProperty() qtdConsumida: number;
  @ApiProperty({ example: 49.9 }) valor: number;
}

export class StatusHistoryResponse {
  @ApiProperty() id: number;
  @ApiProperty({ format: 'uuid' }) osId: string;
  @ApiProperty({ enum: PUBLIC_STATUSES, nullable: true })
  statusAnterior: PublicStatus | null;
  @ApiProperty({ enum: PUBLIC_STATUSES }) statusNovo: PublicStatus;
  @ApiProperty({ type: Number, nullable: true }) usuarioId: number | null;
  @ApiProperty() criadoEm: Date;
}

export class ServiceOrderResponse {
  @ApiProperty({ format: 'uuid' }) osId: string;
  @ApiProperty() usuarioId: number;
  @ApiProperty() clienteId: string;
  @ApiProperty() veiculoId: string;
  @ApiProperty({ enum: PUBLIC_STATUSES }) status: PublicStatus;
  @ApiProperty({ example: 149.7 }) valorFinal: number;
  @ApiProperty() criadoEm: Date;
  @ApiProperty() atualizadoEm: Date;
  @ApiProperty({ type: Date, nullable: true }) deletadoEm: Date | null;
  @ApiProperty() mecanico: MechanicResponse;
  @ApiProperty() cliente: CustomerResponse;
  @ApiProperty() veiculo: VehicleResponse;
  @ApiProperty({ type: [ServiceItemResponse] })
  servicosRealizados: ServiceItemResponse[];
  @ApiProperty({ type: [PartItemResponse] })
  pecasUtilizadas: PartItemResponse[];
  @ApiProperty({ type: [SupplyItemResponse] })
  insumosConsumidos: SupplyItemResponse[];
}

export class ServiceOrderDetailResponse extends ServiceOrderResponse {
  @ApiProperty({ type: [StatusHistoryResponse] })
  historicoStatus: StatusHistoryResponse[];
}

export class AverageExecutionTimeResponse {
  @ApiProperty() tempoMedioMs: number;
  @ApiProperty() tempoMedioMinutos: number;
  @ApiProperty() tempoMedioHoras: number;
}
