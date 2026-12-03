import { ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { Request } from "express";

@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard("jwt") {
  handleRequest<TUser = unknown>(err: unknown, user: TUser, _info: unknown, context: ExecutionContext) {
    if (err || !user) {
      const request = context.switchToHttp().getRequest<Request>();
      // Une session fournie doit pouvoir être renouvelée par le client sur 401.
      // Seuls les appels sans Authorization continuent comme visiteurs publics.
      if (request.headers.authorization !== undefined) {
        throw new UnauthorizedException("Votre session est invalide ou a expiré.");
      }
      return undefined;
    }
    return user;
  }
}
