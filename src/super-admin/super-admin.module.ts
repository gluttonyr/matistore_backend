import { Module } from '@nestjs/common';
import { ChannelSwitchModule } from './switches/channel-switch.module';
import { BookmakerSecretsModule } from './secrets/bookmaker-secrets.module';
import { SuperAdminController } from './super-admin.controller';
import { SuperAdminGuard } from './super-admin.guard';
import { SuperAdminService } from './super-admin.service';

@Module({
  imports: [ChannelSwitchModule, BookmakerSecretsModule],
  controllers: [SuperAdminController],
  providers: [SuperAdminService, SuperAdminGuard],
})
export class SuperAdminModule {}
