/**
 * Startup validation for environment configuration. The API refuses to start
 * with malformed numbers, placeholder secrets, or (in production) missing
 * secrets, instead of failing later at request time.
 */
export const PLACEHOLDER_SECRETS = new Set([
  'replace-with-a-long-random-secret',
  'changeme',
  'secret',
]);

const POSITIVE_INTEGERS = [
  'PORT',
  'REDIS_PORT',
  'MAX_UPLOAD_BYTES',
  'MAX_YOUTUBE_AUDIO_BYTES',
  'AUTH_RATE_LIMIT_PER_MINUTE',
  'AUTH_TOKEN_TTL_SECONDS',
  'MAX_PARTY_PARTICIPANTS',
  'ASSET_URL_TTL_SECONDS',
  'PROCESSING_DISPATCH_GRACE_MS',
  'PROCESSING_STALL_TIMEOUT_MS',
  'ACQUISITION_STALL_TIMEOUT_MS',
  'TURN_CREDENTIAL_TTL_SECONDS',
  'STORAGE_SWEEP_GRACE_MS',
];

export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const errors: string[] = [];
  const value = (key: string) =>
    typeof config[key] === 'string' ? (config[key] as string).trim() : '';
  const production = value('NODE_ENV') === 'production';

  for (const key of POSITIVE_INTEGERS) {
    const raw = value(key);
    if (
      raw &&
      (!/^\d+$/.test(raw) ||
        Number(raw) < 1 ||
        !Number.isSafeInteger(Number(raw)))
    )
      errors.push(`${key} must be a positive integer`);
  }
  for (const key of ['RECONCILE_INTERVAL_MS', 'STORAGE_SWEEP_INTERVAL_MS']) {
    const interval = value(key);
    if (interval && !/^\d+$/.test(interval))
      errors.push(`${key} must be a non-negative integer (0 disables)`);
  }

  const workerToken = value('WORKER_CALLBACK_TOKEN');
  if (
    workerToken &&
    (workerToken.length < 32 || PLACEHOLDER_SECRETS.has(workerToken))
  )
    errors.push(
      'WORKER_CALLBACK_TOKEN must be a random secret of at least 32 characters (openssl rand -hex 32)',
    );
  if (production && !workerToken)
    errors.push('WORKER_CALLBACK_TOKEN is required in production');

  const authSecret = value('AUTH_TOKEN_SECRET');
  if (
    authSecret &&
    (Buffer.byteLength(authSecret) < 32 || PLACEHOLDER_SECRETS.has(authSecret))
  )
    errors.push(
      'AUTH_TOKEN_SECRET must be at least 32 bytes (openssl rand -base64 32)',
    );
  if (production && !authSecret)
    errors.push('AUTH_TOKEN_SECRET is required in production');

  if (!['', 'text', 'json'].includes(value('LOG_FORMAT')))
    errors.push('LOG_FORMAT must be text or json');
  for (const flag of ['YOUTUBE_ALLOW_ANY_CHANNEL', 'ALLOW_REGISTRATION'])
    if (!['', 'true', 'false'].includes(value(flag)))
      errors.push(`${flag} must be true or false`);

  for (const channel of value('YOUTUBE_ALLOWED_CHANNEL_IDS')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean))
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(channel))
      errors.push(
        `YOUTUBE_ALLOWED_CHANNEL_IDS contains an invalid channel ID: ${channel}`,
      );

  for (const [key, schemes] of [
    ['RTC_STUN_URLS', /^stuns?:/],
    ['TURN_URLS', /^turns?:/],
  ] as const)
    for (const url of value(key)
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean))
      if (!schemes.test(url))
        errors.push(`${key} contains an invalid URL: ${url}`);
  const turnSecret = value('TURN_SHARED_SECRET');
  if (
    value('TURN_URLS') &&
    (turnSecret.length < 32 || PLACEHOLDER_SECRETS.has(turnSecret))
  )
    errors.push(
      'TURN_URLS requires TURN_SHARED_SECRET of at least 32 characters (openssl rand -hex 32)',
    );

  for (const key of ['PUBLIC_CLIENT_URL', 'LRCLIB_BASE_URL']) {
    const raw = value(key);
    if (!raw) continue;
    try {
      if (!['http:', 'https:'].includes(new URL(raw).protocol))
        throw new Error();
    } catch {
      errors.push(`${key} must be an http(s) URL`);
    }
  }

  if (errors.length > 0)
    throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  return config;
}
