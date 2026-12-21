import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Operateur } from './entities/operateur.entity';
import { OperateurService } from './operateur.service';
import { OperateurController } from './operateur.controller';
import { OperateurRepository } from './operateur.repository';
import { OperateurMapper } from './mappers/operateur.mapper';
import { ChannelSwitchModule } from '../super-admin/switches/channel-switch.module';

@Module({
  imports: [TypeOrmModule.forFeature([Operateur]), ChannelSwitchModule],
  providers: [OperateurService, OperateurRepository, OperateurMapper],
  controllers: [OperateurController],
  exports: [OperateurService],
})
export class OperateurModule {}
