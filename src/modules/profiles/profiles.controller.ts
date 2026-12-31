import { Body, Controller, Delete, Get, Header, Param, Patch, Query, Res, UseGuards } from "@nestjs/common";
import { Response } from "express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Role } from "@prisma/client";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { OptionalJwtAuthGuard } from "../../common/guards/optional-jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { JwtPayload } from "../../common/types/jwt-payload.type";
import { BulkModerateResourceDto } from "./dto/bulk-moderate-resource.dto";
import { ModerateResourceDto } from "./dto/moderate-resource.dto";
import { SetResourceTestStatusDto } from "./dto/set-resource-test-status.dto";
import { UpdateFamilyProfileDto } from "./dto/update-family-profile.dto";
import { UpdateResourceProfileDto } from "./dto/update-resource-profile.dto";
import { ProfilesService } from "./profiles.service";

@ApiTags("profiles")
@Controller({ path: "profiles", version: "1" })
export class ProfilesController {
  constructor(private readonly profilesService: ProfilesService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get("me")
  async getMyProfile(@CurrentUser() user: JwtPayload) {
    return this.profilesService.getMyProfile(user);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.FAMILY)
  @Patch("family/me")
  async updateMyFamilyProfile(@CurrentUser() user: JwtPayload, @Body() dto: UpdateFamilyProfileDto) {
    return this.profilesService.updateMyFamilyProfile(user, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.RESOURCE)
  @Patch("resource/me")
  async updateMyResourceProfile(@CurrentUser() user: JwtPayload, @Body() dto: UpdateResourceProfileDto) {
    return this.profilesService.updateMyResourceProfile(user, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @Get("resources/admin")
  async listResourcesForAdmin(
    @Query("query") query?: string,
    @Query("verificationStatus") verificationStatus?: string,
    @Query("publishStatus") publishStatus?: string,
    @Query("onboardingState") onboardingState?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("sortBy") sortBy?: string,
    @Query("sortOrder") sortOrder?: string,
    @Query("testProfile") testProfile?: string
  ) {
    return this.profilesService.listResourcesForAdmin({
      query,
      verificationStatus,
      publishStatus,
      onboardingState,
      page: Number(page ?? 1),
      pageSize: Number(pageSize ?? 10),
      sortBy,
      sortOrder,
      testProfile
    });
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @Patch("resources/moderation/bulk")
  async bulkModerateResources(@CurrentUser() user: JwtPayload, @Body() dto: BulkModerateResourceDto) {
    return this.profilesService.bulkModerateResources(dto.resourceIds, dto, user.sub);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @Delete("resource/:resourceId")
  async deleteResource(@CurrentUser() user: JwtPayload, @Param("resourceId") resourceId: string) {
    return this.profilesService.deleteResourceByAdmin(resourceId, user.sub);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @Patch("resource/:resourceId/internal-test")
  async setInternalTestStatus(
    @CurrentUser() user: JwtPayload,
    @Param("resourceId") resourceId: string,
    @Body() dto: SetResourceTestStatusDto
  ) {
    return this.profilesService.setInternalTestStatus(resourceId, dto.isInternalTest, user.sub);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @Patch("resource/:resourceId/moderation")
  async moderateResource(@CurrentUser() user: JwtPayload, @Param("resourceId") resourceId: string, @Body() dto: ModerateResourceDto) {
    return this.profilesService.moderateResource(resourceId, dto, user.sub);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get("resource/:resourceId")
  @Header("Cache-Control", "private, no-store")
  async getResource(
    @Param("resourceId") resourceId: string,
    @Res({ passthrough: true }) response: Response,
    @CurrentUser() user?: JwtPayload
  ) {
    response.vary("Authorization");
    return this.profilesService.getResourcePublicOrPremium(resourceId, user);
  }
}
