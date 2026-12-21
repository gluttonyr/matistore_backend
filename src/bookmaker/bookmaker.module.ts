import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Bookmaker } from './entities/bookmaker.entity';
import { BookmakerController } from './bookmaker.controller';
import { BookmakerService } from './bookmaker.service';
import { ChannelSwitchModule } from '../super-admin/switches/channel-switch.module';

@Module({
  imports: [TypeOrmModule.forFeature([Bookmaker]), ChannelSwitchModule],
  controllers: [BookmakerController],
  providers: [BookmakerService],
  exports: [BookmakerService],
})
export class BookmakerModule {}
