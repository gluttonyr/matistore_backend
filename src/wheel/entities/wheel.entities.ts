import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import { User } from '../../utilisateur/entities/user.entity';

export type WheelTier = 'NORMAL' | 'VIP';

/** Admin settings of the reward wheel. Single row, id 1. */
@Entity('wheel_settings')
export class WheelSettings {
  @PrimaryColumn({ type: 'int' }) id!: number;
  @Column({ type: 'boolean', default: false }) active!: boolean;
  @Column({ name: 'vip_active', type: 'boolean', default: true }) vipActive!: boolean;
  /** Validated deposits (FCFA) needed over the last `vipPeriodDays` days to become VIP. */
  @Column({ name: 'vip_threshold', type: 'int', default: 50000 }) vipThreshold!: number;
  @Column({ name: 'vip_period_days', type: 'int', default: 30 }) vipPeriodDays!: number;
  /** Smallest deposit that gives a spin of each wheel. */
  @Column({ name: 'min_deposit', type: 'int', default: 1000 }) minDeposit!: number;
  @Column({ name: 'vip_min_deposit', type: 'int', default: 10000 }) vipMinDeposit!: number;
  /** The wheel closes for the day once this amount has been won. */
  @Column({ name: 'daily_budget', type: 'int', default: 20000 }) dailyBudget!: number;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}

/** One spin. The result is stored before the app shows the animation: leaving the app never changes it. */
@Entity('wheel_spins')
@Unique('uq_wheel_spins_user_day', ['userId', 'day'])
export class WheelSpin {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user!: User;
  /** YYYY-MM-DD, Togo time (UTC). */
  @Index('idx_wheel_spins_day') @Column({ type: 'varchar', length: 10 }) day!: string;
  @Column({ type: 'varchar', length: 6 }) tier!: WheelTier;
  /** FCFA won, 0 = no prize. */
  @Column({ type: 'int' }) amount!: number;
  /** Deposit that gave the spin; its account is where the prize is paid. */
  @Column({ name: 'deposit_id', type: 'uuid', unique: true }) depositId!: string;
  @Column({ type: 'varchar', length: 20 }) bookmaker!: string;
  @Column({ type: 'varchar', length: 100, nullable: true }) account?: string | null;
  @Column({ name: 'played_at', type: 'timestamp' }) playedAt!: Date;
  @Column({ type: 'boolean', default: false }) rewarded!: boolean;
  @Column({ name: 'rewarded_at', type: 'timestamp', nullable: true }) rewardedAt?: Date | null;
  @Column({ name: 'rewarded_by_id', type: 'int', nullable: true }) rewardedById?: number | null;
}
