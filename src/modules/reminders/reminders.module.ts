import { Module } from "@nestjs/common";
import { EmailModule } from "../email/email.module";
import { ResourceDocumentsModule } from "../resource-documents/resource-documents.module";
import { RemindersController } from "./reminders.controller";
import { RemindersService } from "./reminders.service";

@Module({
  imports: [EmailModule, ResourceDocumentsModule],
  controllers: [RemindersController],
  providers: [RemindersService]
})
export class RemindersModule {}
