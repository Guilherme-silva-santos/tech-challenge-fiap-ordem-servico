import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { MAX_ID } from '../pipes';

export class SetPartRequest {
  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  pecaId: number;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  qtd: number;
}
