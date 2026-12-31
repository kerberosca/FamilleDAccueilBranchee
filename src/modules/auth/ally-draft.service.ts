import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger,
  OnModuleDestroy, OnModuleInit
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, Role, UserStatus } from "@prisma/client";
import * as argon2 from "argon2";
import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Joi from "joi";
import { PrismaService } from "../../prisma/prisma.service";
import { EmailService } from "../email/email.service";
import { buildFabEmail } from "../email/fab-email.templates";
import { ALLY_REGISTRATION_VERSION } from "./ally-registration.validation";
import { ConfirmAllyDraftDto, SaveAllyDraftDto } from "./dto/ally-draft.dto";

const DAY = 86_400_000;
const INVITE_INVALID = "Ce lien est expiré ou déjà utilisé. Demandez un nouveau lien ou connectez-vous.";
const ACCOUNT_EXISTS = "Vous avez déjà un compte FAB. Connectez-vous pour reprendre votre candidature.";
export const DRAFT_CONFLICT = "La candidature a été modifiée, supprimée ou a expiré. Rechargez la page pour reprendre la dernière version.";
export const draftCutoff = () => new Date(Date.now() - 30 * DAY);

export async function retireAllyDraft(tx: Prisma.TransactionClient, userId: string) {
  await tx.allyDraft.deleteMany({ where: { userId } });
  await tx.reminderLog.updateMany({
    where: { key: "DRAFT", userId, status: "PENDING" }, data: { status: "SKIPPED" }
  });
}

// Les réponses peuvent être incomplètes. Filtrer chaque niveau du formulaire pour
// ne jamais enregistrer des identifiants ou les mots de passe du compte.
const line = Joi.string().allow("").max(400);
const text = Joi.string().allow("").max(6000);
const flag = Joi.boolean();
const draftPayload = Joi.object({
  displayName: line, contactPhone: line, postalCode: line, city: line, region: line,
  allyType: Joi.string().valid("MENAGE", "GARDIENS", "AUTRES", null),
  acceptPolicy: flag.valid(true),
  allyRegistration: Joi.object({
    version: Joi.string().valid(ALLY_REGISTRATION_VERSION),
    section1: Joi.object({
      sectorServiced: line, streetAddress: line, contactEmail: line, age18Confirmed: flag
    }),
    section2: Joi.object({
      rcrValid: Joi.string().valid("yes", "no", "in_progress"), rcrExpiry: line.optional(),
      experienceChildren: Joi.string().valid("lt1", "1_3", "3_5", "5p"),
      experienceParticularNeeds: flag, experienceFoster: flag, experienceTrauma: flag,
      experienceOtherText: text.optional(), approachChildren: text
    }),
    section3: Joi.object({
      repitSoiree: flag, repitNuit: flag, repitWeekend: flag, repitUrgence: flag,
      age0_5: flag, age6_12: flag, age12p: flag, maxChildren: line,
      serviceRadius: Joi.string().valid("10", "25", "50", "more"),
      serviceDeliveryMode: Joi.string().valid("IN_PERSON", "REMOTE", "BOTH"),
      rateType: Joi.string().valid("HOURLY", "FLAT"),
      hourlyRateSuggested: line, nightlyRateSuggested: line.optional(), dailyRateSuggested: line.optional(),
      dispoSemaine: flag, dispoSoir: flag, dispoWeekend: flag, dispoFlexible: flag
    }),
    section4: Joi.object({
      canProvideBackgroundCheck: flag, canProvideTwoRefs: flag, canProvideRcrProof: flag,
      declNoBan: flag, declNoInvestigation: flag, declFalseStatement: flag, declInfoAccurate: flag,
      declIntermediary: flag, declFinancialDirect: flag, declProfileVisible: flag
    })
  })
}).prefs({ convert: false, presence: "required", allowUnknown: false });

const draftFields = { payload: true, step: true, remindersAllowed: true, updatedAt: true } as const;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

@Injectable()
export class AllyDraftService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AllyDraftService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly email: EmailService
  ) {}

  onModuleInit() {
    if (this.config.get<string>("NODE_ENV") === "test") return;
    const cleanup = () => void this.purgeExpired().catch(() =>
      this.logger.warn("Nettoyage des brouillons reporté jusqu’au prochain passage."));
    cleanup();
    this.timer = setInterval(cleanup, 60 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async purgeExpired() {
    const cutoff = draftCutoff();
    await this.prisma.$transaction([
      this.prisma.reminderLog.updateMany({
        where: { key: "DRAFT", status: "PENDING", user: { allyDraft: { is: { updatedAt: { lte: cutoff } } } } },
        data: { status: "SKIPPED" }
      }),
      this.prisma.allyDraft.deleteMany({ where: { updatedAt: { lte: cutoff } } }),
      this.prisma.allyDraftInvite.deleteMany({ where: { expiresAt: { lte: new Date() } } })
    ]);
  }

  async invite(address: string) {
    const email = address.toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) throw new ConflictException(ACCOUNT_EXISTS);
    const token = randomBytes(32).toString("hex");
    const data = { tokenHash: hashToken(token), expiresAt: new Date(Date.now() + DAY) };
    await this.prisma.allyDraftInvite.upsert({ where: { email }, update: data, create: { email, ...data } });
    const frontendUrl = this.config.getOrThrow<string>("APP_FRONTEND_URL").replace(/\/$/, "");
    const result = await this.email.send({
      purpose: "email-verification",
      to: email, sensitive: true, subject: "Confirmez votre courriel pour commencer votre candidature FAB",
      html: buildFabEmail({
        frontendUrl, title: "Votre candidature d’allié",
        intro: "Confirmez votre adresse et choisissez un mot de passe pour pouvoir reprendre votre candidature sur un autre appareil.",
        footerText: "Vous recevez ce courriel à la suite d’une demande de candidature sur Famille d’accueil branchée.",
        action: { label: "Confirmer mon adresse", href: `${frontendUrl}/onboarding/resource/confirm#token=${token}` },
        note: "Ce lien est valide pendant 24 heures. Si vous n’avez pas demandé cette confirmation, ignorez ce message."
      })
    });
    if (!result.ok || !result.delivered) {
      await this.prisma.allyDraftInvite.deleteMany({ where: { email, tokenHash: data.tokenHash } });
      throw new BadRequestException("Le courriel n’a pas pu être envoyé. Réessayez ou continuez sans sauvegarde.");
    }
    return { success: true };
  }

  async confirm(input: ConfirmAllyDraftDto) {
    const where = { tokenHash: hashToken(input.token), expiresAt: { gt: new Date() } };
    const invite = await this.prisma.allyDraftInvite.findFirst({ where });
    if (!invite) throw new BadRequestException(INVITE_INVALID);
    const passwordHash = await argon2.hash(input.password);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.allyDraftInvite.deleteMany({ where: { ...where, expiresAt: { gt: new Date() } } });
        if (claimed.count !== 1) throw new BadRequestException(INVITE_INVALID);
        // Le compte ne dispose d’aucun profil ni droit d’allié avant la soumission.
        return tx.user.create({ data: {
          email: invite.email, passwordHash, role: Role.RESOURCE, emailVerifiedAt: new Date()
        } });
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictException(ACCOUNT_EXISTS);
      }
      throw err;
    }
  }

  async read(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true, emailVerifiedAt: true, role: true, status: true,
        resourceProfile: { select: { id: true } }, allyDraft: { select: draftFields }
      }
    });
    if (!user || user.status !== UserStatus.ACTIVE || user.role === Role.ADMIN) {
      throw new ForbiddenException("Ce compte ne peut pas ouvrir de candidature.");
    }
    const draft = user.allyDraft;
    const expired = draft && draft.updatedAt <= draftCutoff();
    if (expired) await this.purgeExpired();
    return {
      email: user.email, confirmed: Boolean(user.emailVerifiedAt), submitted: Boolean(user.resourceProfile),
      draft: user.emailVerifiedAt && !user.resourceProfile && !expired ? draft : null
    };
  }

  async save(userId: string, dto: SaveAllyDraftDto) {
    const { error, value } = draftPayload.validate(dto.payload);
    if (error) throw new BadRequestException("Les réponses du brouillon sont invalides ou trop longues.");
    const data = { step: dto.step, remindersAllowed: dto.remindersAllowed, payload: value as Prisma.InputJsonValue };
    return this.prisma.$transaction(async (tx) => {
      // Les appareils du titulaire et la soumission finale partagent le même verrou.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { role: true, status: true, emailVerifiedAt: true, resourceProfile: { select: { id: true } } }
      });
      if (!user || user.status !== UserStatus.ACTIVE || user.role === Role.ADMIN || !user.emailVerifiedAt) {
        throw new ForbiddenException("Confirmez votre adresse de connexion avant la sauvegarde.");
      }
      if (user.resourceProfile) throw new ConflictException("Votre candidature a déjà été soumise.");
      const expired = await tx.allyDraft.deleteMany({ where: { userId, updatedAt: { lte: draftCutoff() } } });
      if (expired.count || !dto.remindersAllowed) {
        await tx.reminderLog.updateMany({
          where: { key: "DRAFT", userId, status: "PENDING" }, data: { status: "SKIPPED" }
        });
      }
      const previous = await tx.allyDraft.findUnique({ where: { userId }, select: draftFields });
      if (previous) {
        const { updatedAt, ...saved } = previous;
        if (isDeepStrictEqual(saved, data)) return { updatedAt };
      }
      if (previous?.updatedAt.toISOString() !== dto.expectedUpdatedAt) throw new ConflictException(DRAFT_CONFLICT);
      return tx.allyDraft.upsert({
        where: { userId }, create: { userId, ...data }, update: data, select: { updatedAt: true }
      });
    });
  }

  async discard(userId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      await retireAllyDraft(tx, userId);
    });
    return { success: true };
  }
}
