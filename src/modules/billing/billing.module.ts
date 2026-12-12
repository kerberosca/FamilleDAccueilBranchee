import { Module } from "@nestjs/common";
import { BillingController } from "./billing.controller";
import { BillingService } from "./billing.service";
import { StripeService } from "./stripe.service";
import { SubscriptionAccessService } from "./subscription-access.service";
import { EmailModule } from "../email/email.module";
import { BillingNotificationService } from "./billing-notification.service";

@Module({
  imports: [EmailModule],
  controllers: [BillingController],
  providers: [BillingService, StripeService, SubscriptionAccessService, BillingNotificationService],
  exports: [BillingService, SubscriptionAccessService, BillingNotificationService]
})
export class BillingModule {}
