import { ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Role, UserStatus } from "@prisma/client";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { JwtPayload } from "../../common/types/jwt-payload.type";
import { PrismaService } from "../../prisma/prisma.service";

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(configService: ConfigService, private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>("JWT_ACCESS_SECRET")
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload & { draftOnly: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { email: true, status: true, role: true, familyProfile: { select: { id: true } }, resourceProfile: { select: { id: true } } }
    });
    const dual = Boolean(user?.familyProfile && user?.resourceProfile && user.role !== Role.ADMIN);
    const allowed = user && (payload.role === user.role ||
      (dual && (payload.role === Role.FAMILY || payload.role === Role.RESOURCE)));
    if (!user) {
      throw new UnauthorizedException("Votre session est invalide ou a expiré.");
    }
    if (!allowed || user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException("Votre session ne correspond plus à votre compte.");
    }
    const draftOnly = user.role === Role.RESOURCE && !user.resourceProfile && !user.familyProfile;
    return { sub: payload.sub, role: payload.role, status: user.status, email: user.email, draftOnly };
  }
}
