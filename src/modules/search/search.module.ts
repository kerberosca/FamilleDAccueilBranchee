import { Module } from "@nestjs/common";
import { BillingModule } from "../billing/billing.module";
import { SearchController } from "./search.controller";
import { SearchService } from "./search.service";
import { HomeNannyService } from "./home-nanny.service";

@Module({
  imports: [BillingModule],
  controllers: [SearchController],
  providers: [SearchService, HomeNannyService]
})
export class SearchModule {}
