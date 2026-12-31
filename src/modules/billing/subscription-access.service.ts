import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { StripeEnvironment, SubscriptionStatus } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";

/** Les droits déjà acquis restent indépendants de l'ouverture de nouveaux paiements. */
export function familySubscriptionEnvironment(isInternalTest: boolean) {
  return isInternalTest ? StripeEnvironment.TEST : StripeEnvironment.LIVE;
}

export function subscriptionGrantsAccess(subscription: { status: SubscriptionStatus; currentPeriodEnd: Date | null }) {
  return (subscription.status === SubscriptionStatus.ACTIVE || subscription.status === SubscriptionStatus.TRIALING) &&
    (!subscription.currentPeriodEnd || subscription.currentPeriodEnd > new Date());
}

@Injectable()
export class SubscriptionAccessService {
  constructor(private readonly prisma: PrismaService, private readonly configService: ConfigService) {}

  async hasActiveFamilySubscription(userId: string): Promise<boolean> {
    const family = await this.prisma.familyProfile.findUnique({
      where: { userId },
      select: { isInternalTest: true, user: { select: { email: true } } }
    });
    if (!family) {
      return false;
    }
    if (this.configService.get<string>("DEMO_MODE") === "true") {
      return family.isInternalTest && /^visiteur-[0-9a-f-]+@demo\.invalid$/.test(family.user.email);
    }
    const environment = familySubscriptionEnvironment(family.isInternalTest);
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        userId,
        environment
      },
      orderBy: { updatedAt: "desc" }
    });
    return subscription !== null && subscriptionGrantsAccess(subscription);
  }
}
