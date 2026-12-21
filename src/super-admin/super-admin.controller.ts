import { Body, Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiResponse } from '../common/api-response.interface';
import { SuperAdminGuard } from './super-admin.guard';
import { SuperAdminService } from './super-admin.service';

@Controller('super-admin')
@UseGuards(AuthGuard('jwt'))
export class SuperAdminController {
  constructor(private readonly superAdmin: SuperAdminService) {}

  /** Lets the app know whether to show the super admin section. Open to every signed-in user. */
  @Get('me')
  async me(@Req() req: any): Promise<ApiResponse> {
    const superAdmin = await this.superAdmin.isSuperAdmin(Number(req.user?.userId));
    return { data: { superAdmin }, message: 'Statut super admin', status: 200 };
  }

  @UseGuards(SuperAdminGuard)
  @Get('stats')
  async stats(@Query() query: Record<string, unknown>): Promise<ApiResponse> {
    return { data: await this.superAdmin.stats(query), message: 'Statistiques', status: 200 };
  }

  @UseGuards(SuperAdminGuard)
  @Get('switches')
  async switches(): Promise<ApiResponse> {
    return { data: await this.superAdmin.listSwitches(), message: 'Interrupteurs', status: 200 };
  }

  @UseGuards(SuperAdminGuard)
  @Put('switches/:kind/:code')
  async setSwitch(
    @Req() req: any,
    @Param('kind') kind: string,
    @Param('code') code: string,
    @Body() body: { depot?: unknown; retrait?: unknown },
  ): Promise<ApiResponse> {
    const data = await this.superAdmin.setSwitch(Number(req.user.userId), kind, code, body);
    return { data, message: 'Interrupteur mis à jour', status: 200 };
  }

  @UseGuards(SuperAdminGuard)
  @Get('credentials')
  async credentials(): Promise<ApiResponse> {
    return { data: await this.superAdmin.listCredentials(), message: 'Identifiants API', status: 200 };
  }

  @UseGuards(SuperAdminGuard)
  @Put('credentials/:bookmaker')
  async setCredentials(
    @Req() req: any,
    @Param('bookmaker') bookmaker: string,
    @Body() body: Record<string, unknown>,
  ): Promise<ApiResponse> {
    const data = await this.superAdmin.setCredentials(Number(req.user.userId), bookmaker, body);
    return { data, message: 'Identifiants enregistrés', status: 200 };
  }

  @UseGuards(SuperAdminGuard)
  @Get('audit')
  async audit(@Query('limit') limit?: string): Promise<ApiResponse> {
    return { data: await this.superAdmin.listAudit(Number(limit) || 100), message: 'Journal', status: 200 };
  }
}
