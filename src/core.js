/*!
 * RedBrief · core.js
 * 纯逻辑模块：URL 判定、Reddit .json 清洗去噪、排序截断、Prompt 拼接、设置归一化。
 * 不依赖 DOM / chrome API，可同时运行在 content script、popup、options 与 Node 测试中。
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';

  // ───────────────────────── 常量 ─────────────────────────

  var SEP = '====================';
  var MIN_COMMENT_CHARS = 15; // 少于该长度视为水评，剔除
  var MAX_ITEM_CAP = 1200; // 单条评论初始字符上限
  var MIN_ITEM_CAP = 140; // 单条评论字符下限（低于此值则改为减少条数）
  var MAX_REPLY_CAP = 600;
  var MIN_REPLY_CAP = 100;
  var POST_BODY_RATIO = 0.3; // 主帖正文最多占用总预算的比例

  var LEGEND =
    '（格式说明：[n] 为一级评论，按赞同数降序；"└─ ↳" 为该评论下的二级回复；▲ 后为赞同数）';

  var TAIL_NOTE =
    '以上为清洗后的帖子与评论文本（已剔除广告、机器人、已删除内容与水评）。请严格使用简体中文输出。';

  var DEFAULT_PROMPT = [
    '请阅读以下 Reddit 帖子及高赞评论，用简体中文快速提炼核心内容，方便用户在 1 分钟内看懂整篇讨论。',
    '输出要求：',
    '1. 严格按照以下 4 个板块输出，不要加开场白、结束语或多余的整体总结段。',
    '2. 每条要点控制在 1～2 句话内，重点结论加粗放句首，具体案例或数据用括号简写，避免大段文字堆砌。',
    '3. 忠于原文与评论数据，不编造未提及的信息；涉及专业名词、品牌或工具名时保留英文原名。',
    '输出结构：',
    '### 1. 一句话看懂原帖',
    '- 用 1～2 句话概括发帖人的背景、核心问题或讨论主题。',
    '### 2. 评论区主流观点（共识）',
    '- 提炼 3～5 条获赞最多、最核心的观点或共同经验。',
    '### 3. 争议与风险点',
    '- 提炼 2～3 条主要的反对意见、常见误区或潜在风险（如无明显争议可写“评论区意见较为一致，无明显争议”）。',
    '### 4. 可落地的实操建议',
    '- 提炼 3～5 条评论区给出的具体方法、工具或避坑建议。'
  ].join('\n');

  var PROMPT_PRESETS = {
    deep: {
      label: '1 分钟快速总结（原帖+共识+争议+建议）',
      template: DEFAULT_PROMPT
    },
    brief: {
      label: '精简要点（5 条以内）',
      template:
        '请用简体中文总结以下 Reddit 帖子及高赞评论，输出不超过 5 条要点，每条不超过 60 字；' +
        '最后单独指出最值得关注的 1 个争议点。'
    },
    action: {
      label: '实操建议清单（可执行）',
      template: [
        '请阅读以下 Reddit 帖子及高赞评论，用简体中文提炼可执行的实操建议：',
        '按优先级列出 5~8 条具体做法（说明做法、适用场景、注意事项）',
        '指出被多人验证有效的做法',
        '指出被质疑或存在风险的做法',
        '最后给出一句行动建议'
      ].join('\n')
    },
    custom: {
      label: '自定义模板（在下方编辑）',
      template: null
    }
  };

  var TARGETS = {
    // 网页跳转类
    chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/' },
    grok: { label: 'Grok', url: 'https://grok.com/' },
    copy: { label: '仅复制不跳转', url: '' },
    // API 直连类（direct 指向 API_PROVIDERS 的 id）
    'api-minimax': { label: 'MiniMax 直连总结', url: '', direct: 'minimax' },
    'api-openai': { label: 'ChatGPT / OpenAI 直连总结', url: '', direct: 'openai' },
    'api-claude': { label: 'Claude 直连总结', url: '', direct: 'claude' },
    'api-deepseek': { label: 'DeepSeek 直连总结', url: '', direct: 'deepseek' },
    'api-qwen': { label: '通义千问 Qwen 直连总结', url: '', direct: 'qwen' },
    'api-kimi': { label: 'Kimi 直连总结', url: '', direct: 'kimi' },
    // 兼容老版本已保存的 target 值
    minimax: { label: 'MiniMax 直连总结', url: '', direct: 'minimax' }
  };

  /**
   * 6 家 API 供应商的协议元数据。
   * protocol: 'openai' 走 chat/completions；'anthropic' 走 /messages；
   *           'minimax' 走 chat/completions 但带 reasoning_split，且不传 temperature。
   * tokenParam: 各家对最大输出 token 的参数名不同，不可混用。
   */
  var API_PROVIDERS = {
    minimax: {
      label: 'MiniMax',
      protocol: 'minimax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M4',
      models: ['MiniMax-M4', 'MiniMax-M3.1-Flash', 'MiniMax-M2.7'],
      tokenParam: 'max_completion_tokens',
      supportsEffort: true,
      keyUrl: 'https://platform.minimaxi.com/',
      note: '参照 WorkBuddy 配置：强制思考，不能关闭；不传 thinking.disabled / temperature / top_p。'
    },
    openai: {
      label: 'ChatGPT / OpenAI',
      protocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o4-mini'],
      tokenParam: 'max_completion_tokens',
      supportsEffort: false,
      keyUrl: 'https://platform.openai.com/api-keys',
      note: '标准 Chat Completions 接口；模型名按你账号实际可用的填写。'
    },
    claude: {
      label: 'Claude (Anthropic)',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-3-5-haiku-latest',
      models: ['claude-3-5-haiku-latest', 'claude-sonnet-4-5', 'claude-opus-4-1'],
      tokenParam: 'max_tokens',
      supportsEffort: false,
      keyUrl: 'https://console.anthropic.com/settings/keys',
      note: '走 Anthropic /v1/messages，密钥放在 x-api-key 请求头，需 anthropic-version。'
    },
    deepseek: {
      label: 'DeepSeek',
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      models: ['deepseek-chat', 'deepseek-reasoner'],
      tokenParam: 'max_tokens',
      supportsEffort: false,
      keyUrl: 'https://platform.deepseek.com/api_keys',
      note: 'OpenAI 兼容接口；deepseek-reasoner 的思考内容在 reasoning_content 字段。'
    },
    qwen: {
      label: '通义千问 Qwen',
      protocol: 'openai',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus',
      models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen3-235b-a22b'],
      tokenParam: 'max_tokens',
      supportsEffort: false,
      keyUrl: 'https://bailian.console.aliyun.com/',
      note: '阿里云百炼 OpenAI 兼容模式，baseUrl 必须带 /compatible-mode/v1。'
    },
    kimi: {
      label: 'Kimi (Moonshot)',
      protocol: 'openai',
      baseUrl: 'https://api.moonshot.cn/v1',
      model: 'moonshot-v1-8k',
      models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k', 'kimi-k2-0711-preview'],
      tokenParam: 'max_tokens',
      supportsEffort: false,
      keyUrl: 'https://platform.moonshot.cn/console/api-keys',
      note: 'OpenAI 兼容接口；上下文规格按模型名区分。'
    }
  };

  function defaultApiConfigs() {
    var out = {};
    Object.keys(API_PROVIDERS).forEach(function (id) {
      var p = API_PROVIDERS[id];
      out[id] = {
        enabled: false,
        apiKey: '',
        baseUrl: p.baseUrl,
        model: p.model,
        effort: 'default'
      };
    });
    return out;
  }

  var DEFAULTS = {
    target: 'chatgpt',
    promptMode: 'deep',
    customPrompt: DEFAULT_PROMPT,
    maxTopLevel: 70, // 高赞一级评论条数（需求区间 60~80）
    maxReplies: 2, // 每条评论下保留的二级回复数（1~2）
    autoReplies: true, // 预算不足时自动减少二级回复
    maxChars: 19000, // 总输出字符上限（需求区间 15000~20000）
    floatingButton: true,
    // 老版本 MiniMax 专属字段：保留以兼容已保存配置，normalizeSettings 会迁移到 apiConfigs
    minimaxEnabled: false,
    minimaxApiKey: '',
    minimaxModel: 'MiniMax-M4',
    minimaxBaseUrl: 'https://api.minimaxi.com/v1',
    minimaxEffort: 'default',
    // 新版本：6 家供应商统一配置
    apiConfigs: defaultApiConfigs(),
    activeProvider: 'minimax' // 设置页当前编辑哪家
  };

  // 机器人 / 已删除作者
  var BOT_AUTHORS = [
    'automoderator',
    'autotldr',
    'sneakpeekbot',
    'haikubot-1911',
    'b0trank',
    'botdefense',
    '[deleted]',
    '[removed]',
    'unknown'
  ];

  // 长度达标但无信息量的常见水评
  var FILLERS = [
    'this',
    'agreed',
    'i agree',
    'exactly',
    'exactly this',
    'so much this',
    'this is the way',
    'underrated comment',
    'came here to say this',
    'i came here to say this',
    'i was about to say this',
    'this needs more upvotes',
    'this deserves more attention',
    'this x1000',
    'second this',
    'what he said',
    'listen to this man',
    'thanks for sharing',
    'thank you for sharing',
    'great post',
    'well said',
    'so true',
    'bookmarked',
    'following',
    'underrated',
    'preach',
    'same here',
    'facts'
  ];

  // ───────────────────────── 小工具 ─────────────────────────

  function toInt(v) {
    var n = parseInt(v, 10);
    return isNaN(n) ? 0 : n;
  }

  function clampInt(v, lo, hi) {
    var n = toInt(v);
    if (n < lo) return lo;
    if (n > hi) return hi;
    return n;
  }

  function formatScore(n) {
    var v = toInt(n);
    if (v < 0) return String(v);
    if (v < 1000) return String(v);
    if (v < 1000000) {
      var k = v / 1000;
      return (k < 10 ? k.toFixed(1) : k.toFixed(0)).replace(/\.0$/, '') + 'k';
    }
    return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  }

  function formatDate(utc) {
    var s = toInt(utc);
    if (!s) return '未知';
    try {
      return new Date(s * 1000).toISOString().slice(0, 10);
    } catch (e) {
      return '未知';
    }
  }

  function safeChar(code) {
    if (!isFinite(code) || code < 0 || code > 0x10ffff) return '';
    try {
      return String.fromCodePoint(code);
    } catch (e) {
      return '';
    }
  }

  /** 解码 HTML 实体（&amp; 必须最后处理，避免 &amp;lt; 被二次解码） */
  function decodeEntities(str) {
    if (!str) return '';
    return String(str)
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
        return safeChar(parseInt(hex, 16));
      })
      .replace(/&#(\d+);/g, function (_, dec) {
        return safeChar(parseInt(dec, 10));
      })
      .replace(/&amp;/g, '&');
  }

  function shortenUrl(u) {
    var s = String(u).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (s.length <= 60) return s;
    return s.slice(0, 57) + '…';
  }

  /** 清洗正文：实体解码、去零宽字符、图片/长链接瘦身、去 Reddit 占位、压缩空白 */
  function cleanText(raw) {
    if (raw == null) return '';
    var s = String(raw);
    s = decodeEntities(s);
    s = s.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '');
    s = s.replace(/\r\n?/g, '\n');

    // 图片 → [图片：alt]
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, function (_, alt) {
      var a = String(alt || '').trim();
      return a ? '[图片：' + a + ']' : '[图片]';
    });
    // markdown 链接 → 文字(短链)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)[^)]*\)/g, function (_, txt, url) {
      var label = String(txt || '').trim();
      var short = shortenUrl(url);
      if (!label || label === short) return short;
      return label + '(' + short + ')';
    });
    // 过长的裸链接瘦身
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s)\]]{40,})/g, function (m, pre, url) {
      return pre + shortenUrl(url);
    });

    // Reddit 占位行
    s = s.replace(/^[ \t]*\[(link|comment)\][ \t]*$/gim, '');
    // 行尾空白、行内连续空格、连续空行
    s = s.replace(/[ \t]+$/gm, '');
    s = s.replace(/[ \t]{2,}/g, ' ');
    s = s.replace(/\n{3,}/g, '\n\n');
    s = s.replace(/^\s+|\s+$/g, '');
    return s;
  }

  /** 在句子边界处截断，避免把话切断 */
  function truncate(text, cap) {
    if (!text) return '';
    var t = String(text);
    if (t.length <= cap) return t;
    var MARK = '…（已截断）';
    var win = t.slice(0, cap);
    var minCut = Math.floor(cap * 0.55);
    var cut = -1;
    var re = /[.!?。！？\n]/g;
    var m;
    while ((m = re.exec(win)) !== null) {
      if (m.index >= minCut) cut = m.index + 1;
    }
    if (cut < minCut) cut = cap;
    return t.slice(0, cut).replace(/\s+$/, '') + MARK;
  }

  // ───────────────────────── 过滤规则 ─────────────────────────

  /** 剔除广告、机器人、已删除内容。返回 true 表示保留。 */
  function filterComment(c) {
    if (!c) return false;
    var author = String(c.author == null ? '' : c.author).trim();
    var lower = author.toLowerCase();
    var body = String(c.body == null ? '' : c.body).trim();

    if (!body) return false;
    if (BOT_AUTHORS.indexOf(lower) !== -1) return false;
    if (c.promoted || c.isSponsored || c.sponsored || c.ad) return false;
    if (c.kind === 'more' || c.kind === 'ad') return false;
    if (/^\[(deleted|removed)\]$/i.test(body)) return false;
    if (/^\[comment removed\]/i.test(body)) return false;
    if (/^this (post|comment) has been removed/i.test(body)) return false;
    return true;
  }

  /** 判断清洗后的文本是否有信息量（过短 / 纯链接 / 纯符号 / 套话水评 → 剔除） */
  function isMeaningful(text) {
    if (!text) return false;
    var t = String(text).trim();
    if (!t) return false;

    var norm = t
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[!.。！~～*_`"'“”‘’]+$/g, '')
      .trim();
    if (FILLERS.indexOf(norm) !== -1) return false;

    if (t.length < MIN_COMMENT_CHARS) return false;
    if (!/[\p{L}\p{N}]/u.test(t)) return false;
    if (/^(https?:\/\/\S+\s*)+$/i.test(t)) return false;
    return true;
  }

  function keepComment(c) {
    if (!filterComment(c)) return false;
    return isMeaningful(cleanText(c.body));
  }

  // ───────────────────────── URL ─────────────────────────

  var POST_RE = /^https?:\/\/([a-z0-9-]+\.)*reddit\.com\/r\/[^/?#]+\/comments\/[^/?#]+/i;

  function isPostUrl(url) {
    return POST_RE.test(String(url || ''));
  }

  function buildJsonUrl(pageUrl, opt) {
    var o = opt || {};
    var u = new URL(pageUrl);
    var path = u.pathname.replace(/\/+$/, '');
    var limit = clampInt(o.limit == null ? 150 : o.limit, 1, 500);
    var depth = clampInt(o.depth == null ? 2 : o.depth, 1, 10);
    var sort = o.sort || 'top';
    return (
      u.origin +
      path +
      '.json?sort=' +
      encodeURIComponent(sort) +
      '&limit=' +
      limit +
      '&depth=' +
      depth +
      '&raw_json=1'
    );
  }

  // ───────────────────────── 解析 .json ─────────────────────────

  function normalizePost(d) {
    var isSelf = d.is_self !== false;
    return {
      id: d.id || '',
      subreddit: d.subreddit_name_prefixed
        ? String(d.subreddit_name_prefixed).replace(/^r\//i, '')
        : String(d.subreddit || ''),
      title: cleanText(d.title || '').replace(/\n+/g, ' '),
      author: d.author || '[deleted]',
      score: toInt(d.score),
      numComments: toInt(d.num_comments),
      createdUtc: toInt(d.created_utc),
      url: d.permalink ? 'https://www.reddit.com' + d.permalink : String(d.url || ''),
      externalUrl: isSelf ? '' : String(d.url || ''),
      linkFlair: cleanText(d.link_flair_text || ''),
      over18: !!d.over_18,
      body: cleanText(d.selftext || '')
    };
  }

  function normalizeComment(child, depth) {
    if (!child || child.kind !== 't1' || !child.data) return null;
    var d = child.data;
    if (!filterComment(d)) return null;
    var body = cleanText(d.body || '');
    if (!isMeaningful(body)) return null;

    var node = {
      id: d.id || '',
      author: String(d.author || '[unknown]'),
      score: toInt(d.score),
      body: body,
      permalink: d.permalink || '',
      depth: depth,
      replies: []
    };

    if (depth === 0) {
      var kids =
        d.replies && d.replies.data && Array.isArray(d.replies.data.children)
          ? d.replies.data.children
          : [];
      for (var i = 0; i < kids.length; i++) {
        var r = normalizeComment(kids[i], 1);
        if (r) node.replies.push(r);
      }
      node.replies.sort(function (a, b) {
        return b.score - a.score;
      });
    }
    return node;
  }

  /**
   * 解析 Reddit 帖子 .json 响应
   * @returns {{post:Object, comments:Array, rawTopLevel:number, rawTotal:number}}
   */
  function parseListing(json) {
    if (!Array.isArray(json) || !json.length) {
      throw new Error('Reddit 返回的数据格式异常（不是预期的 .json 数组）');
    }
    var postChildren = (json[0] && json[0].data && json[0].data.children) || [];
    var postChild = null;
    for (var i = 0; i < postChildren.length; i++) {
      if (postChildren[i] && postChildren[i].kind === 't3') {
        postChild = postChildren[i];
        break;
      }
    }
    if (!postChild) postChild = postChildren[0];
    if (!postChild || !postChild.data) {
      throw new Error('未能在返回数据中找到帖子主体');
    }

    var rawComments = (json[1] && json[1].data && json[1].data.children) || [];
    var comments = [];
    var rawTotal = 0;
    for (var k = 0; k < rawComments.length; k++) {
      rawTotal++;
      var n = normalizeComment(rawComments[k], 0);
      if (n) comments.push(n);
    }

    return {
      post: normalizePost(postChild.data),
      comments: comments,
      rawTopLevel: rawComments.length,
      rawTotal: rawTotal
    };
  }

  // ───────────────────────── 排序与篇幅控制 ─────────────────────────

  /** 取前 N 条高赞一级评论，并为每条保留赞同最高的 M 条二级回复 */
  function selectComments(comments, opt) {
    var o = opt || {};
    var maxTop = clampInt(o.maxTopLevel == null ? DEFAULTS.maxTopLevel : o.maxTopLevel, 1, 200);
    var maxReplies = clampInt(o.maxReplies == null ? DEFAULTS.maxReplies : o.maxReplies, 0, 5);

    var sorted = (comments || []).slice().sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.body.length !== a.body.length) return b.body.length - a.body.length;
      return String(a.id).localeCompare(String(b.id));
    });

    return sorted.slice(0, maxTop).map(function (c) {
      var replies = (c.replies || []).slice().sort(function (a, b) {
        return b.score - a.score;
      });
      return {
        id: c.id,
        author: c.author,
        score: c.score,
        body: c.body,
        permalink: c.permalink,
        depth: 0,
        replies: replies.slice(0, maxReplies)
      };
    });
  }

  function renderReply(r, cap) {
    return '  └─ ↳ ▲ ' + formatScore(r.score) + ' · u/' + r.author + '：' + truncate(r.body, cap);
  }

  function renderBlock(c, idx, cap, replies, replyCap) {
    var s =
      '[' + idx + '] ▲ ' + formatScore(c.score) + ' · u/' + c.author + '\n' + truncate(c.body, cap);
    for (var i = 0; i < replies.length; i++) {
      s += '\n' + renderReply(replies[i], replyCap);
    }
    return s;
  }

  function joinLen(blocks) {
    if (!blocks.length) return 0;
    var n = 0;
    for (var i = 0; i < blocks.length; i++) n += blocks[i].length;
    return n + 2 * (blocks.length - 1);
  }

  /**
   * 在字符预算内渲染评论区。
   * 优先级：保住一级评论条数 → 单条尽量完整 → 预算有余再补二级回复。
   */
  function renderComments(selected, budget, opt) {
    var o = opt || {};
    var maxReplies = clampInt(o.maxReplies == null ? 0 : o.maxReplies, 0, 5);
    var reserve = o.autoReplies && maxReplies > 0 ? 0.8 : 1;

    var parents = selected.slice();
    var cap = MAX_ITEM_CAP;
    var blocks = [];
    var guard = 0;

    while (guard++ < 600) {
      blocks = parents.map(function (c, i) {
        return renderBlock(c, i + 1, cap, [], 0);
      });
      if (joinLen(blocks) <= budget * reserve) break;
      if (cap > MIN_ITEM_CAP) {
        cap = Math.max(MIN_ITEM_CAP, Math.floor(cap * 0.88));
        continue;
      }
      if (parents.length > 1) {
        var drop = Math.max(1, Math.ceil(parents.length * 0.06));
        parents = parents.slice(0, Math.max(1, parents.length - drop));
        continue;
      }
      break;
    }

    var replyCap = Math.max(MIN_REPLY_CAP, Math.min(cap, MAX_REPLY_CAP));
    var chosen = parents.map(function () {
      return [];
    });
    var used = joinLen(blocks);
    var replyCount = 0;

    if (maxReplies > 0) {
      for (var round = 0; round < maxReplies; round++) {
        var added = 0;
        for (var i = 0; i < parents.length; i++) {
          var cand = (parents[i].replies || [])[round];
          if (!cand) continue;
          var piece = renderReply(cand, replyCap);
          var extra = '\n' + piece;
          if (used + extra.length > budget) continue;
          blocks[i] += extra;
          chosen[i].push(cand);
          used += extra.length;
          replyCount++;
          added++;
        }
        if (!added) break;
      }
    }

    var text = blocks.join('\n\n');
    if (text.length > budget) text = text.slice(0, Math.max(0, budget));

    var truncated = 0;
    for (var p = 0; p < parents.length; p++) {
      if (parents[p].body.length > cap) truncated++;
      for (var q = 0; q < chosen[p].length; q++) {
        if (chosen[p][q].body.length > replyCap) truncated++;
      }
    }

    return {
      text: text,
      topLevel: parents.length,
      replies: replyCount,
      cap: cap,
      replyCap: replyCap,
      truncated: truncated,
      dropped: selected.length - parents.length
    };
  }

  function buildHeader(post) {
    var lines = [];
    lines.push('【帖子信息】');
    lines.push('版块：r/' + (post.subreddit || 'unknown'));
    lines.push('标题：' + (post.title || '（无标题）'));
    lines.push(
      '作者：u/' +
        (post.author || '[deleted]') +
        ' ｜ 赞同：' +
        formatScore(post.score) +
        ' ｜ 评论数：' +
        toInt(post.numComments) +
        ' ｜ 发布：' +
        formatDate(post.createdUtc)
    );
    if (post.linkFlair) lines.push('标签：' + post.linkFlair);
    if (post.over18) lines.push('提示：NSFW 帖子');
    lines.push('链接：' + (post.url || ''));
    if (post.externalUrl) lines.push('外链：' + shortenUrl(post.externalUrl));
    lines.push('');
    lines.push('【主帖正文】');
    lines.push(post.body || '（无正文，链接帖）');
    return lines.join('\n');
  }

  /** 替换用户模板中的占位符 */
  function fillTemplate(template, post, count) {
    var map = {
      '{{subreddit}}': post.subreddit || '',
      '{{title}}': post.title || '',
      '{{url}}': post.url || '',
      '{{author}}': post.author || '',
      '{{count}}': String(count == null ? 0 : count)
    };
    var s = String(template || '');
    Object.keys(map).forEach(function (key) {
      s = s.split(key).join(map[key]);
    });
    return s;
  }

  /**
   * 拼接最终 Prompt。
   * @param {{post:Object, comments:Array, template?:string, maxChars?:number,
   *          maxTopLevel?:number, maxReplies?:number, autoReplies?:boolean,
   *          rawTopLevel?:number, source?:string}} params
   */
  function buildPrompt(params) {
    var o = Object.assign({}, DEFAULTS, params || {});
    if (!o.post) throw new Error('缺少帖子数据');

    var maxChars = clampInt(o.maxChars, 2000, 200000);
    var tpl =
      o.template && String(o.template).trim() ? String(o.template).trim() : DEFAULT_PROMPT;
    tpl = fillTemplate(tpl, o.post, o.rawTopLevel == null ? (o.comments || []).length : o.rawTopLevel);

    var post = Object.assign({}, o.post);
    var postCap = Math.max(500, Math.floor(maxChars * POST_BODY_RATIO));
    var postTruncated = !!post.body && post.body.length > postCap;
    if (postTruncated) post.body = truncate(post.body, postCap);

    var header = buildHeader(post);
    var head = tpl + '\n\n' + SEP + '\n' + header + '\n\n【高赞评论】\n' + LEGEND + '\n\n';
    var tail = '\n\n' + SEP + '\n' + TAIL_NOTE;
    var budget = Math.max(300, maxChars - head.length - tail.length);

    var selected = selectComments(o.comments, {
      maxTopLevel: o.maxTopLevel,
      maxReplies: o.maxReplies
    });
    var built = renderComments(selected, budget, {
      maxReplies: o.maxReplies,
      autoReplies: !!o.autoReplies
    });

    var text = head + built.text + tail;
    var hardCut = false;
    if (text.length > maxChars) {
      text =
        text.slice(0, Math.max(0, maxChars - 24)).replace(/\s+$/, '') + '\n…（内容已截断）';
      hardCut = true;
    }

    return {
      text: text,
      stats: {
        subreddit: post.subreddit,
        title: post.title,
        source: o.source || 'json',
        rawTopLevel: o.rawTopLevel == null ? (o.comments || []).length : toInt(o.rawTopLevel),
        keptTopLevel: (o.comments || []).length,
        topLevel: built.topLevel,
        replies: built.replies,
        droppedTopLevel: built.dropped,
        cap: built.cap,
        replyCap: built.replyCap,
        truncatedItems: built.truncated + (postTruncated ? 1 : 0),
        postChars: header.length,
        chars: text.length,
        hardCut: hardCut
      }
    };
  }

  // ───────────────────────── API 直连协议 ─────────────────────────

  /** target → 供应商 id；非直连 target 返回 null */
  function getDirectProvider(target) {
    var t = TARGETS[target];
    return t && t.direct ? t.direct : null;
  }

  /**
   * 构造直连请求。三家协议族：
   * - anthropic：/messages + x-api-key + anthropic-version
   * - minimax：chat/completions + reasoning_split，且不传 temperature / top_p / thinking.disabled
   * - openai：标准 chat/completions（deepseek / qwen / kimi / openai）
   */
  function buildApiRequest(providerId, text, config) {
    var p = API_PROVIDERS[providerId];
    if (!p) throw new Error('未知的直连服务商：' + providerId);
    var cfg = config || {};
    var key = String(cfg.apiKey == null ? '' : cfg.apiKey).trim();
    if (!key) throw new Error('未填写 ' + p.label + ' API Key（请在插件设置中填写）');

    var base = String(cfg.baseUrl || p.baseUrl).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) base = p.baseUrl;
    var model = String(cfg.model || p.model).trim() || p.model;

    if (p.protocol === 'anthropic') {
      return {
        url: base + '/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01'
        },
        body: {
          model: model,
          max_tokens: 12000,
          messages: [{ role: 'user', content: text }]
        }
      };
    }

    var body = { model: model, messages: [{ role: 'user', content: text }] };
    body[p.tokenParam] = 12000;
    if (p.protocol === 'minimax') {
      body.reasoning_split = true;
      if (cfg.effort && cfg.effort !== 'default') body.reasoning_effort = cfg.effort;
    }
    return {
      url: base + '/chat/completions',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key
      },
      body: body
    };
  }

  /** 从各家响应体中统一抽取正文、思考过程与用量 */
  function extractApiResult(providerId, data, fallbackModel) {
    var p = API_PROVIDERS[providerId];
    var protocol = p ? p.protocol : 'openai';
    var content = '';
    var reasoning = '';
    var usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    var u = (data && data.usage) || {};

    if (protocol === 'anthropic') {
      var blocks = (data && data.content) || [];
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        if (!b) continue;
        if (b.type === 'text' && b.text) content += b.text;
        if (b.type === 'thinking' && (b.thinking || b.text)) reasoning += b.thinking || b.text;
      }
      usage.promptTokens = u.input_tokens || 0;
      usage.completionTokens = u.output_tokens || 0;
    } else {
      var choice = (data && data.choices && data.choices[0]) || null;
      var message = (choice && choice.message) || {};
      content = String(message.content || '');
      reasoning = String(message.reasoning_content || message.reasoning || '');
      usage.promptTokens = u.prompt_tokens || 0;
      usage.completionTokens = u.completion_tokens || 0;
      if (choice && choice.finish_reason === 'length' && !content.trim()) {
        content = '__EMPTY_TRUNCATED__';
      }
    }
    usage.totalTokens = u.total_tokens || usage.promptTokens + usage.completionTokens || 0;

    return {
      content: content === '__EMPTY_TRUNCATED__' ? '' : content.trim(),
      reasoning: reasoning.trim(),
      model: (data && data.model) || fallbackModel || '',
      usage: usage,
      truncated: content === '__EMPTY_TRUNCATED__'
    };
  }

  function extractApiError(providerId, data, status) {
    var label = (API_PROVIDERS[providerId] && API_PROVIDERS[providerId].label) || 'API';
    var msg = '';
    if (data && data.error) {
      msg = data.error.message || data.error.msg ||
        (typeof data.error === 'string' ? data.error : '');
    }
    if (!msg && data && data.base_resp) msg = data.base_resp.status_msg || data.base_resp.status_code;
    if (!msg && status) msg = 'HTTP ' + status;
    return label + ' 接口报错：' + (msg || '未知错误');
  }

  // ───────────────────────── 设置 ─────────────────────────

  function normalizeSettings(raw) {
    var s = Object.assign({}, DEFAULTS, raw || {});

    if (!TARGETS[s.target]) s.target = DEFAULTS.target;
    if (!PROMPT_PRESETS[s.promptMode]) s.promptMode = DEFAULTS.promptMode;

    s.maxTopLevel = clampInt(s.maxTopLevel, 1, 200);
    s.maxReplies = clampInt(s.maxReplies, 0, 5);
    s.maxChars = clampInt(s.maxChars, 2000, 200000);
    s.autoReplies = !!s.autoReplies;
    s.floatingButton = !!s.floatingButton;
    s.minimaxEnabled = !!s.minimaxEnabled;

    s.customPrompt = String(s.customPrompt == null ? '' : s.customPrompt) || DEFAULT_PROMPT;
    s.minimaxApiKey = String(s.minimaxApiKey == null ? '' : s.minimaxApiKey).trim();
    s.minimaxModel = String(s.minimaxModel || DEFAULTS.minimaxModel);
    s.minimaxBaseUrl = String(s.minimaxBaseUrl || DEFAULTS.minimaxBaseUrl).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(s.minimaxBaseUrl)) s.minimaxBaseUrl = DEFAULTS.minimaxBaseUrl;

    var efforts = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
    if (efforts.indexOf(s.minimaxEffort) === -1) s.minimaxEffort = 'default';

    // 归一化 6 家供应商配置。注意 incoming 可能缺省，必须逐家重建，不能共享 DEFAULTS 的引用。
    var incoming = (raw && raw.apiConfigs) || {};
    var configs = defaultApiConfigs();
    Object.keys(API_PROVIDERS).forEach(function (id) {
      var given = incoming[id] || {};
      var base = configs[id];
      base.enabled = !!given.enabled;
      base.apiKey = String(given.apiKey == null ? '' : given.apiKey).trim();
      base.baseUrl = String(given.baseUrl || base.baseUrl).replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base.baseUrl)) base.baseUrl = API_PROVIDERS[id].baseUrl;
      base.model = String(given.model || base.model).trim() || API_PROVIDERS[id].model;
      base.effort = efforts.indexOf(given.effort) === -1 ? 'default' : given.effort;
    });

    // 老版本 MiniMax 配置迁移：仅在对应新字段为空时回填，避免反向覆盖用户在设置页新改的值。
    var mm = configs.minimax;
    if (!mm.apiKey && s.minimaxApiKey) mm.apiKey = s.minimaxApiKey;
    if (!mm.enabled && s.minimaxEnabled) mm.enabled = true;
    if (mm.baseUrl === API_PROVIDERS.minimax.baseUrl && s.minimaxBaseUrl !== DEFAULTS.minimaxBaseUrl) {
      mm.baseUrl = s.minimaxBaseUrl;
    }
    if (mm.model === API_PROVIDERS.minimax.model && s.minimaxModel !== DEFAULTS.minimaxModel) {
      mm.model = s.minimaxModel;
    }
    if (mm.effort === 'default' && s.minimaxEffort !== 'default') mm.effort = s.minimaxEffort;
    s.apiConfigs = configs;

    return s;
  }

  /** 读取并归一化设置（storage 需实现 chrome.storage.local 风格的 get） */
  function loadSettings(storage) {
    if (!storage || typeof storage.get !== 'function') {
      return Promise.resolve(normalizeSettings({}));
    }
    return Promise.resolve(storage.get(Object.keys(DEFAULTS)))
      .then(function (raw) {
        return normalizeSettings(raw);
      })
      .catch(function () {
        return normalizeSettings({});
      });
  }

  function resolveTemplate(settings) {
    var s = normalizeSettings(settings);
    var preset = PROMPT_PRESETS[s.promptMode];
    if (!preset || !preset.template) return s.customPrompt || DEFAULT_PROMPT;
    return preset.template;
  }

  // ───────────────────────── 导出 ─────────────────────────

  var api = {
    VERSION: VERSION,
    SEP: SEP,
    MIN_COMMENT_CHARS: MIN_COMMENT_CHARS,
    DEFAULT_PROMPT: DEFAULT_PROMPT,
    PROMPT_PRESETS: PROMPT_PRESETS,
    TARGETS: TARGETS,
    API_PROVIDERS: API_PROVIDERS,
    defaultApiConfigs: defaultApiConfigs,
    getDirectProvider: getDirectProvider,
    buildApiRequest: buildApiRequest,
    extractApiResult: extractApiResult,
    extractApiError: extractApiError,
    DEFAULTS: DEFAULTS,

    toInt: toInt,
    clampInt: clampInt,
    formatScore: formatScore,
    formatDate: formatDate,
    decodeEntities: decodeEntities,
    cleanText: cleanText,
    truncate: truncate,
    shortenUrl: shortenUrl,
    fillTemplate: fillTemplate,

    filterComment: filterComment,
    isMeaningful: isMeaningful,
    keepComment: keepComment,

    isPostUrl: isPostUrl,
    buildJsonUrl: buildJsonUrl,

    parseListing: parseListing,
    selectComments: selectComments,
    renderComments: renderComments,
    buildPrompt: buildPrompt,

    normalizeSettings: normalizeSettings,
    loadSettings: loadSettings,
    resolveTemplate: resolveTemplate
  };

  root.RedBriefCore = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
