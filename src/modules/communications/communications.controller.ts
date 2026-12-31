import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  RawBodyRequest,
  Req,
  UseGuards
} from "@nestjs/common";
import { Role } from "@prisma/client";
import type { Request } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { CampaignDto, GroupDto, ImportDto, RuleDto, ScheduleDto, UnsubscribeDto } from "./communications.dto";
import { CommunicationsService } from "./communications.service";
import { MarketingService } from "./marketing.service";

@Controller({ path: "communications", version: "1" })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class CommunicationsController {
  constructor(
    private service: CommunicationsService,
    private marketing: MarketingService
  ) {}

  @Get()
  @Header("Cache-Control", "no-store")
  dashboard() {
    return this.service.dashboard();
  }

  @Get("capacity")
  @Header("Cache-Control", "no-store")
  capacity() {
    return this.marketing.capacity();
  }

  @Patch("rules/:key")
  rule(@Param("key") key: string, @Body() dto: RuleDto) {
    return this.service.saveRule(key, dto);
  }

  @Post("subscribers/import")
  import(@Body() dto: ImportDto) {
    return this.service.importContacts(dto);
  }

  @Patch("subscribers/:id/groups")
  groups(@Param("id") id: string, @Body() dto: GroupDto) {
    return this.service.groups(id, dto.groups);
  }

  @Post("subscribers/:id/unsubscribe")
  withdraw(@Param("id") id: string) {
    return this.service.unsubscribe({ id });
  }

  @Post("campaigns")
  create(@Body() dto: CampaignDto) {
    return this.service.saveCampaign(dto);
  }

  @Patch("campaigns/:id")
  edit(@Param("id") id: string, @Body() dto: CampaignDto) {
    return this.service.saveCampaign(dto, id);
  }

  @Post("campaigns/:id/withdrawals")
  withdrawals(@Param("id") id: string) {
    return this.marketing.withdrawals(id);
  }

  @Post("campaigns/:id/test")
  test(@Param("id") id: string) {
    return this.service.testCampaign(id);
  }

  @Post("campaigns/:id/schedule")
  schedule(@Param("id") id: string, @Body() dto: ScheduleDto) {
    return this.service.schedule(id, dto.at);
  }

  @Post("campaigns/:id/cancel")
  cancel(@Param("id") id: string) {
    return this.service.cancel(id);
  }
}

@Public()
@Controller({ path: "newsletter", version: "1" })
export class PreferencesController {
  constructor(
    private service: CommunicationsService,
    private marketing: MarketingService
  ) {}

  @Post("unsubscribe")
  @HttpCode(200)
  unsubscribe(@Body() dto: UnsubscribeDto) {
    return this.service.unsubscribe({ unsubscribeToken: dto.token });
  }

  @Post("resend")
  @HttpCode(200)
  webhook(@Req() req: RawBodyRequest<Request>) {
    return this.marketing.webhook(req.rawBody?.toString() ?? "", {
      id: req.get("svix-id") ?? "",
      signature: req.get("svix-signature") ?? "",
      timestamp: req.get("svix-timestamp") ?? ""
    });
  }
}
