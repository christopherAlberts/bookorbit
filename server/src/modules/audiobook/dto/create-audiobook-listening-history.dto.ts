import { AUDIOBOOK_LISTENING_HISTORY_EVENT_TYPES, type AudiobookListeningHistoryEventType } from '@bookorbit/types';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateAudiobookListeningHistoryDto {
  @IsString()
  @Matches(/^aud_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assetId!: string;

  @IsInt()
  @Min(0)
  positionMs!: number;

  @IsInt()
  @Min(0)
  absolutePositionMs!: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  percentage!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  chapterTitle?: string | null;

  @IsIn([...AUDIOBOOK_LISTENING_HISTORY_EVENT_TYPES])
  eventType!: AudiobookListeningHistoryEventType;
}
