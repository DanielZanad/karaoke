import { IceServersService } from '../realtime/ice-servers.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import type { PublicUser } from '../../app/auth/auth.use-cases.js';
import {
  PARTY_USE_CASES,
  PLAYBACK_USE_CASES,
  QUEUE_USE_CASES,
} from '../../app/parties/party.ports.js';
import type {
  ParticipantSession,
  PartyUseCases,
} from '../../app/parties/party.use-cases.js';
import type {
  PlaybackResult,
  PlaybackUseCases,
} from '../../app/parties/playback.use-cases.js';
import type { QueueUseCases } from '../../app/parties/queue.use-cases.js';
import type { ParticipantContext } from '../../app/parties/party.types.js';
import {
  CurrentParticipant,
  CurrentUser,
  ParticipantAuthGuard,
  UserAuthGuard,
} from './auth.guards.js';
import {
  participantView,
  partySummaryView,
  partyView,
  playbackView,
  queueItemView,
  snapshotView,
} from './party.views.js';

type Body = Record<string, unknown> | undefined;

function sessionView(session: ParticipantSession) {
  return {
    party: partyView(session.party, session.joinUrl),
    participant: participantView(session.participant),
    participantToken: session.participantToken,
  };
}

function playbackResultView(result: PlaybackResult) {
  return {
    playback: playbackView(result.playback),
    queue: result.queue.map(queueItemView),
  };
}

const uuid = new ParseUUIDPipe();

@Controller('parties')
export class PartiesController {
  constructor(
    @Inject(PARTY_USE_CASES) private readonly parties: PartyUseCases,
    @Inject(QUEUE_USE_CASES) private readonly queue: QueueUseCases,
    @Inject(PLAYBACK_USE_CASES) private readonly playback: PlaybackUseCases,
    private readonly iceServers: IceServersService,
  ) {}

  // --- Lifecycle and membership -------------------------------------------

  @Post()
  @UseGuards(UserAuthGuard)
  async create(@CurrentUser() user: PublicUser, @Body() body: Body) {
    return sessionView(
      await this.parties.createParty(user, {
        name: body?.name,
        allowDuplicateRequests: body?.allowDuplicateRequests,
        maxQueuedPerParticipant: body?.maxQueuedPerParticipant,
      }),
    );
  }

  /** The signed-in host's parties, open ones first. */
  @Get()
  @UseGuards(UserAuthGuard)
  async list(@CurrentUser() user: PublicUser) {
    const parties = await this.parties.listHostParties(user.id);
    return {
      parties: parties.map((summary) =>
        partySummaryView(summary, this.parties.joinUrl(summary.party.roomCode)),
      ),
    };
  }

  @Get('by-code/:roomCode')
  async preview(@Param('roomCode') roomCode: string) {
    const preview = await this.parties.previewParty(roomCode);
    return {
      party: partyView(preview.party, preview.joinUrl),
      hostName: preview.hostName,
      participantCount: preview.participantCount,
      guestCount: preview.guestCount,
    };
  }

  @Post('by-code/:roomCode/join')
  async join(@Param('roomCode') roomCode: string, @Body() body: Body) {
    return sessionView(
      await this.parties.joinParty(roomCode, {
        displayName: body?.displayName,
      }),
    );
  }

  @Post(':partyId/host-session')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserAuthGuard)
  async hostSession(
    @CurrentUser() user: PublicUser,
    @Param('partyId', uuid) partyId: string,
  ) {
    return sessionView(await this.parties.resumeHostSession(user.id, partyId));
  }

  @Get(':partyId')
  @UseGuards(ParticipantAuthGuard)
  async snapshot(@CurrentParticipant() context: ParticipantContext) {
    return snapshotView(
      await this.parties.getSnapshot(context),
      this.parties.joinUrl(context.party.roomCode),
    );
  }

  @Patch(':partyId')
  @UseGuards(ParticipantAuthGuard)
  async update(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    const party = await this.parties.updateParty(context, {
      name: body?.name,
      allowDuplicateRequests: body?.allowDuplicateRequests,
      maxQueuedPerParticipant: body?.maxQueuedPerParticipant,
    });
    return { party: partyView(party, this.parties.joinUrl(party.roomCode)) };
  }

  @Post(':partyId/close')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantAuthGuard)
  async close(@CurrentParticipant() context: ParticipantContext) {
    return { party: partyView(await this.parties.closeParty(context)) };
  }

  @Post(':partyId/leave')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ParticipantAuthGuard)
  async leave(@CurrentParticipant() context: ParticipantContext) {
    await this.parties.leaveParty(context);
  }

  @Delete(':partyId/participants/:participantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ParticipantAuthGuard)
  async removeParticipant(
    @CurrentParticipant() context: ParticipantContext,
    @Param('participantId', uuid) participantId: string,
  ) {
    await this.parties.removeParticipant(context, participantId);
  }

  // --- Queue ----------------------------------------------------------------

  /** Songs of the library that a participant of an open party can queue. */
  @Get(':partyId/songs')
  @UseGuards(ParticipantAuthGuard)
  async listSongs(@CurrentParticipant() context: ParticipantContext) {
    return { songs: await this.queue.listSongs(context) };
  }

  @Get(':partyId/queue')
  @UseGuards(ParticipantAuthGuard)
  async listQueue(@CurrentParticipant() context: ParticipantContext) {
    return { queue: (await this.queue.listQueue(context)).map(queueItemView) };
  }

  @Post(':partyId/queue')
  @UseGuards(ParticipantAuthGuard)
  async addToQueue(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    return {
      item: queueItemView(
        await this.queue.addSong(context, {
          songId: body?.songId,
          singerIds: body?.singerIds,
        }),
      ),
    };
  }

  @Put(':partyId/queue/order')
  @UseGuards(ParticipantAuthGuard)
  async reorderQueue(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    return {
      queue: (await this.queue.reorder(context, body?.itemIds)).map(
        queueItemView,
      ),
    };
  }

  @Delete(':partyId/queue/:itemId')
  @UseGuards(ParticipantAuthGuard)
  async removeFromQueue(
    @CurrentParticipant() context: ParticipantContext,
    @Param('itemId', uuid) itemId: string,
  ) {
    return {
      queue: (await this.queue.removeItem(context, itemId)).map(queueItemView),
    };
  }

  // --- Wireless microphones ------------------------------------------------

  /**
   * ICE servers (STUN, and TURN with short-lived credentials) for this
   * participant's WebRTC connection. Signaling itself runs over Socket.IO.
   */
  @Get(':partyId/rtc-config')
  @UseGuards(ParticipantAuthGuard)
  rtcConfig(@CurrentParticipant() context: ParticipantContext) {
    return this.iceServers.forParticipant(context.participant.id);
  }

  // --- Playback (host-authoritative) -----------------------------------------

  @Get(':partyId/playback')
  @UseGuards(ParticipantAuthGuard)
  async getPlayback(@CurrentParticipant() context: ParticipantContext) {
    return playbackResultView(await this.playback.getPlayback(context));
  }

  @Post(':partyId/playback/play')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantAuthGuard)
  async play(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    return playbackResultView(
      await this.playback.play(context, { queueItemId: body?.queueItemId }),
    );
  }

  @Post(':partyId/playback/pause')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantAuthGuard)
  async pause(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    return playbackResultView(
      await this.playback.pause(context, { positionMs: body?.positionMs }),
    );
  }

  @Post(':partyId/playback/seek')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantAuthGuard)
  async seek(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    return playbackResultView(
      await this.playback.seek(context, { positionMs: body?.positionMs }),
    );
  }

  @Post(':partyId/playback/skip')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantAuthGuard)
  async skip(@CurrentParticipant() context: ParticipantContext) {
    return playbackResultView(await this.playback.skip(context));
  }

  @Post(':partyId/playback/complete')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ParticipantAuthGuard)
  async complete(
    @CurrentParticipant() context: ParticipantContext,
    @Body() body: Body,
  ) {
    return playbackResultView(
      await this.playback.complete(context, { queueItemId: body?.queueItemId }),
    );
  }
}
