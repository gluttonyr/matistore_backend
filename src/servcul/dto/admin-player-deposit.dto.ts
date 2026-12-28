import { IsInt, IsNotEmpty, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class AdminPlayerDepositDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  bookmaker!: string;

  @IsString()
  @Matches(/^\d+$/)
  accountId!: string;

  @IsInt()
  @Min(1)
  @Max(1_000_000_000_000)
  amount!: number;
}
