import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { AUTH_USE_CASES } from '../../app/auth/auth.ports.js';
import type {
  AuthUseCases,
  PublicUser,
} from '../../app/auth/auth.use-cases.js';
import { PARTY_USE_CASES } from '../../app/parties/party.ports.js';
import type { PartyUseCases } from '../../app/parties/party.use-cases.js';
import type { ParticipantContext } from '../../app/parties/party.types.js';
import { NotFoundError } from '../../app/shared/application.errors.js';

interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  participantContext?: ParticipantContext;
}

export function bearerToken(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1];
}

/** Requires a registered-user access token (`Authorization: Bearer <token>`). */
@Injectable()
export class UserAuthGuard implements CanActivate {
  constructor(@Inject(AUTH_USE_CASES) private readonly auth: AuthUseCases) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    request.user = await this.auth.authenticate(
      bearerToken(request.headers.authorization),
    );
    return true;
  }
}

/**
 * Requires a party-scoped participant token and that it belongs to the party
 * in the `:partyId` route parameter. Tokens of other parties look like a
 * missing party rather than revealing that it exists.
 */
@Injectable()
export class ParticipantAuthGuard implements CanActivate {
  constructor(
    @Inject(PARTY_USE_CASES) private readonly parties: PartyUseCases,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const participantContext = await this.parties.authenticateParticipant(
      bearerToken(request.headers.authorization),
    );
    if (participantContext.party.id !== request.params.partyId)
      throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
    request.participantContext = participantContext;
    return true;
  }
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): PublicUser =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().user!,
);

export const CurrentParticipant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ParticipantContext =>
    context.switchToHttp().getRequest<AuthenticatedRequest>()
      .participantContext!,
);

/**
 * Accepts a registered-user access token, or a participant token for a song
 * in that participant's open party queue: used by the read-only `:songId`
 * routes the party player needs. Other songs look missing to participants.
 */
@Injectable()
export class MemberAuthGuard implements CanActivate {
  constructor(
    @Inject(AUTH_USE_CASES) private readonly auth: AuthUseCases,
    @Inject(PARTY_USE_CASES) private readonly parties: PartyUseCases,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = bearerToken(request.headers.authorization);
    if (token?.startsWith('pt_')) {
      const participant = await this.parties.authenticateParticipant(token);
      const songId = request.params.songId;
      if (typeof songId !== 'string')
        throw new NotFoundError('Not found', 'NOT_FOUND');
      await this.parties.assertCanReadSong(participant, songId);
      request.participantContext = participant;
      return true;
    }
    request.user = await this.auth.authenticate(token);
    return true;
  }
}
