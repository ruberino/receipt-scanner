import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { loginSchema } from '../../shared/schemas.ts';
import type { Config } from '../config.ts';
import { RateLimitedError, UnauthorizedError } from '../lib/errors.ts';

const COOKIE_NAME = 'kvitteringer_auth';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const EXEMPT_PATHS = new Set(['/api/auth/login', '/api/health']);
/** Failed logins allowed across every address; the per-address limit alone trusts a header the client can set. */
const MAX_FAILED_LOGINS = 20;
const FAILED_LOGIN_WINDOW_MS = 10 * 60 * 1000;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function passwordsMatch(submitted: string, expected: string): boolean {
  return timingSafeEqual(sha256(submitted), sha256(expected));
}

function computeCookieValue(sessionSecret: string): string {
  return createHmac('sha256', sessionSecret).update('kvitteringer-v1').digest('hex');
}

function cookieIsValid(cookieValue: string | undefined, expected: string): boolean {
  if (!cookieValue) {
    return false;
  }
  const provided = Buffer.from(cookieValue, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return provided.length === expectedBuffer.length && timingSafeEqual(provided, expectedBuffer);
}

export type AuthPluginOptions = {
  config: Config;
};

async function authPlugin(app: FastifyInstance, options: AuthPluginOptions): Promise<void> {
  const { config } = options;
  const expectedCookieValue = computeCookieValue(config.sessionSecret);

  let failedLogins: number[] = [];

  await app.register(fastifyCookie);
  await app.register(fastifyRateLimit, { global: false });

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { password } = loginSchema.parse(request.body);

      const now = Date.now();
      failedLogins = failedLogins.filter((time) => now - time < FAILED_LOGIN_WINDOW_MS);
      if (failedLogins.length >= MAX_FAILED_LOGINS) {
        throw new RateLimitedError('For mange forsøk. Prøv igjen om noen minutter.');
      }

      if (!passwordsMatch(password, config.appPassword)) {
        failedLogins.push(now);
        throw new UnauthorizedError('Feil passord');
      }

      reply.setCookie(COOKIE_NAME, expectedCookieValue, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: COOKIE_MAX_AGE_SECONDS,
        secure: config.nodeEnv === 'production',
      });
      reply.status(204).send();
    },
  );

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(COOKIE_NAME, { path: '/' });
    reply.status(204).send();
  });

  app.get('/api/auth/me', async () => ({ authenticated: true }));

  app.addHook('onRequest', async (request) => {
    // The router decodes the path before matching, so the matched route decides, not the raw URL;
    // the raw path only covers a request that matched no route.
    const pathname = request.routeOptions.url ?? request.url.split('?')[0] ?? '';
    const isApi = pathname.startsWith('/api/') || request.url.startsWith('/api/');
    if (!isApi || EXEMPT_PATHS.has(pathname)) {
      return;
    }

    if (!cookieIsValid(request.cookies[COOKIE_NAME], expectedCookieValue)) {
      throw new UnauthorizedError();
    }
  });
}

export default fp(authPlugin, { name: 'auth' });
