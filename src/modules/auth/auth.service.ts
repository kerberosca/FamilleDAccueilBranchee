import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import {
	  BackgroundCheckStatus,
	  AllyType,
	  Prisma,
  ResourceRateType,
  ResourceServiceDeliveryMode,
  ResourceOnboardingState,
  ResourcePublishStatus,
  ResourceVerificationStatus,
  Role,
  User,
  UserStatus
} from "@prisma/client";
import * as argon2 from "argon2";
import { createHash, randomBytes, randomUUID } from "crypto";
import { AllyWebhooksService } from "../ally-webhooks/ally-webhooks.service";
import { BillingService } from "../billing/billing.service";
import {
  buildAllyWelcomeEmail,
  buildEmailVerificationEmail,
  buildPasswordResetEmail,
  buildTeamNewAllyEmail,
  buildTeamNewFamilyEmail
} from "../email/fab-email.templates";
import { EmailService } from "../email/email.service";
import { MaintenanceService } from "../maintenance/maintenance.service";
import { PrismaService } from "../../prisma/prisma.service";
import { ResourceDocumentsService } from "../resource-documents/resource-documents.service";
import { TrainingService } from "../training/training.service";
import {
  buildAvailabilityFromRegistration,
  buildSkillsTagsFromRegistration,
  parseAndValidateAllyRegistration
} from "./ally-registration.validation";
import { RegisterDto } from "./dto/register.dto";
import { AddRoleDto } from "./dto/add-role.dto";

const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 h
const EMAIL_VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 h

type TokenPair = {
  accessToken: string;
  refreshToken: string;
};

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  private demoCleanupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    private readonly allyWebhooksService: AllyWebhooksService,
    private readonly maintenanceService: MaintenanceService,
    private readonly resourceDocumentsService: ResourceDocumentsService,
    private readonly trainingService: TrainingService,
    private readonly billingService: BillingService
  ) {}

  onModuleInit() {
    if (this.configService.get<string>("DEMO_MODE") !== "true") return;
    void this.cleanupExpiredDemoFamilies();
    this.demoCleanupTimer = setInterval(() => void this.cleanupExpiredDemoFamilies(), 15 * 60 * 1000);
    this.demoCleanupTimer.unref();
  }

  onModuleDestroy() {
    if (this.demoCleanupTimer) clearInterval(this.demoCleanupTimer);
  }

  private async cleanupExpiredDemoFamilies() {
    try {
      await this.prisma.user.deleteMany({
        where: {
          email: { startsWith: "visiteur-", endsWith: "@demo.invalid" },
          role: Role.FAMILY,
          familyProfile: { isInternalTest: true },
          createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) }
        }
      });
    } catch (error) {
      this.logger.warn(`Nettoyage des comptes démo impossible: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async createDemoFamily() {
    if (this.configService.get<string>("DEMO_MODE") !== "true") {
      throw new ForbiddenException("La démonstration est désactivée.");
    }
    const resource = await this.prisma.resourceProfile.findFirst({
      where: {
        isInternalTest: true,
        user: { status: UserStatus.ACTIVE },
        onboardingState: { in: [ResourceOnboardingState.PUBLISHED, ResourceOnboardingState.VERIFIED] },
        publishStatus: ResourcePublishStatus.PUBLISHED,
        verificationStatus: ResourceVerificationStatus.VERIFIED
      },
      orderBy: { createdAt: "asc" },
      select: { id: true, userId: true }
    });
    if (!resource) {
      throw new ServiceUnavailableException("La démonstration est en préparation. Réessayez bientôt.");
    }
    const visitorId = randomUUID();
    const passwordHash = await argon2.hash(randomBytes(32).toString("hex"));
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email: `visiteur-${visitorId}@demo.invalid`,
          emailVerifiedAt: new Date(),
          passwordHash,
          role: Role.FAMILY,
          status: UserStatus.ACTIVE,
          familyProfile: {
            create: {
              displayName: "Famille de démonstration",
              postalCode: "H2X1Y4",
              city: "Montréal",
              region: "QC",
              bio: "Profil fictif créé pour découvrir FAB.",
              needsTags: ["Gardien compétent", "Tutorat"],
              isInternalTest: true
            }
          }
        },
        include: { familyProfile: true }
      });
      await tx.conversation.create({
        data: {
          familyId: created.familyProfile!.id,
          resourceId: resource.id,
          messages: {
            create: {
              senderUserId: resource.userId,
              content: "Bonjour! Ceci est un échange de démonstration. Vous pouvez explorer la messagerie; aucun vrai allié ne recevra vos messages."
            }
          }
        }
      });
      return created;
    });
    const tokens = await this.generateAndPersistTokens(user);
    return { user: sanitizeUser(user, user.role, await this.getAvailableRoles(user.id)), ...tokens };
  }

  async register(input: RegisterDto) {
    if (this.configService.get<string>("DEMO_MODE") === "true") {
      throw new ForbiddenException("Utilisez le bouton Entrer dans la démo pour découvrir le parcours famille.");
    }
    if (input.role === Role.ADMIN) {
      throw new BadRequestException("La création d'un compte administrateur est désactivée.");
    }
    validateAllyInput(input);
    const existing = await this.prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
    if (existing) {
      throw new ConflictException("Cette adresse courriel est déjà utilisée. Connectez-vous pour ajouter un autre espace à votre compte.");
    }

    const passwordHash = await argon2.hash(input.password);

    let resourceProfile:
      | {
          create: Prisma.ResourceProfileUncheckedCreateWithoutUserInput;
        }
      | undefined;

    if (input.role === Role.RESOURCE) {
      resourceProfile = { create: buildResourceProfile(input) };
    }

    const created = await this.prisma.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash,
        role: input.role,
        status: UserStatus.ACTIVE,
        familyProfile:
          input.role === Role.FAMILY
            ? {
                create: {
                  displayName: input.displayName,
                  postalCode: normalizePostalCode(input.postalCode),
                  city: input.city,
                  region: input.region,
                  bio: input.bio,
                  needsTags: input.tags ?? []
                }
              }
            : undefined,
        resourceProfile
      },
      include: {
        resourceProfile: true
      }
    });

    const tokens = await this.generateAndPersistTokens(created);
    await this.sendEmailVerification({
      userId: created.id,
      email: created.email,
      displayName: input.displayName
    });
    if (input.role === Role.RESOURCE && resourceProfile) {
      if (created.resourceProfile) {
        await this.trainingService.ensureEnrollment(created.resourceProfile.id);
        void this.allyWebhooksService.sendApplicationEvent("ally.application.created", {
          ...created.resourceProfile,
          user: { email: created.email }
        });
      }
      void this.sendAllyWelcomeEmail({
        to: input.email.toLowerCase(),
        displayName: input.displayName,
        allyTypeLabel: allyTypeToPublicLabel(input.allyType!)
      });
      void this.sendTeamNewAllyEmail({
        displayName: input.displayName,
        email: input.email.toLowerCase(),
        allyTypeLabel: allyTypeToPublicLabel(input.allyType!),
        city: input.city
      });
    }
    if (input.role === Role.FAMILY) {
      void this.sendTeamNewFamilyEmail({
        displayName: input.displayName,
        email: input.email.toLowerCase(),
        city: input.city
      });
    }
    return {
      user: sanitizeUser(created),
      ...tokens,
      nextStepForResource: null
    };
  }

  async addRole(userId: string, input: AddRoleDto) {
    if (this.configService.get<string>("DEMO_MODE") === "true") {
      throw new ForbiddenException("L'ajout d'un espace est désactivé dans la démonstration.");
    }
    if (input.role !== Role.FAMILY && input.role !== Role.RESOURCE) {
      throw new BadRequestException("Seuls les espaces Famille et Allié peuvent être ajoutés.");
    }
    validateAllyInput(input);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { familyProfile: { select: { id: true } }, resourceProfile: { select: { id: true } } }
    });
    if (!user || user.status !== UserStatus.ACTIVE || user.role === Role.ADMIN) {
      throw new ForbiddenException("Ce compte ne peut pas ajouter d'espace.");
    }
    if ((user.role === Role.FAMILY && !user.familyProfile) ||
      (user.role === Role.RESOURCE && !user.resourceProfile)) {
      throw new ForbiddenException("Le profil initial de ce compte est introuvable.");
    }
    if (input.role === Role.FAMILY ? user.familyProfile : user.resourceProfile) {
      throw new ConflictException("Cet espace existe déjà dans votre compte.");
    }
    if (input.role === Role.RESOURCE) {
      // Validate the complete candidature before any database write.
      buildResourceProfile(input);
    }
    let created;
    try {
      created = await this.prisma.user.update({
        where: { id: userId },
        data: input.role === Role.FAMILY
          ? { familyProfile: { create: {
              displayName: input.displayName,
              postalCode: normalizePostalCode(input.postalCode),
              city: input.city,
              region: input.region,
              bio: input.bio,
              needsTags: input.tags ?? []
            } } }
          : { resourceProfile: { create: buildResourceProfile(input) } },
        include: { resourceProfile: true }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("Cet espace existe déjà dans votre compte.");
      }
      throw error;
    }
    if (input.role === Role.RESOURCE && created.resourceProfile) {
      await this.trainingService.ensureEnrollment(created.resourceProfile.id);
      void this.allyWebhooksService.sendApplicationEvent("ally.application.created", {
        ...created.resourceProfile, user: { email: created.email }
      });
      void this.sendAllyWelcomeEmail({ to: created.email, displayName: input.displayName, allyTypeLabel: allyTypeToPublicLabel(input.allyType!) });
      void this.sendTeamNewAllyEmail({ displayName: input.displayName, email: created.email, allyTypeLabel: allyTypeToPublicLabel(input.allyType!), city: input.city });
    } else if (input.role === Role.FAMILY) {
      void this.sendTeamNewFamilyEmail({ displayName: input.displayName, email: created.email, city: input.city });
    }
    const tokens = await this.generateAndPersistTokens(created, input.role);
    return { user: sanitizeUser(created, input.role, await this.getAvailableRoles(created.id)), ...tokens };
  }

  async setActiveRole(userId: string, role: Role) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { familyProfile: true, resourceProfile: true } });
    if (!user || user.status !== UserStatus.ACTIVE || role === Role.ADMIN || user.role === Role.ADMIN ||
      (role === Role.FAMILY && !user.familyProfile) || (role === Role.RESOURCE && !user.resourceProfile)) {
      throw new ForbiddenException("Cet espace n'est pas disponible pour ce compte.");
    }
    const tokens = await this.generateAndPersistTokens(user, role);
    return { user: sanitizeUser(user, role, availableRoles(user)), ...tokens };
  }

  async login(email: string, password: string) {
    if (this.configService.get<string>("DEMO_MODE") === "true") {
      throw new ForbiddenException("La connexion par mot de passe est désactivée dans la démonstration.");
    }
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) {
      throw new UnauthorizedException("Email ou mot de passe incorrect");
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException("Compte désactivé. Contactez l'administrateur.");
    }
    const ok = await argon2.verify(user.passwordHash, password);
    if (!ok) {
      throw new UnauthorizedException("Email ou mot de passe incorrect");
    }
    const maintenanceActive = await this.maintenanceService.isActive();
    if (maintenanceActive && user.role !== Role.ADMIN) {
      throw new ServiceUnavailableException("Connexion impossible pendant la maintenance.");
    }
    const tokens = await this.generateAndPersistTokens(user);
    return { user: sanitizeUser(user, user.role, await this.getAvailableRoles(user.id)), ...tokens };
  }

  async refresh(userId: string, refreshToken: string, role?: Role) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.refreshTokenHash) {
      throw new UnauthorizedException("Votre session est invalide ou a expiré.");
    }
    const tokenValid = await argon2.verify(user.refreshTokenHash, refreshToken);
    if (!tokenValid) {
      throw new UnauthorizedException("Votre session est invalide ou a expiré.");
    }
    const maintenanceActive = await this.maintenanceService.isActive();
    if (maintenanceActive && user.role !== Role.ADMIN) {
      throw new ServiceUnavailableException("Connexion impossible pendant la maintenance.");
    }
    const activeRole = role ?? user.role;
    if (!await this.hasRole(user.id, activeRole)) {
      throw new UnauthorizedException("Cet espace n'est plus disponible pour ce compte.");
    }
    const tokens = await this.generateAndPersistTokens(user, activeRole);
    return { user: sanitizeUser(user, activeRole, await this.getAvailableRoles(user.id)), ...tokens };
  }

  async refreshWithToken(refreshToken: string) {
    const secret = this.configService.getOrThrow<string>("JWT_REFRESH_SECRET");
    try {
      const payload = await this.jwtService.verifyAsync<{ sub: string; role: Role }>(refreshToken, {
        secret
      });
      return this.refresh(payload.sub, refreshToken, payload.role);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException("Votre session est invalide ou a expiré.");
    }
  }

  async issueTokensForUser(userId: string): Promise<TokenPair> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedException("Compte introuvable.");
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException("Compte désactivé. Contactez l'administrateur.");
    }
    return this.generateAndPersistTokens(user);
  }

  async logout(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshTokenHash: null }
    });
    return { success: true };
  }

  /** Supprime définitivement le compte de l'utilisateur connecté (cascade: profil, messages, abonnements, etc.). */
  async deleteMyAccount(userId: string) {
    await this.billingService.cancelFamilySubscriptionsBeforeDeletion(userId);
    const resourceProfile = await this.prisma.resourceProfile.findUnique({ where: { userId } });
    if (resourceProfile) {
      await this.resourceDocumentsService.deleteFilesForResourceProfile(resourceProfile.id);
    }
    await this.prisma.user.delete({ where: { id: userId } });
    return { success: true };
  }

  async requestPasswordReset(email: string) {
    const normalizedEmail = email.toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user || user.status !== UserStatus.ACTIVE) {
      return { message: "Si cet email est connu, un lien a été envoyé." };
    }
    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS);
    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, token, expiresAt }
    });
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const resetUrl = `${frontendUrl.replace(/\/$/, "")}/reset-password?token=${token}`;
    const html = buildPasswordResetEmail({ resetUrl, frontendUrl });

    this.logger.log(`Envoi email reset vers ${normalizedEmail}...`);
    const result = await this.emailService.send({
      to: normalizedEmail,
      subject: "Réinitialisation de votre mot de passe",
      html
    });
    if (!result.ok) {
      this.logger.warn(`Envoi email reset échoué pour ${normalizedEmail}: ${result.error}`);
    } else {
      this.logger.log(`Email reset traité pour ${normalizedEmail} (ok=${result.ok}).`);
    }
    return { message: "Si cet email est connu, un lien a été envoyé." };
  }

  private async sendAllyWelcomeEmail(params: { to: string; displayName: string; allyTypeLabel: string }) {
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const result = await this.emailService.send({
      to: params.to,
      subject: "Bienvenue chez FAB - votre candidature allié est reçue",
      html: buildAllyWelcomeEmail({
        displayName: params.displayName,
        allyTypeLabel: params.allyTypeLabel,
        frontendUrl
      })
    });
    if (!result.ok) {
      this.logger.warn(`Envoi email bienvenue allié échoué pour ${params.to}: ${result.error}`);
    }
  }

  private async sendTeamNewAllyEmail(params: { displayName: string; email: string; allyTypeLabel: string; city: string }) {
    const to = this.getNotificationEmail();
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const result = await this.emailService.send({
      to,
      subject: "Nouvel allié à approuver sur FAB",
      html: buildTeamNewAllyEmail({ ...params, frontendUrl })
    });
    if (!result.ok) {
      this.logger.warn(`Envoi notification nouvel allié échoué pour ${to}: ${result.error}`);
    }
  }

  private async sendTeamNewFamilyEmail(params: { displayName: string; email: string; city: string }) {
    const to = this.getNotificationEmail();
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const result = await this.emailService.send({
      to,
      subject: "Nouvelle famille inscrite sur FAB",
      html: buildTeamNewFamilyEmail({ ...params, frontendUrl })
    });
    if (!result.ok) {
      this.logger.warn(`Envoi notification nouvelle famille échoué pour ${to}: ${result.error}`);
    }
  }

  private getNotificationEmail(): string {
    const explicit = (this.configService.get<string>("NOTIFICATION_EMAIL", "") ?? "").trim();
    if (explicit) return explicit;
    const from = (this.configService.get<string>("EMAIL_FROM", "") ?? "").trim();
    const match = /<([^>]+)>/.exec(from);
    if (match?.[1]) return match[1].trim();
    if (from.includes("@") && !from.includes(" ")) return from;
    return this.configService.get<string>("ADMIN_EMAIL", "admin@fab.local");
  }

  async resetPassword(token: string, newPassword: string) {
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { token },
      include: { user: true }
    });
    if (!record || record.expiresAt < new Date()) {
      throw new BadRequestException("Lien invalide ou expiré.");
    }
    const passwordHash = await argon2.hash(newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: record.userId },
        data: { passwordHash }
      }),
      this.prisma.passwordResetToken.deleteMany({ where: { userId: record.userId } })
    ]);
    return { success: true, message: "Mot de passe mis à jour." };
  }

  async verifyEmail(token: string) {
    const tokenHash = hashEmailVerificationToken(token);
    const record = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
      include: { user: true }
    });
    if (!record || record.expiresAt < new Date()) {
      if (record) {
        await this.prisma.emailVerificationToken.delete({ where: { id: record.id } });
      }
      throw new BadRequestException("Lien de vérification invalide ou expiré.");
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: record.userId },
        data: { emailVerifiedAt: record.user.emailVerifiedAt ?? new Date() }
      }),
      this.prisma.emailVerificationToken.delete({ where: { id: record.id } })
    ]);
    return { success: true, message: "Votre adresse de connexion est maintenant confirmée." };
  }

  async resendEmailVerification(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { familyProfile: true, resourceProfile: true }
    });
    if (!user) {
      throw new UnauthorizedException("Compte introuvable.");
    }
    if (user.emailVerifiedAt) {
      return { success: true, alreadyVerified: true, message: "Cette adresse de connexion est déjà confirmée." };
    }
    await this.sendEmailVerification({
      userId: user.id,
      email: user.email,
      displayName: user.resourceProfile?.displayName ?? user.familyProfile?.displayName ?? user.email
    });
    return { success: true, alreadyVerified: false, message: "Un nouveau lien de vérification a été envoyé." };
  }

  private async sendEmailVerification(params: { userId: string; email: string; displayName: string }) {
    const token = randomBytes(32).toString("hex");
    const tokenHash = hashEmailVerificationToken(token);
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TOKEN_TTL_MS);
    await this.prisma.emailVerificationToken.upsert({
      where: { userId: params.userId },
      update: { tokenHash, expiresAt },
      create: { userId: params.userId, tokenHash, expiresAt }
    });
    const frontendUrl = this.configService.get<string>("APP_FRONTEND_URL", "http://localhost:5173");
    const verificationUrl = `${frontendUrl.replace(/\/$/, "")}/verify-email?token=${token}`;
    const result = await this.emailService.send({
      to: params.email,
      subject: "Confirmez votre adresse de connexion FAB",
      html: buildEmailVerificationEmail({
        displayName: params.displayName,
        verificationUrl,
        frontendUrl
      })
    });
    if (!result.ok) {
      this.logger.warn(`Envoi de vérification échoué pour ${params.email}: ${result.error}`);
    }
  }

  private async getAvailableRoles(userId: string): Promise<Role[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, familyProfile: { select: { id: true } }, resourceProfile: { select: { id: true } } }
    });
    return user ? availableRoles(user) : [];
  }

  private async hasRole(userId: string, role: Role): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, familyProfile: { select: { id: true } }, resourceProfile: { select: { id: true } } }
    });
    return Boolean(user && (role === user.role || availableRoles(user).includes(role)));
  }

  private async generateAndPersistTokens(user: User, activeRole: Role = user.role): Promise<TokenPair> {
    const payload = {
      sub: user.id,
      role: activeRole,
      status: user.status,
      email: user.email
    };
    const accessOptions = {
      secret: this.configService.getOrThrow<string>("JWT_ACCESS_SECRET"),
      expiresIn: this.configService.get("JWT_ACCESS_EXPIRES_IN", "15m")
    };
    const refreshOptions = {
      secret: this.configService.getOrThrow<string>("JWT_REFRESH_SECRET"),
      expiresIn: this.configService.get("JWT_REFRESH_EXPIRES_IN", "30d")
    };
    const accessToken = await this.jwtService.signAsync(payload, accessOptions as Parameters<JwtService["signAsync"]>[1]);
    const refreshToken = await this.jwtService.signAsync(payload, refreshOptions as Parameters<JwtService["signAsync"]>[1]);
    const refreshTokenHash = await argon2.hash(refreshToken);
    await this.prisma.user.update({ where: { id: user.id }, data: { refreshTokenHash } });
    return { accessToken, refreshToken };
  }
}

function sanitizeUser(user: User, activeRole: Role = user.role, roles: Role[] = [user.role]) {
  return {
    id: user.id,
    email: user.email,
    emailVerifiedAt: user.emailVerifiedAt,
    role: activeRole,
    availableRoles: roles,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };
}

function availableRoles(user: { role: Role; familyProfile: unknown; resourceProfile: unknown }): Role[] {
  return user.role !== Role.ADMIN && user.familyProfile && user.resourceProfile
    ? [Role.FAMILY, Role.RESOURCE]
    : [user.role];
}

function validateAllyInput(input: AddRoleDto) {
  if (input.role !== Role.RESOURCE) return;
  if (input.allyType == null) {
    throw new BadRequestException("Le type d'allié (Gardien compétent, Entretien Ménage ou Tutorat) est obligatoire.");
  }
  if (!input.contactPhone?.trim()) {
    throw new BadRequestException("Le téléphone est obligatoire pour créer un compte allié.");
  }
  if (input.allyRegistration == null) {
    throw new BadRequestException("Le formulaire d'inscription allié (allyRegistration) est obligatoire.");
  }
}

function buildResourceProfile(input: AddRoleDto): Prisma.ResourceProfileUncheckedCreateWithoutUserInput {
  const reg = parseAndValidateAllyRegistration(input.allyRegistration, input.allyType!);
  const allyLabel = allyTypeToPublicLabel(input.allyType!);
  const skillsTags = [...new Set(buildSkillsTagsFromRegistration(reg, allyLabel, input.allyType!))];
  return {
    allyType: input.allyType!,
    displayName: input.displayName,
    postalCode: normalizePostalCode(input.postalCode),
    city: input.city,
    region: input.region,
    streetAddress: reg.section1.streetAddress,
    bio: input.bio?.trim() ? input.bio : reg.section2.approachChildren,
    skillsTags,
    hourlyRate: parseFloat(reg.section3.hourlyRateSuggested.replace(",", ".")),
    rateType: reg.section3.rateType ?? ResourceRateType.HOURLY,
    serviceDeliveryMode: input.allyType === AllyType.AUTRES
      ? reg.section3.serviceDeliveryMode : ResourceServiceDeliveryMode.IN_PERSON,
    availability: buildAvailabilityFromRegistration(reg) as Prisma.InputJsonValue,
    contactEmail: reg.section1.contactEmail,
    contactPhone: input.contactPhone!.trim(),
    allyRegistration: JSON.parse(JSON.stringify(reg)) as Prisma.InputJsonValue,
    allyDeclarationsAcceptedAt: new Date(),
    onboardingState: ResourceOnboardingState.PENDING_VERIFICATION,
    verificationStatus: ResourceVerificationStatus.PENDING_VERIFICATION,
    publishStatus: ResourcePublishStatus.HIDDEN,
    backgroundCheckStatus: BackgroundCheckStatus.REQUESTED
  };
}

function normalizePostalCode(postalCode: string): string {
  return postalCode.replace(/\s+/g, "").toUpperCase();
}

function hashEmailVerificationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function allyTypeToPublicLabel(allyType: AllyType): string {
  if (allyType === AllyType.GARDIENS) return "Gardien compétent";
  if (allyType === AllyType.MENAGE) return "Entretien Ménage";
  return "Tutorat";
}
