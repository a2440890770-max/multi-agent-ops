import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AgentServiceError } from '../agent-client.js';
import { MemoryQueryError } from './query-service.js';
import type { MemorySearchService } from './search-service.js';
import { AuthError } from '../auth.js';

export function registerMemorySearchRoutes(
  app: FastifyInstance,
  options: { serviceToken: string; memorySearch?: MemorySearchService } | undefined,
) {
  let active = 0;
  for (const operation of ['authorize', 'search', 'management-authorize'] as const)
    app.post(
      `/internal/v1/memory-queries/${operation}`,
      { bodyLimit: 16_384 },
      async (request, reply) => {
        reply.header('cache-control', 'no-store');
        if (!options?.memorySearch)
          return reply.code(503).send({ error: { code: 'MEMORY_QUERY_UNCONFIGURED' } });
        const digest = (value: string) => createHash('sha256').update(value).digest();
        if (
          !timingSafeEqual(
            digest(request.headers.authorization ?? ''),
            digest(`Bearer ${options.serviceToken}`),
          )
        )
          return reply.code(401).send({ error: { code: 'UNAUTHENTICATED' } });
        const controller = new AbortController();
        const disconnected = () => {
          if (!reply.raw.writableEnded) controller.abort();
        };
        reply.raw.once('close', disconnected);
        let reserved = false;
        try {
          if (operation === 'management-authorize')
            return await options.memorySearch.authorizeManagement(request.body);
          if (operation === 'authorize') return await options.memorySearch.authorize(request.body);
          if (active >= 32) return reply.code(503).send({ error: { code: 'MEMORY_QUERY_BUSY' } });
          active++;
          reserved = true;
          return await options.memorySearch.search(
            request.body,
            AbortSignal.any([controller.signal, AbortSignal.timeout(55_000)]),
          );
        } catch (error) {
          const status =
            error instanceof AuthError
              ? error.status
              : error instanceof ZodError
                ? 400
                : error instanceof MemoryQueryError
                  ? 409
                  : 502;
          const code =
            error instanceof ZodError
              ? 'MEMORY_QUERY_INVALID'
              : error instanceof AuthError ||
                  error instanceof MemoryQueryError ||
                  error instanceof AgentServiceError
                ? error.code
                : 'MEMORY_QUERY_FAILED';
          return reply.code(status).send({ error: { code } });
        } finally {
          if (reserved) active--;
          reply.raw.removeListener('close', disconnected);
        }
      },
    );
}
