import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'repository-host';
export const inject = ['tools'];

export function apply(ctx) {
  let modelRequests = 0;
  const tokenLimit = Number(process.env.REPOSITORY_MAX_MODEL_TOKENS ?? Infinity);
  let spent = 0;
  let lastInput = 0;
  let missingUsage = false;
  ctx.on('llm/stream', async function* (options, next) {
    if (++modelRequests > Number(process.env.REPOSITORY_MAX_MODEL_REQUESTS)) {
      throw new Error('DSH_MODEL_REQUEST_LIMIT');
    }
    if (!Number.isFinite(tokenLimit)) {
      yield* next();
      return;
    }
    const requestBytes = Buffer.byteLength(
      JSON.stringify([options.messages, options.system, options.tools]),
    );
    const inputEstimate = Math.max(lastInput, Math.ceil(requestBytes / 3));
    const available = Math.floor(tokenLimit - spent - inputEstimate);
    if (missingUsage || available < 1) throw new Error('DSH_MODEL_TOKEN_LIMIT');
    options.maxTokens = Math.min(options.maxTokens ?? 16384, available);
    let usage;
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') usage = chunk.usage;
        yield chunk;
      }
    } finally {
      if (usage) {
        const total =
          usage.totalTokens ??
          usage.inputTokens +
            usage.outputTokens +
            (usage.cacheReadTokens ?? 0) +
            (usage.cacheWriteTokens ?? 0);
        lastInput = total - usage.outputTokens;
        spent += total;
      } else missingUsage = true;
    }
  });

  async function call(op, args, exec) {
    const response = await fetch(process.env.REPOSITORY_HOST_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + process.env.REPOSITORY_HOST_TOKEN },
      body: JSON.stringify({ op, args }),
      signal: exec.signal,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(text || 'Repository host unavailable');
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return { feedback: text };
    }
    return { feedback: typeof value.text === 'string' ? value.text : JSON.stringify(value) };
  }

  const output = {
    schema: {
      type: 'object',
      properties: { feedback: { type: 'string', required: true } },
      additionalProperties: false,
    },
    render: (_args, value) => [{ type: 'text', text: value.feedback }],
  };

  if (process.env.REPOSITORY_GRAPHIFY_ENABLED === '1') {
    ctx.tools.register(
      defineTool({
        name: 'repository_graph',
        description:
          'Query the frozen Graphify AST index for related symbols, imports and calls. Use concrete identifiers or paths. Locations are navigation hints; use repository_read before citing source. Replies consume the source output-token budget.',
        parameters: {
          query: {
            type: 'string',
            required: true,
            description: 'Symbol names or repository-relative paths, at most 150 characters.',
          },
          depth: { type: 'integer', description: 'Traversal depth 1 or 2; default 1.' },
          budget: {
            type: 'integer',
            description: 'Approximate output tokens, 250 to 2000; default 1000.',
          },
        },
        output,
        async execute(args, exec) {
          return call('graph', args, exec);
        },
      }),
    );
  }

  ctx.tools.register(
    defineTool({
      name: 'repository_tree',
      description:
        'List a directory of the analyzed repository. Omit path for the repository root. Use the returned cursor to continue pagination.',
      parameters: {
        path: { type: 'string', description: 'Repository-relative directory path.' },
        cursor: {
          type: 'string',
          description: 'Opaque pagination cursor from a previous tree call.',
        },
      },
      output,
      async execute(args, exec) {
        return call('tree', args, exec);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'repository_search',
      description:
        'Search file names and text in the analyzed repository. Results locate candidates; read the actual source before citing it. If the output lists `# skipped` files, they were NOT searched (for example because they exceed the scan limit): inspect them directly with repository_read instead of treating the search as complete. Use the returned cursor to continue pagination.',
      parameters: {
        field: { type: 'string', description: 'Budget field key from repository_status.' },
        query: {
          type: 'string',
          required: true,
          description: 'Literal search text, at most 150 characters.',
        },
        path: { type: 'string', description: 'Optional repository-relative directory to search.' },
        cursor: {
          type: 'string',
          description: 'Opaque pagination cursor from a previous search call.',
        },
      },
      output,
      async execute(args, exec) {
        return call('search', args, exec);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'repository_read',
      description:
        'Read an inclusive line range or a compact window around a unique symbol in one file. Supply start and end together, or supply symbol and optional after. Cite the returned evidence_id. If a symbol is ambiguous, select a candidate line and read its range.',
      parameters: {
        field: { type: 'string', description: 'Budget field key from repository_status.' },
        path: { type: 'string', required: true, description: 'Repository-relative file path.' },
        start: {
          type: 'integer',
          description: 'First line, 1-based and inclusive.',
        },
        end: { type: 'integer', description: 'Last line, 1-based and inclusive.' },
        symbol: { type: 'string', description: 'Exact identifier to locate in this file.' },
        after: { type: 'integer', description: 'Lines after the symbol location; default 44.' },
      },
      output,
      async execute(args, exec) {
        return call('read', args, exec);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'repository_expand',
      description:
        'Request a larger reading budget for a specific unresolved question. The host may refuse; continue with the remaining budget if so.',
      parameters: {
        question: {
          type: 'string',
          required: true,
          description: 'The research question that needs more evidence.',
        },
        reason: {
          type: 'string',
          required: true,
          description: 'Why the current evidence is insufficient.',
        },
      },
      output,
      async execute(args, exec) {
        return call('expand', args, exec);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'repository_status',
      description:
        'Show remaining reading budget, elapsed time and evidence accounting for this run.',
      parameters: {},
      output,
      async execute(args, exec) {
        return call('status', args, exec);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'repository_report',
      description:
        'Submit the complete final report. Pass a JSON string with report, answers and stopReason. On acceptance the run ends. If validation issues are returned, fix exactly those fields and resubmit or use repository_repair.',
      parameters: {
        progress: {
          type: 'boolean',
          description:
            'Save a schema-valid draft without ending research; omit for final submission.',
        },
        submission: {
          type: 'string',
          required: true,
          description: 'JSON encoded {report, answers, stopReason}.',
        },
      },
      output,
      async execute(args, exec) {
        return call('report', args, exec);
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'repository_repair',
      description:
        'Patch rejected fields and their dependent answers or handoff references. Pass a JSON array of {path, value}. After fulfilling a missing read, pass [] to revalidate unchanged citations.',
      parameters: {
        patches: {
          type: 'string',
          required: true,
          description: 'JSON encoded array of {path, value} patches.',
        },
      },
      output,
      async execute(args, exec) {
        return call('repair', args, exec);
      },
    }),
  );
}
