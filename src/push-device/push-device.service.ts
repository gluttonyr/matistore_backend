import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CreatePushDeviceDto } from './dto/create-push-device.dto';
import { UpdatePushDeviceDto } from './dto/update-push-device.dto';
import { PushDevice } from './entities/push-device.entity';
import { PushDeviceRepository } from './push-device.repository';

@Injectable()
export class PushDeviceService implements OnModuleInit {
  private readonly logger = new Logger(PushDeviceService.name);

  constructor(
    private readonly pushDeviceRepository: PushDeviceRepository,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * push_devices keeps only the LAST account of each phone (the token row moves to whoever logs in).
   * push_device_owners keeps every account ever seen on each phone, so the referral tournament can tell
   * that several accounts come from the same phone. Created here because production runs without synchronize.
   */
  async onModuleInit() {
    try {
      await this.dataSource.query(`
        CREATE TABLE IF NOT EXISTS push_device_owners (
          token text NOT NULL,
          user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          first_seen timestamp NOT NULL DEFAULT now(),
          last_seen timestamp NOT NULL DEFAULT now(),
          PRIMARY KEY (token, user_id)
        )`);
      await this.dataSource.query(`CREATE INDEX IF NOT EXISTS idx_push_device_owners_user ON push_device_owners (user_id)`);
      await this.dataSource.query(`
        INSERT INTO push_device_owners (token, user_id, first_seen, last_seen)
        SELECT token, user_id, created_at, updated_at FROM push_devices
        ON CONFLICT DO NOTHING`);
    } catch (error) {
      this.logger.error(`push_device_owners setup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Remembers that this account used this phone. Never blocks the registration. */
  private async rememberOwner(token: string, userId: number) {
    try {
      await this.dataSource.query(
        `INSERT INTO push_device_owners (token, user_id) VALUES ($1, $2)
         ON CONFLICT (token, user_id) DO UPDATE SET last_seen = now()`,
        [token, userId],
      );
    } catch (error) {
      this.logger.warn(`push_device_owners insert failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  findActiveTokensForUsers(): Promise<string[]> {
    return this.pushDeviceRepository.findActiveTokensForUsers();
  }

  deactivateTokens(tokens: string[]): Promise<void> {
    return this.pushDeviceRepository.deactivateTokens(tokens);
  }

  async create(payload: Partial<PushDevice> | CreatePushDeviceDto, userId?: number) {
    if (!userId) {
      throw new BadRequestException('L\'identifiant utilisateur est requis');
    }
    if (!payload.token) {
      throw new BadRequestException('Le token push est requis');
    }

    await this.rememberOwner(payload.token as string, userId);
    const existingDevice = await this.pushDeviceRepository.findByToken(payload.token as string);

    if (existingDevice) {
      // Le token existe déjà en base (même appareil, peu importe l'ancien
      // utilisateur) : on met à jour cet enregistrement au lieu d'en créer un
      // nouveau, pour ne pas violer la contrainte unique sur `token`.
      existingDevice.userId = userId;
      existingDevice.platform = (payload.platform as 'android' | 'ios') ?? existingDevice.platform;
      existingDevice.deviceId = payload.deviceId ?? existingDevice.deviceId;
      existingDevice.active = payload.active ?? true;
      return this.pushDeviceRepository.save(existingDevice);
    }

    const device = this.pushDeviceRepository.create({
      userId: userId,
      token: payload.token,
      platform: payload.platform,
      deviceId: payload.deviceId,
      active: payload.active ?? true,
    });

    return this.pushDeviceRepository.save(device);
  }

  async registerForUser(userId: number, payload: Partial<PushDevice> | Omit<CreatePushDeviceDto, 'userId'>) {
    if (!payload.token) {
      throw new BadRequestException('Le token push est requis');
    }

    if (!payload.platform || !['android', 'ios'].includes(payload.platform as string)) {
      throw new BadRequestException('Plateforme invalide. Valeurs acceptées: android, ios');
    }

    await this.rememberOwner(payload.token, userId);
    const device = await this.pushDeviceRepository.findByToken(payload.token);

    if (device) {
      // Le token existe déjà en base (même appareil déjà enregistré, peu importe
      // par quel utilisateur) : on met à jour cet enregistrement au lieu d'en
      // créer un nouveau, pour ne pas violer la contrainte unique sur `token`.
      device.userId = userId;
      device.platform = payload.platform as 'android' | 'ios';
      device.deviceId = payload.deviceId ?? device.deviceId;
      device.active = payload.active ?? true;
      return this.pushDeviceRepository.save(device);
    }

    const newDevice = this.pushDeviceRepository.create({
      userId,
      token: payload.token,
      platform: payload.platform as 'android' | 'ios',
      deviceId: payload.deviceId,
      active: payload.active ?? true,
    });

    return this.pushDeviceRepository.save(newDevice);
  }

  findAll() {
    return this.pushDeviceRepository.find({ relations: { user: true } as any });
  }

  findById(id: string) {
    return this.pushDeviceRepository.findById(id);
  }

  findByUser(userId: number) {
    return this.pushDeviceRepository.findByUser(userId);
  }

  findActiveByUser(userId: number) {
    return this.pushDeviceRepository.findActiveByUser(userId);
  }

  async deactivateByToken(token: string, userId: number): Promise<void> {
    await this.pushDeviceRepository.deactivateByTokenForUser(token, userId);
  }

  async update(id: string, payload: Partial<PushDevice> | UpdatePushDeviceDto) {
    const device = await this.findById(id);
    if (!device) {
      throw new BadRequestException('Appareil push introuvable');
    }

    Object.assign(device, payload);
    return this.pushDeviceRepository.save(device);
  }

  async remove(id: string) {
    const device = await this.findById(id);
    if (!device) {
      throw new BadRequestException('Appareil push introuvable');
    }
    return this.pushDeviceRepository.remove(device);
  }
}
