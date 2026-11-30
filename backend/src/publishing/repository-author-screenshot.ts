/// <reference lib="dom" />

import { chromium } from 'playwright';
import sharp from 'sharp';

const profileOrigins = new Set([
  'https://github.com',
  'https://github.githubassets.com',
  'https://avatars.githubusercontent.com',
]);
const profileResources = new Set(['document', 'stylesheet', 'image', 'font']);
const avatarSelector = 'header.pagehead img.avatar, main img.avatar';
const white = '#ffffff';
const captureWidth = 1280;
const captureRatio = 4 / 3;

export async function screenshotRepositoryAuthor(repositoryUrl: string) {
  const repo = new URL(repositoryUrl);
  const slug = /^\/([a-z\d](?:[a-z\d-]{0,38}))\/[\w.-]+\/?$/i.exec(repo.pathname);
  if (repo.origin !== 'https://github.com' || repo.username || repo.password || !slug) return;
  const login = slug[1]!;
  const profileUrl = `https://github.com/${login}`;
  const proxyUrl = process.env.AGENT_EGRESS_PROXY?.trim();
  const proxy = proxyUrl ? new URL(proxyUrl) : undefined;
  const deadline = AbortSignal.timeout(14_000);
  const browser = await chromium.launch({
    headless: true,
    timeout: 8_000,
    ...(proxy && {
      proxy: {
        server: `${proxy.protocol}//${proxy.host}`,
        ...(proxy.username && { username: decodeURIComponent(proxy.username) }),
        ...(proxy.password && { password: decodeURIComponent(proxy.password) }),
      },
    }),
  });
  const closeBrowser = () => browser.close().catch(() => undefined);
  const onTimeout = () => void closeBrowser();
  deadline.addEventListener('abort', onTimeout, { once: true });
  try {
    deadline.throwIfAborted();
    const page = await browser.newPage({
      viewport: { width: 1280, height: 1000 },
      deviceScaleFactor: 3,
      colorScheme: 'light',
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    await page.route('**/*', (route) => {
      const request = route.request();
      return profileOrigins.has(new URL(request.url()).origin) &&
        profileResources.has(request.resourceType())
        ? route.continue()
        : route.abort();
    });
    const response = await page.goto(profileUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 11_000,
    });
    if (!response?.ok()) {
      throw new Error(`GitHub 作者资料页返回 ${response?.status() ?? '无响应'}`);
    }
    if (page.url().toLowerCase().replace(/\/$/, '') !== profileUrl.toLowerCase()) {
      throw new Error(`GitHub 作者资料页跳转到 ${page.url()}`);
    }
    const canonical = await page.evaluate(
      () => document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? '',
    );
    if (!canonical || canonical.toLowerCase().replace(/\/$/, '') !== profileUrl.toLowerCase()) {
      throw new Error('GitHub 作者资料页缺少匹配的 canonical 链接');
    }
    try {
      await page.waitForFunction(
        (selector) =>
          Array.from(document.querySelectorAll<HTMLImageElement>(selector)).some(
            (image) =>
              image.complete &&
              image.naturalWidth > 0 &&
              image.currentSrc.startsWith('https://avatars.githubusercontent.com/'),
          ),
        avatarSelector,
        { timeout: 4_000 },
      );
    } catch {
      throw new Error('GitHub 作者资料页未加载出头像');
    }
    const clip = await page.evaluate(
      ({ selector, width, ratio }) => {
        const avatars = Array.from(document.querySelectorAll<HTMLImageElement>(selector));
        const avatar = avatars.find(
          (image) =>
            image.complete &&
            image.naturalWidth > 0 &&
            image.currentSrc.startsWith('https://avatars.githubusercontent.com/'),
        );
        const heading =
          document.querySelector<HTMLElement>('header.pagehead h1') ??
          document.querySelector<HTMLElement>('main h1');
        if (!avatar || !heading?.textContent?.trim()) return null;
        const head = document.querySelector('header.pagehead')?.getBoundingClientRect();
        const top = Math.max(0, Math.floor(head?.top ?? avatar.getBoundingClientRect().top - 16));
        const pageWidth = Math.min(width, document.documentElement.clientWidth);
        return { x: 0, y: top, width: pageWidth, height: Math.round(pageWidth * ratio) };
      },
      { selector: avatarSelector, width: captureWidth, ratio: captureRatio },
    );
    if (!clip) throw new Error('GitHub 作者资料页缺少头像或名称');
    const screenshot = await page.screenshot({
      clip,
      fullPage: true,
      animations: 'disabled',
      timeout: 3_000,
      style:
        '.UnderlineNav, .position-sticky.width-full.border-bottom:has(.UnderlineNav) { visibility: hidden; } ' +
        'header.pagehead li:has(a[href^="mailto:"]) { display: none; }',
    });
    const bytes = await sharp(screenshot)
      .resize(1008, 1344, { fit: 'cover' })
      .extend({ top: 48, bottom: 48, left: 36, right: 36, background: white })
      .png()
      .toBuffer();
    return { bytes, name: `GitHub 作者资料 - ${login}.png` };
  } finally {
    deadline.removeEventListener('abort', onTimeout);
    await closeBrowser();
  }
}
