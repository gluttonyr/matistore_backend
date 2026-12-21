import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiResponse } from '../common/api-response.interface';
import { BookmakerService } from './bookmaker.service';
import { ChannelSwitchService } from '../super-admin/switches/channel-switch.service';

@Controller('bookmakers')
@UseGuards(AuthGuard('jwt'))
export class BookmakerController {
  constructor(
    private readonly bookmakerService: BookmakerService,
    private readonly switches: ChannelSwitchService,
  ) {}

  @Get()
  async findAll(): Promise<ApiResponse> {
    const flags = await this.switches.flags('BOOKMAKER');
    const data = (await this.bookmakerService.findAll()).map((bookmaker) => ({
      code: bookmaker.code,
      nom: bookmaker.nom,
      imageUrl: bookmaker.imageUrl ?? null,
      siteUrl: bookmaker.siteUrl ?? null,
      appSchemes: bookmaker.appSchemes ?? [],
      active: bookmaker.active,
      // Super admin switches (no row = open).
      depotActif: flags.get(bookmaker.code)?.depot ?? true,
      retraitActif: flags.get(bookmaker.code)?.retrait ?? true,
    }));
    return { data, message: 'Bookmakers récupérés', status: 200 };
  }
}
