/**
 * Rate-limit budgets, scoped explicitly.
 *
 * `@nestjs/throttler` v6 applies EVERY named throttler to EVERY route unless a
 * route skips it, and by default keys each counter per route handler. Measured
 * against `ThrottlerGuard.canActivate` in 6.5.0: the loop runs all throttlers in
 * the list, and only `@SkipThrottle({ name: true })` or a `skipIf` stops one.
 * This API used to register the 5/min `auth` budget next to the general one and
 * "select" it with `@Throttle({ auth: {} })` on the two auth routes. That
 * overrides the auth budget's numbers on those routes and does nothing else, so
 * the auth budget limited every route, `/health` included: `@SkipThrottle()`
 * with no argument skips only the throttler named `default`.
 *
 * Here the auth budget has a `skipIf` that reads the route's `@Budget()`
 * metadata, so it applies to the routes that ask for it and to nothing else.
 *
 * **What a counter is keyed by.** Signed-in calls all arrive from the web
 * server, so the address is the same for every person; keying them by address
 * would make one busy writer throttle everybody. They are keyed by the user id
 * in the verified token instead, which is why `SessionGuard` runs BEFORE the
 * throttler (`app.module.ts`). Anonymous calls (sign-in, sign-up) are keyed by
 * address: the web app forwards the browser's address in `x-forwarded-for` and
 * `trust proxy` is one hop. Counters are per budget, not per route, so splitting
 * a flood across sign-in and sign-up buys nothing.
 */
import { SetMetadata, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ThrottlerStorageService,
  type ThrottlerOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request } from 'express';

import type { ApiConfig } from '../config/config';
import type { RequestWithUser } from './session.guard';

export const BUDGET = 'collab:budget';

export type BudgetName = 'auth';

/** Opt a route into a special budget, on top of the general one. */
export const Budget = (name: BudgetName): MethodDecorator => SetMetadata(BUDGET, name);

// Reflector is stateless; a module-level instance reads the same metadata the
// injected one would, and `skipIf` is called without access to the container.
const reflector = new Reflector();

export function budgetOf(context: ExecutionContext): BudgetName | undefined {
  return reflector.getAllAndOverride<BudgetName | undefined>(BUDGET, [
    context.getHandler(),
    context.getClass(),
  ]);
}

export function trackerFor(request: Pick<RequestWithUser, 'user' | 'ip'>): string {
  if (request.user !== undefined) return `user:${request.user.id}`;
  return `ip:${request.ip ?? 'unknown'}`;
}

const MINUTE = 60_000;

export function throttlers(config: ApiConfig): ThrottlerOptions[] {
  const common = {
    ttl: MINUTE,
    getTracker: (request: Record<string, unknown>) =>
      trackerFor(request as unknown as Request & RequestWithUser),
    generateKey: (_context: ExecutionContext, tracker: string, name: string) =>
      `throttle:${name}:${tracker}`,
  };
  return [
    // The general budget, per caller, per minute.
    { ...common, name: 'default', limit: config.rateLimitGlobal },
    // Auth is the credential-stuffing surface, so its budget is an order of
    // magnitude below the general one. `assertConsistent` refuses to boot if the
    // two numbers are the wrong way round.
    {
      ...common,
      name: 'auth',
      limit: config.rateLimitAuth,
      skipIf: (context) => budgetOf(context) !== 'auth',
    },
  ];
}

/**
 * The budgets while Redis is down: counted in this process instead.
 *
 * Neither open nor closed. Refusing everything would take the API down with a
 * counter; letting everything through would leave sign-in open to password
 * guessing for as long as the outage lasts. The counts start at zero and each replica
 * keeps its own, so the limit is looser for a while, but there is always one.
 */
export class FallbackThrottlerStorage implements ThrottlerStorage {
  private readonly local = new ThrottlerStorageService();

  constructor(private readonly shared: ThrottlerStorage) {}

  async increment(
    ...args: Parameters<ThrottlerStorage['increment']>
  ): ReturnType<ThrottlerStorage['increment']> {
    try {
      return await this.shared.increment(...args);
    } catch {
      // Not logged per request: the Redis client already reports the outage.
      return this.local.increment(...args);
    }
  }
}
