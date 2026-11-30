import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisFailure } from './agents/research/analysis-failure.js';
import {
  StructuredOutputValidationError,
  StructuredModelExecutionError,
  type ModelRunMetadata,
} from './structured-model.js';
import {
  RepositoryAnalysisError,
  repositoryScanFailure,
} from './agents/research/repository-diagnostics.js';
const location = {
  stage: 'model' as const,
  materialId: 'material',
  chunkIndex: 1,
  completedChunks: 1,
  totalChunks: 5,
};
const metadata: ModelRunMetadata = {
  model: 'deepseek-v4.1-flash',
  sessionId: null,
  initializedModel: null,
  resultSubtype: 'error_during_execution',
  resultIsError: true,
  apiErrorStatus: 402,
  turns: 1,
  structuredToolCalls: 0,
  sdkReportedModelNames: [],
};
test('分析失败保存模型状态和安全分类，不保存原始错误或密钥', () => {
  const privateError = new Error('private-api-key-and-response');
  const balance = analysisFailure(privateError, location, metadata);
  assert.equal(balance.code, 'MODEL_BALANCE_INSUFFICIENT');
  assert.equal(balance.apiStatus, 402);
  assert.ok(!JSON.stringify(balance).includes('private-api'));
  assert.equal(analysisFailure(new Error('SDK 结构化调用超时'), location).code, 'MODEL_TIMEOUT');
  assert.equal(
    analysisFailure(new Error('PROJECT_ANALYSIS_QUOTE_INVALID'), {
      ...location,
      stage: 'quote_validation',
    }).code,
    'ANALYSIS_QUOTE_INVALID',
  );
  const error = new StructuredOutputValidationError('private-output', {
    hasStructuredOutput: true,
    outputType: 'object',
    errorType: 'schema_validation_failed',
    issues: [{ path: 'observations.0.quote', code: 'too_big' }],
  });
  const invalid = analysisFailure(error, location, {
    ...metadata,
    apiErrorStatus: null,
    resultSubtype: 'error_max_turns',
  });
  assert.equal(invalid.code, 'MODEL_OUTPUT_INVALID');
  assert.equal(invalid.sdkResultSubtype, 'error_max_turns');
  assert.deepEqual(invalid.issues, [{ path: 'observations.0.quote', code: 'too_big' }]);
});

test('仓库报告失败保留字段诊断和追踪位置，不将最后一次模型 success 当成报告状态', () => {
  const error = new RepositoryAnalysisError({
    reason: 'report_invalid',
    message: '证据包含未读取行。',
    diagnosticKey: `repository-reports/${'a'.repeat(64)}/diagnostics.json`,
    turns: 4,
    reportAttempts: 3,
    readFailures: 1,
    issues: [
      {
        path: 'report.findings.0.evidence',
        code: 'unread_evidence',
        message: '证据包含未读取行。',
      },
    ],
  });
  const result = analysisFailure(error, location, {
    ...metadata,
    apiErrorStatus: null,
    resultSubtype: 'success',
  });
  assert.equal(result.code, 'REPOSITORY_REPORT_INVALID');
  assert.equal(result.stage, 'result_validation');
  assert.equal(result.sdkResultSubtype, null);
  assert.equal(result.repository!.reportAttempts, 3);
  assert.equal(result.issues[0]!.path, 'report.findings.0.evidence');
});

test('SDK 轮次耗尽属于执行失败，不伪装成字段校验失败', () => {
  const failure = analysisFailure(new StructuredModelExecutionError('error_max_turns'), location, {
    ...metadata,
    apiErrorStatus: null,
    resultSubtype: 'error_max_turns',
  });
  assert.equal(failure.code, 'ANALYSIS_CALL_FAILED');
  assert.equal(failure.sdkResultSubtype, 'error_max_turns');
  assert.deepEqual(failure.issues, []);
});

test('扫描错误保留安全原因与进程状态，不误报模型或报告失败', () => {
  const scanFailure = repositoryScanFailure(
    {
      code: 1,
      stderr: 'Failed to connect to 127.0.0.1 port 19001 after 0 ms: private-password',
    },
    { https_proxy: 'http://user:private-password@127.0.0.1:19001' },
  );
  const result = analysisFailure(
    new RepositoryAnalysisError({
      reason: 'scan_failed',
      message: scanFailure.message,
      diagnosticKey: `repository-reports/${'b'.repeat(64)}/diagnostics.json`,
      turns: 0,
      reportAttempts: 0,
      readFailures: 0,
      issues: [],
      scanFailure,
    }),
    location,
    metadata,
  );
  assert.equal(result.stage, 'repository_scan');
  assert.equal(result.code, 'REPOSITORY_SCAN_FAILED');
  assert.equal(result.apiStatus, null);
  assert.equal(result.repository!.scanFailure!.code, 'REPOSITORY_PROXY_CONNECTION_FAILED');
  assert.equal(result.repository!.scanFailure!.exitCode, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-password/);
  assert.equal(
    repositoryScanFailure(
      { stderr: 'Could not resolve host: github.com' },
      {
        HTTPS_PROXY: 'http://proxy.invalid:8080',
      },
    ).code,
    'REPOSITORY_NETWORK_FAILED',
  );
  assert.equal(
    repositoryScanFailure({ stderr: 'Command failed: git clone\nfatal: authentication failed' }, {})
      .code,
    'REPOSITORY_CLONE_FAILED',
  );
  const timedOut = repositoryScanFailure(
    { code: 1, stderr: '[repo-scan] spawnSync git ETIMEDOUT' },
    {},
  );
  assert.equal(timedOut.code, 'REPOSITORY_SCAN_TIMEOUT');
  assert.equal(timedOut.processCode, 'ETIMEDOUT');
  assert.equal(
    repositoryScanFailure({ killed: true, signal: 'SIGTERM' }, {}).code,
    'REPOSITORY_SCAN_TIMEOUT',
  );
  assert.deepEqual(repositoryScanFailure({ code: 'ENOENT', signal: null }, {}), {
    code: 'REPOSITORY_SCAN_FAILED',
    message: '仓库扫描脚本执行失败，请检查 Git、Node 和文件访问环境。',
    exitCode: null,
    processCode: 'ENOENT',
    signal: null,
  });
});
