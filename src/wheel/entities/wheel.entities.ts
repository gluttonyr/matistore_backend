import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import { User } from '../../utilisateur/entities/user.entity';

export type WheelTier = 'NORMAL' | 'VIP';
export type WheelPrizeClaimStatus = 'PROCESSING' | 'PAID' | 'REVIEW' | 'CANCELED';

/** Accounts with two daily spins and no deposit needed, which always win. Filled only by SQL, never shown in the app. */
@Entity('wheel_privileged_users')
export class WheelPrivilegedUser {
  @PrimaryColumn({ name: 'user_id', type: 'int' }) userId!: number;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user!: User;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}

/**
 * A client's request to receive the prizes on a game account.
 * PROCESSING: being credited. REVIEW: credit not confirmed, an admin decides. CANCELED: not credited, claimable again.
 */
@Entity('wheel_prize_claims')
@Index('idx_wheel_prize_claims_user_created', ['userId', 'createdAt'])
export class WheelPrizeClaim {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user!: User;
  @Column({ type: 'int' }) amount!: number;
  @Column({ type: 'varchar', length: 20 }) bookmaker!: string;
  @Column({ type: 'varchar', length: 100 }) account!: string;
  @Column({ type: 'varchar', length: 30, nullable: true }) phone?: string | null;
  @Column({ type: 'varchar', length: 12, default: 'PROCESSING' }) status!: WheelPrizeClaimStatus;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @Column({ name: 'paid_at', type: 'timestamp', nullable: true }) paidAt?: Date | null;
}

/** Admin settings of the reward wheel. Single row, id 1. */
@Entity('wheel_settings')
export class WheelSettings {
  @PrimaryColumn({ type: 'int' }) id!: number;
  @Column({ type: 'boolean', default: false }) active!: boolean;
  @Column({ name: 'vip_active', type: 'boolean', default: true }) vipActive!: boolean;
  /** When the wheel was last switched on. VIP deposits are added up from here until it is switched off. */
  @Column({ name: 'active_since', type: 'timestamp', nullable: true }) activeSince?: Date | null;
  /** Total of validated deposits (FCFA) needed to become VIP. */
  @Column({ name: 'vip_threshold', type: 'int', default: 50000 }) vipThreshold!: number;
  /** The wheel closes for the day once this amount has been won. */
  @Column({ name: 'daily_budget', type: 'int', default: 20000 }) dailyBudget!: number;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}

/** One spin. The result is stored before the app shows the animation: leaving the app never changes it. */
@Entity('wheel_spins')
@Unique('uq_wheel_spins_user_day_number', ['userId', 'day', 'spinNumber'])
export class WheelSpin {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'user_id' }) user!: User;
  /** YYYY-MM-DD, Togo time (UTC). */
  @Index('idx_wheel_spins_day') @Column({ type: 'varchar', length: 10 }) day!: string;
  @Column({ name: 'spin_number', type: 'smallint', default: 1 }) spinNumber!: number;
  @Column({ type: 'varchar', length: 6 }) tier!: WheelTier;
  /** FCFA won, 0 = no prize. */
  @Column({ type: 'int' }) amount!: number;
  @Column({ name: 'is_privileged', type: 'boolean', default: false }) isPrivileged!: boolean;
  /** Deposit that gave an ordinary spin. Free spins are not tied to a deposit. */
  @Column({ name: 'deposit_id', type: 'uuid', unique: true, nullable: true }) depositId?: string | null;
  @Column({ type: 'varchar', length: 20, nullable: true }) bookmaker?: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) account?: string | null;
  @Column({ name: 'claim_id', type: 'int', nullable: true }) claimId?: number | null;
  @Column({ name: 'played_at', type: 'timestamp' }) playedAt!: Date;
  @Column({ type: 'boolean', default: false }) rewarded!: boolean;
  @Column({ name: 'rewarded_at', type: 'timestamp', nullable: true }) rewardedAt?: Date | null;
  @Column({ name: 'rewarded_by_id', type: 'int', nullable: true }) rewardedById?: number | null;
}
