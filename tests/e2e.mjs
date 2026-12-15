/**
 * RedBrief 端到端测试：在真实 Chrome 中加载未打包扩展，用路由拦截伪造 Reddit 页面与 .json。
 * 运行：NODE_PATH=~/.npm-global/lib/node_modules node tests/e2e.mjs
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.join(__dirname, '..');

const { chromium } = require('playwright');

const POST_URL = 'https://www.reddit.com/r/Entrepreneur/comments/abc123/how_i_grew_my_packaging_business/';

function makeJson() {
  const post = {
    kind: 't3',
    data: {
      id: 'abc123',
      subreddit: 'Entrepreneur',
      subreddit_name_prefixed: 'r/Entrepreneur',
      title: 'How I grew my packaging business to $40k/mo',
      selftext:
        'I started selling plastic packaging on 1688 two years ago. The margins were thin until I found a niche in custom printed bags.\n\nHere is what actually moved the needle.',
      author: 'packaging_guy',
      score: 2340,
      num_comments: 120,
      created_utc: 1730000000,
      permalink: '/r/Entrepreneur/comments/abc123/how_i_grew_my_packaging_business/',
      is_self: true
    }
  };

  const c = (id, author, body, score, replies = []) => ({
    kind: 't1',
    data: {
      id,
      author,
      body,
      score,
      permalink: `/r/Entrepreneur/comments/abc123/x/${id}/`,
      replies: replies.length
        ? { kind: 'Listing', data: { children: replies } }
        : ''
    }
  });

  const long1 =
    'I tried the same thing last year with custom poly mailers. The key was ordering small runs first and testing with actual buyers before committing to a big print order. ' +
    'We wasted about $3k on designs nobody wanted. Once we started asking customers what they cared about, returns dropped and repeat orders went up.';
  const long2 =
    'Most people underestimate how much shipping cost eats your margin. Negotiate with your forwarder once you hit 500 orders a month. ' +
    'We cut ours by 18% just by asking and showing competitor quotes. Do not skip this step.';

  const children = [
    c('c1', 'AutoModerator', 'Please read the rules before posting. This is a pinned robot comment that must be removed.', 99999),
    c('c2', 'deleted_user', '[deleted]', 5000),
    c('c3', 'u1', 'nice', 4000),
    c('c4', ' veteran_seller', long1, 1800, [
      c('r1', 'u2', 'Can you share which supplier you used for the small runs? I am in a similar niche.', 900),
      c('r2', 'u3', 'This matches my experience exactly. We also started with 500 unit runs.', 700),
      c('r3', 'u4', 'short', 2)
    ]),
    c('c5', 'margin_hunter', long2, 1200, [
      c('r4', 'u5', 'How did you find competitor quotes? Freightos or direct outreach?', 400)
    ]),
    c('c6', 'spammer', 'Check out my store for discount code SPAM20!!! https://spam.example.com', 3000, [], { promoted: true })
  ];

  // 让 c6 带上广告标记
  children[5].data.promoted = true;

  return [
    { kind: 'Listing', data: { children: [post] } },
    { kind: 'Listing', data: { children } }
  ];
}

const FAKE_HTML = `<!doctype html><html><head><title>Test Reddit Post</title></head>
<body><div id="root">Fake Reddit Post Detail Page</div></body></html>`;

async function main() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'redbrief-e2e-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--no-first-run',
      '--no-default-browser-check'
    ],
    viewport: { width: 1280, height: 900 }
  });

  const result = { steps: [] };
  let serviceWorker = context.serviceWorkers()[0];
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker', { timeout: 10000 });
  }
  console.log('Service worker:', serviceWorker.url());
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.homepage_url, 'https://scys.ai', '扩展详情页主页链接应指向 scys.ai');
  result.steps.push('扩展加载成功');

  // 拦截 Reddit 页面
  await context.route('https://www.reddit.com/**', async (route) => {
    const url = route.request().url();
    if (url.includes('.json')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(makeJson())
      });
    } else {
      await route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_HTML });
    }
  });

  const page = await context.newPage();
  await page.goto(POST_URL, { waitUntil: 'domcontentloaded' });

  // 等悬浮按钮出现
  const fab = page.locator('#redbrief-fab');
  await fab.waitFor({ state: 'visible', timeout: 10000 });
  console.log('悬浮按钮可见');
  result.steps.push('悬浮按钮注入成功');

  // 授予剪贴板读权限
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: 'https://www.reddit.com'
  });

  // 捕获新标签页
  const newTabPromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);

  // 点击悬浮按钮
  await fab.click();

  // 等 toast
  const toast = page.locator('#redbrief-toast');
  await toast.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(
    () => {
      const t = document.getElementById('redbrief-toast');
      return t && (t.classList.contains('redbrief-toast--success') || t.classList.contains('redbrief-toast--error'));
    },
    { timeout: 20000 }
  );
  const toastText = await toast.innerText();
  console.log('Toast:', toastText.replace(/\n/g, ' | '));
  result.steps.push('Toast 提示出现');

  const newTab = await newTabPromise;
  if (newTab) {
    const u = newTab.url();
    console.log('新标签页:', u);
    assert.ok(u.startsWith('https://chatgpt.com/'), '默认应跳转 ChatGPT');
    result.steps.push('自动跳转 ChatGPT');
    await newTab.close();
  } else {
    throw new Error('未打开目标标签页');
  }

  // 读剪贴板
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  console.log('剪贴板字符数:', clip.length);
  assert.ok(clip.includes('### 1. 一句话看懂原帖'), '剪贴板应含默认 Prompt 四板块');
  assert.ok(clip.includes('方便用户在 1 分钟内看懂整篇讨论'), '剪贴板应含新版快速总结指令');
  assert.ok(clip.includes('版块：r/Entrepreneur'), '剪贴板应含版块名');
  assert.ok(clip.includes('How I grew my packaging business'), '剪贴板应含帖子标题');
  assert.ok(clip.includes(' veteran_seller'), '剪贴板应含高赞评论作者');
  assert.ok(clip.includes('└─ ↳'), '剪贴板应含二级回复层级标记');
  assert.ok(!clip.includes('AutoModerator'), '应剔除 AutoModerator');
  assert.ok(!clip.includes('[deleted]'), '应剔除 [deleted]');
  assert.ok(!clip.includes('spam.example.com'), '应剔除广告评论');
  assert.ok(!clip.includes('\nnice\n'), '应剔除过短水评');
  assert.ok(clip.length <= 19000, '字符数应在上限内');
  result.steps.push('剪贴板内容正确（清洗 + 拼接 + 篇幅控制）');

  // 验证 Popup
  const extId = serviceWorker.url().split('/')[2];
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/src/popup.html`);
  await popup.locator('#btn-run').waitFor({ state: 'visible' });
  const runDisabled = await popup.locator('#btn-run').isDisabled();
  console.log('Popup 按钮 disabled（当前页非 Reddit）:', runDisabled);
  assert.equal(runDisabled, true, '在非 Reddit 页 Popup 按钮应禁用');
  assert.equal(
    await popup.locator('footer .home-link').getAttribute('href'),
    'https://scys.ai',
    'Popup 应有博主主页链接'
  );
  result.steps.push('Popup 页面正常渲染并识别页面状态');

  // 验证设置页
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extId}/src/options.html`);
  await options.locator('#maxChars').waitFor({ state: 'visible' });
  const maxChars = await options.locator('#maxChars').inputValue();
  console.log('设置页 maxChars:', maxChars);
  assert.equal(maxChars, '19000');
  assert.equal(
    await options.locator('.savebar .home-link').getAttribute('href'),
    'https://scys.ai',
    '设置页应有博主主页链接'
  );
  result.steps.push('设置页正常渲染并读取默认值');

  // 思考深度仅 MiniMax 可见
  await options.locator('#activeProvider').selectOption('claude');
  assert.equal(await options.locator('#effort-row').isHidden(), true, '非 MiniMax 应隐藏思考深度');
  await options.locator('#activeProvider').selectOption('minimax');
  assert.equal(await options.locator('#effort-row').isVisible(), true, 'MiniMax 应显示思考深度');

  // ── 6 家 API 直连：拦截各接口，校验协议差异与结果落盘 ──
  const API_BASES = {
    minimax: 'https://api.minimaxi.com',
    openai: 'https://api.openai.com',
    claude: 'https://api.anthropic.com',
    deepseek: 'https://api.deepseek.com',
    qwen: 'https://dashscope.aliyuncs.com',
    kimi: 'https://api.moonshot.cn'
  };
  const SUMMARY_TEXT = '1. 主帖背景：塑料包装定制单的毛利来源。\n2. 共识：先小批量试单。';
  const captured = {};

  Object.keys(API_BASES).forEach((id) => {
    context.route(API_BASES[id] + '/**', async (route) => {
      const req = route.request();
      const body = JSON.parse(req.postData() || '{}');
      captured[id] = { url: req.url(), headers: req.headers(), body };
      const payload = id === 'claude'
        ? {
            model: body.model,
            content: [{ type: 'text', text: '【' + id + '】' + SUMMARY_TEXT }],
            usage: { input_tokens: 8000, output_tokens: 500 }
          }
        : {
            model: body.model,
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: '【' + id + '】' + SUMMARY_TEXT,
                reasoning_content: id === 'minimax' || id === 'deepseek' ? '需要覆盖背景与共识。' : ''
              }
            }],
            usage: { prompt_tokens: 8000, completion_tokens: 500, total_tokens: 8500 }
          };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
    });
  });

  await page.bringToFront();
  const extPage = await context.newPage();
  await extPage.goto(`chrome-extension://${extId}/src/options.html`);
  assert.equal(await extPage.locator('#activeProvider option').count(), 6, '设置页应有 6 家服务商');

  for (const id of Object.keys(API_BASES)) {
    await serviceWorker.evaluate((provider) => {
      const configs = {};
      ['minimax', 'openai', 'claude', 'deepseek', 'qwen', 'kimi'].forEach((p) => {
        configs[p] = {
          enabled: p === provider,
          apiKey: p === provider ? 'sk-test-' + p : '',
          model: '',
          baseUrl: ''
        };
      });
      return chrome.storage.local.set({
        target: 'api-' + provider,
        activeProvider: provider,
        apiConfigs: configs
      });
    }, id);

    const res = await extPage.evaluate(
      (url) => chrome.runtime.sendMessage({ type: 'RB_RUN', source: 'popup', url }),
      POST_URL
    );
    assert.equal(res.ok, true, id + ' 直连应成功：' + (res && res.error));
    assert.equal(res.provider, id);
    assert.equal(res.target, 'api-' + id);
    assert.ok(res.direct && res.direct.content.includes('【' + id + '】'), id + ' 应返回自己的总结');
    assert.ok(captured[id], id + ' 接口应被调用');

    const cap = captured[id];
    if (id === 'claude') {
      assert.ok(cap.url.endsWith('/v1/messages'));
      assert.equal(cap.headers['x-api-key'], 'sk-test-claude');
      assert.equal(cap.headers['anthropic-version'], '2023-06-01');
      assert.equal(cap.body.max_tokens, 12000);
      assert.equal(cap.body.max_completion_tokens, undefined);
    } else {
      assert.ok(cap.url.endsWith('/v1/chat/completions'), id + ' 应走 chat/completions');
      assert.equal(cap.headers.authorization, 'Bearer sk-test-' + id);
      assert.ok(cap.body.messages[0].content.includes('### 1. 一句话看懂原帖'));
      if (id === 'minimax') {
        assert.equal(cap.body.reasoning_split, true);
        assert.equal(cap.body.temperature, undefined);
        assert.equal(cap.body.top_p, undefined);
        assert.equal(cap.body.thinking, undefined);
      }
      if (id === 'minimax' || id === 'openai') {
        assert.equal(cap.body.max_completion_tokens, 12000, id + ' 应使用 max_completion_tokens');
        assert.equal(cap.body.max_tokens, undefined);
      } else {
        assert.equal(cap.body.max_tokens, 12000, id + ' 应使用 max_tokens');
        assert.equal(cap.body.max_completion_tokens, undefined);
      }
    }
    console.log(id + ' 直连校验通过:', cap.url);
  }
  result.steps.push('6 家 API 直连（协议差异 + 结果落盘）');

  // 测试连接按钮按当前服务商调用
  await serviceWorker.evaluate(() => new Promise((resolve) => {
    chrome.storage.local.get('apiConfigs', (r) => {
      const configs = r.apiConfigs || {};
      configs.claude = Object.assign({}, configs.claude, { enabled: true, apiKey: 'sk-test-claude' });
      chrome.storage.local.set({ activeProvider: 'claude', apiConfigs: configs }, resolve);
    });
  }));
  const testRes = await extPage.evaluate(() => chrome.runtime.sendMessage({ type: 'RB_TEST_DIRECT' }));
  assert.equal(testRes.ok, true, '测试连接应成功：' + (testRes && testRes.error));
  assert.equal(testRes.provider, 'claude');
  result.steps.push('测试连接按当前服务商调用');

  const summary = await serviceWorker.evaluate(
    () => new Promise((resolve) => chrome.storage.local.get('lastSummary', (r) => resolve(r.lastSummary)))
  );
  assert.ok(summary && summary.content.includes('主帖背景'), 'lastSummary 应写入本地存储');
  assert.equal(summary.provider, 'kimi', '最后一次直连应写入 kimi');
  assert.equal(summary.usage.totalTokens, 8500);
  result.steps.push('总结结果写入存储，可在结果页查看');

  // 结果页主页链接
  const resultPage = await context.newPage();
  await resultPage.goto(`chrome-extension://${extId}/src/result.html`);
  assert.equal(
    await resultPage.locator('footer.home .home-link').getAttribute('href'),
    'https://scys.ai',
    '结果页应有博主主页链接'
  );
  result.steps.push('结果页博主主页入口正常');

  console.log('\n✅ 全部端到端检查通过：');
  result.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));

  await context.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

main().catch(async (e) => {
  console.error('❌ E2E 失败:', e);
  process.exit(1);
});
