import type { Locator, Page } from 'playwright';
import sharp from 'sharp';
import type { BrowserPublicationPayload } from '@multi-agent-ops/shared';
import { observeDouyinLogin, isCreatorPage } from './douyin-login.js';

export class PublicationPageError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export type PublicationFiles = { name: string; mimeType: string; buffer: Buffer }[];
// Draft presence includes the real div.img-Sb1Kaq wrappers. Actual counting and
// comparison below use their visible loaded img children, never this raw count.
export const DOUYIN_IMAGE_THUMB_SELECTOR =
  '[data-publication-image], .container-raAAWv .img-Sb1Kaq, [class*="image-item"] img, [class*="imageItem"] img';
const IMAGE_PREVIEW_SELECTOR =
  'img[data-publication-image], [data-publication-image] img, .container-raAAWv img.img-Sb1Kaq, .container-raAAWv .img-Sb1Kaq img, [class*="image-item"] img, [class*="imageItem"] img';
type ImageState = {
  source: string;
  ready: boolean;
  width: number;
  height: number;
  fit: string;
  position: string;
};
type EditorNode = {
  tagName: string;
  value: string;
  innerText: string;
  textContent: string | null;
  matches(selector: string): boolean;
  querySelectorAll(selector: string): EditorNode[];
  cloneNode(deep: boolean): EditorNode;
  remove(): void;
  replaceWith(text: string): void;
};
export type PublicationObservation = {
  status: 'processing' | 'published' | 'failed' | 'unknown';
  message: string;
  url: string | null;
  postId: string | null;
};
export interface PublicationPageAdapter {
  prepare(
    page: Page,
    payload: BrowserPublicationPayload,
    files: PublicationFiles,
    active: () => Promise<void>,
  ): Promise<void>;
  verify(page: Page, payload: BrowserPublicationPayload, files: PublicationFiles): Promise<void>;
  submit(page: Page): Promise<string | null>;
  observe(
    page: Page,
    payload: BrowserPublicationPayload,
    postId: string | null,
    files: PublicationFiles,
  ): Promise<PublicationObservation>;
}
async function single(locator: Locator, message: string) {
  const visible: Locator[] = [];
  for (let i = 0; i < (await locator.count()); i++)
    if (await locator.nth(i).isVisible()) visible.push(locator.nth(i));
  if (visible.length !== 1) throw new PublicationPageError('PAGE_ADAPTER_CHANGED', message);
  return visible[0]!;
}
async function pixels(bytes: Buffer) {
  return sharp(bytes)
    .rotate()
    .flatten({ background: '#fff' })
    .resize(32, 32, { fit: 'fill' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer();
}
async function imageRendering(locator: Locator) {
  return locator.evaluate((node) => {
    const element = node as unknown as {
      ownerDocument: {
        defaultView: {
          getComputedStyle(node: unknown): { objectFit: string; objectPosition: string };
        };
      };
    };
    const style = element.ownerDocument.defaultView.getComputedStyle(element);
    return { fit: style.objectFit, position: style.objectPosition };
  });
}
async function similar(
  original: Buffer,
  thumb: Buffer,
  rendering: Pick<ImageState, 'fit' | 'position'>,
) {
  let reference = original;
  if (rendering.fit === 'cover' || rendering.fit === 'contain') {
    if (rendering.position !== '50% 50%')
      throw new PublicationPageError(
        'IMAGE_RENDERING_UNVERIFIED',
        '图片预览不是居中显示，无法核对裁剪结果，已停止。',
      );
    const { width, height } = await sharp(thumb).metadata();
    reference = await sharp(original)
      .rotate()
      .resize(width!, height!, {
        fit: rendering.fit,
        position: 'centre',
        background: '#fff',
      })
      .png()
      .toBuffer();
  } else if (rendering.fit !== 'fill') {
    throw new PublicationPageError(
      'IMAGE_RENDERING_UNVERIFIED',
      '图片预览显示方式发生变化，已停止。',
    );
  }
  const a = await pixels(reference),
    b = await pixels(thumb);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference += Math.abs(a[i]! - b[i]!);
  return difference / a.length < 18;
}
/** Visible DOM only. Unknown controls, thumbnail ordering or visibility block submission. */
export class DouyinPageAdapter implements PublicationPageAdapter {
  constructor(
    private readonly fixtureOrigin?: string,
    private readonly editorTimeoutMs = 15000,
    private readonly imageTimeoutMs = 15000,
  ) {
    if (fixtureOrigin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(fixtureOrigin))
      throw new Error('测试来源仅限回环');
  }
  private trusted(page: Page) {
    return this.fixtureOrigin
      ? new URL(page.url()).origin === this.fixtureOrigin
      : isCreatorPage(page.url());
  }
  private async login(page: Page) {
    if (!this.trusted(page))
      throw new PublicationPageError('UNTRUSTED_PAGE', '请在专用浏览器打开抖音创作者页面。');
    const observation = this.fixtureOrigin
      ? {
          loginStatus: (await page.getByText('退出登录', { exact: true }).isVisible())
            ? 'logged_in'
            : 'unverified',
        }
      : await observeDouyinLogin(page);
    if (observation.loginStatus !== 'logged_in')
      throw new PublicationPageError(
        'LOGIN_REQUIRED',
        '请在专用窗口登录或完成安全验证，再点击检查并继续。',
      );
    if (
      await page
        .getByRole('dialog')
        .filter({ hasText: /验证码|安全验证|必填|必须选择/ })
        .count()
    )
      throw new PublicationPageError('USER_ACTION_REQUIRED', '请先处理浏览器中的验证或必填要求。');
  }
  private title(scope: Page | Locator) {
    return scope.locator(
      'input[placeholder*="标题"], textarea[placeholder*="标题"], [data-publication-title]',
    );
  }
  private body(scope: Page | Locator) {
    return scope.locator(
      '[contenteditable="true"][data-slate-editor="true"], .zone-container[contenteditable="true"], [data-publication-body], textarea[placeholder*="作品描述"]',
    );
  }
  private thumbs(page: Page) {
    return page.locator(DOUYIN_IMAGE_THUMB_SELECTOR);
  }
  private imagePreviews(page: Page) {
    return page.locator(IMAGE_PREVIEW_SELECTOR).filter({ visible: true });
  }
  private imageState(page: Page): Promise<ImageState[]> {
    return this.imagePreviews(page).evaluateAll((nodes) =>
      nodes.map((node) => {
        const image = node as unknown as {
          currentSrc: string;
          src: string;
          complete: boolean;
          naturalWidth: number;
          naturalHeight: number;
          getBoundingClientRect(): { width: number; height: number };
          ownerDocument: {
            defaultView: {
              getComputedStyle(node: unknown): { objectFit: string; objectPosition: string };
            };
          };
        };
        const box = image.getBoundingClientRect(),
          style = image.ownerDocument.defaultView.getComputedStyle(image);
        return {
          source: image.currentSrc || image.src,
          ready: image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
          width: box.width,
          height: box.height,
          fit: style.objectFit,
          position: style.objectPosition,
        };
      }),
    );
  }
  private imageDiagnostic(expected: number, states: ImageState[], phase: string) {
    return `阶段：${phase}；预期 ${expected} 张，识别到 ${states.length} 张，已加载 ${states.filter((s) => s.ready).length} 张`;
  }
  private async waitImages(
    page: Page,
    expected: number,
    deadline: number,
    phase: string,
    active: () => Promise<void>,
  ) {
    let stableSince = Date.now(),
      previous = '';
    for (;;) {
      await active();
      if (!this.trusted(page))
        throw new PublicationPageError('UNTRUSTED_PAGE', '图片检查期间页面来源已变化，已停止。');
      const states = await this.imageState(page),
        signature = JSON.stringify(states);
      if (signature !== previous || states.length !== expected || states.some((s) => !s.ready)) {
        previous = signature;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= 300) return { states, signature };
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const mismatch = states.length !== expected;
        throw new PublicationPageError(
          mismatch ? 'IMAGE_MISMATCH' : 'IMAGE_NOT_READY',
          `${mismatch ? '平台图片数量与冻结素材不一致' : '平台图片预览尚未加载稳定'}（${this.imageDiagnostic(expected, states, phase)}）。等待超时，已阻止提交。`,
        );
      }
      await page.waitForTimeout(Math.min(150, remaining));
    }
  }
  private publish(page: Page) {
    return page.getByRole('button', { name: '发布', exact: true });
  }
  private async editor(page: Page, active: () => Promise<void> = async () => {}) {
    const deadline = Date.now() + this.editorTimeoutMs;
    for (;;) {
      let reason: string;
      await active();
      // The real image editor mounts after upload/navigation. Ignore search fields
      // elsewhere on the creator dashboard once its own editor is present.
      const roots = page.locator('.editor-kit-root-container').filter({ visible: true });
      const rootCount = await roots.count();
      if (rootCount > 1)
        throw new PublicationPageError(
          'PAGE_ADAPTER_CHANGED',
          '检测到多个可见文案编辑区，已停止。',
        );
      const scope = rootCount === 1 ? roots : page;
      const title = this.title(scope).filter({ visible: true });
      const body = this.body(scope).filter({ visible: true });
      const titleCount = await title.count(),
        bodyCount = await body.count();
      if (titleCount > 1 || bodyCount > 1)
        throw new PublicationPageError(
          'PAGE_ADAPTER_CHANGED',
          `检测到 ${titleCount} 个可见标题输入框、${bodyCount} 个可见正文编辑器，无法唯一定位，已停止。`,
        );
      if (titleCount === 1 && bodyCount === 1) {
        if (
          (await title.isEditable({ timeout: 100 }).catch(() => false)) &&
          (await body.isEditable({ timeout: 100 }).catch(() => false))
        )
          return { title, body };
        reason = '标题或正文控件尚不可编辑。';
      } else {
        reason = titleCount === 0 ? '标题输入框尚未出现。' : '正文编辑器尚未出现。';
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0)
        throw new PublicationPageError(
          'EDITOR_NOT_READY',
          `${reason}等待文案编辑区加载超时，请确认专用窗口已进入图文文案编辑页面后继续。`,
        );
      await page.waitForTimeout(Math.min(200, remaining));
    }
  }
  private readBody(body: Locator) {
    return body.evaluate((el) => {
      const element = el as unknown as EditorNode;
      if (element.tagName === 'TEXTAREA') return element.value.replace(/\r\n/g, '\n');
      const lines = element.matches('.zone-container')
        ? element.querySelectorAll(':scope > .ace-line[data-node="true"]')
        : [];
      if (!lines.length) return element.innerText.replace(/\r\n/g, '\n');
      // The ACE editor appends a U+200B caret/Enter sentinel to every line.
      // Read logical lines without changing the live editor or user-authored text.
      return Array.from(lines, (line) => {
        const copy = line.cloneNode(true);
        for (const marker of copy.querySelectorAll('[data-string="true"][data-enter="true"]'))
          if (marker.textContent === '\u200b') marker.remove();
        for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
        return copy.textContent ?? '';
      })
        .join('\n')
        .replace(/\r\n/g, '\n');
    });
  }
  private async fillBody(body: Locator, value: string, active: () => Promise<void>) {
    const ace = await body.evaluate((el) =>
      (el as unknown as EditorNode).matches('.zone-container'),
    );
    if (!ace) {
      await body.fill(value);
      return;
    }
    // A single multiline insertText is rewritten by the real ACE editor
    // (double newlines become "\n*"). Use normal paragraph input instead.
    await body.fill('');
    const lines = value.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      await active();
      if (i) await body.press('Enter');
      if (lines[i]) await body.page().keyboard.insertText(lines[i]!);
    }
  }
  private copyMismatch() {
    return new PublicationPageError(
      'COPY_MISMATCH',
      '平台标题或正文与批准原文不一致，可能超限或被改写；请返回系统修改并重新批准。',
    );
  }
  async prepare(
    page: Page,
    payload: BrowserPublicationPayload,
    files: PublicationFiles,
    active: () => Promise<void>,
  ) {
    await active();
    await this.login(page);
    // Use the observed control or the image-upload route from the public creator shell.
    const onImageEditor = new URL(page.url()).pathname === '/creator-micro/content/post/image';
    const input = page.locator('input[type="file"][accept*="image"]');
    if (!onImageEditor && !(await input.count()) && !(await this.thumbs(page).count())) {
      const entries = page
        .getByRole('link', { name: /^(发布图文|图文发布)$/ })
        .or(page.getByRole('button', { name: /^(发布图文|图文发布)$/ }));
      await active();
      if (!(await entries.count()) && !this.fixtureOrigin)
        await page.goto('https://creator.douyin.com/creator-micro/content/upload?default-tab=3', {
          waitUntil: 'domcontentloaded',
        });
      else
        await (
          await single(entries, '未找到唯一图文发布入口，请在专用窗口进入图文发布页面后继续。')
        ).click();
      await page
        .locator('input[type="file"][accept*="image"]')
        .first()
        .waitFor({ state: 'attached', timeout: 15000 });
    }
    await active();
    await this.login(page);
    if (!onImageEditor && !(await this.thumbs(page).count())) {
      const fileInput = page.locator('input[type="file"][accept*="image"]');
      if ((await fileInput.count()) !== 1)
        throw new PublicationPageError('PAGE_ADAPTER_CHANGED', '图片上传控件不唯一，已停止。');
      await active();
      await fileInput.setInputFiles(files);
      await this.waitImages(page, files.length, Date.now() + 120000, '上传图片', active);
      await page
        .locator('.container-raAAWv .upload-siAAhH')
        .last()
        .waitFor({ state: 'hidden', timeout: 120000 });
    }
    const { title, body } = await this.editor(page, active);
    await this.login(page);
    // Resume only with matching ordered pictures and blank/already exact copy.
    // Never overwrite a user's edits or fill an unrelated draft on recovery.
    await this.verifyImages(page, files, active, '填写文案前');
    await this.login(page);
    const expectedBody = payload.body.replace(/\r\n/g, '\n');
    const empty = (value: string) => /^[\s\u200b\ufeff]*$/.test(value);
    const check = (actual: string, expected: string) => {
      if (actual !== expected && !empty(actual)) throw this.copyMismatch();
    };
    check(await title.inputValue(), payload.title);
    check(await this.readBody(body), expectedBody);
    await active();
    const currentTitle = await title.inputValue();
    check(currentTitle, payload.title);
    if (currentTitle !== payload.title) await title.fill(payload.title);
    await active();
    const currentBody = await this.readBody(body);
    check(currentBody, expectedBody);
    if (currentBody !== expectedBody) await this.fillBody(body, payload.body, active);
    await active();
    await this.verify(page, payload, files);
  }
  async verify(page: Page, payload: BrowserPublicationPayload, files: PublicationFiles) {
    await this.login(page);
    const { title, body } = await this.editor(page);
    const actualTitle = await title.inputValue();
    const actualBody = await this.readBody(body);
    if (
      actualTitle !== payload.title ||
      actualBody.replace(/\r\n/g, '\n') !== payload.body.replace(/\r\n/g, '\n')
    )
      throw this.copyMismatch();
    await this.verifyImages(page, files);
    await this.login(page);
    await this.verifySettings(page);
  }
  private async verifyImages(
    page: Page,
    files: PublicationFiles,
    active: () => Promise<void> = async () => {},
    phase = '平台预览核对',
  ) {
    const deadline = Date.now() + this.imageTimeoutMs;
    for (;;) {
      const before = await this.waitImages(page, files.length, deadline, phase, active);
      const results: boolean[] = [];
      let captureFailed = false;
      for (let i = 0; i < files.length; i++) {
        await active();
        try {
          const thumb = this.imagePreviews(page).nth(i);
          // A complete image may still be decoding. Bound that read as well as the screenshot.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              thumb.evaluate(async (node) => {
                await (node as unknown as { decode(): Promise<void> }).decode();
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error('IMAGE_DECODE_TIMEOUT')),
                  Math.max(1, Math.min(2000, deadline - Date.now())),
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
          const screenshot = await thumb.screenshot({
            scale: 'css',
            timeout: Math.max(1, Math.min(2000, deadline - Date.now())),
          });
          results.push(await similar(files[i]!.buffer, screenshot, before.states[i]!));
        } catch (error) {
          if (error instanceof PublicationPageError) throw error;
          captureFailed = true;
          break;
        }
      }
      await active();
      const after = await this.imageState(page);
      if (JSON.stringify(after) !== before.signature) {
        if (Date.now() < deadline) continue;
        throw new PublicationPageError(
          'IMAGE_NOT_READY',
          `图片核对期间预览持续变化（${this.imageDiagnostic(files.length, after, phase)}），已阻止提交。`,
        );
      }
      if (captureFailed)
        throw new PublicationPageError(
          'IMAGE_NOT_READY',
          `无法读取已加载的图片预览（${this.imageDiagnostic(files.length, after, phase)}），已阻止提交。`,
        );
      const mismatch = results.findIndex((result) => !result);
      if (mismatch >= 0)
        throw new PublicationPageError(
          'IMAGE_ORDER_UNVERIFIED',
          `无法确认第 ${mismatch + 1} 张缩略图与冻结图片对应，已阻止提交。`,
        );
      return;
    }
  }
  private async verifySettings(page: Page) {
    const labels = page
      .locator('label')
      .filter({ hasText: /^\s*(公开|好友可见|仅自己可见|私密)\s*$/ })
      .filter({ visible: true });
    const choices = labels
      .locator('input[type="checkbox"], input[type="radio"]')
      .or(page.getByRole('checkbox', { name: /^(公开|好友可见|仅自己可见|私密)$/ }))
      .or(page.getByRole('radio', { name: /^(公开|好友可见|仅自己可见|私密)$/ }));
    let publicSelected = false;
    if (await choices.count()) {
      let publicCount = 0;
      let selectedCount = 0;
      for (const choice of await choices.all()) {
        const name = await choice.evaluate((el) => {
          const input = el as unknown as {
            labels?: { innerText: string }[];
            getAttribute(name: string): string | null;
          };
          return (input.labels?.[0]?.innerText ?? input.getAttribute('aria-label') ?? '').trim();
        });
        const checked = await choice.isChecked();
        if (checked) selectedCount++;
        if (name === '公开') {
          publicCount++;
          publicSelected = checked;
        }
      }
      publicSelected &&= publicCount === 1 && selectedCount === 1;
    } else {
      const visibility = page
        .locator(
          '[data-publication-visibility], [class*="permission"], [class*="Permission"], [class*="visibility"], [role="combobox"]',
        )
        .filter({ hasText: /公开/ });
      const visible = visibility.filter({ visible: true });
      publicSelected =
        (await visible.count()) === 1 && /^\s*公开\s*$/.test(await visible.innerText());
    }
    if (!publicSelected)
      throw new PublicationPageError(
        'VISIBILITY_UNVERIFIED',
        '无法确认作品可见范围为公开，请检查页面并继续。',
      );
    if (await page.locator('[aria-invalid="true"]').count())
      throw new PublicationPageError(
        'REQUIRED_FIELDS',
        '发布页面存在无效字段或必填要求，请人工核对。',
      );
    const button = await single(this.publish(page), '发布按钮不唯一或不可见。');
    if (!(await button.isEnabled()))
      throw new PublicationPageError(
        'PUBLISH_DISABLED',
        '发布按钮尚不可用，请核对上传进度和平台必填项。',
      );
  }
  async submit(page: Page) {
    await this.login(page);
    const button = await single(this.publish(page), '发布按钮已变化。');
    await button.click({ timeout: 15000 });
    const receipt = page.locator(
      '[data-submitted-work], [role="alert"] a[href*="douyin.com/note/"], [role="alert"] a[href*="douyin.com/video/"]',
    );
    await receipt
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => undefined);
    if ((await receipt.count()) !== 1) return null;
    const href = await receipt.getAttribute('href');
    const url = href ? new URL(href) : null;
    return url?.protocol === 'https:' && ['www.douyin.com', 'douyin.com'].includes(url.hostname)
      ? (url.pathname.match(/^\/(?:note|video)\/(\d+)\/?$/)?.[1] ?? null)
      : null;
  }
  async observe(
    page: Page,
    payload: BrowserPublicationPayload,
    postId: string | null,
    files: PublicationFiles,
  ): Promise<PublicationObservation> {
    await this.login(page);
    if (!postId)
      return {
        status: 'unknown',
        message:
          '提交后未取得可信作品标识，不能把同名历史作品当作本次发布；请核实原作品，系统不会重发。',
        url: null,
        postId: null,
      };
    if (!this.fixtureOrigin) {
      const management = page.getByRole('link', { name: /^(作品管理|内容管理)$/ });
      if ((await management.count()) === 1) {
        const href = await management.getAttribute('href');
        const target = href ? new URL(href, page.url()) : null;
        if (
          target?.origin === 'https://creator.douyin.com' &&
          target.pathname.startsWith('/creator-micro/content/') &&
          page.url() !== target.href
        )
          await page.goto(target.href, { waitUntil: 'domcontentloaded' });
        else if (target && page.url() === target.href)
          await page.reload({ waitUntil: 'domcontentloaded' });
      }
      await this.login(page);
    }
    // A success toast only means acceptance. A uniquely identified visible work is required.
    const cards = page.locator(
      '[data-publication-work], [class*="content-card"], [class*="contentCard"], [class*="work-card"]',
    );
    const matches: Locator[] = [];
    for (let i = 0; i < (await cards.count()); i++) {
      const card = cards.nth(i);
      if (!(await card.isVisible())) continue;
      const title = card.locator('[data-work-title], [class*="title"]');
      if ((await title.count()) !== 1 || (await title.innerText()) !== payload.title) continue;
      const links = card.locator('a[href*="douyin.com/note/"],a[href*="douyin.com/video/"]');
      if ((await links.count()) !== 1) continue;
      const href = await links.getAttribute('href');
      const candidate = href ? URL.parse(href) : null;
      if (
        candidate?.protocol !== 'https:' ||
        !['douyin.com', 'www.douyin.com'].includes(candidate.hostname) ||
        candidate.pathname.match(/^\/(?:note|video)\/(\d+)\/?$/)?.[1] !== postId
      )
        continue;
      matches.push(card);
    }
    if (matches.length !== 1)
      return {
        status: 'unknown',
        message: '尚未找到可唯一对应本次发布的作品。上传成功或提交提示不代表公开发布成功。',
        url: null,
        postId,
      };
    const card = matches[0]!,
      text = await card.innerText();
    const href = await card
      .locator('a[href*="douyin.com/note/"],a[href*="douyin.com/video/"]')
      .getAttribute('href');
    const url = href ? new URL(href) : null;
    const match = url?.pathname.match(/^\/(?:note|video)\/(\d+)\/?$/);
    if (
      !url ||
      url.protocol !== 'https:' ||
      !['douyin.com', 'www.douyin.com'].includes(url.hostname) ||
      !match
    )
      return { status: 'unknown', message: '作品链接无法确认。', url: null, postId };
    const id = match[1]!;
    if (/未通过|审核不通过|发布失败|已删除/.test(text))
      return {
        status: 'failed',
        message: '平台明确显示作品未通过或发布失败。',
        url: url.href,
        postId: id,
      };
    if (/审核中|处理中|发布中/.test(text))
      return {
        status: 'processing',
        message: '平台已接收，正在处理或审核。',
        url: url.href,
        postId: id,
      };
    const body = card.locator('[data-work-body]');
    const images = card.locator('[data-work-image]');
    if (
      /已发布/.test(text) &&
      /公开/.test(text) &&
      (await body.count()) === 1 &&
      (await body.innerText()) === payload.body &&
      (await images.count()) === payload.assets.length
    ) {
      for (let i = 0; i < files.length; i++)
        if (
          !(await similar(
            files[i]!.buffer,
            await images.nth(i).screenshot({ scale: 'css' }),
            await imageRendering(images.nth(i)),
          ))
        )
          return {
            status: 'unknown',
            message: '作品图片顺序无法完整核实，请人工检查。',
            url: url.href,
            postId: id,
          };
      return {
        status: 'published',
        message: '已核实作品链接、完整文案、有序图片及公开状态。',
        url: url.href,
        postId: id,
      };
    }
    return {
      status: 'unknown',
      message: '已找到作品，但无法完整确认公开状态及内容，请人工核实；不会自动重发。',
      url: url.href,
      postId: id,
    };
  }
}
