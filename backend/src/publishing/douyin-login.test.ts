import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyLogin, isCreatorPage } from './douyin-login.js';

test('登录状态检查只允许可信创作者页面来源', () => {
  assert(isCreatorPage('https://creator.douyin.com/creator-micro/home'));
  for (const url of [
    'https://creator.douyin.com.evil.test/',
    'https://x:y@creator.douyin.com/',
    'http://creator.douyin.com/',
    'about:blank',
  ])
    assert(!isCreatorPage(url));
});

test('需要登录的界面优先于后台控件；缺少登录凭据不被当作未登录或已登录证明', () => {
  assert.equal(classifyLogin(true, true).loginStatus, 'awaiting_login');
  assert.equal(classifyLogin(true, false).loginStatus, 'awaiting_login');
  assert.equal(classifyLogin(false, true).loginStatus, 'logged_in');
  assert.equal(classifyLogin(false, false).loginStatus, 'unverified');
  assert(!('observedAccountId' in classifyLogin(false, true)));
});
