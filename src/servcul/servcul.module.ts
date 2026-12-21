import { Module } from '@nestjs/common';
import { BookmakerModule } from '../bookmaker/bookmaker.module';
import { ServculController } from './servcul.controller';
import { ServculService } from './servcul.service';
import { BookmakerSecretsModule } from '../super-admin/secrets/bookmaker-secrets.module';

@Module({
  imports: [BookmakerModule, BookmakerSecretsModule],
  controllers: [ServculController],
  providers: [ServculService],
  exports: [ServculService],
})
export class ServculModule {}
