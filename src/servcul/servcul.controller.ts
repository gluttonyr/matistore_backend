import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Body,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { BookmakerService } from '../bookmaker/bookmaker.service';
import { AuthGuard } from '@nestjs/passport';
import { AdminGuard } from '../auth/admin.guard';
import { ApiResponse } from '../common/api-response.interface';
import { ServculService } from './servcul.service';
import { AdminPlayerDepositDto } from './dto/admin-player-deposit.dto';

@Controller('servcul')
export class ServculController {
  constructor(
    private readonly servculService: ServculService,
    private readonly bookmakerService: BookmakerService,
  ) {}

  /** `bookmaker` (e.g. MELBET) is absent from apps installed before the bookmaker choice: 1XBET then. */
  @Get('users/:userId')
  @UseGuards(AuthGuard('jwt'))
  async findPlayer(
    @Param('userId', ParseIntPipe) userId: number,
    @Query('bookmaker') bookmakerCode?: string,
  ): Promise<ApiResponse> {
    const bookmaker = await this.bookmakerService.requireActive(bookmakerCode);
    const data = await this.servculService.findPlayer(userId, bookmaker.code);
    return { data, message: 'Joueur récupéré', status: 200 };
  }

  @Post('admin/deposit')
  @UseGuards(AuthGuard('jwt'), AdminGuard)
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
  async adminDeposit(@Body() body: AdminPlayerDepositDto): Promise<ApiResponse> {
    const playerId = Number(body.accountId);
    if (!Number.isSafeInteger(playerId) || playerId <= 0) {
      throw new BadRequestException('Identifiant du compte invalide.');
    }
    const bookmaker = await this.bookmakerService.requireActive(body.bookmaker);
    const player = await this.servculService.findPlayer(playerId, bookmaker.code);
    if (!player || player.userId !== playerId) {
      throw new BadRequestException(`Identifiant ${bookmaker.nom} introuvable.`);
    }

    const data = await this.servculService.addPlayerDeposit(
      playerId,
      { lng: 'ru', summa: body.amount },
      bookmaker.code,
    );
    return { data, message: 'Dépôt Servcul exécuté', status: 200 };
  }

  // @Post('test/withdrawal')
  // async testWithdrawal(@Body() body: unknown): Promise<ApiResponse> {
  //   const payload = this.asBody(body);
  //   const userId = this.parsePlayerId(payload.userId);
  //   if (typeof payload.code !== 'string' || !payload.code.trim()) {
  //     throw new BadRequestException('code de retrait requis');
  //   }

  //   const data = await this.servculService.payoutPlayer(userId, {
  //     lng: 'ru',
  //     code: payload.code.trim(),
  //   });
  //   return { data, message: 'Retrait Servcul exécuté', status: 200 };
  // }

  private asBody(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('Un objet JSON est requis');
    }
    return value as Record<string, unknown>;
  }

  private parsePlayerId(value: unknown): number {
    if (
      (typeof value !== 'string' && typeof value !== 'number')
      || !/^\d+$/.test(String(value))
    ) {
      throw new BadRequestException('userId doit être un ID 1XBET numérique positif');
    }
    const userId = Number(value);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      throw new BadRequestException('userId doit être un ID 1XBET numérique positif');
    }
    return userId;
  }
}
