import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { MAX_ID } from '../pipes';

export class SetSupplyRequest {
  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  insumoId: number;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  qtdConsumida: number;
}
