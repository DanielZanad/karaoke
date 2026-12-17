import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

function list(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
}

/**
 * ICE server configuration handed to party clients for WebRTC.
 *
 * - STUN (`RTC_STUN_URLS`) lets peers discover their public addresses.
 *   Empty is fine when host and guests share a LAN (host candidates connect).
 * - TURN (`TURN_URLS` + `TURN_SHARED_SECRET`) relays media when a direct path
 *   is blocked. Credentials are short-lived and derived with the coturn
 *   "TURN REST API" scheme (`use-auth-secret`): username `<expiry>:<id>`,
 *   password `base64(HMAC-SHA1(secret, username))`. The shared secret itself
 *   never leaves the API.
 */
@Injectable()
export class IceServersService {
  private readonly stun: string[];
  private readonly turn: string[];
  private readonly secret: string;
  private readonly ttlSeconds: number;

  constructor(config: ConfigService) {
    this.stun = list(config.get<string>('RTC_STUN_URLS'));
    this.turn = list(config.get<string>('TURN_URLS'));
    this.secret = config.get<string>('TURN_SHARED_SECRET', '');
    this.ttlSeconds = Number(config.get('TURN_CREDENTIAL_TTL_SECONDS', 43_200));
  }

  forParticipant(
    participantId: string,
    now = new Date(),
  ): { iceServers: IceServer[] } {
    const iceServers: IceServer[] = [];
    if (this.stun.length) iceServers.push({ urls: this.stun });
    if (this.turn.length && this.secret) {
      const username = `${Math.floor(now.getTime() / 1000) + this.ttlSeconds}:${participantId}`;
      iceServers.push({
        urls: this.turn,
        username,
        credential: createHmac('sha1', this.secret)
          .update(username)
          .digest('base64'),
      });
    }
    return { iceServers };
  }
}
