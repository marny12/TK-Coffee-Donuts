/** Session configuration shared by the Node routes and Edge middleware. */
export const MIN_AUTH_SECRET_LENGTH = 32;

export function sessionSigningSecret(): string | null {
  const secret = process.env.AUTH_SECRET;
  if (process.env.NODE_ENV !== 'production') {
    return secret || 'tk-local-development-signing-secret';
  }

  // Never derive a production signing key from passwords or a public fallback.
  // A deployment without its own random secret must not issue or accept sessions.
  return secret && secret.trim().length >= MIN_AUTH_SECRET_LENGTH ? secret : null;
}

export function sessionSigningConfigured(): boolean {
  return sessionSigningSecret() !== null;
}
