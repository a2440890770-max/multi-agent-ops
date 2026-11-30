/** Derive benchmark metrics from host acceptance and durable diagnostics. No model calls. */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const root = resolve(process.argv[2]);
const input = JSON.parse(await readFile(join(root, 'results.json'), 'utf8'));
const results = [];
for (const original of input.results) {
  const reportRoot = join(root, original.label, 'repository-reports');
  const [directory] = await readdir(reportRoot);
  const diagnostics = JSON.parse(
    await readFile(join(reportRoot, directory, 'diagnostics.json'), 'utf8'),
  );
  const accepted = diagnostics.outcome === 'completed';
  const report = accepted
    ? JSON.parse(await readFile(join(reportRoot, directory, 'report.json'), 'utf8'))
    : null;
  const answers = diagnostics.candidate?.answers || [];
  const core = input.protocol.request.questions.filter((q) => q.severity === 'core');
  const modelUsage = original.metadata?.modelUsage || [];
  results.push({
    ...original,
    ...(accepted && !original.accepted
      ? {
          postprocessingError: original.error,
          acceptanceSource:
            'durable host diagnostics and validated report, independent of benchmark postprocessing',
        }
      : {}),
    accepted,
    validTreatment:
      original.variant === 'A'
        ? diagnostics.graphify.status === 'disabled'
        : diagnostics.graphify.status === 'loaded' && diagnostics.graphify.queries > 0,
    answers,
    coreAnswered: core.filter((q) =>
      answers.some((a) => a.questionId === q.id && a.gap === null && a.findingIndexes.length),
    ).length,
    coreQuestions: core.length,
    readingBudget: report?.reading_budget || diagnostics.budget?.usage,
    findings: report?.findings.length || 0,
    verifiedFindings: report?.findings.filter((f) => f.status === 'verified').length || 0,
    inputTokens: modelUsage.reduce((sum, u) => sum + u.inputTokens, 0),
    outputTokens: modelUsage.reduce((sum, u) => sum + u.outputTokens, 0),
    graphify: diagnostics.graphify,
  });
}
await writeFile(
  join(root, 'audited-results.json'),
  JSON.stringify({ protocol: input.protocol, results }, null, 2),
);
console.log(
  JSON.stringify(
    results.map(
      ({
        label,
        accepted,
        validTreatment,
        durationMs,
        coreAnswered,
        coreQuestions,
        inputTokens,
        outputTokens,
        readingBudget,
        graphify,
        metadata,
      }) => ({
        label,
        accepted,
        validTreatment,
        durationMs,
        coreAnswered,
        coreQuestions,
        inputTokens,
        outputTokens,
        sourceOutputTokens: readingBudget.estimatedTokens ?? readingBudget.tokens,
        sourceFiles: readingBudget.filesRead ?? readingBudget.files,
        sourceLines: readingBudget.linesReturned ?? readingBudget.lines,
        modelRequests: metadata?.turns,
        toolCalls: metadata?.structuredToolCalls,
        graphify: {
          status: graphify.status,
          buildMs: graphify.durationMs,
          queries: graphify.queries,
          cacheHit: graphify.cacheHit,
        },
      }),
    ),
    null,
    2,
  ),
);
