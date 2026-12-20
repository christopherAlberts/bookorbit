import { IsNotEmpty, IsString } from 'class-validator';

export class PrivateLibraryUnlockDto {
  @IsString()
  @IsNotEmpty()
  password: string;
}
