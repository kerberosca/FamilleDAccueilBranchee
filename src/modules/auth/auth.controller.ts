import { Body, Controller, Delete, Get, Header, HttpCode, Patch, Post, Req, Res, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Request, Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { JwtPayload } from "../../common/types/jwt-payload.type";
import { AuthService } from "./auth.service";
import { AllyDraftService } from "./ally-draft.service";
import { ConfirmAllyDraftDto, InviteAllyDraftDto, SaveAllyDraftDto } from "./dto/ally-draft.dto";
import { AddRoleDto } from "./dto/add-role.dto";
import { ActiveRoleDto } from "./dto/active-role.dto";
import { LoginDto } from "./dto/login.dto";
import { RefreshDto } from "./dto/refresh.dto";
import { RegisterDto } from "./dto/register.dto";
import { RequestPasswordResetDto } from "./dto/request-password-reset.dto";
import { ResetPasswordDto } from "./dto/reset-password.dto";
import { VerifyEmailDto } from "./dto/verify-email.dto";

const REFRESH_COOKIE_NAME = "refresh_token";
const REFRESH_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 jours

@ApiTags("auth")
@Controller({ path: "auth", version: "1" })
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly drafts: AllyDraftService,
    private readonly configService: ConfigService
  ) {}

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 3, ttl: 15 * 60_000 } })
  @Post("ally-draft/invite")
  inviteAllyDraft(@Body() body: InviteAllyDraftDto) {
    return this.drafts.invite(body.email);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Header("Cache-Control", "no-store")
  @Post("ally-draft/confirm")
  async confirmAllyDraft(@Body() body: ConfirmAllyDraftDto, @Res({ passthrough: true }) res: Response) {
    const user = await this.drafts.confirm(body);
    const tokens = await this.authService.issueTokensForUser(user.id);
    this.setRefreshCookie(res, tokens.refreshToken);
    return { accessToken: tokens.accessToken };
  }

  @ApiBearerAuth()
  @Get("ally-draft")
  @Header("Cache-Control", "no-store")
  readAllyDraft(@CurrentUser() user: JwtPayload) {
    return this.drafts.read(user.sub);
  }

  @ApiBearerAuth()
  @Patch("ally-draft")
  saveAllyDraft(@CurrentUser() user: JwtPayload, @Body() body: SaveAllyDraftDto) {
    return this.drafts.save(user.sub, body);
  }

  @ApiBearerAuth()
  @Delete("ally-draft")
  deleteAllyDraft(@CurrentUser() user: JwtPayload) {
    return this.drafts.discard(user.sub);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
  @Post("register")
  async register(@Body() body: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.register(body);
    this.setRefreshCookie(res, result.refreshToken);
    return {
      user: result.user,
      accessToken: result.accessToken,
      nextStepForResource: result.nextStepForResource ?? null
    };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post("roles")
  async addRole(@CurrentUser() user: JwtPayload, @Body() body: AddRoleDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.addRole(user.sub, body);
    this.setRefreshCookie(res, result.refreshToken);
    return { user: result.user, accessToken: result.accessToken };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post("active-role")
  async setActiveRole(@CurrentUser() user: JwtPayload, @Body() body: ActiveRoleDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.setActiveRole(user.sub, body.role);
    this.setRefreshCookie(res, result.refreshToken);
    return { user: result.user, accessToken: result.accessToken };
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post("login")
  async login(@Body() body: LoginDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.login(body.email, body.password);
    this.setRefreshCookie(res, result.refreshToken);
    return { user: result.user, accessToken: result.accessToken };
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post("refresh")
  async refresh(
    @Body() body: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ) {
    const token = (req.cookies as Record<string, string>)?.[REFRESH_COOKIE_NAME] ?? body.refreshToken;
    if (!token) {
      throw new UnauthorizedException("Votre session est invalide ou a expiré.");
    }
    const result = await this.authService.refreshWithToken(token);
    this.setRefreshCookie(res, result.refreshToken);
    return { user: result.user, accessToken: result.accessToken };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  @Post("logout")
  async logout(@CurrentUser() user: JwtPayload, @Res({ passthrough: true }) res: Response) {
    await this.authService.logout(user.sub);
    this.clearRefreshCookie(res);
    return { success: true };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Delete("me")
  async deleteMyAccount(@CurrentUser() user: JwtPayload) {
    return this.authService.deleteMyAccount(user.sub);
  }

  private setRefreshCookie(res: Response, refreshToken: string) {
    const isProduction = this.configService.get<string>("NODE_ENV") === "production";
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
      path: "/"
    });
  }

  private clearRefreshCookie(res: Response) {
    res.cookie(REFRESH_COOKIE_NAME, "", {
      httpOnly: true,
      secure: this.configService.get<string>("NODE_ENV") === "production",
      sameSite: this.configService.get<string>("NODE_ENV") === "production" ? "none" : "lax",
      maxAge: 0,
      path: "/"
    });
  }

  @Public()
  @Post("verify-email")
  async verifyEmail(@Body() body: VerifyEmailDto) {
    return this.authService.verifyEmail(body.token);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 3, ttl: 15 * 60_000 } })
  @HttpCode(200)
  @Post("resend-email-verification")
  async resendEmailVerification(@CurrentUser() user: JwtPayload) {
    return this.authService.resendEmailVerification(user.sub);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 3, ttl: 15 * 60_000 } })
  @Post("request-password-reset")
  async requestPasswordReset(@Body() body: RequestPasswordResetDto) {
    return this.authService.requestPasswordReset(body.email);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Post("reset-password")
  async resetPassword(@Body() body: ResetPasswordDto) {
    return this.authService.resetPassword(body.token, body.newPassword);
  }
}
