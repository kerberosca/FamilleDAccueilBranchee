import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AllyType,
  Prisma,
  ResourceOnboardingState,
  ResourcePublishStatus,
  ResourceServiceDeliveryMode,
  ResourceVerificationStatus,
  Role,
  UserStatus
} from "@prisma/client";
import { JwtPayload } from "../../common/types/jwt-payload.type";
import { PrismaService } from "../../prisma/prisma.service";
import { SubscriptionAccessService } from "../billing/subscription-access.service";
import { SearchResourcesDto } from "./dto/search-resources.dto";
import { HomeNannyService } from "./home-nanny.service";

const PREMIUM_PAGE_SIZE = 10;
const PREVIEW_LIMIT = 3;

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionAccessService: SubscriptionAccessService,
    private readonly configService: ConfigService,
    private readonly homeNannyService: HomeNannyService
  ) {}

  async searchResources(query: SearchResourcesDto, user?: JwtPayload) {
    const normalizedPostalCode = normalizePostalCode(query.postalCode);
    const prefix = normalizedPostalCode.slice(0, 3);
    const tags = splitTags(query.tags);
    const page = query.page ?? 1;
    const deliveryMode = query.deliveryMode ?? ResourceServiceDeliveryMode.IN_PERSON;
    const isRemoteSearch = deliveryMode === ResourceServiceDeliveryMode.REMOTE;

    const where: Prisma.ResourceProfileWhereInput = {
      user: { status: UserStatus.ACTIVE },
      publishStatus: ResourcePublishStatus.PUBLISHED,
      verificationStatus: ResourceVerificationStatus.VERIFIED,
      onboardingState: { in: [ResourceOnboardingState.VERIFIED, ResourceOnboardingState.PUBLISHED] },
      isInternalTest: this.configService.get<string>("DEMO_MODE") === "true",
      ...(isRemoteSearch
        ? {
            allyType: AllyType.AUTRES,
            serviceDeliveryMode: { in: [ResourceServiceDeliveryMode.REMOTE, ResourceServiceDeliveryMode.BOTH] }
          }
        : {
            serviceDeliveryMode: { in: [ResourceServiceDeliveryMode.IN_PERSON, ResourceServiceDeliveryMode.BOTH] },
            OR: [{ postalCode: normalizedPostalCode }, { postalCode: { startsWith: prefix } }]
          })
    };
    const hasFamilySubscription =
      user?.role === Role.FAMILY
        ? await this.subscriptionAccessService.hasActiveFamilySubscription(user.sub)
        : false;
    const premium = user?.role === Role.ADMIN || hasFamilySubscription;
    const take = premium ? PREMIUM_PAGE_SIZE : PREVIEW_LIMIT;
    const skip = premium ? (page - 1) * PREMIUM_PAGE_SIZE : 0;

    const allPostalMatches = await this.prisma.resourceProfile.findMany({
      where,
      orderBy: [{ averageRating: "desc" }, { createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true, displayName: true, city: true, region: true, skillsTags: true,
        averageRating: true, hourlyRate: true, rateType: true, serviceDeliveryMode: true,
        postalCode: premium, bio: premium, contactEmail: premium, contactPhone: premium
      }
    });
    const matchingResources =
      tags.length > 0
        ? allPostalMatches.filter((resource) => hasSomeNormalizedTag(resource.skillsTags, tags))
        : allPostalMatches;
    const totalFound = matchingResources.length;
    const resources = matchingResources.slice(skip, skip + take);

    return {
      totalFound,
      page: premium ? page : 1,
      pageSize: take,
      limitedPreview: !premium,
      homeNanny: this.homeNannyService.forSearch(totalFound, user, hasFamilySubscription),
      deliveryMode,
      matchingStrategy: isRemoteSearch
        ? "Tutorat à distance offert partout au Québec."
        : "Correspondance locale par code postal complet ou par ses trois premiers caractères.",
      results: resources.map((resource) =>
        premium
          ? {
              id: resource.id,
              displayName: resource.displayName,
              city: resource.city,
              region: resource.region,
              postalCode: resource.postalCode,
              skillsTags: resource.skillsTags,
              averageRating: decimalToNumber(resource.averageRating),
              hourlyRate: decimalToNumber(resource.hourlyRate),
              rateType: resource.rateType,
              serviceDeliveryMode: resource.serviceDeliveryMode,
              bio: resource.bio,
              contactEmail: resource.contactEmail,
              contactPhone: resource.contactPhone
            }
          : {
              id: resource.id,
              displayName: resource.displayName,
              city: resource.city,
              region: resource.region,
              skillsTags: resource.skillsTags,
              averageRating: decimalToNumber(resource.averageRating),
              hourlyRate: decimalToNumber(resource.hourlyRate),
              rateType: resource.rateType,
              serviceDeliveryMode: resource.serviceDeliveryMode
            }
      )
    };
  }
}

function splitTags(tags?: string): string[] {
  if (!tags) {
    return [];
  }
  return tags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function hasSomeNormalizedTag(resourceTags: string[], searchedTags: string[]): boolean {
  const normalizedResourceTags = resourceTags.map(normalizeTag);
  return searchedTags.some((searchedTag) => {
    const normalizedSearchedTag = normalizeTag(searchedTag);
    return normalizedResourceTags.some((resourceTag) => resourceTag.includes(normalizedSearchedTag));
  });
}

function normalizeTag(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normalizePostalCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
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
