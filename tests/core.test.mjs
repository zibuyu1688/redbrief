/**
 * RedBrief 核心逻辑单元测试
 * 运行：node --test tests/core.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const Core = require(path.join(__dirname, '..', 'src', 'core.js'));

function comment(data, overrides = {}) {
  return { kind: 't1', data: Object.assign({ author: 'u1', body: 'ok', score: 1, replies: '' }, data), ...overrides };
}

function listing(comments) {
  return [
    { kind: 'Listing', data: { children: [commentPost()] } },
    { kind: 'Listing', data: { children: comments } }
  ];
}

function commentPost(overrides = {}) {
  return {
    kind: 't3',
    data: Object.assign(
      {
        id: 'post1',
        subreddit: 'Entrepreneur',
        title: 'Test &amp; title',
        selftext: 'Line one.\n\nLine two &lt;3.',
        author: 'tester',
        score: 500,
        num_comments: 10,
        created_utc: 1700000000,
        permalink: '/r/Entrepreneur/comments/post1/test/'
      },
      overrides
    )
  };
}

function longText(prefix, n) {
  return prefix.repeat(n);
}

test('isPostUrl 只匹配 Reddit 帖子详情页', () => {
  assert.equal(Core.isPostUrl('https://www.reddit.com/r/test/comments/abc/title/'), true);
  assert.equal(Core.isPostUrl('https://old.reddit.com/r/test/comments/abc/title/'), true);
  assert.equal(Core.isPostUrl('https://www.reddit.com/r/test/'), false);
  assert.equal(Core.isPostUrl('https://www.reddit.com/r/test/comments/'), false);
  assert.equal(Core.isPostUrl('https://example.com/r/test/comments/abc'), false);
  assert.equal(Core.isPostUrl(''), false);
});

test('buildJsonUrl 使用 post 路径 + .json，含 sort/top/limit=150', () => {
  const url = Core.buildJsonUrl('https://www.reddit.com/r/test/comments/abc/slug/?utm=1', {
    limit: 150,
    depth: 2,
    sort: 'top'
  });
  assert.equal(
    url,
    'https://www.reddit.com/r/test/comments/abc/slug.json?sort=top&limit=150&depth=2&raw_json=1'
  );
});

test('cleanText 解码实体、去噪、压缩空白', () => {
  assert.equal(Core.cleanText('A &amp; B &lt;3 &gt; x &quot;q&quot;'), 'A & B <3 > x "q"');
  assert.equal(Core.cleanText('  hi   there  '), 'hi there');
  assert.equal(Core.cleanText('a\n\n\n\nb'), 'a\n\nb');
  assert.equal(Core.cleanText('x\u200By\uFEFFz'), 'xyz');
  assert.equal(Core.cleanText('![alt](https://img/x.png)'), '[图片：alt]');
});

test('filterComment 剔除 AutoModerator / deleted / removed / 广告', () => {
  assert.equal(Core.filterComment({ author: 'AutoModerator', body: 'Rules here' }), false);
  assert.equal(Core.filterComment({ author: '[deleted]', body: 'whatever' }), false);
  assert.equal(Core.filterComment({ author: 'u1', body: '[deleted]' }), false);
  assert.equal(Core.filterComment({ author: 'u1', body: '[removed]' }), false);
  assert.equal(Core.filterComment({ author: 'u1', body: 'spam', promoted: true }), false);
  assert.equal(Core.filterComment({ author: 'u1', body: 'normal text' }), true);
});

test('isMeaningful 剔除过短水评与套话', () => {
  assert.equal(Core.isMeaningful('nice'), false); // 4 chars
  assert.equal(Core.isMeaningful('this'), false); // filler
  assert.equal(Core.isMeaningful('https://example.com/abcdefgh'), false); // 纯链接
  assert.equal(Core.isMeaningful('😂😂😂😂😂😂😂😂😂😂'), false); // 无文字
  assert.equal(Core.isMeaningful('这个方法是真的有效，我自己试过三次。'), true);
});

test('parseListing 正确解析主帖、过滤评论并按 score 排序', () => {
  const json = listing([
    comment({ author: 'AutoModerator', body: 'Please read the rules before posting anything', score: 9999 }),
    comment({ author: 'bot', body: '[deleted]', score: 100 }),
    comment({ author: 'short', body: 'ok', score: 100 }),
    comment({ author: 'alice', body: 'This is a genuinely useful and long comment about the topic.', score: 120 }),
    comment({
      author: 'bob',
      body: 'Another detailed comment that explains the whole thing clearly.',
      score: 300,
      replies: {
        kind: 'Listing',
        data: {
          children: [
            comment({ author: 'r1', body: 'A very useful reply with real details and numbers here.', score: 80 }),
            comment({ author: 'r2', body: 'short', score: 2 }),
            comment({ author: 'r3', body: 'Another solid reply explaining the caveats and edge cases.', score: 150 })
          ]
        }
      }
    })
  ]);

  const parsed = Core.parseListing(json);
  assert.equal(parsed.post.title, 'Test & title');
  assert.equal(parsed.post.body, 'Line one.\n\nLine two <3.');
  // parseListing 保持接口原始顺序；排序在 buildPrompt/selectComments 阶段做
  assert.equal(parsed.comments.length, 2);
  assert.equal(parsed.comments[0].author, 'alice');
  assert.equal(parsed.comments[1].author, 'bob');
  assert.equal(parsed.comments[1].replies.length, 2);
  assert.equal(parsed.comments[1].replies[0].author, 'r3');

  const ranked = Core.selectComments(parsed.comments, { maxTopLevel: 10, maxReplies: 2 });
  assert.equal(ranked[0].author, 'bob');
  assert.equal(ranked[0].replies[0].author, 'r3');
});

test('selectComments 限制一级与二级回复条数', () => {
  const parsed = Core.parseListing(
    listing(
      Array.from({ length: 10 }, (_, i) =>
        comment({
          author: 'u' + i,
          body: longText('Comment number ' + i + ' is long enough. ', 20),
          score: i,
          replies: {
            kind: 'Listing',
            data: {
              children: Array.from({ length: 5 }, (_, j) =>
                comment({
                  author: 'r' + j,
                  body: longText('Reply number ' + j + ' is long enough. ', 20),
                  score: j
                })
              )
            }
          }
        })
      )
    )
  );
  const selected = Core.selectComments(parsed.comments, { maxTopLevel: 3, maxReplies: 2 });
  assert.equal(selected.length, 3);
  assert.equal(selected[0].author, 'u9');
  assert.equal(selected[0].replies.length, 2);
  assert.equal(selected[0].replies[0].author, 'r4');
});

test('buildPrompt 输出四个板块，并把内容控制在字符上限内', () => {
  const post = commentPost().data;
  const parsed = Core.parseListing(
    listing(
      Array.from({ length: 100 }, (_, i) =>
        comment({
          author: 'u' + i,
          body: longText('这是一条足够长且有实际内容的中文评论，编号 ' + i + '。', 30),
          score: 1000 - i,
          replies: {
            kind: 'Listing',
            data: {
              children: [
                comment({ author: 'r' + i, body: longText('这是一条很长的中文二级回复，编号 ' + i + '。', 20), score: 500 - i })
              ]
            }
          }
        })
      )
    )
  );

  const built = Core.buildPrompt({
    post: parsed.post,
    comments: parsed.comments,
    rawTopLevel: parsed.rawTopLevel,
    template: Core.DEFAULT_PROMPT,
    maxChars: 19000,
    maxTopLevel: 70,
    maxReplies: 2,
    autoReplies: true
  });

  assert.ok(built.text.includes('### 1. 一句话看懂原帖'));
  assert.ok(built.text.includes('### 2. 评论区主流观点（共识）'));
  assert.ok(built.text.includes('### 3. 争议与风险点'));
  assert.ok(built.text.includes('### 4. 可落地的实操建议'));
  assert.ok(built.text.includes('版块：r/Entrepreneur'));
  assert.ok(built.text.includes('【高赞评论】'));
  assert.ok(built.text.includes('[1]'));
  assert.ok(built.text.includes('└─ ↳'));
  assert.ok(built.text.length <= 19000, `chars ${built.text.length} > 19000`);
  assert.ok(built.text.length > 15000, `chars ${built.text.length} <= 15000`);
  assert.equal(built.stats.chars, built.text.length);
  assert.ok(built.stats.topLevel > 0);
  assert.ok(built.stats.topLevel <= 70);
});

test('buildPrompt 尊重自定义模板与占位符', () => {
  const parsed = Core.parseListing(listing([comment({ author: 'a', body: '这是一个足够长且有意义的中文评论内容用于测试。', score: 9 })]));
  const built = Core.buildPrompt({
    post: parsed.post,
    comments: parsed.comments,
    template: '总结 {{subreddit}} 的 {{title}}，共 {{count}} 条评论：',
    maxChars: 19000
  });
  assert.ok(built.text.includes('总结 Entrepreneur 的 Test & title，共'));
  assert.ok(built.text.includes('这是一个足够长且有意义的中文评论内容用于测试。'));
});

test('resolveTemplate 按模式返回模板', () => {
  assert.equal(Core.resolveTemplate({ promptMode: 'deep' }), Core.DEFAULT_PROMPT);
  assert.ok(Core.resolveTemplate({ promptMode: 'brief' }).includes('5 条'));
  assert.equal(Core.resolveTemplate({ promptMode: 'custom', customPrompt: 'MY TPL' }), 'MY TPL');
});

test('normalizeSettings 夹取非法配置', () => {
  const s = Core.normalizeSettings({ target: 'bad', maxTopLevel: 9999, maxReplies: -5, maxChars: 1, minimaxBaseUrl: 'not-a-url' });
  assert.equal(s.target, 'chatgpt');
  assert.equal(s.maxTopLevel, 200);
  assert.equal(s.maxReplies, 0);
  assert.equal(s.maxChars, 2000);
  assert.equal(s.minimaxBaseUrl, 'https://api.minimaxi.com/v1');
});

test('目标映射与 6 家供应商预设', () => {
  assert.equal(Core.getDirectProvider('chatgpt'), null);
  assert.equal(Core.getDirectProvider('grok'), null);
  assert.equal(Core.getDirectProvider('copy'), null);
  assert.equal(Core.getDirectProvider('api-deepseek'), 'deepseek');
  assert.equal(Core.getDirectProvider('api-kimi'), 'kimi');
  assert.equal(Core.getDirectProvider('minimax'), 'minimax', '老 target 值应仍可解析');
  assert.deepEqual(Object.keys(Core.API_PROVIDERS), ['minimax', 'openai', 'claude', 'deepseek', 'qwen', 'kimi']);
});

test('apiConfigs 六家独立归一化且不污染默认值', () => {
  const s = Core.normalizeSettings({
    apiConfigs: {
      kimi: { enabled: true, apiKey: '  sk-k  ', baseUrl: 'https://api.moonshot.cn/v1/', model: 'kimi-k2', effort: 'bogus' },
      claude: { enabled: true, apiKey: 'sk-c' }
    }
  });
  assert.equal(s.apiConfigs.kimi.apiKey, 'sk-k');
  assert.equal(s.apiConfigs.kimi.enabled, true);
  assert.equal(s.apiConfigs.kimi.model, 'kimi-k2');
  assert.equal(s.apiConfigs.kimi.effort, 'default');
  assert.equal(s.apiConfigs.kimi.baseUrl, 'https://api.moonshot.cn/v1');
  assert.equal(s.apiConfigs.claude.baseUrl, Core.API_PROVIDERS.claude.baseUrl);
  assert.equal(s.apiConfigs.openai.apiKey, '');
  const fresh = Core.normalizeSettings({});
  assert.equal(fresh.apiConfigs.kimi.apiKey, '');
  assert.equal(fresh.apiConfigs.claude.enabled, false);
});

test('老版本 MiniMax 配置迁移且新值优先', () => {
  const s = Core.normalizeSettings({
    target: 'minimax',
    minimaxEnabled: true,
    minimaxApiKey: 'old-key',
    minimaxModel: 'MiniMax-M3.1-Flash',
    minimaxBaseUrl: 'https://custom.example.com/v1/',
    minimaxEffort: 'high'
  });
  const mm = s.apiConfigs.minimax;
  assert.equal(mm.enabled, true);
  assert.equal(mm.apiKey, 'old-key');
  assert.equal(mm.model, 'MiniMax-M3.1-Flash');
  assert.equal(mm.baseUrl, 'https://custom.example.com/v1');
  assert.equal(mm.effort, 'high');
  const s2 = Core.normalizeSettings({
    minimaxApiKey: 'old-key',
    apiConfigs: { minimax: { apiKey: 'new-key' } }
  });
  assert.equal(s2.apiConfigs.minimax.apiKey, 'new-key', '新配置不应被老字段反向覆盖');
});

test('buildApiRequest 按三套协议构造请求', () => {
  const text = '总结这段讨论';
  const oa = Core.buildApiRequest('openai', text, { apiKey: 'sk-o' });
  assert.equal(oa.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(oa.headers.Authorization, 'Bearer sk-o');
  assert.equal(oa.body.model, 'gpt-4o-mini');
  assert.equal(oa.body.max_completion_tokens, 12000);
  assert.equal(oa.body.temperature, undefined);
  assert.equal(oa.body.messages[0].content, text);

  const cl = Core.buildApiRequest('claude', text, { apiKey: 'sk-c' });
  assert.equal(cl.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(cl.headers['x-api-key'], 'sk-c');
  assert.equal(cl.headers['anthropic-version'], '2023-06-01');
  assert.equal(cl.body.max_tokens, 12000);
  assert.equal(cl.body.max_completion_tokens, undefined);

  const mm = Core.buildApiRequest('minimax', text, { apiKey: 'sk-m', effort: 'high' });
  assert.equal(mm.body.reasoning_split, true);
  assert.equal(mm.body.reasoning_effort, 'high');
  assert.equal(mm.body.temperature, undefined);
  assert.equal(mm.body.top_p, undefined);
  assert.equal(mm.body.thinking, undefined);

  const qw = Core.buildApiRequest('qwen', text, { apiKey: 'sk-q' });
  assert.equal(qw.body.max_tokens, 12000);
  assert.equal(qw.body.max_completion_tokens, undefined);

  assert.throws(() => Core.buildApiRequest('kimi', text, {}), /API Key/);
});

test('extractApiResult 统一抽取三套协议响应', () => {
  const oa = Core.extractApiResult('openai', {
    model: 'gpt-x',
    choices: [{ finish_reason: 'stop', message: { content: ' 正文 ', reasoning_content: ' 思考 ' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 }
  }, 'fallback');
  assert.equal(oa.content, '正文');
  assert.equal(oa.reasoning, '思考');
  assert.equal(oa.model, 'gpt-x');
  assert.equal(oa.usage.totalTokens, 15);

  const cl = Core.extractApiResult('claude', {
    model: 'claude-x',
    content: [{ type: 'thinking', thinking: '折叠思考' }, { type: 'text', text: ' 克劳德正文 ' }],
    usage: { input_tokens: 8, output_tokens: 4 }
  });
  assert.equal(cl.content, '克劳德正文');
  assert.equal(cl.reasoning, '折叠思考');
  assert.equal(cl.usage.totalTokens, 12);

  const cut = Core.extractApiResult('deepseek', { choices: [{ finish_reason: 'length', message: { content: '' } }] });
  assert.equal(cut.content, '');
  assert.equal(cut.truncated, true);
});
