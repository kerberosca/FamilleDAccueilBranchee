import { CanActivate, ExecutionContext, Injectable, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { AllyWebhooksModule } from "../ally-webhooks/ally-webhooks.module";
import { BillingModule } from "../billing/billing.module";
import { EmailModule } from "../email/email.module";
import { MaintenanceModule } from "../maintenance/maintenance.module";
import { ResourceDocumentsModule } from "../resource-documents/resource-documents.module";
import { TrainingModule } from "../training/training.module";
import { AuthController } from "./auth.controller";
import { AllyDraftService } from "./ally-draft.service";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./jwt.strategy";

/** Sans profil, seules la gestion du compte et la candidature sont accessibles. */
@Injectable()
class DraftAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ user?: { draftOnly?: boolean } }>();
    return !request.user?.draftOnly || context.getClass() === AuthController;
  }
}

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: "jwt" }),
    JwtModule.register({}),
    AllyWebhooksModule,
    BillingModule,
    EmailModule,
    MaintenanceModule,
    ResourceDocumentsModule,
    TrainingModule
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AllyDraftService,
    JwtStrategy,
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard
    },
    {
      provide: APP_GUARD,
      useClass: DraftAccessGuard
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard
    }
  ],
  exports: [AuthService]
})
export class AuthModule {}
