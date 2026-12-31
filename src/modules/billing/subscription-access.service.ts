import { Injectable } from "@nestjs/common";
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
  constructor(private readonly prisma: PrismaService) {}

  async hasActiveFamilySubscription(userId: string): Promise<boolean> {
    const family = await this.prisma.familyProfile.findUnique({
      where: { userId },
      select: { isInternalTest: true }
    });
    if (!family) {
      return false;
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
