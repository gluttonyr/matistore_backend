import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscussionModule } from '../discussion/discussion.module';
import { ReferralModule } from '../referral/referral.module';
import { WheelSettings, WheelSpin } from './entities/wheel.entities';
import { WheelAdminController, WheelController } from './wheel.controller';
import { WheelService } from './wheel.service';

@Module({
  imports: [TypeOrmModule.forFeature([WheelSettings, WheelSpin]), DiscussionModule, ReferralModule],
  controllers: [WheelController, WheelAdminController],
  providers: [WheelService],
})
export class WheelModule {}
