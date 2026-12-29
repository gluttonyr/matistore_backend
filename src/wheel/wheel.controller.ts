import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { AdminGuard } from '../auth/admin.guard';
import { ApiResponse } from '../common/api-response.interface';
import { WheelService } from './wheel.service';

@Controller('wheel')
@UseGuards(AuthGuard('jwt'))
export class WheelController {
  constructor(private readonly wheel: WheelService) {}

  @Get('me')
  async me(@Req() req: any): Promise<ApiResponse> {
    return { data: await this.wheel.getMe(Number(req.user.userId)), message: 'Roue', status: 200 };
  }

  @Post('spin')
  async spin(@Req() req: any): Promise<ApiResponse> {
    return { data: await this.wheel.spin(Number(req.user.userId)), message: 'Résultat de la roue', status: 200 };
  }

  @Post('claim')
  async claim(@Req() req: any, @Body() body: { bookmaker?: unknown; accountId?: unknown; phone?: unknown }): Promise<ApiResponse> {
    if (typeof body?.bookmaker !== 'string' || typeof body?.accountId !== 'string') {
      throw new BadRequestException('Le bookmaker et l’identifiant du compte sont requis.');
    }
    return {
      data: await this.wheel.claimPrize(Number(req.user.userId), body.bookmaker, body.accountId.trim(),
        typeof body.phone === 'string' ? body.phone : ''),
      message: 'Réclamation du gain',
      status: 200,
    };
  }
}

@Controller('admin/wheel')
@UseGuards(AuthGuard('jwt'), AdminGuard)
export class WheelAdminController {
  constructor(private readonly wheel: WheelService) {}

  @Get()
  async overview(): Promise<ApiResponse> {
    return { data: await this.wheel.getAdminOverview(), message: 'Réglages de la roue', status: 200 };
  }

  @Put()
  async update(@Body() body: any): Promise<ApiResponse> {
    return { data: await this.wheel.updateSettings(body ?? {}), message: 'Réglages enregistrés', status: 200 };
  }

  @Get('wins')
  async wins(): Promise<ApiResponse> {
    return { data: await this.wheel.listWins(), message: 'Gains de la roue', status: 200 };
  }

  @Post('wins/:id/rewarded')
  async rewarded(@Param('id', ParseIntPipe) id: number, @Body('rewarded') rewarded: boolean, @Req() req: any): Promise<ApiResponse> {
    return { data: await this.wheel.setRewarded(id, rewarded !== false, Number(req.user.userId)), message: 'Gain mis à jour', status: 200 };
  }

  /** The admin checked with the bookmaker that nothing was credited: the client may claim again. */
  @Post('wins/:id/reopen')
  async reopen(@Param('id', ParseIntPipe) id: number): Promise<ApiResponse> {
    return { data: await this.wheel.reopenClaim(id), message: 'Gain à réclamer de nouveau', status: 200 };
  }
}
