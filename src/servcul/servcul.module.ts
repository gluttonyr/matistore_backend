import { Module } from '@nestjs/common';
import { BookmakerModule } from '../bookmaker/bookmaker.module';
import { AdminGuard } from '../auth/admin.guard';
import { ServculController } from './servcul.controller';
import { ServculService } from './servcul.service';
import { BookmakerSecretsModule } from '../super-admin/secrets/bookmaker-secrets.module';

@Module({
  imports: [BookmakerModule, BookmakerSecretsModule],
  controllers: [ServculController],
  providers: [ServculService, AdminGuard],
  exports: [ServculService],
})
export class ServculModule {}
