import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { Authenticated, PlatformAdmin, Public } from '../../access/decorators';
import { CONFIG, Config } from '../../common/config';
import { forbidden } from '../../common/errors';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { MAX_IMAGE_BYTES } from '../../common/storage';
import { AuthService, Tokens } from './auth.service';
import { NewCompanyDto, OwnCompanies, SwitchCompanyDto } from './companies';
import { ChangePasswordDto, ForgotPasswordDto, LoginDto, ResetPasswordDto, UpdateProfileDto } from './dto';

export const REFRESH_COOKIE = 'erp_refresh';
export const imageUpload = () => FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });
/** Strict per-IP limit on credential endpoints; the value comes from configuration. */
const credentialLimit = () => Throttle({ default: { ttl: 60_000, limit: () => Number(process.env.AUTH_RATE_LIMIT ?? 10) } });

@ApiTags('auth')
@ApiBearerAuth()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly companies: OwnCompanies, @Inject(CONFIG) private readonly config: Config) {}

  @Public() @credentialLimit() @Post('login') @HttpCode(200)
  async login(@Body() dto: LoginDto, @ClientInfo() client: Client, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.login(dto.email, dto.password, client));
  }

  @Public() @Post('refresh') @HttpCode(200)
  async refresh(@Req() req: Request, @ClientInfo() client: Client, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.refresh(this.cookie(req), client));
  }

  @Public() @Post('logout') @HttpCode(204)
  async logout(@Req() req: Request, @ClientInfo() client: Client, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(this.cookie(req), client);
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Public() @credentialLimit() @Post('forgot-password') @HttpCode(204)
  forgot(@Body() dto: ForgotPasswordDto, @ClientInfo() client: Client) {
    return this.auth.forgotPassword(dto.email, client);
  }

  @Public() @credentialLimit() @Post('reset-password') @HttpCode(204)
  reset(@Body() dto: ResetPasswordDto, @ClientInfo() client: Client) {
    return this.auth.resetPassword(dto.token, dto.password, client);
  }

  @Authenticated() @credentialLimit() @Post('change-password') @HttpCode(204)
  change(@CurrentActor() actor: Actor, @Body() dto: ChangePasswordDto, @ClientInfo() client: Client) {
    return this.auth.changePassword(actor, dto, client);
  }

  @Authenticated() @Get('me')
  me(@CurrentActor() actor: Actor) {
    return this.auth.me(actor);
  }

  @Authenticated() @Get('companies')
  ownCompanies(@CurrentActor() actor: Actor) {
    return this.companies.list(actor);
  }

  @PlatformAdmin() @Post('companies')
  createCompany(@CurrentActor() actor: Actor, @Body() dto: NewCompanyDto, @ClientInfo() client: Client) {
    return this.companies.create(actor, dto, client);
  }

  @Authenticated() @Post('switch-company') @HttpCode(200)
  async switchCompany(@CurrentActor() actor: Actor, @Body() dto: SwitchCompanyDto, @ClientInfo() client: Client, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.companies.switch(actor, dto.companyId, client));
  }

  @Authenticated() @Patch('me') @HttpCode(204)
  updateMe(@CurrentActor() actor: Actor, @Body() dto: UpdateProfileDto, @ClientInfo() client: Client) {
    return this.auth.updateProfile(actor, dto, client);
  }

  @Authenticated() @Put('me/avatar') @HttpCode(204) @UseInterceptors(imageUpload())
  setAvatar(@CurrentActor() actor: Actor, @UploadedFile() file?: Express.Multer.File) {
    return this.auth.setAvatar(actor, file);
  }

  @Authenticated() @Get('me/avatar') @Header('Cache-Control', 'private, no-cache')
  async avatar(@CurrentActor() actor: Actor) {
    const { data, mime } = await this.auth.avatar(actor);
    return new StreamableFile(data, { type: mime });
  }

  @Authenticated() @Get('sessions')
  sessions(@CurrentActor() actor: Actor) {
    return this.auth.sessions(actor);
  }

  @Authenticated() @Delete('sessions/:id') @HttpCode(204)
  revoke(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() client: Client) {
    return this.auth.revokeSession(actor, id, client);
  }

  @Authenticated() @Get('login-history')
  history(@CurrentActor() actor: Actor) {
    return this.auth.loginHistory(actor);
  }

  /** A custom header cannot be set cross-origin without CORS approval: a second CSRF barrier. */
  private cookie(req: Request): string | undefined {
    if (req.get('x-requested-with') !== 'erp') throw forbidden('CSRF', 'Missing request header');
    const cookies = req.cookies as Record<string, string | undefined>;
    return cookies[REFRESH_COOKIE];
  }

  private cookieOptions(): CookieOptions {
    return { httpOnly: true, sameSite: 'strict', secure: this.config.production, path: '/api/v1/auth' };
  }

  private respond(res: Response, tokens: Tokens) {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...this.cookieOptions(), expires: tokens.expiresAt });
    return { accessToken: tokens.accessToken };
  }
}
