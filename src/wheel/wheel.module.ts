import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscussionModule } from '../discussion/discussion.module';
import { ReferralModule } from '../referral/referral.module';
import { BookmakerModule } from '../bookmaker/bookmaker.module';
import { ServculModule } from '../servcul/servcul.module';
import { WheelPrizeClaim, WheelPrivilegedUser, WheelSettings, WheelSpin } from './entities/wheel.entities';
import { WheelAdminController, WheelController } from './wheel.controller';
import { WheelService } from './wheel.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([WheelSettings, WheelSpin, WheelPrivilegedUser, WheelPrizeClaim]),
    DiscussionModule,
    ReferralModule,
    BookmakerModule,
    ServculModule,
  ],
  controllers: [WheelController, WheelAdminController],
  providers: [WheelService],
})
export class WheelModule {}
