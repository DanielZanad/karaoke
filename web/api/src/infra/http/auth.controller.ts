import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AUTH_USE_CASES } from '../../app/auth/auth.ports.js';
import type {
  AuthUseCases,
  PublicUser,
} from '../../app/auth/auth.use-cases.js';
import { CurrentUser, UserAuthGuard } from './auth.guards.js';

type Body = Record<string, unknown> | undefined;

@Controller('auth')
export class AuthController {
  constructor(@Inject(AUTH_USE_CASES) private readonly auth: AuthUseCases) {}

  @Post('register')
  register(@Body() body: Body) {
    return this.auth.register({
      email: body?.email,
      displayName: body?.displayName,
      password: body?.password,
    });
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() body: Body) {
    return this.auth.login({ email: body?.email, password: body?.password });
  }

  @Get('me')
  @UseGuards(UserAuthGuard)
  me(@CurrentUser() user: PublicUser) {
    return { user };
  }
}
