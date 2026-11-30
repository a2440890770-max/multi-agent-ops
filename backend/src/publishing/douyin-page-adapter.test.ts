import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright';
import sharp from 'sharp';
import type { BrowserPublicationPayload } from '@multi-agent-ops/shared';
import { DouyinPageAdapter, PublicationPageError } from './douyin-page-adapter.js';

async function aceEditor(page: import('playwright').Page, initial = '') {
  await page.locator('[data-publication-body]').evaluate((el, value) => {
    let text = value;
    const renderer = {
      render() {
        el.replaceChildren();
        for (const line of text.split('\n')) {
          const node = document.createElement('div');
          node.className = 'ace-line';
          node.setAttribute('data-node', 'true');
          const wrapper = document.createElement('div');
          wrapper.setAttribute('data-line-wrapper', 'true');
          const span = document.createElement('span');
          span.setAttribute('data-string', 'true');
          span.textContent = line;
          const marker = document.createElement('span');
          marker.setAttribute('data-string', 'true');
          marker.setAttribute('data-enter', 'true');
          marker.textContent = '\u200b';
          wrapper.append(span, marker);
          node.append(wrapper);
          el.append(node);
        }
      },
    };
    renderer.render();
    el.addEventListener('beforeinput', (event) => {
      const input = event as InputEvent;
      input.preventDefault();
      if (input.inputType.startsWith('delete')) text = '';
      else if (input.inputType === 'insertParagraph') text += '\n';
      else if (input.inputType === 'insertText') text += (input.data ?? '').replace(/\n\n/g, '\n*');
      renderer.render();
    });
  }, initial);
}

async function visibilityCheckboxes(page: import('playwright').Page) {
  await page.locator('[data-publication-visibility]').evaluate((el) => {
    // Match the real creator form: the group lists every option and only the
    // checked input determines visibility. Hidden inputs still have visible labels.
    el.outerHTML = `<div class="custom-radio-group">${['公开', '好友可见', '仅自己可见']
      .map(
        (name, i) =>
          `<label><input type="checkbox" style="opacity:0;width:0;height:0" ${i ? '' : 'checked'}><span>${name} </span></label>`,
      )
      .join('')}</div>`;
  });
}

async function fixture(
  action: (value: {
    page: import('playwright').Page;
    adapter: DouyinPageAdapter;
    payload: BrowserPublicationPayload;
    files: { name: string; mimeType: string; buffer: Buffer }[];
  }) => Promise<void>,
) {
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    res.end(`<!doctype html><html><body><nav>首页</nav><button>退出登录</button><div class="editor-kit-root-container"><input placeholder="添加作品标题" data-publication-title><div class="zone-container" contenteditable="true" data-publication-body></div></div><div data-publication-visibility>公开</div><input type="file" accept="image/png,image/jpeg" multiple><div id="images"></div><button id="send">发布</button><script>
  window.sends=0;window.uploads=0;
  document.querySelector('input[type=file]').onchange=async(e)=>{window.uploads++;for(const file of e.target.files){const image=document.createElement('img');image.setAttribute('data-publication-image','');image.style.width='64px';image.style.height='80px';image.src=URL.createObjectURL(file);document.querySelector('#images').append(image);}};
  document.querySelector('#send').onclick=()=>{window.sends++;const title=document.querySelector('[data-publication-title]').value,body=document.querySelector('[data-publication-body]').innerText;const pictures=[...document.querySelectorAll('[data-publication-image]')].map(i=>i.src);document.body.innerHTML='<button>退出登录</button><a data-submitted-work href="https://www.douyin.com/note/123456789">已接收</a><section data-publication-work><h3 data-work-title></h3><p data-work-body></p><p>已发布 · 公开</p><a href="https://www.douyin.com/note/123456789">查看作品</a></section>';document.querySelector('[data-work-title]').innerText=title;document.querySelector('[data-work-body]').innerText=body;for(const src of pictures){const i=document.createElement('img');i.setAttribute('data-work-image','');i.src=src;i.style.width='64px';i.style.height='80px';document.querySelector('[data-publication-work]').append(i);}};
  </script></body></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(origin);
    const files = [];
    for (const color of ['red', 'blue'])
      files.push({
        name: `${color}.png`,
        mimeType: 'image/png',
        buffer: await sharp({ create: { width: 64, height: 80, channels: 3, background: color } })
          .png()
          .toBuffer(),
      });
    const payload: BrowserPublicationPayload = {
      taskId: randomUUID(),
      contentVersionId: randomUUID(),
      planHash: 'a'.repeat(64),
      approvalId: randomUUID(),
      accountId: randomUUID(),
      registrationVersion: 1,
      configVersion: 1,
      selectionId: null,
      platformAccountId: 'fixture',
      bindingKey: 'b'.repeat(64),
      title: '批准标题',
      body: '正文第一行\n第二行',
      assets: files.map((f) => ({
        id: randomUUID(),
        name: f.name,
        mimeType: 'image/png',
        sha256: 'c'.repeat(64),
        bytes: f.buffer.length,
        width: 64,
        height: 80,
      })),
    };
    await action({ page, adapter: new DouyinPageAdapter(origin), payload, files });
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
test(
  '真实 ACE 段落占位符不算正文差异，保留空行且最终只点击一次发布',
  { timeout: 15000 },
  async () =>
    fixture(async ({ page, adapter, payload, files }) => {
      payload.body = '第一段\n\n第二段\n第三段';
      await aceEditor(page);
      await visibilityCheckboxes(page);
      // Reproduce the observed platform multiline insertText transformation first.
      await page.locator('[data-publication-body]').fill(payload.body);
      assert.match(await page.locator('[data-publication-body]').innerText(), /\*第二段/);
      await page.locator('[data-publication-body]').fill('');
      await adapter.prepare(page, payload, files, async () => {});
      const lines = await page.locator('.ace-line').allTextContents();
      assert.deepEqual(lines, ['第一段\u200b', '\u200b', '第二段\u200b', '第三段\u200b']);
      await adapter.verify(page, payload, files);
      await adapter.prepare(page, payload, files, async () => {});
      assert.equal(await page.evaluate('window.uploads'), 1);
      assert.equal(await page.evaluate('window.sends'), 0);
      assert.equal(await adapter.submit(page), '123456789');
      assert.equal(await page.evaluate('window.sends'), 1);
    }),
);
test('ACE 原文中的零宽字符和真实空格保留，星号改写不能被归一化掩盖', { timeout: 15000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    payload.body = '第一\u200b段 \n\n第二段\n';
    await aceEditor(page, payload.body);
    await adapter.prepare(page, payload, files, async () => {});
    await page
      .locator('.ace-line [data-string]')
      .first()
      .evaluate((el) => {
        el.textContent = el.textContent!.replace('\u200b', '');
      });
    await assert.rejects(adapter.verify(page, payload, files), /批准原文不一致/);
    await aceEditor(page, payload.body.replace(/\n\n/g, '\n*'));
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      /批准原文不一致/,
    );
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('公开选项存在但未选中、与私密同时选中或重复控件均不能提交', { timeout: 15000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await visibilityCheckboxes(page);
    await adapter.prepare(page, payload, files, async () => {});
    const choices = page.locator('.custom-radio-group input');
    await choices.evaluateAll((inputs) => {
      (inputs[0] as HTMLInputElement).checked = false;
      (inputs[2] as HTMLInputElement).checked = true;
    });
    await assert.rejects(adapter.verify(page, payload, files), /可见范围/);
    await choices.first().evaluate((el) => {
      (el as HTMLInputElement).checked = true;
    });
    await assert.rejects(adapter.verify(page, payload, files), /可见范围/);
    await choices.last().evaluate((el) => {
      (el as HTMLInputElement).checked = false;
    });
    await adapter.verify(page, payload, files);
    await page
      .locator('.custom-radio-group label')
      .first()
      .evaluate((el) => el.after(el.cloneNode(true)));
    await assert.rejects(adapter.verify(page, payload, files), /可见范围/);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('填写标题触发缩略图短暂卸载后恢复，不误判数量也不重复上传', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.evaluate(`document.querySelector('[data-publication-title]').addEventListener('input',()=>{
      const box=document.querySelector('#images');const images=[...box.children];box.replaceChildren();
      setTimeout(()=>box.append(...images),450);
    },{once:true});`);
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(await page.locator('[data-publication-image]').count(), files.length);
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('恢复到真实图文编辑路由时等待缩略图，缺少上传控件也不导航重传', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.goto(new URL('/creator-micro/content/post/image', page.url()).href);
    await page.locator('input[type=file]').setInputFiles(files);
    await page.evaluate(`const box=document.querySelector('#images');const images=[...box.children];
      box.replaceChildren();document.querySelector('input[type=file]').remove();
      setTimeout(()=>box.append(...images),450);`);
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(new URL(page.url()).pathname, '/creator-micro/content/post/image');
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('隐藏的缩略图副本不算额外发布图片', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.locator('input[type=file]').setInputFiles(files);
    await page.evaluate(`const clone=document.querySelector('[data-publication-image]').cloneNode(true);
      clone.style.display='none';document.querySelector('#images').append(clone);`);
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(await page.locator('[data-publication-title]').inputValue(), payload.title);
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('真实 div 缩略图包装和居中裁剪按显示方式核对原图', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    files[0]!.buffer = await sharp({
      create: { width: 240, height: 80, channels: 3, background: 'white' },
    })
      .composite([
        {
          input: await sharp({ create: { width: 80, height: 80, channels: 3, background: 'red' } })
            .png()
            .toBuffer(),
          left: 0,
          top: 0,
        },
        {
          input: await sharp({ create: { width: 80, height: 80, channels: 3, background: 'blue' } })
            .png()
            .toBuffer(),
          left: 160,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    await page.locator('input[type=file]').setInputFiles(files);
    await page.locator('[data-publication-image]').evaluateAll((images) => {
      for (const image of images) {
        const wrapper = document.createElement('div');
        wrapper.className = 'container-raAAWv';
        const box = document.createElement('div');
        box.className = 'img-Sb1Kaq';
        image.replaceWith(wrapper);
        wrapper.append(box);
        box.append(image);
        image.removeAttribute('data-publication-image');
        (image as HTMLImageElement).style.objectFit = 'cover';
      }
    });
    await adapter.prepare(page, payload, files, async () => {});
    await page
      .locator('.container-raAAWv')
      .first()
      .evaluate((el) => el.parentElement!.append(el));
    await assert.rejects(adapter.verify(page, payload, files), /无法确认第/);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('真实数量不符有界等待并记录预期、识别数和阶段，零提交', { timeout: 10000 }, async () =>
  fixture(async ({ page, payload, files }) => {
    await page.locator('input[type=file]').setInputFiles(files);
    await page
      .locator('[data-publication-image]')
      .last()
      .evaluate((el) => el.remove());
    const adapter = new DouyinPageAdapter(new URL(page.url()).origin, 15000, 500);
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      (error: unknown) => {
        assert.ok(error instanceof PublicationPageError);
        assert.equal(error.code, 'IMAGE_MISMATCH');
        assert.match(error.message, /预期 2 张/);
        assert.match(error.message, /识别到 1 张/);
        assert.match(error.message, /阶段/);
        return true;
      },
    );
    assert.equal(await page.locator('[data-publication-title]').inputValue(), '');
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('图片未解码时等待且可撤销执行权，持续加载失败不填文案', { timeout: 10000 }, async () =>
  fixture(async ({ page, payload, files }) => {
    await page.locator('input[type=file]').setInputFiles(files);
    await page
      .locator('[data-publication-image]')
      .last()
      .evaluate((el) => el.setAttribute('src', '/broken-image'));
    const adapter = new DouyinPageAdapter(new URL(page.url()).origin, 15000, 500);
    let checks = 0;
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {
        if (++checks === 4) throw new Error('image-execution-revoked');
      }),
      /image-execution-revoked/,
    );
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      (error: unknown) => {
        assert.ok(error instanceof PublicationPageError);
        assert.equal(error.code, 'IMAGE_NOT_READY');
        assert.match(error.message, /识别到 2 张，已加载 1 张/);
        return true;
      },
    );
    assert.equal(await page.locator('[data-publication-title]').inputValue(), '');
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('可见的多余图片不会被忽略，超时阻止发送', { timeout: 10000 }, async () =>
  fixture(async ({ page, payload, files }) => {
    await page.locator('input[type=file]').setInputFiles(files);
    await page.evaluate(
      `document.querySelector('#images').append(document.querySelector('[data-publication-image]').cloneNode(true));`,
    );
    const adapter = new DouyinPageAdapter(new URL(page.url()).origin, 15000, 500);
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      /预期 2 张，识别到 3 张/,
    );
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('核对途中图片重排也不能把不同时间的截图拼成成功', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await adapter.prepare(page, payload, files, async () => {});
    await page
      .locator('[data-publication-image]')
      .last()
      .evaluate((el) => {
        const image = el as HTMLImageElement;
        image.decode = async () => {
          image.parentElement!.prepend(image);
          delete (image as unknown as { decode?: unknown }).decode;
        };
      });
    await assert.rejects(adapter.verify(page, payload, files), /无法确认第/);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('上传图片后等待真实编辑器延迟挂载，并忽略编辑区外的同名标题框', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.evaluate(`
      const editor=document.querySelector('.editor-kit-root-container');editor.remove();
      const unrelated=document.createElement('input');unrelated.placeholder='搜索标题';document.body.append(unrelated);
      document.querySelector('input[type=file]').addEventListener('change',()=>setTimeout(()=>document.body.prepend(editor),400));
    `);
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(await page.locator('[data-publication-title]').inputValue(), payload.title);
    assert.equal(await page.locator('input[placeholder="搜索标题"]').inputValue(), '');
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('已有本次图片但文案未填完时只补填空字段，不重复上传', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.locator('input[type=file]').setInputFiles(files);
    await page.locator('input[type=file]').evaluate((el) => el.remove());
    await page.locator('[data-publication-title]').fill(payload.title);
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(await page.locator('[data-publication-body]').innerText(), payload.body);
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(await page.evaluate('window.uploads'), 1);
  }),
);
test('重复标题框明确阻断，隐藏的副本不干扰当前编辑器', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.evaluate(`
      const title=document.querySelector('[data-publication-title]');
      const clone=title.cloneNode(true);clone.id='extra-title';title.after(clone);
    `);
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      /2 个可见标题/,
    );
    assert.equal(await page.locator('[data-publication-title]').first().inputValue(), '');
    await page.locator('#extra-title').evaluate((el) => {
      (el as HTMLElement).style.display = 'none';
    });
    await adapter.prepare(page, payload, files, async () => {});
    assert.equal(
      await page.locator('[data-publication-title]').first().inputValue(),
      payload.title,
    );
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('缺失标题框有界等待并明确提示，等待期间持续检查执行权', { timeout: 10000 }, async () =>
  fixture(async ({ page, payload, files }) => {
    await page.locator('[data-publication-title]').evaluate((el) => el.remove());
    const adapter = new DouyinPageAdapter(new URL(page.url()).origin, 300);
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      /标题输入框尚未出现.*超时/,
    );
    let checks = 0;
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {
        if (++checks === 4) throw new Error('execution-revoked');
      }),
      /execution-revoked/,
    );
    assert.equal(checks, 4);
    assert.equal(await page.locator('[data-publication-body]').innerText(), '');
    assert.equal(await page.evaluate('window.uploads'), 1);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test('恢复时图片不符或文案被改动，不补填也不覆盖现有字段', { timeout: 10000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await page.locator('input[type=file]').setInputFiles([...files].reverse());
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      /无法确认第/,
    );
    assert.equal(await page.locator('[data-publication-title]').inputValue(), '');
    await page.evaluate(
      "document.querySelector('#images').prepend(document.querySelector('#images').lastChild)",
    );
    await page.locator('[data-publication-title]').fill('人工改过的标题');
    await assert.rejects(
      adapter.prepare(page, payload, files, async () => {}),
      /批准原文不一致/,
    );
    assert.equal(await page.locator('[data-publication-title]').inputValue(), '人工改过的标题');
    assert.equal(await page.locator('[data-publication-body]').innerText(), '');
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test(
  '真实 Chromium 完整上传、顺序与原文核对、单次提交和公开作品观察',
  { timeout: 30000 },
  async () =>
    fixture(async ({ page, adapter, payload, files }) => {
      await adapter.prepare(page, payload, files, async () => {});
      const id = await adapter.submit(page);
      assert.equal(id, '123456789');
      const result = await adapter.observe(page, payload, id, files);
      assert.equal(result.status, 'published');
      assert.equal(await page.evaluate('window.sends'), 1);
    }),
);
test('图片重排、正文截断、非公开或重复发布按钮均在提交前阻断', { timeout: 30000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await adapter.prepare(page, payload, files, async () => {});
    await page.evaluate(
      `document.querySelector('#images').prepend(document.querySelector('#images').lastChild)`,
    );
    await assert.rejects(adapter.verify(page, payload, files), /无法确认第/);
    await page.evaluate(
      `document.querySelector('#images').prepend(document.querySelector('#images').lastChild)`,
    );
    await page.locator('[data-publication-body]').fill('被截断');
    await assert.rejects(adapter.verify(page, payload, files), /批准原文不一致/);
    await page.locator('[data-publication-body]').fill(payload.body);
    await page.locator('[data-publication-visibility]').evaluate((el) => {
      el.textContent = '私密';
    });
    await assert.rejects(adapter.verify(page, payload, files), /可见范围/);
    await page.locator('[data-publication-visibility]').evaluate((el) => {
      el.textContent = '公开';
    });
    await page.evaluate("document.body.append(document.querySelector('#send').cloneNode(true))");
    await assert.rejects(adapter.verify(page, payload, files), /发布按钮不唯一/);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
test(
  '同名旧作品缺少本次返回标识、审核中以及缺少完整正文都不能判成功',
  { timeout: 30000 },
  async () =>
    fixture(async ({ page, adapter, payload, files }) => {
      await adapter.prepare(page, payload, files, async () => {});
      const id = await adapter.submit(page);
      assert.equal((await adapter.observe(page, payload, null, files)).status, 'unknown');
      await page
        .locator('[data-publication-work] a')
        .evaluate((el) => el.setAttribute('href', 'https://www.douyin.com/note/1234567890'));
      assert.equal((await adapter.observe(page, payload, id, files)).status, 'unknown');
      await page
        .locator('[data-publication-work] a')
        .evaluate((el) => el.setAttribute('href', 'https://www.douyin.com/note/123456789'));
      await page
        .locator('[data-publication-work] p')
        .last()
        .evaluate((el) => {
          el.textContent = '审核中';
        });
      assert.equal((await adapter.observe(page, payload, id, files)).status, 'processing');
      await page
        .locator('[data-publication-work] p')
        .last()
        .evaluate((el) => {
          el.textContent = '已发布 · 公开';
        });
      await page.locator('[data-work-body]').evaluate((el) => {
        el.textContent = '截断正文';
      });
      assert.equal((await adapter.observe(page, payload, id, files)).status, 'unknown');
    }),
);
test('当前图文编辑器缩略图样式可核对', { timeout: 30000 }, async () =>
  fixture(async ({ page, adapter, payload, files }) => {
    await adapter.prepare(page, payload, files, async () => {});
    await page.locator('[data-publication-image]').evaluateAll((images) => {
      for (const image of images) {
        image.removeAttribute('data-publication-image');
        image.className = 'img-Sb1Kaq';
        const container = document.createElement('div');
        container.className = 'container-raAAWv';
        image.replaceWith(container);
        container.append(image);
      }
    });
    await adapter.verify(page, payload, files);
    assert.equal(await page.evaluate('window.sends'), 0);
  }),
);
