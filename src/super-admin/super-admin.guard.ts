import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { SuperAdminService } from './super-admin.service';

// Use after AuthGuard('jwt'). Read from the database on every call: removing the flag cuts access at once.
@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(private readonly superAdmin: SuperAdminService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const userId = Number(context.switchToHttp().getRequest().user?.userId);
    if (!Number.isSafeInteger(userId) || !(await this.superAdmin.isSuperAdmin(userId))) {
      throw new ForbiddenException('Action réservée au super administrateur');
    }
    return true;
  }
}
