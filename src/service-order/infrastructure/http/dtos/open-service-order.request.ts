import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsUUID, Max, Min } from 'class-validator';
import { MAX_ID } from '../pipes';

export class OpenServiceOrderRequest {
  @ApiProperty({ example: 1, description: 'ID do mecânico responsável' })
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  mecanicoId: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clienteId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  veiculoId: string;
}
