import {
  clientOriginPolicy,
  isLocalNetworkOrigin,
  type OriginPolicy,
} from './client-origins.js';

function allows(policy: OriginPolicy, origin: string | undefined) {
  if (Array.isArray(policy))
    return origin !== undefined && policy.includes(origin);
  let result: boolean | undefined;
  policy(origin, (error, allow) => {
    expect(error).toBeNull();
    result = allow;
  });
  return result;
}

describe('isLocalNetworkOrigin', () => {
  it.each([
    'http://localhost:5173',
    'https://localhost',
    'http://127.0.0.1:3000',
    'https://192.168.1.20:5443',
    'https://10.0.0.7:5443',
    'https://172.16.0.2',
    'https://172.31.255.254:5443',
    'http://169.254.10.1',
    'https://karaoke.local:5443',
    'https://my-pc.home.local',
    'http://app.localhost:5173',
    'http://[::1]:5173',
    'https://[fd12:3456::1]:5443',
    'https://[fe80::1]:5443',
  ])('accepts %s', (origin) => {
    expect(isLocalNetworkOrigin(origin)).toBe(true);
  });

  it.each([
    'https://example.com',
    'https://192.168.1.20.example.com',
    'https://172.32.0.1',
    'https://172.15.0.1',
    'https://11.0.0.1',
    'https://8.8.8.8',
    'https://[2001:db8::1]',
    'https://evil.local.example.com',
    'file://192.168.1.20',
    'null',
    'not a url',
  ])('rejects %s', (origin) => {
    expect(isLocalNetworkOrigin(origin)).toBe(false);
  });
});

describe('clientOriginPolicy', () => {
  it('uses exactly the configured origins when CLIENT_ORIGIN is set', () => {
    const policy = clientOriginPolicy(
      ' https://karaoke.example , http://localhost:5173 ',
    );
    expect(policy).toEqual([
      'https://karaoke.example',
      'http://localhost:5173',
    ]);
    expect(allows(policy, 'https://192.168.1.20:5443')).toBe(false);
  });

  it.each([undefined, '', ' , '])(
    'accepts local-network origins when CLIENT_ORIGIN is %j',
    (raw) => {
      const policy = clientOriginPolicy(raw);
      expect(allows(policy, 'https://192.168.1.20:5443')).toBe(true);
      expect(allows(policy, 'https://karaoke.local')).toBe(true);
      expect(allows(policy, 'https://example.com')).toBe(false);
      // Requests without an Origin header are not cross-origin requests.
      expect(allows(policy, undefined)).toBe(true);
    },
  );
});
