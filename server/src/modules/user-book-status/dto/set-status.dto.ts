import { IsBoolean, IsIn, IsString, Matches, ValidateIf } from 'class-validator';
import type { ReadStatus } from '@bookorbit/types';
import { READ_STATUSES } from '../user-book-status.constants';

export class SetStatusDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(READ_STATUSES)
  status?: ReadStatus;

  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$|^\d{4}-\d{2}-\d{2}T.+$/)
  startedAt?: string | null;

  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$|^\d{4}-\d{2}-\d{2}T.+$/)
  finishedAt?: string | null;

  /**
   * When setting status to `read`, chooses "Read elsewhere" (true) vs "Read in BookOrbit" (false).
   * Ignored for other statuses. Switching between the two on an existing read updates attempt origin
   * only and does not invent a finish date or create a duplicate read.
   */
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  elsewhere?: boolean;
}
