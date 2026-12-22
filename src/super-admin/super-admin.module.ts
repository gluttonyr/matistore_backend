import { Module } from '@nestjs/common';
import { ChannelSwitchModule } from './switches/channel-switch.module';
import { BookmakerSecretsModule } from './secrets/bookmaker-secrets.module';
import { SuperAdminController } from './super-admin.controller';
import { SuperAdminGuard } from './super-admin.guard';
import { SuperAdminService } from './super-admin.service';
import { ServculModule } from '../servcul/servcul.module';

@Module({
  imports: [ChannelSwitchModule, BookmakerSecretsModule, ServculModule],
  controllers: [SuperAdminController],
  providers: [SuperAdminService, SuperAdminGuard],
})
export class SuperAdminModule {}
