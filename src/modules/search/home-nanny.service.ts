import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Role } from "@prisma/client";
import * as Joi from "joi";
import { JwtPayload } from "../../common/types/jwt-payload.type";

export const homeNannyConfigurationSchema = Joi.object({
  HOME_NANNY_ENABLED: Joi.string().valid("true", "false").default("false"),
  HOME_NANNY_CONTACT_EMAIL: Joi.string().trim().email({ tlds: { allow: false } }).allow("").default(""),
  HOME_NANNY_CONTACT_PHONE: Joi.string()
    .trim()
    .allow("")
    .custom((value: string, helpers) => {
      if (!value) return value;
      const digits = value.replace(/\D/g, "");
      if (/^\+?[\d(). -]+$/.test(value) && digits.length >= 7 && digits.length <= 15) return value;
      return helpers.message({ custom: "Le téléphone Home Nanny doit contenir de 7 à 15 chiffres et uniquement les séparateurs usuels." });
    }, "numéro de téléphone")
    .default("")
}).custom((value, helpers) => {
  if (value.HOME_NANNY_ENABLED === "true" && !value.HOME_NANNY_CONTACT_EMAIL && !value.HOME_NANNY_CONTACT_PHONE) {
    return helpers.message({ custom: "Home Nanny exige au moins un courriel ou un téléphone valide pour être activé." });
  }
  return value;
});

export type HomeNannySearchResult =
  | null
  | { state: "LOCKED" }
  | { state: "AVAILABLE"; contactEmail?: string; contactPhone?: string };

@Injectable()
export class HomeNannyService {
  private readonly enabled: boolean;
  private readonly contactEmail: string;
  private readonly contactPhone: string;

  constructor(private readonly configService: ConfigService) {
    const { value, error } = homeNannyConfigurationSchema.validate({
      HOME_NANNY_ENABLED: configService.get<string>("HOME_NANNY_ENABLED"),
      HOME_NANNY_CONTACT_EMAIL: configService.get<string>("HOME_NANNY_CONTACT_EMAIL"),
      HOME_NANNY_CONTACT_PHONE: configService.get<string>("HOME_NANNY_CONTACT_PHONE")
    });
    if (error) {
      throw new Error("Configuration Home Nanny invalide : une coordonnée valide est requise lorsque le service est activé.");
    }
    this.enabled = value.HOME_NANNY_ENABLED === "true";
    this.contactEmail = value.HOME_NANNY_CONTACT_EMAIL;
    this.contactPhone = value.HOME_NANNY_CONTACT_PHONE;
  }

  forSearch(totalFound: number, user: JwtPayload | undefined, hasFamilySubscription: boolean): HomeNannySearchResult {
    if (
      !this.enabled ||
      totalFound !== 0 ||
      this.configService.get<string>("DEMO_MODE") === "true" ||
      (user && user.role !== Role.FAMILY)
    ) {
      return null;
    }
    if (!user || !hasFamilySubscription) {
      return { state: "LOCKED" };
    }
    return {
      state: "AVAILABLE",
      ...(this.contactEmail ? { contactEmail: this.contactEmail } : {}),
      ...(this.contactPhone ? { contactPhone: this.contactPhone } : {})
    };
  }
}
