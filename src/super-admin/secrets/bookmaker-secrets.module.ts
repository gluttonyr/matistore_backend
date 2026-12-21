import { Module } from '@nestjs/common';
import { BookmakerSecretsService } from './bookmaker-secrets.service';

@Module({
  providers: [BookmakerSecretsService],
  exports: [BookmakerSecretsService],
})
export class BookmakerSecretsModule {}
