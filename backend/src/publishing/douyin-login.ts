import type { Page } from 'playwright';
import type { BrowserSessionView } from '@multi-agent-ops/shared';

export type LoginObservation = Pick<BrowserSessionView, 'loginStatus' | 'message'>;
export const DOUYIN_CREATOR_URL = 'https://creator.douyin.com/creator-micro/home';

export function isCreatorPage(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === 'https://creator.douyin.com' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function classifyLogin(
  loginVisible: boolean,
  authenticatedControlsVisible: boolean,
): LoginObservation {
  if (loginVisible)
    return {
      loginStatus: 'awaiting_login',
      message: '当前未登录或需要重新验证，请在专用浏览器完成登录后再次检查。',
    };
  if (authenticatedControlsVisible)
    return {
      loginStatus: 'logged_in',
      message: '本次检查确认已进入登录后的创作者工作台。后续发布使用专用浏览器当前登录的账号。',
    };
  return {
    loginStatus: 'unverified',
    message: '暂时无法确认登录状态，请等待页面加载完成或处理浏览器中的验证后重试。',
  };
}

async function visible(locator: ReturnType<Page['locator']>): Promise<boolean> {
  const count = await locator.count();
  for (let index = 0; index < Math.min(count, 8); index++)
    if (await locator.nth(index).isVisible()) return true;
  return false;
}

/** Login-only: read visible workbench/login controls, never an account ID or credentials. */
export async function observeDouyinLogin(page: Page): Promise<LoginObservation> {
  if (page.isClosed() || !isCreatorPage(page.url()))
    return {
      loginStatus: 'unavailable',
      message: '请在专用窗口打开抖音创作者页面后重新检查登录。',
    };
  const initialUrl = page.url();
  const loginVisible =
    /\/(?:login|passport)(?:\/|$)/.test(new URL(initialUrl).pathname) ||
    (await visible(page.getByRole('button', { name: /^(登录|立即登录|扫码登录|登录\/注册)$/ }))) ||
    (await visible(page.getByRole('dialog').getByText(/^(扫码登录|验证码登录|登录抖音)$/)));
  const navigation = page.locator('nav, aside, [role="navigation"], [role="menu"]');
  const homeVisible = await visible(navigation.getByText('首页', { exact: true }));
  const managementVisible = await visible(
    navigation.getByText(/^(内容管理|作品管理|作品发布|发布作品|发布视频|发布图文)$/),
  );
  const logoutVisible =
    (await visible(page.getByRole('button', { name: '退出登录', exact: true }))) ||
    (await visible(page.getByRole('menuitem', { name: '退出登录', exact: true })));
  const protectedPage = new URL(initialUrl).pathname.startsWith('/creator-micro/');
  const publicLandingVisible =
    (await visible(page.getByText('抖音创作者的一站式创作与服务平台', { exact: true }))) &&
    (await visible(page.getByText('高效创作投稿及运营', { exact: true })));
  if (page.isClosed() || page.url() !== initialUrl)
    return {
      loginStatus: 'unverified',
      message: '页面在检查期间发生跳转，请加载完成后重新检查。',
    };
  const authenticatedControlsVisible =
    protectedPage && ((homeVisible && managementVisible) || logoutVisible);
  return classifyLogin(
    loginVisible || (publicLandingVisible && !authenticatedControlsVisible),
    authenticatedControlsVisible,
  );
}
