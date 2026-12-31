import { Controller, Get, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Role } from "@prisma/client";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { RemindersService } from "./reminders.service";

@ApiTags("reminders")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller({ path: "reminders", version: "1" })
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get("admin/history")
  history() {
    return this.reminders.history();
  }
}
