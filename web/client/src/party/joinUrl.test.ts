import { describe, expect, it } from 'vitest';
import { buildJoinLink, isLoopbackHost, type LanInfo } from './joinUrl';

const lan: LanInfo = { ips: ['192.168.15.15', '10.0.0.4'], httpsPort: 5443 };
const at = (url: string) => {
  const { protocol, hostname, port } = new URL(url);
  return { protocol, hostname, port };
};

describe('buildJoinLink', () => {
  it('uses the LAN IP and HTTPS port when the host opened localhost over HTTP', () => {
    expect(buildJoinLink('ABCD', at('http://localhost:5173/party/1'), lan)).toEqual({
      url: 'https://192.168.15.15:5443/join/ABCD',
      warning: null,
    });
  });

  it('keeps the address the host used on the LAN', () => {
    expect(buildJoinLink('ABCD', at('https://192.168.15.15:5443/party/1'), lan).url).toBe(
      'https://192.168.15.15:5443/join/ABCD',
    );
    expect(buildJoinLink('ABCD', at('https://karaoke.local/party/1'), lan).url).toBe(
      'https://karaoke.local/join/ABCD',
    );
  });

  it('switches a LAN HTTP address to the HTTPS port', () => {
    expect(buildJoinLink('ABCD', at('http://10.0.0.4:5173/'), lan).url).toBe('https://10.0.0.4:5443/join/ABCD');
  });

  it('keeps the dev server origin, which is already HTTPS', () => {
    expect(buildJoinLink('ABCD', at('https://localhost:5173/'), { ips: ['10.1.2.3'], httpsPort: 5173 }).url).toBe(
      'https://10.1.2.3:5173/join/ABCD',
    );
  });

  it('warns when phones could not use the link', () => {
    const local = buildJoinLink('ABCD', at('http://localhost:5173/'), null);
    expect(local.url).toBe('http://localhost:5173/join/ABCD');
    expect(local.warning).toMatch(/localhost/);
    const plain = buildJoinLink('ABCD', at('http://192.168.15.15:8080/'), { ips: [], httpsPort: null });
    expect(plain.url).toBe('http://192.168.15.15:8080/join/ABCD');
    expect(plain.warning).toMatch(/microphone/);
  });

  it('formats IPv6 hosts', () => {
    expect(buildJoinLink('ABCD', at('https://[fd00::5]:5443/'), lan).url).toBe('https://[fd00::5]:5443/join/ABCD');
  });
});

describe('isLoopbackHost', () => {
  it.each(['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '[::1]'])('%s is loopback', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });
  it.each(['192.168.15.15', 'karaoke.local', 'localhost.example.com'])('%s is not', (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});
