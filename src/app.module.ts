import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ThrottlerModule } from "@nestjs/throttler";
import * as Joi from "joi";
import { AuthModule } from "./modules/auth/auth.module";
import { EmailModule } from "./modules/email/email.module";
import { BillingModule } from "./modules/billing/billing.module";
import { DevModule } from "./modules/dev/dev.module";
import { HealthModule } from "./modules/health/health.module";
import { MaintenanceModule } from "./modules/maintenance/maintenance.module";
import { MessagingModule } from "./modules/messaging/messaging.module";
import { ProfilesModule } from "./modules/profiles/profiles.module";
import { ResourceDocumentsModule } from "./modules/resource-documents/resource-documents.module";
import { SearchModule } from "./modules/search/search.module";
import { homeNannyConfigurationSchema } from "./modules/search/home-nanny.service";
import { SystemStatusModule } from "./modules/system-status/system-status.module";
import { UsersModule } from "./modules/users/users.module";
import { PrismaModule } from "./prisma/prisma.module";
import { TrainingModule } from "./modules/training/training.module";
import { RemindersModule } from "./modules/reminders/reminders.module";
import { CommunicationsModule } from "./modules/communications/communications.module";
import { NewsletterModule } from "./modules/newsletter/newsletter.module";

const isProduction = process.env.NODE_ENV === "production";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        NODE_ENV: Joi.string().valid("development", "test", "production").default("development"),
        PORT: Joi.number().default(3000),
        DATABASE_URL: Joi.string().uri().required(),
        JWT_ACCESS_SECRET: Joi.string().min(8).required(),
        JWT_REFRESH_SECRET: Joi.string().min(8).required(),
        JWT_ACCESS_EXPIRES_IN: Joi.string().default("15m"),
        JWT_REFRESH_EXPIRES_IN: Joi.string().default("30d"),
        DEV_BYPASS_AUTH: Joi.string().valid("true", "false").default("false"),
        CORS_ORIGINS: Joi.string().required(),
        APP_FRONTEND_URL: Joi.string().uri().required(),
        ADMIN_EMAIL: Joi.string().email({ tlds: { allow: false } }).required(),
        ADMIN_PASSWORD: Joi.string().min(8).required(),
        STRIPE_BILLING_MODE: Joi.string().valid("DISABLED", "TEST", "LIVE").default("DISABLED"),
        STRIPE_CHECKOUT_ENABLED: Joi.string().valid("true", "false").default("false"),
        FAMILY_BILLING_EMAILS_ENABLED: Joi.string().valid("true", "false").default("false"),
        STRIPE_TAX_MODE: Joi.string().valid("UNCONFIRMED", "AUTOMATIC", "DISABLED").default("UNCONFIRMED"),
        STRIPE_SECRET_KEY: Joi.string().allow("").optional(),
        STRIPE_FAMILY_SUBSCRIPTION_PRICE_ID: Joi.string().allow("").optional(),
        STRIPE_WEBHOOK_SECRET: Joi.string().allow("").optional(),
        STRIPE_FAMILY_PROMOTION_CODE: Joi.string().trim().max(64).allow("").optional(),
        STRIPE_FAMILY_PROMOTION_CODE_ID: Joi.string().trim().pattern(/^promo_[A-Za-z0-9]+$/).allow("").optional(),
        STRIPE_RECONCILIATION_INTERVAL_MS: Joi.number().min(60000).default(21600000),
        RESEND_API_KEY: Joi.string().allow("").optional(),
        EMAIL_FROM: Joi.string().allow("").optional(),
        NOTIFICATION_EMAIL: Joi.string().allow("").optional(),
        RESEND_MARKETING_API_KEY: Joi.string().allow("").optional(),
        RESEND_WEBHOOK_SECRET: Joi.string().allow("").optional(),
        NEWSLETTER_SENDER_ADDRESS: Joi.string().max(300).allow("").optional(),
        NEWSLETTER_TEST_EMAIL: Joi.string().email({ tlds: { allow: false } }).allow("").optional(),
        NEWSLETTER_ENABLED: Joi.string().valid("true", "false").default("false"),
        NEWSLETTER_FORM_SECRET: Joi.string().min(32).allow("").optional(),
        NEWSLETTER_TRUST_PROXY: Joi.string().valid("true", "false").default("false"),
        CLIENT_EMAILS_GO_LIVE_AT: Joi.string().trim().allow("").default(""),
        EMAIL_DELIVERY_MODE: Joi.string().valid("live", "log", "allowlist").default(isProduction ? "live" : "log"),
        EMAIL_ALLOWLIST: Joi.string().allow("").optional(),
        ALLY_TRAINING_ENABLED: Joi.string().valid("true", "false").default("true"),
        ALLY_TRAINING_EMAILS_ENABLED: Joi.string().valid("true", "false").default("false"),
        ALLY_TRAINING_EMAILS_START_AT: Joi.string()
          .allow("")
          .custom((value, helpers) => {
            if (!value || !Number.isNaN(Date.parse(value))) return value;
            return helpers.error("string.isoDate");
          }, "ISO date validation")
          .default(""),
        TRAINING_EMAIL_POLL_INTERVAL_MS: Joi.number().min(10000).default(60000),
        N8N_ALLY_WEBHOOK_URL: Joi.string().uri().allow("").optional(),
        N8N_ALLY_WEBHOOK_SECRET: Joi.string().allow("").optional(),
        RESOURCE_DOCUMENTS_DIR: Joi.string().default("/app/private/uploads/resource-documents"),
        RESOURCE_DOCUMENT_MAX_MB: Joi.number().default(10)
      }).concat(homeNannyConfigurationSchema)
    }),
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 60 }]
    }),
    PrismaModule,
    EmailModule,
    MaintenanceModule,
    AuthModule,
    ResourceDocumentsModule,
    ProfilesModule,
    SearchModule,
    BillingModule,
    HealthModule,
    MessagingModule,
    SystemStatusModule,
    UsersModule,
    TrainingModule,
    NewsletterModule,
    CommunicationsModule,
    RemindersModule,
    ...(!isProduction ? [DevModule] : [])
  ]
})
export class AppModule {}
