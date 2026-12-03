import { ACCESS_COOKIE, checkConfiguredPassword, cookieOptions, createToken, sessionSigningConfigured } from '@/lib/auth';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (!sessionSigningConfigured()) {
    return NextResponse.json({ error: 'Restricted access is temporarily unavailable. Please contact the shop.' }, { status: 503 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body.password !== 'string' || body.password.length > 1024) {
    return NextResponse.json({ error: 'Enter a valid password.' }, { status: 400 });
  }
  const check = checkConfiguredPassword('access', body.password);
  if (!check.ok) {
    return NextResponse.json(
      { error: check.mode === 'locked' ? 'Restricted access is not configured yet.' : 'That password did not match.' },
      { status: check.mode === 'locked' ? 503 : 401 },
    );
  }
  const token = await createToken({ role: 'access' }, 30);
  const response = NextResponse.json({ ok: true, mode: check.mode });
  response.cookies.set(ACCESS_COOKIE, token, cookieOptions(30 * 24 * 60 * 60));
  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(ACCESS_COOKIE, '', { ...cookieOptions(0), maxAge: 0 });
  return response;
}
