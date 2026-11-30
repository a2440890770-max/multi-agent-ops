import assert from 'node:assert/strict';
import { before, beforeEach, after, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { createApp } from '../backend/src/app.ts';
import { AuthService } from '../backend/src/auth.ts';
import { createBusinessDatabase } from '../backend/src/database.ts';
import { hashPassword } from '../backend/src/password.ts';
import { TaskService } from '../backend/src/task-service.ts';
import { BrowserSessionService } from '../backend/src/publishing/browser-session-service.ts';
import { DatabaseBrowserSessionStore } from '../backend/src/publishing/browser-session-store.ts';
import { readPublisherBrowserConfig } from '../backend/src/publishing/browser-config.ts';
import { PublisherBrowserManager } from '../backend/src/publishing/browser-manager.ts';
import { runMigrations } from './migrations.mjs';

// Only creates/migrates a disposable database; real Chromium uses local fixtures, never platform data.
const file = new URL('../.env', import.meta.url);
const env = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
const explicit = process.env.BROWSER_SESSION_TEST_ADMIN_URL ?? process.env.TASK_TEST_DATABASE_URL;
const adminUrl = explicit
  ? new URL(explicit)
  : new URL(`postgresql://127.0.0.1:${env.POSTGRES_PORT || '5432'}/postgres`);
if (!['127.0.0.1', 'localhost'].includes(adminUrl.hostname))
  throw new Error('浏览器会话测试仅接受本机 PostgreSQL。');
if (!explicit) {
  if (!env.POSTGRES_USER || !env.POSTGRES_PASSWORD) throw new Error('缺少本机测试数据库配置。');
  adminUrl.username = env.POSTGRES_USER;
  adminUrl.password = env.POSTGRES_PASSWORD;
}
const suffix = randomBytes(6).toString('hex'),
  dbName = `browser_session_test_${suffix}`,
  roleName = `browser_session_app_${suffix}`;
const admin = new pg.Client({ connectionString: adminUrl.href, connectionTimeoutMillis: 5000 });
const origin = 'http://127.0.0.1:5173',
  password = 'synthetic-browser-session-password';
let client,
  business,
  app,
  service,
  teamId,
  accountId,
  actor,
  adminIdentity,
  operatorIdentity,
  storedHash;
let dbCreated = false,
  roleCreated = false,
  opens = 0,
  closes = 0,
  checks = 0;
let loggedIn = true;

before(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`);
  dbCreated = true;
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  client = new pg.Client({ connectionString: url.href });
  await client.connect();
  await runMigrations(client, 'migrate');
  const rolePassword = randomBytes(24).toString('hex');
  await admin.query(
    `CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${rolePassword}'`,
  );
  roleCreated = true;
  await client.query(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
  await client.query(
    `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`,
  );
  url.username = roleName;
  url.password = rolePassword;
  business = createBusinessDatabase(url.href);
  storedHash = await hashPassword(password);
});
async function login(name) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin, 'idempotency-key': randomUUID() },
    payload: { login: name, password },
  });
  assert.equal(response.statusCode, 200, response.body);
  return {
    cookie: response.headers['set-cookie'].split(';')[0],
    'x-csrf-token': response.json().data.csrfToken,
  };
}
beforeEach(async () => {
  await service?.shutdown();
  await app?.close();
  await client.query('TRUNCATE teams,idempotency_records CASCADE');
  teamId = (await client.query("INSERT INTO teams(name) VALUES ('browser synthetic') RETURNING id"))
    .rows[0].id;
  for (const role of ['admin', 'operator'])
    await client.query(
      'INSERT INTO members(team_id,login,password_hash,display_name,role) VALUES ($1,$2,$3,$4,$5)',
      [teamId, `browser.${role}`, storedHash, role, role],
    );
  actor = (await client.query("SELECT id FROM members WHERE login='browser.admin'")).rows[0].id;
  accountId = (
    await client.query(
      "INSERT INTO accounts(team_id,platform,platform_account_id,display_name,registration_version,registered_by,registered_at) VALUES ($1,'douyin','fixture_owner','合成账号',1,$2,now()) RETURNING id",
      [teamId, actor],
    )
  ).rows[0].id;
  opens = 0;
  closes = 0;
  checks = 0;
  loggedIn = true;
  service = new BrowserSessionService(
    new DatabaseBrowserSessionStore(business.db),
    readPublisherBrowserConfig({}),
    () => {
      let state = 'closed',
        pageClosed = false;
      const page = Object.assign(new EventEmitter(), {
        isClosed: () => pageClosed,
        goto: async () => {},
        bringToFront: async () => {},
        mainFrame: () => null,
      });
      return {
        async open() {
          opens++;
          state = 'open';
          return page;
        },
        async close() {
          closes++;
          state = 'closed';
          pageClosed = true;
        },
        status: () => ({
          state,
          browser: 'chromium',
          headless: false,
          loginStatus: 'unverified',
          error: null,
        }),
      };
    },
    async () => {
      checks++;
      return {
        loginStatus: loggedIn ? 'logged_in' : 'awaiting_login',
        message: loggedIn ? 'Logged in' : 'Login required',
      };
    },
  );
  app = createApp({
    logging: false,
    auth: new AuthService(business.db, {
      secret: randomBytes(32),
      trustedOrigins: [origin],
      secureCookie: false,
    }),
    tasks: new TaskService(business.db),
    browserSessions: service,
    checkDatabase: async () => ({ status: 'ready', database: 'connected' }),
    checkAgent: async () => {
      throw new Error('No Agent calls');
    },
  });
  adminIdentity = await login('browser.admin');
  operatorIdentity = await login('browser.operator');
});
after(async () => {
  await service?.shutdown();
  await app?.close();
  await business?.close();
  await client?.end();
  if (dbCreated) await admin.query(`DROP DATABASE "${dbName}"`);
  if (roleCreated) await admin.query(`DROP ROLE "${roleName}"`);
  await admin.end();
});
const base = () => `/api/v1/accounts/${accountId}/browser-session`;
async function command(action, sessionId, options = {}) {
  return app.inject({
    method: 'POST',
    url: `${base()}/${action}`,
    headers: { origin, ...operatorIdentity, 'idempotency-key': randomUUID(), ...options.headers },
    payload: { expectedRegistrationVersion: 1, expectedSessionId: sessionId, ...options.body },
  });
}

test('真实认证的运营人员可以打开/核验/关闭既有账号，但不能更改账号登记', async () => {
  const initial = await app.inject({ url: base(), headers: operatorIdentity });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().data.loginStatus, 'unverified');
  const opened = await command('open', null);
  assert.equal(opened.statusCode, 202, opened.body);
  const id = opened.json().data.sessionId;
  const checked = await command('check', id);
  assert.equal(checked.statusCode, 202, checked.body);
  assert.equal(checked.json().data.loginStatus, 'logged_in');
  loggedIn = false;
  const mismatch = await command('check', id);
  assert.equal(mismatch.json().data.loginStatus, 'awaiting_login');
  const forbidden = await app.inject({
    method: 'PUT',
    url: '/api/v1/account-registration',
    headers: { origin, ...operatorIdentity, 'idempotency-key': randomUUID() },
    payload: {},
  });
  assert.equal(forbidden.statusCode, 403);
  const closed = await command('close', id);
  assert.equal(closed.statusCode, 202);
  assert.equal(closed.json().data.browserState, 'closed');
  assert.equal(opens, 1);
  assert.equal(checks, 2);
  const audit = await client.query(
    "SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'browser_session.%'",
  );
  assert.equal(audit.rows[0].n, 8);
  assert.doesNotMatch(
    opened.body + checked.body,
    /profileDir|dataDir|cookie|credential|browser-owner/,
  );
});
test('未登录、错误 CSRF、外部 Origin 和任意 URL/脚本字段不能调用浏览器', async () => {
  assert.equal(
    (await app.inject({ method: 'POST', url: `${base()}/open`, payload: {} })).statusCode,
    401,
  );
  assert.equal(
    (await command('open', null, { headers: { 'x-csrf-token': 'wrong' } })).statusCode,
    403,
  );
  assert.equal(
    (await command('open', null, { headers: { origin: 'https://evil.test' } })).statusCode,
    403,
  );
  assert.equal(
    (await command('open', null, { body: { url: 'https://evil.test', script: 'arbitrary' } }))
      .statusCode,
    400,
  );
  assert.equal(opens, 0);
});
test('跨团队账号读取返回404；管理员也不能绕过归属', async () => {
  const foreignTeam = (
    await client.query("INSERT INTO teams(name) VALUES ('foreign synthetic') RETURNING id")
  ).rows[0].id;
  const foreignAccount = (
    await client.query(
      "INSERT INTO accounts(team_id,platform,platform_account_id,display_name,registration_version) VALUES ($1,'douyin','foreign','foreign',1) RETURNING id",
      [foreignTeam],
    )
  ).rows[0].id;
  const response = await app.inject({
    url: `/api/v1/accounts/${foreignAccount}/browser-session`,
    headers: adminIdentity,
  });
  assert.equal(response.statusCode, 404);
  assert.equal(opens, 0);
});
test('并发重复请求只启动一次，同键不同正文拒绝；旧关闭重放不影响新会话', async () => {
  const key = randomUUID(),
    options = { headers: { 'idempotency-key': key } };
  const responses = await Promise.all(
    Array.from({ length: 6 }, () => command('open', null, options)),
  );
  for (const response of responses) assert.equal(response.statusCode, 202, response.body);
  assert.equal(opens, 1);
  assert.equal(responses.filter((r) => r.json().meta.replayed).length, 5);
  const id = responses[0].json().data.sessionId;
  assert.equal((await command('open', id, options)).statusCode, 409);
  const closeKey = randomUUID();
  await command('close', id, { headers: { 'idempotency-key': closeKey } });
  const fresh = await command('open', null);
  const closeCount = closes;
  assert.notEqual(fresh.json().data.sessionId, id);
  const replay = await command('close', id, { headers: { 'idempotency-key': closeKey } });
  assert.equal(replay.statusCode, 202);
  assert.equal(replay.json().meta.replayed, true);
  assert.equal(closes, closeCount);
});
test('登记版本变化使旧结果失效，旧登记请求不能核验新账号', async () => {
  const opened = await command('open', null),
    id = opened.json().data.sessionId;
  await command('check', id);
  await client.query('UPDATE accounts SET registration_version=2 WHERE id=$1', [accountId]);
  const fresh = await app.inject({ url: base(), headers: operatorIdentity });
  assert.equal(fresh.json().data.loginStatus, 'unverified');
  assert.equal(fresh.json().data.bindingMatches, false);
  const rejected = await command('check', id);
  assert.equal(rejected.statusCode, 409);
});

test('真实HTTP鉴权和数据库通过实际 Chromium 完成打开、登录状态识别和关闭（平台页面为本地夹具）', async () => {
  await service.shutdown();
  await app.close();
  const dataDir = await mkdtemp(join(tmpdir(), 'publisher-session-http-'));
  service = new BrowserSessionService(
    new DatabaseBrowserSessionStore(business.db),
    readPublisherBrowserConfig({
      PUBLISHER_BROWSER_DATA_DIR: dataDir,
      PUBLISHER_BROWSER_HEADLESS: '1',
    }),
    (config) => {
      const browser = new PublisherBrowserManager(config);
      return {
        async open() {
          const page = await browser.open();
          await page.context().route('https://creator.douyin.com/**', (route) =>
            route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: '<aside><a href="/creator-micro/home">首页</a><a href="/creator-micro/content/manage">作品管理</a></aside>',
            }),
          );
          return page;
        },
        close: () => browser.close(),
        status: () => browser.status(),
      };
    },
  );
  app = createApp({
    logging: false,
    auth: new AuthService(business.db, {
      secret: randomBytes(32),
      trustedOrigins: [origin],
      secureCookie: false,
    }),
    browserSessions: service,
    checkDatabase: async () => ({ status: 'ready', database: 'connected' }),
    checkAgent: async () => {
      throw new Error('No Agent calls');
    },
  });
  try {
    operatorIdentity = await login('browser.operator');
    const opened = await command('open', null);
    assert.equal(opened.statusCode, 202, opened.body);
    assert.equal(opened.json().data.browserState, 'open');
    const checked = await command('check', opened.json().data.sessionId);
    assert.equal(checked.statusCode, 202, checked.body);
    assert.equal(checked.json().data.loginStatus, 'logged_in');
    assert.equal(checked.json().data.observedAccountId, null);
    const closed = await command('close', opened.json().data.sessionId);
    assert.equal(closed.statusCode, 202, closed.body);
    assert.equal(closed.json().data.browserState, 'closed');
  } finally {
    await service.shutdown();
    await rm(dataDir, { recursive: true, force: true });
  }
});
