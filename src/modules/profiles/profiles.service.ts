import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  AllyType,
  BackgroundCheckStatus,
  Prisma,
  ResourceDocumentType,
  ResourceOnboardingState,
  ResourcePublishStatus,
  ResourceRateType,
  ResourceServiceDeliveryMode,
  ResourceVerificationStatus,
  Role,
  TrainingStatus,
  UserStatus
} from "@prisma/client";
import { AllyWebhooksService } from "../ally-webhooks/ally-webhooks.service";
import {
  buildAvailabilityFromRegistration,
  buildSkillsTagsFromRegistration,
  parseAndValidateAllyRegistration
} from "../auth/ally-registration.validation";
import { SubscriptionAccessService } from "../billing/subscription-access.service";
import { buildAllyAdminStatusEmail, buildAllyProfileUpdatedEmail } from "../email/fab-email.templates";
import { EmailService } from "../email/email.service";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../../prisma/prisma.service";
import { JwtPayload } from "../../common/types/jwt-payload.type";
import { ResourceDocumentsService } from "../resource-documents/resource-documents.service";
import { UsersService } from "../users/users.service";
import { BulkModerateResourceDto } from "./dto/bulk-moderate-resource.dto";
import { ModerateResourceDto } from "./dto/moderate-resource.dto";
import { UpdateFamilyProfileDto } from "./dto/update-family-profile.dto";
import { UpdateResourceProfileDto } from "./dto/update-resource-profile.dto";
import { TrainingService } from "../training/training.service";
import { ALLY_COURSE_VERSION } from "../training/training-content";
import { familyNeedsInvitation } from "../reminders/reminder-policy";

@Injectable()
export class ProfilesService {
  private readonly logger = new Logger(ProfilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionAccessService: SubscriptionAccessService,
    private readonly usersService: UsersService,
    private readonly resourceDocumentsService: ResourceDocumentsService,
    private readonly emailService: EmailService,
    private readonly allyWebhooksService: AllyWebhooksService,
    private readonly configService: ConfigService,
    private readonly trainingService: TrainingService
  ) {}

  async getMyProfile(user: JwtPayload) {
    if (user.role === Role.FAMILY) {
      const profile = await this.prisma.familyProfile.findUnique({ where: { userId: user.sub } });
      if (!profile) {
        throw new NotFoundException("Profil de famille introuvable.");
      }
      return profile;
    }
    if (user.role === Role.RESOURCE) {
      const profile = await this.prisma.resourceProfile.findUnique({ where: { userId: user.sub } });
      if (!profile) {
        throw new NotFoundException("Profil allié introuvable.");
      }
      return this.toResourcePrivateView(profile);
    }
    return { userRole: Role.ADMIN };
  }

  async updateMyFamilyProfile(user: JwtPayload, dto: UpdateFamilyProfileDto) {
    if (user.role !== Role.FAMILY) {
      throw new ForbiddenException("Seul un compte famille peut modifier ce profil.");
    }
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.familyProfile.update({
        where: { userId: user.sub },
        data: {
          ...dto,
          postalCode: dto.postalCode ? normalizePostalCode(dto.postalCode) : undefined,
          availability: toJson(dto.availability)
        }
      });
      if (!familyNeedsInvitation(profile)) {
        await tx.reminderLog.updateMany({
          where: { key: "FAMILY", targetId: profile.id, status: "PENDING" },
          data: { status: "SKIPPED" }
        });
      }
      return profile;
    });
  }

  async updateMyResourceProfile(user: JwtPayload, dto: UpdateResourceProfileDto) {
    if (user.role !== Role.RESOURCE) {
      throw new ForbiddenException("Seul un compte allié peut modifier ce profil.");
    }
    const {
      questionnaireAnswers: qAnswers,
      backgroundCheckStatus: bgStatus,
      allyRegistration: allyRegRaw,
      ...rest
    } = dto;
    if (
      bgStatus !== undefined &&
      bgStatus !== BackgroundCheckStatus.NOT_REQUESTED &&
      bgStatus !== BackgroundCheckStatus.REQUESTED
    ) {
      throw new BadRequestException(
        "Seul l'engagement (REQUESTED) ou l'absence de demande (NOT_REQUESTED) peut être modifié par l'allié."
      );
    }
    const questionnaireJson =
      qAnswers !== undefined
        ? (Object.fromEntries(
            Object.entries(qAnswers).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string"
            )
          ) as Prisma.InputJsonValue)
        : undefined;

    const existing = await this.prisma.resourceProfile.findUnique({
      where: { userId: user.sub },
      include: { user: true }
    });
    if (!existing) {
      throw new NotFoundException("Profil allié introuvable.");
    }
    if (allyRegRaw === undefined && (rest.skillsTags !== undefined || rest.hourlyRate !== undefined)) {
      throw new BadRequestException(
        "Modifiez les services et le tarif dans le formulaire complet de candidature allié."
      );
    }

    let allyRegJson: Prisma.InputJsonValue | undefined;
    let derivedFromAlly: Partial<Prisma.ResourceProfileUpdateInput> = {};
    if (allyRegRaw !== undefined) {
	      const nextAllyType = rest.allyType ?? existing.allyType ?? AllyType.GARDIENS;
      const reg = parseAndValidateAllyRegistration(allyRegRaw, nextAllyType);
	      const allyLabel = nextAllyType ? allyTypeToPublicLabel(nextAllyType) : undefined;
	      const skillsTags = buildSkillsTagsFromRegistration(reg, allyLabel, nextAllyType);
      const hourlyRaw = parseFloat(reg.section3.hourlyRateSuggested.replace(",", "."));
      allyRegJson = JSON.parse(JSON.stringify(reg)) as Prisma.InputJsonValue;
      derivedFromAlly = {
        streetAddress: reg.section1.streetAddress,
        contactEmail: reg.section1.contactEmail,
        contactPhone: rest.contactPhone ?? existing.contactPhone ?? undefined,
        skillsTags,
        hourlyRate: hourlyRaw,
        rateType: reg.section3.rateType ?? ResourceRateType.HOURLY,
        serviceDeliveryMode:
          nextAllyType === AllyType.AUTRES
            ? reg.section3.serviceDeliveryMode
            : ResourceServiceDeliveryMode.IN_PERSON,
        availability: buildAvailabilityFromRegistration(reg) as Prisma.InputJsonValue,
        bio: reg.section2.approachChildren,
        allyRegistration: allyRegJson,
        allyDeclarationsAcceptedAt: new Date()
      };
    }

    const {
      allyRegistration: _drop,
      skillsTags: _dropSkills,
      hourlyRate: _dropRate,
      ...restWithoutAlly
    } = rest as UpdateResourceProfileDto & {
      allyRegistration?: unknown;
    };

    const updated = await this.prisma.resourceProfile.update({
      where: { userId: user.sub },
      data: {
        ...restWithoutAlly,
        questionnaireAnswers: questionnaireJson,
        backgroundCheckStatus: bgStatus,
        postalCode: rest.postalCode ? normalizePostalCode(rest.postalCode) : undefined,
        availability:
          allyRegRaw !== undefined ? undefined : toJson(rest.availability),
        ...(allyRegRaw !== undefined ? derivedFromAlly : {})
      }
    });
    if (updated.allyDeclarationsAcceptedAt) {
      await this.trainingService.ensureEnrollment(updated.id);
    }
    void this.allyWebhooksService.sendApplicationEvent("ally.application.updated", {
      ...updated,
      user: { email: existing.user.email }
    });
    void this.sendAllyProfileUpdatedEmail({
      to: existing.user.email,
      displayName: updated.displayName
    });
    return this.toResourcePrivateView(updated);
  }

  private async sendAllyProfileUpdatedEmail(params: { to: string; displayName: string }) {
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const result = await this.emailService.send({
      to: params.to,
      subject: "Votre profil allié FAB a été mis à jour",
      html: buildAllyProfileUpdatedEmail({
        displayName: params.displayName,
        frontendUrl
      })
    });
    if (!result.ok && result.error !== "client_delivery_paused") {
      this.logger.warn(`Envoi email profil allié mis à jour échoué pour ${params.to}: ${result.error}`);
    }
  }

  async deleteResourceByAdmin(resourceId: string, actorUserId: string) {
    const profile = await this.prisma.resourceProfile.findUnique({
      where: { id: resourceId },
      include: { user: { include: { familyProfile: true } } }
    });
    if (!profile) {
      throw new NotFoundException("Profil allié introuvable.");
    }
    if (profile.user.role !== Role.RESOURCE && !profile.user.familyProfile) {
      throw new BadRequestException("Seul un compte allié (RESOURCE) peut être supprimé via cet endpoint.");
    }
    const userId = profile.userId;
    const displayName = profile.displayName;
    await this.usersService.logAdminAction(actorUserId,
      profile.user.familyProfile ? "RESOURCE_PROFILE_DELETED" : "RESOURCE_DELETED",
      profile.user.familyProfile ? "RESOURCE_PROFILE" : "USER",
      profile.user.familyProfile ? resourceId : userId, {
      resourceId,
      displayName,
      email: profile.user.email,
      remainingRole: profile.user.familyProfile ? Role.FAMILY : null
    });
    await this.resourceDocumentsService.deleteFilesForResourceProfile(resourceId);
    if (profile.user.familyProfile) {
      await this.prisma.$transaction([
        this.prisma.resourceProfile.delete({ where: { id: resourceId } }),
        this.prisma.user.update({ where: { id: userId }, data: { role: Role.FAMILY } })
      ]);
    } else {
      await this.prisma.user.delete({ where: { id: userId } });
    }
    return { success: true };
  }

  async moderateResource(resourceId: string, dto: ModerateResourceDto, actorUserId?: string) {
    const existing = await this.prisma.resourceProfile.findUnique({
      where: { id: resourceId },
      include: {
        user: true,
        documents: { where: { deletedAt: null }, select: { type: true } },
        trainingEnrollments: { where: { courseVersion: ALLY_COURSE_VERSION }, select: { status: true } }
      }
    });
    if (!existing) {
      throw new NotFoundException("Profil allié introuvable.");
    }
    if (existing.isInternalTest && isApprovingOrPublishing(dto)) {
      throw new BadRequestException(
        "Ce profil est identifié comme test interne. Retirez ce statut avant de le valider ou de le publier."
      );
    }
    const needsPublicationChecks = isNewApprovalOrPublication(existing, dto);
    let requirementsException: ReturnType<ProfilesService["missingPublicationRequirements"]> | undefined;
    if (isPublishing(dto)) {
      if (!existing.user.emailVerifiedAt) {
        throw new BadRequestException("L'adresse de connexion doit être confirmée avant la publication du profil.");
      }
      if (needsPublicationChecks) {
        if (dto.overrideRequirements === true) {
          const missing = this.missingPublicationRequirements(existing);
          if (missing.missingDocuments.length > 0 || missing.trainingStatus !== null) requirementsException = missing;
        } else {
          await this.resourceDocumentsService.assertResourceDocumentsComplete([resourceId]);
          await this.trainingService.assertTrainingPassedForPublication(resourceId, existing.publishStatus);
        }
      }
    }
    const updated = await this.prisma.resourceProfile.update({
      where: { id: resourceId },
      data: {
        verificationStatus: dto.verificationStatus,
        publishStatus: dto.publishStatus,
        onboardingState: dto.onboardingState,
        ...(dto.backgroundCheckStatus !== undefined && { backgroundCheckStatus: dto.backgroundCheckStatus })
      }
    });
    if (actorUserId) {
      await this.usersService.logAdminAction(actorUserId, "RESOURCE_MODERATED", "RESOURCE_PROFILE", resourceId, {
        ...dto,
        ...(requirementsException && { requirementsException })
      });
    }
    void this.allyWebhooksService.sendApplicationEvent("ally.application.moderated", {
      ...updated,
      user: { email: existing.user.email }
    });
    void this.sendAllyAdminStatusEmail({
      to: existing.user.email,
      displayName: updated.displayName,
      verificationStatus: dto.verificationStatus ?? updated.verificationStatus,
      publishStatus: dto.publishStatus ?? updated.publishStatus,
      onboardingState: dto.onboardingState ?? updated.onboardingState
    });
    return updated;
  }

  async bulkModerateResources(resourceIds: string[], dto: BulkModerateResourceDto, actorUserId: string) {
    const existingResources = await this.prisma.resourceProfile.findMany({
      where: { id: { in: resourceIds } },
      include: {
        user: true,
        documents: { where: { deletedAt: null }, select: { type: true } },
        trainingEnrollments: { where: { courseVersion: ALLY_COURSE_VERSION }, select: { status: true } }
      }
    });
    if (isApprovingOrPublishing(dto)) {
      const internalTests = existingResources.filter((resource) => resource.isInternalTest);
      if (internalTests.length > 0) {
        throw new BadRequestException(
          `${internalTests.length} profil(s) de test interne ne peuvent pas être validés ou publiés.`
        );
      }
    }
    const resourcesNeedingChecks = existingResources.filter((resource) => isNewApprovalOrPublication(resource, dto));
    const requirementsExceptions: Array<{ resourceId: string; missingDocuments: ResourceDocumentType[]; trainingStatus: TrainingStatus | null }> = [];
    if (isPublishing(dto)) {
      const unverified = existingResources.filter((resource) => !resource.user.emailVerifiedAt);
      if (unverified.length > 0) {
        throw new BadRequestException(
          `Adresse de connexion non confirmée pour ${unverified.length} profil(s) allié(s).`
        );
      }
      if (dto.overrideRequirements === true) {
        for (const resource of resourcesNeedingChecks) {
          const missing = this.missingPublicationRequirements(resource);
          if (missing.missingDocuments.length > 0 || missing.trainingStatus !== null) {
            requirementsExceptions.push({ resourceId: resource.id, ...missing });
          }
        }
      } else {
        const idsNeedingChecks = resourcesNeedingChecks.map((resource) => resource.id);
        await this.resourceDocumentsService.assertResourceDocumentsComplete(idsNeedingChecks);
        await this.trainingService.assertTrainingsPassedForPublication(idsNeedingChecks);
      }
    }
    const result = await this.prisma.resourceProfile.updateMany({
      where: { id: { in: resourceIds } },
      data: {
        verificationStatus: dto.verificationStatus,
        publishStatus: dto.publishStatus,
        onboardingState: dto.onboardingState,
        ...(dto.backgroundCheckStatus !== undefined && { backgroundCheckStatus: dto.backgroundCheckStatus })
      }
    });
    await this.usersService.logAdminAction(actorUserId, "RESOURCE_BULK_MODERATED", "RESOURCE_PROFILE", "bulk", {
      resourceIds,
      verificationStatus: dto.verificationStatus,
      publishStatus: dto.publishStatus,
      onboardingState: dto.onboardingState,
      backgroundCheckStatus: dto.backgroundCheckStatus,
      ...(dto.overrideRequirements === true && { overrideRequirements: true }),
      ...(requirementsExceptions.length > 0 && { requirementsExceptions })
    });
    for (const resource of existingResources) {
      void this.sendAllyAdminStatusEmail({
        to: resource.user.email,
        displayName: resource.displayName,
        verificationStatus: dto.verificationStatus ?? resource.verificationStatus,
        publishStatus: dto.publishStatus ?? resource.publishStatus,
        onboardingState: dto.onboardingState ?? resource.onboardingState
      });
      void this.allyWebhooksService.sendApplicationEvent("ally.application.moderated", {
        ...resource,
        verificationStatus: dto.verificationStatus ?? resource.verificationStatus,
        publishStatus: dto.publishStatus ?? resource.publishStatus,
        onboardingState: dto.onboardingState ?? resource.onboardingState,
        backgroundCheckStatus: dto.backgroundCheckStatus ?? resource.backgroundCheckStatus
      });
    }
    return { updatedCount: result.count };
  }

  private missingPublicationRequirements(resource: {
    documents: Array<{ type: ResourceDocumentType }>;
    allyRegistration: unknown;
    trainingEnrollments: Array<{ status: TrainingStatus }>;
  }) {
    const missingDocuments = this.resourceDocumentsService.buildRequirements(
      resource.documents,
      resource.allyRegistration
    ).missing;
    const trainingStatus = resource.trainingEnrollments[0]?.status ?? TrainingStatus.NOT_STARTED;
    return { missingDocuments, trainingStatus: trainingStatus === TrainingStatus.PASSED ? null : trainingStatus };
  }

  async setInternalTestStatus(resourceId: string, isInternalTest: boolean, actorUserId: string) {
    const existing = await this.prisma.resourceProfile.findUnique({ where: { id: resourceId } });
    if (!existing) {
      throw new NotFoundException("Profil allié introuvable.");
    }
    if (existing.isInternalTest === isInternalTest) {
      return {
        id: existing.id,
        isInternalTest: existing.isInternalTest,
        changed: false,
        verificationStatus: existing.verificationStatus,
        publishStatus: existing.publishStatus,
        onboardingState: existing.onboardingState
      };
    }

    const updated = await this.prisma.resourceProfile.update({
      where: { id: resourceId },
      data: {
        isInternalTest,
        ...(isInternalTest
          ? {
              publishStatus: ResourcePublishStatus.HIDDEN,
              ...(existing.verificationStatus === ResourceVerificationStatus.VERIFIED
                ? { verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION }
                : {}),
              ...(existing.onboardingState === ResourceOnboardingState.VERIFIED ||
              existing.onboardingState === ResourceOnboardingState.PUBLISHED
                ? { onboardingState: ResourceOnboardingState.PENDING_VERIFICATION }
                : {})
            }
          : {})
      }
    });
    await this.usersService.logAdminAction(
      actorUserId,
      isInternalTest ? "RESOURCE_INTERNAL_TEST_ENABLED" : "RESOURCE_INTERNAL_TEST_DISABLED",
      "RESOURCE_PROFILE",
      resourceId,
      {
        previousVerificationStatus: existing.verificationStatus,
        previousPublishStatus: existing.publishStatus,
        previousOnboardingState: existing.onboardingState
      }
    );
    return {
      id: updated.id,
      isInternalTest: updated.isInternalTest,
      changed: true,
      verificationStatus: updated.verificationStatus,
      publishStatus: updated.publishStatus,
      onboardingState: updated.onboardingState
    };
  }

  private async sendAllyAdminStatusEmail(params: {
    to: string;
    displayName: string;
    verificationStatus?: string | null;
    publishStatus?: string | null;
    onboardingState?: string | null;
  }) {
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const result = await this.emailService.send({
      to: params.to,
      subject:
        params.verificationStatus === ResourceVerificationStatus.VERIFIED &&
        params.publishStatus === ResourcePublishStatus.PUBLISHED
          ? "Votre profil allié FAB est approuvé"
          : params.verificationStatus === ResourceVerificationStatus.REJECTED
            ? "Mise à jour de votre candidature allié FAB"
            : "Votre profil allié FAB a été mis à jour",
      html: buildAllyAdminStatusEmail({
        displayName: params.displayName,
        verificationStatus: params.verificationStatus,
        publishStatus: params.publishStatus,
        onboardingState: params.onboardingState,
        frontendUrl
      })
    });
    if (!result.ok && result.error !== "client_delivery_paused") {
      this.logger.warn(`Envoi email statut admin allié échoué pour ${params.to}: ${result.error}`);
    }
  }

  async listResourcesForAdmin(filters: {
    query?: string;
    verificationStatus?: string;
    publishStatus?: string;
    onboardingState?: string;
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortOrder?: string;
    testProfile?: string;
  }) {
    const query = (filters.query ?? "").trim();
    const verificationStatus =
      filters.verificationStatus && isVerificationStatus(filters.verificationStatus)
        ? filters.verificationStatus
        : undefined;
    const publishStatus =
      filters.publishStatus && isPublishStatus(filters.publishStatus) ? filters.publishStatus : undefined;
    const onboardingState =
      filters.onboardingState && isOnboardingState(filters.onboardingState) ? filters.onboardingState : undefined;
    const testProfile = filters.testProfile === "only" ? "only" : filters.testProfile === "all" ? "all" : "exclude";
    const page = clamp(filters.page, 1, 9999, 1);
    const pageSize = clamp(filters.pageSize, 1, 50, 10);
    const skip = (page - 1) * pageSize;
    const sortOrder = filters.sortOrder === "asc" ? "asc" : "desc";
    const orderBy = toResourceOrderBy(filters.sortBy, sortOrder);

    const where = {
      ...(testProfile === "only" ? { isInternalTest: true } : testProfile === "exclude" ? { isInternalTest: false } : {}),
      ...(verificationStatus ? { verificationStatus } : {}),
      ...(publishStatus ? { publishStatus } : {}),
      ...(onboardingState ? { onboardingState } : {}),
      ...(query
        ? {
            OR: [
              { displayName: { contains: query, mode: "insensitive" as const } },
              { city: { contains: query, mode: "insensitive" as const } },
              { postalCode: { startsWith: query.toUpperCase().replace(/\s+/g, "") } },
              { user: { email: { contains: query, mode: "insensitive" as const } } }
            ]
          }
        : {})
    };

    const [total, resources] = await this.prisma.$transaction([
      this.prisma.resourceProfile.count({ where }),
      this.prisma.resourceProfile.findMany({
        where,
        include: {
          documents: {
            where: { deletedAt: null }
          },
          trainingEnrollments: {
            where: { courseVersion: "faba-v1" },
            select: { status: true, lastActivityAt: true, completedAt: true },
            take: 1
          },
          user: {
            select: {
              id: true,
              email: true,
              emailVerifiedAt: true,
              status: true,
              role: true,
              familyProfile: { select: { id: true } },
              createdAt: true,
              updatedAt: true
            }
          }
        },
        orderBy,
        skip,
        take: pageSize
      })
    ]);

    return {
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      items: resources.map((resource) => ({
        id: resource.id,
        userId: resource.userId,
        displayName: resource.displayName,
        city: resource.city,
        region: resource.region,
        postalCode: resource.postalCode,
        streetAddress: resource.streetAddress,
        skillsTags: resource.skillsTags,
        serviceDeliveryMode: resource.serviceDeliveryMode,
        isInternalTest: resource.isInternalTest,
        verificationStatus: resource.verificationStatus,
        publishStatus: resource.publishStatus,
        onboardingState: resource.onboardingState,
        backgroundCheckStatus: resource.backgroundCheckStatus,
        trainingStatus: resource.trainingEnrollments[0]?.status ?? "NOT_STARTED",
        trainingLastActivityAt: resource.trainingEnrollments[0]?.lastActivityAt ?? undefined,
        trainingCompletedAt: resource.trainingEnrollments[0]?.completedAt ?? undefined,
        contactEmail: resource.contactEmail,
        contactPhone: resource.contactPhone,
        allyRegistration: resource.allyRegistration ?? undefined,
        allyDeclarationsAcceptedAt: resource.allyDeclarationsAcceptedAt ?? undefined,
        documentRequirements: this.resourceDocumentsService.buildRequirements(
          resource.documents,
          resource.allyRegistration
        ),
        updatedAt: resource.updatedAt,
        user: {
          id: resource.user.id,
          email: resource.user.email,
          status: resource.user.status,
          role: resource.user.role,
          hasFamilyProfile: Boolean(resource.user.familyProfile),
          createdAt: resource.user.createdAt,
          updatedAt: resource.user.updatedAt,
          emailVerified: Boolean(resource.user.emailVerifiedAt)
        }
      }))
    };
  }

  async getResourcePublicOrPremium(resourceId: string, currentUser?: JwtPayload) {
    const resource = await this.prisma.resourceProfile.findUnique({
      where: { id: resourceId },
      include: { user: { select: { status: true } } }
    });
    if (!resource) {
      throw new NotFoundException("Allié introuvable.");
    }
    const isPublishedAndVerified =
      resource.user.status === UserStatus.ACTIVE &&
      (resource.onboardingState === ResourceOnboardingState.PUBLISHED ||
        resource.onboardingState === ResourceOnboardingState.VERIFIED) &&
      resource.publishStatus === ResourcePublishStatus.PUBLISHED &&
      resource.verificationStatus === ResourceVerificationStatus.VERIFIED &&
      !resource.isInternalTest;
    const isAdmin = currentUser?.role === Role.ADMIN;
    if (!isPublishedAndVerified && !isAdmin) {
      throw new NotFoundException("Allié introuvable.");
    }
    const premium = isAdmin || (currentUser?.role === Role.FAMILY &&
      await this.subscriptionAccessService.hasActiveFamilySubscription(currentUser.sub));
    const canContact = premium && !isAdmin && currentUser?.sub !== resource.userId;
    return premium ? this.toResourcePremiumView(resource, canContact) : this.toResourcePublicView(resource, canContact);
  }

  private toResourcePublicView(resource: Prisma.ResourceProfileGetPayload<{ include: { user: true } }> | any, canContact = false) {
    return {
      id: resource.id,
      displayName: resource.displayName,
      city: resource.city,
      region: resource.region,
      postalCode: resource.postalCode,
      skillsTags: resource.skillsTags,
      hourlyRate: decimalToNumber(resource.hourlyRate),
      rateType: resource.rateType ?? ResourceRateType.HOURLY,
      serviceDeliveryMode: resource.serviceDeliveryMode ?? ResourceServiceDeliveryMode.IN_PERSON,
      averageRating: decimalToNumber(resource.averageRating),
      bio: resource.bio,
      verificationStatus: resource.verificationStatus,
      publishStatus: resource.publishStatus,
      canContact
    };
  }

  private toResourcePremiumView(resource: Prisma.ResourceProfileGetPayload<{ include: { user: true } }> | any, canContact = false) {
    return {
      ...this.toResourcePublicView(resource, canContact),
      contactEmail: resource.contactEmail,
      contactPhone: resource.contactPhone
    };
  }

  private toResourcePrivateView(resource: Prisma.ResourceProfileGetPayload<{}> | any) {
    return {
      id: resource.id,
      userId: resource.userId,
      allyType: resource.allyType ?? undefined,
      displayName: resource.displayName,
      postalCode: resource.postalCode,
      city: resource.city,
      region: resource.region,
      streetAddress: resource.streetAddress ?? undefined,
      bio: resource.bio,
      skillsTags: resource.skillsTags,
      hourlyRate: decimalToNumber(resource.hourlyRate),
      rateType: resource.rateType ?? ResourceRateType.HOURLY,
      serviceDeliveryMode: resource.serviceDeliveryMode ?? ResourceServiceDeliveryMode.IN_PERSON,
      isInternalTest: Boolean(resource.isInternalTest),
      availability: resource.availability,
      verificationStatus: resource.verificationStatus,
      publishStatus: resource.publishStatus,
      onboardingState: resource.onboardingState,
      contactEmail: resource.contactEmail,
      contactPhone: resource.contactPhone,
      questionnaireAnswers: resource.questionnaireAnswers ?? undefined,
      allyRegistration: resource.allyRegistration ?? undefined,
      allyDeclarationsAcceptedAt: resource.allyDeclarationsAcceptedAt ?? undefined,
      backgroundCheckStatus: resource.backgroundCheckStatus
    };
  }
}

function normalizePostalCode(postalCode: string): string {
  return postalCode.replace(/\s+/g, "").toUpperCase();
}

function decimalToNumber(value: unknown): number | null {
  if (value == null) {
    return null;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "object" && "toNumber" in value && typeof value.toNumber === "function") {
    return value.toNumber();
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function allyTypeToPublicLabel(allyType: AllyType): string {
  if (allyType === AllyType.GARDIENS) return "Gardien compétent";
  if (allyType === AllyType.MENAGE) return "Entretien Ménage";
  return "Tutorat";
}

function toJson(input: unknown): Prisma.InputJsonValue | undefined {
  if (typeof input === "undefined") {
    return undefined;
  }
  if (typeof input === "string") {
    try {
      return JSON.parse(input) as Prisma.InputJsonValue;
    } catch {
      throw new ForbiddenException("Les disponibilités enregistrées sont invalides.");
    }
  }
  return input as Prisma.InputJsonValue;
}

function isVerificationStatus(value: string): value is ResourceVerificationStatus {
  return Object.values(ResourceVerificationStatus).includes(value as ResourceVerificationStatus);
}

function isPublishStatus(value: string): value is ResourcePublishStatus {
  return Object.values(ResourcePublishStatus).includes(value as ResourcePublishStatus);
}

function isOnboardingState(value: string): value is ResourceOnboardingState {
  return Object.values(ResourceOnboardingState).includes(value as ResourceOnboardingState);
}

function isPublishing(dto: {
  verificationStatus?: ResourceVerificationStatus;
  publishStatus?: ResourcePublishStatus;
  onboardingState?: ResourceOnboardingState;
}) {
  return (
    dto.verificationStatus === ResourceVerificationStatus.VERIFIED ||
    dto.publishStatus === ResourcePublishStatus.PUBLISHED ||
    dto.onboardingState === ResourceOnboardingState.PUBLISHED
  );
}

function isNewApprovalOrPublication(
  existing: {
    verificationStatus: ResourceVerificationStatus;
    publishStatus: ResourcePublishStatus;
    onboardingState: ResourceOnboardingState;
  },
  dto: {
    verificationStatus?: ResourceVerificationStatus;
    publishStatus?: ResourcePublishStatus;
    onboardingState?: ResourceOnboardingState;
  }
) {
  return (
    (dto.verificationStatus === ResourceVerificationStatus.VERIFIED && existing.verificationStatus !== ResourceVerificationStatus.VERIFIED) ||
    (dto.publishStatus === ResourcePublishStatus.PUBLISHED && existing.publishStatus !== ResourcePublishStatus.PUBLISHED) ||
    (dto.onboardingState === ResourceOnboardingState.PUBLISHED && existing.onboardingState !== ResourceOnboardingState.PUBLISHED)
  );
}

function isApprovingOrPublishing(dto: {
  verificationStatus?: ResourceVerificationStatus;
  publishStatus?: ResourcePublishStatus;
  onboardingState?: ResourceOnboardingState;
}) {
  return isPublishing(dto) || dto.onboardingState === ResourceOnboardingState.VERIFIED;
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (!value || Number.isNaN(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, value));
}

function toResourceOrderBy(sortBy?: string, sortOrder: "asc" | "desc" = "desc") {
  if (sortBy === "displayName") {
    return [{ displayName: sortOrder }];
  }
  if (sortBy === "verificationStatus") {
    return [{ verificationStatus: sortOrder }, { updatedAt: "desc" as const }];
  }
  if (sortBy === "publishStatus") {
    return [{ publishStatus: sortOrder }, { updatedAt: "desc" as const }];
  }
  return [{ updatedAt: sortOrder }];
}
