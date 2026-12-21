import { Module } from '@nestjs/common';
import { ChannelSwitchService } from './channel-switch.service';

@Module({
  providers: [ChannelSwitchService],
  exports: [ChannelSwitchService],
})
export class ChannelSwitchModule {}
