import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { PUBLIC_STATUSES, type PublicStatus } from '../public-status';

export class UpdateStatusRequest {
  @ApiProperty({ enum: PUBLIC_STATUSES })
  @IsIn(PUBLIC_STATUSES)
  status: PublicStatus;
}
