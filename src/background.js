/*!
 * RedBrief · background.js (MV3 service worker)
 * 职责：编排「抓取 → 清洗 → 拼 Prompt → 写剪贴板 → 跳转目标 AI」，并提供 6 家 API 直连总结。
 */
importScripts('core.js');

var Core = self.RedBriefCore;
var OFFSCREEN_PATH = 'src/offscreen.html';
var CONTENT_FILES = ['src/core.js', 'src/content.js'];
var CONTENT_CSS = ['src/content.css'];

// ───────────────────────── 设置 ─────────────────────────

function getSettings() {
  return Core.loadSettings(chrome.storage.local);
}

function saveSettings(patch) {
  return chrome.storage.local.set(patch);
}

// ───────────────────────── 剪贴板 ─────────────────────────

async function ensureOffscreen() {
  var has = false;
  if (typeof chrome.offscreen !== 'undefined') {
    if (typeof chrome.offscreen.hasDocument === 'function') {
      has = await chrome.offscreen.hasDocument();
    } else {
      var url = chrome.runtime.getURL(OFFSCREEN_PATH);
      var contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      has = contexts.some(function (c) {
        return c.documentUrl === url;
      });
    }
  }
  if (has) return true;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['CLIPBOARD'],
      justification: '将拼好的中文总结 Prompt 写入系统剪贴板'
    });
    return true;
  } catch (e) {
    if (String(e && e.message).indexOf('Only a single offscreen') !== -1) return true;
    return false;
  }
}

async function copyToClipboard(text, tabId) {
  var errors = [];

  // ① offscreen 文档（不受页面焦点影响，最稳）
  try {
    var ready = await ensureOffscreen();
    if (ready) {
      var res = await chrome.runtime.sendMessage({ type: 'RB_OFFSCREEN_COPY', text: text });
      if (res && res.ok) return { ok: true, via: 'offscreen' };
      errors.push('offscreen: ' + ((res && res.error) || '未知错误'));
    } else {
      errors.push('offscreen: 无法创建离屏文档');
    }
  } catch (e) {
    errors.push('offscreen: ' + (e && e.message));
  }

  // ② 退回到内容脚本（需要页面处于前台）
  if (tabId != null) {
    try {
      var res2 = await chrome.tabs.sendMessage(tabId, { type: 'RB_COPY', text: text });
      if (res2 && res2.ok) return { ok: true, via: 'content' };
      errors.push('content: ' + ((res2 && res2.error) || '未知错误'));
    } catch (e) {
      errors.push('content: ' + (e && e.message));
    }
  }

  return { ok: false, error: errors.join(' | ') };
}

// ───────────────────────── 抓取 ─────────────────────────

function fetchJson(url, credentials) {
  return fetch(url, {
    method: 'GET',
    credentials: credentials || 'include',
    headers: { Accept: 'application/json' },
    cache: 'no-store'
  }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text().then(function (t) {
      try {
        return JSON.parse(t);
      } catch (e) {
        throw new Error('返回内容不是 JSON（可能被风控拦截）');
      }
    });
  });
}

/** 后台兜底抓取（当内容脚本不可用时） */
async function fetchAndBuildInBackground(pageUrl, settings) {
  var urls = [
    Core.buildJsonUrl(pageUrl, { limit: 150, depth: 2, sort: 'top' }),
    Core.buildJsonUrl(pageUrl.replace(/^(https?:\/\/)([^/]+)/, '$1old.reddit.com'), {
      limit: 150,
      depth: 2,
      sort: 'top'
    })
  ];

  var lastErr = null;
  for (var i = 0; i < urls.length; i++) {
    try {
      var json = await fetchJson(urls[i], 'include');
      var parsed = Core.parseListing(json);
      return Core.buildPrompt({
        post: parsed.post,
        comments: parsed.comments,
        rawTopLevel: parsed.rawTopLevel,
        template: Core.resolveTemplate(settings),
        maxChars: settings.maxChars,
        maxTopLevel: settings.maxTopLevel,
        maxReplies: settings.maxReplies,
        autoReplies: settings.autoReplies,
        source: i === 0 ? 'json' : 'json(old.reddit)'
      });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('抓取失败');
}

async function ensureContentScript(tabId) {
  try {
    var pong = await chrome.tabs.sendMessage(tabId, { type: 'RB_PING' });
    if (pong && pong.ok) return true;
  } catch (e) {
    /* 未注入，下面补注入 */
  }
  try {
    await chrome.scripting.insertCSS({ target: { tabId: tabId }, files: CONTENT_CSS });
  } catch (e) {
    /* CSS 失败不致命 */
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: CONTENT_FILES });
    return true;
  } catch (e) {
    return false;
  }
}

/** 优先让内容脚本（同源、带登录态）抓取并拼接，失败则后台兜底 */
async function buildPromptForTab(tabId, pageUrl, settings) {
  var injected = await ensureContentScript(tabId);

  if (injected) {
    try {
      var res = await chrome.tabs.sendMessage(tabId, { type: 'RB_BUILD', settings: settings });
      if (res && res.ok && res.text) return res;
      if (res && res.error) throw new Error(res.error);
    } catch (e) {
      if (!Core.isPostUrl(pageUrl)) throw e;
    }
  }

  if (!Core.isPostUrl(pageUrl)) {
    throw new Error('当前页面不是 Reddit 帖子详情页');
  }
  return await fetchAndBuildInBackground(pageUrl, settings);
}

// ───────────────────────── API 直连 ─────────────────────────

/** 统一调用 6 家供应商：协议差异由 core.buildApiRequest / extractApiResult 吸收 */
async function callDirectApi(text, settings) {
  var providerId = Core.getDirectProvider(settings.target);
  if (!providerId) throw new Error('当前目标不是 API 直连模式');
  var label = (Core.API_PROVIDERS[providerId] || {}).label || 'API';
  var cfg = (settings.apiConfigs && settings.apiConfigs[providerId]) || {};
  var req = Core.buildApiRequest(providerId, text, cfg);
  var started = Date.now();

  var resp = await fetch(req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify(req.body)
  });

  var data = null;
  try {
    data = await resp.json();
  } catch (e) {
    throw new Error(label + ' 返回非 JSON（HTTP ' + resp.status + '）');
  }

  if (!resp.ok || (data && data.error) || (data && data.base_resp && data.base_resp.status_code)) {
    throw new Error(Core.extractApiError(providerId, data, resp.status));
  }

  var result = Core.extractApiResult(providerId, data, cfg.model);
  if (!result.content) {
    if (result.truncated) {
      throw new Error(label + ' 输出被长度限制截断且正文为空，请调高输出上限或降低思考深度');
    }
    throw new Error(label + ' 未返回正文内容');
  }

  return {
    ok: true,
    content: result.content,
    reasoning: result.reasoning,
    model: result.model,
    usage: result.usage,
    provider: providerId,
    elapsedMs: Date.now() - started
  };
}

// ───────────────────────── 主流程 ─────────────────────────

async function resolveTab(sender, msg) {
  if (msg && msg.tabId != null) {
    try {
      return await chrome.tabs.get(msg.tabId);
    } catch (e) {
      /* 继续用活动标签页 */
    }
  }
  if (sender && sender.tab && sender.tab.id != null) return sender.tab;
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function runFlow(msg, sender) {
  var settings = await getSettings();
  var tab = await resolveTab(sender, msg);
  if (!tab || tab.id == null) throw new Error('找不到当前标签页');

  var pageUrl = (msg && msg.url) || tab.url || '';
  if (!Core.isPostUrl(pageUrl)) {
    throw new Error('请先打开一个 Reddit 帖子详情页（地址形如 reddit.com/r/版块/comments/…）');
  }

  var built = await buildPromptForTab(tab.id, pageUrl, settings);
  var copy = await copyToClipboard(built.text, tab.id);

  var stats = Object.assign({}, built.stats, {
    copied: copy.ok,
    copyVia: copy.via || '',
    copyError: copy.ok ? '' : copy.error || ''
  });

  var target = Core.TARGETS[settings.target] || Core.TARGETS.chatgpt;
  var openUrl = target.url;

  // API 直连：不跳转网页，改为调用所选供应商接口
  var providerId = Core.getDirectProvider(settings.target);
  if (providerId) {
    var label = (Core.API_PROVIDERS[providerId] || {}).label || 'API';
    var cfg = (settings.apiConfigs && settings.apiConfigs[providerId]) || {};
    if (!cfg.enabled || !cfg.apiKey) {
      return {
        ok: true,
        stats: stats,
        target: settings.target,
        provider: providerId,
        opened: false,
        needsApiKey: true,
        message: '已复制到剪贴板。' + label + ' 直连需先在设置中开启并填写 API Key。'
      };
    }
    try {
      var direct = await callDirectApi(built.text, settings);
      await chrome.storage.local.set({
        lastSummary: {
          content: direct.content,
          reasoning: direct.reasoning,
          model: direct.model,
          provider: providerId,
          usage: direct.usage,
          elapsedMs: direct.elapsedMs,
          stats: stats,
          at: Date.now()
        }
      });
      return {
        ok: true,
        stats: stats,
        target: settings.target,
        provider: providerId,
        opened: false,
        direct: direct,
        message: '已复制，并完成 ' + label + ' 总结'
      };
    } catch (e) {
      return {
        ok: false,
        stats: stats,
        target: settings.target,
        provider: providerId,
        error: String(e && e.message ? e.message : e),
        message: label + ' 调用失败：' + String(e && e.message ? e.message : e)
      };
    }
  }

  var opened = false;
  if (openUrl) {
    var delay = msg && msg.source === 'popup' ? 700 : 1300;
    setTimeout(function () {
      chrome.tabs.create({ url: openUrl, active: true });
    }, delay);
    opened = true;
  }

  return {
    ok: true,
    stats: stats,
    target: settings.target,
    opened: opened,
    openUrl: openUrl,
    message:
      '已复制 ' +
      stats.topLevel +
      ' 条高赞评论' +
      (stats.replies ? '（含 ' + stats.replies + ' 条回复）' : '') +
      (opened ? '，请在新页面直接粘贴发送' : '')
  };
}

async function testDirectApi() {
  var settings = await getSettings();
  var providerId = settings.activeProvider || 'minimax';
  if (!Core.API_PROVIDERS[providerId]) throw new Error('请先在设置页选择一个直连服务商');
  var probe = Object.assign({}, settings, { target: 'api-' + providerId });
  var res = await callDirectApi('请用一句话回复：连接测试成功。', probe);
  return { ok: true, provider: providerId, model: res.model, content: res.content };
}

// ───────────────────────── 消息路由 ─────────────────────────

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return false;

  if (msg.type === 'RB_RUN') {
    runFlow(msg, sender)
      .then(function (r) {
        sendResponse(r);
      })
      .catch(function (e) {
        sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
      });
    return true;
  }

  if (msg.type === 'RB_OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'RB_OPEN_RESULT') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/result.html'), active: true });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'RB_TEST_DIRECT' || msg.type === 'RB_TEST_MINIMAX') {
    testDirectApi()
      .then(function (r) {
        sendResponse(r);
      })
      .catch(function (e) {
        sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
      });
    return true;
  }

  if (msg.type === 'RB_GET_SETTINGS') {
    getSettings().then(function (s) {
      sendResponse({ ok: true, settings: s });
    });
    return true;
  }

  if (msg.type === 'RB_SAVE_SETTINGS') {
    saveSettings(msg.patch || {}).then(function () {
      return getSettings();
    }).then(function (s) {
      broadcastSettings(s);
      sendResponse({ ok: true, settings: s });
    });
    return true;
  }

  return false;
});

function broadcastSettings(settings) {
  chrome.tabs.query({ url: '*://*.reddit.com/*' }, function (tabs) {
    (tabs || []).forEach(function (t) {
      if (t.id == null) return;
      chrome.tabs.sendMessage(t.id, { type: 'RB_SETTINGS', settings: settings }).catch(function () {});
    });
  });
}

// 首次安装 / 升级时补齐默认值
chrome.runtime.onInstalled.addListener(function () {
  chrome.storage.local.get(Object.keys(Core.DEFAULTS), function (raw) {
    var patch = {};
    Object.keys(Core.DEFAULTS).forEach(function (k) {
      if (raw[k] === undefined) patch[k] = Core.DEFAULTS[k];
    });
    if (Object.keys(patch).length) chrome.storage.local.set(patch);
  });
});
