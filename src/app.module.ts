import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { UtilisateurModule } from './utilisateur/utilisateur.module';
import { DiscussionModule } from './discussion/discussion.module';
import { DiscussionParticipantModule } from './discussion-participant/discussion-participant.module';
import { MessageModule } from './message/message.module';
import { MessageReactionModule } from './message-reaction/message-reaction.module';
import { EvenementModule } from './evenement/evenement.module';
import { BanniereModule } from './banniere/banniere.module';
import { StickerModule } from './sticker/sticker.module';
import { ParametreModule } from './parametre/parametre.module';
import { UploadModule } from './uploads/UploadModule';
import { OperateurModule } from './operateur/operateur.module';
import { CategorieModule } from './categorie/categorie.module';
import { PresenceModule } from './presence/presence.module';
import { StatsModule } from './stats/stats.module';
import { NotificationsModule } from './notifications/notifications.module';
import { User } from './utilisateur/entities/user.entity';
import { Discussion } from './discussion/entities/discussion.entity';
import { DiscussionParticipant } from './discussion-participant/entities/discussion-participant.entity';
import { Message } from './message/entities/message.entity';
import { MessageReaction } from './message-reaction/entities/message-reaction.entity';
import { Evenement } from './evenement/entities/evenement.entity';
import { Banniere } from './banniere/entities/banniere.entity';
import { Sticker } from './sticker/entities/sticker.entity';
import { Parametre } from './parametre/entities/parametre.entity';
import { Operateur } from './operateur/entities/operateur.entity';
import { Categorie } from './categorie/entities/categorie.entity';
import { GoogleOauthModule } from './google_oauth/google_oauth.module';
import { PushDeviceModule } from './push-device/push-device.module';
import { PushDevice } from './push-device/entities/push-device.entity';
import { TransactionModule } from './transaction/transaction.module';
import { Transaction } from './transaction/entities/transaction.entity';
import { AppNotification } from './app-notification/entities/app-notification.entity';
import { AppNotificationModule } from './app-notification/app-notification.module';
import { ServculModule } from './servcul/servcul.module';
import { BookmakerModule } from './bookmaker/bookmaker.module';
import { Bookmaker } from './bookmaker/entities/bookmaker.entity';
import { AdminCaptureDevice } from './transaction/entities/admin-capture-device.entity';
import { AdminCaptureState } from './transaction/entities/admin-capture-state.entity';
import { SmsCapture } from './sms-capture/entities/sms-capture.entity';
import { SmsCaptureDeviceToken } from './sms-capture/entities/sms-capture-device-token.entity';
import { SmsCaptureModule } from './sms-capture/sms-capture.module';
import { ReferralModule } from './referral/referral.module';
import { CouponModule } from './coupon/coupon.module';
import { SuperAdminModule } from './super-admin/super-admin.module';
import { Coupon } from './coupon/coupon.entity';
import { ReferralProfile, ReferralRound, ReferralSettings, ReferralWinner } from './referral/entities/referral.entities';
import { WheelModule } from './wheel/wheel.module';
import { WheelPrizeClaim, WheelPrivilegedUser, WheelSettings, WheelSpin } from './wheel/entities/wheel.entities';

@Module({
  imports: [
    ConfigModule.forRoot({
  isGlobal: true,
}),
    TypeOrmModule.forRootAsync({
  imports: [ConfigModule],
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    type: 'postgres',
    host: config.get<string>('DB_HOST'),
    port: Number(config.get<number>('DB_PORT')),
    username: config.get<string>('DB_USER'),
    password: config.get<string>('DB_PASSWORD'),
    database: config.get<string>('DB_NAME'),

    entities: [
      User,
      PushDevice,
      Discussion,
      DiscussionParticipant,
      Message,
      MessageReaction,
      Evenement,
      Banniere,
      Sticker,
      Parametre,
      Operateur,
      Categorie,
      Transaction,
      AdminCaptureDevice,
      AdminCaptureState,
      AppNotification,
      SmsCapture,
      SmsCaptureDeviceToken,
      Bookmaker,
      ReferralProfile,
      ReferralSettings,
      ReferralRound,
      ReferralWinner,
      Coupon,
      WheelSettings,
      WheelSpin,
      WheelPrivilegedUser,
      WheelPrizeClaim,
    ],

    synchronize: config.get('NODE_ENV') !== 'production',
    // logging: config.get('NODE_ENV') === 'development',
  }),
}),
    AuthModule,
    UtilisateurModule,
    DiscussionModule,
    DiscussionParticipantModule,
    MessageModule,
    MessageReactionModule,
    EvenementModule,
    BanniereModule,
    StickerModule,
    ParametreModule,
    OperateurModule,
    CategorieModule,
    UploadModule,
    GoogleOauthModule,
    PushDeviceModule,
    PresenceModule,
    StatsModule,
    NotificationsModule,
    TransactionModule,
    AppNotificationModule,
    ServculModule,
    BookmakerModule,
    SmsCaptureModule,
    ReferralModule,
    CouponModule,
    SuperAdminModule,
    WheelModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
