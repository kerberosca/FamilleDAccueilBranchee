import { Module } from "@nestjs/common";
import { EmailModule } from "../email/email.module";
import { CommunicationsController, PreferencesController } from "./communications.controller";
import { CommunicationsService } from "./communications.service";
import { MarketingService } from "./marketing.service";

@Module({
  imports: [EmailModule],
  providers: [CommunicationsService, MarketingService],
  controllers: [CommunicationsController, PreferencesController]
})
export class CommunicationsModule {}
