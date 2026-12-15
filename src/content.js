/*!
 * RedBrief · content.js
 * 在 Reddit 帖子详情页注入右下角悬浮按钮；响应后台指令，完成同源 .json 抓取、清洗与 Prompt 拼接。
 */
(function () {
  'use strict';

  if (window.__RedBriefInjected) return;
  window.__RedBriefInjected = true;

  var Core = window.RedBriefCore;
  if (!Core) return;

  var BTN_ID = 'redbrief-fab';
  var TOAST_ID = 'redbrief-toast';
  var lastUrl = '';
  var settings = Core.normalizeSettings({});

  // ───────────────────────── 样式与元素 ─────────────────────────

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function ensureFab() {
    var existing = document.getElementById(BTN_ID);
    if (existing) return existing;
    if (!document.body) return null;

    var btn = el('button', 'redbrief-fab');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.title = 'RedBrief：抓取主帖与高赞评论，拼好中文总结 Prompt';
    btn.setAttribute('aria-label', 'RedBrief 一键提取并总结');

    var logo = el('span', 'redbrief-fab__logo', 'R');
    var text = el('span', 'redbrief-fab__text', '一键总结');
    var sub = el('span', 'redbrief-fab__sub', '抓取高赞评论');
    var col = el('span', 'redbrief-fab__col');
    col.appendChild(text);
    col.appendChild(sub);
    btn.appendChild(logo);
    btn.appendChild(col);

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      runFromFab();
    });

    document.body.appendChild(btn);
    return btn;
  }

  function applyFabVisibility() {
    var btn = document.getElementById(BTN_ID);
    if (!btn) return;
    var show = settings.floatingButton !== false && Core.isPostUrl(location.href);
    btn.style.display = show ? 'flex' : 'none';
  }

  var toastTimer = null;
  function toast(message, kind, sticky) {
    var node = document.getElementById(TOAST_ID);
    if (!node) {
      node = el('div', 'redbrief-toast');
      node.id = TOAST_ID;
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      if (document.body) document.body.appendChild(node);
    }
    if (!node) return;

    node.className = 'redbrief-toast redbrief-toast--' + (kind || 'info');
    node.textContent = '';
    var body = el('div', 'redbrief-toast__body', message);
    node.appendChild(body);

    if (!sticky) {
      var close = el('button', 'redbrief-toast__close', '×');
      close.type = 'button';
      close.title = '关闭';
      close.addEventListener('click', function () {
        node.classList.remove('redbrief-toast--show');
      });
      node.appendChild(close);
    }

    node.classList.add('redbrief-toast--show');
    if (toastTimer) clearTimeout(toastTimer);
    if (!sticky) {
      toastTimer = setTimeout(function () {
        node.classList.remove('redbrief-toast--show');
      }, kind === 'error' ? 8000 : 5200);
    }
  }

  function setFabBusy(busy, label) {
    var btn = document.getElementById(BTN_ID);
    if (!btn) return;
    btn.classList.toggle('redbrief-fab--busy', !!busy);
    btn.disabled = !!busy;
    var text = btn.querySelector('.redbrief-fab__text');
    var sub = btn.querySelector('.redbrief-fab__sub');
    if (text) text.textContent = busy ? '处理中…' : '一键总结';
    if (sub) sub.textContent = label || (busy ? '正在抓取与清洗' : '抓取高赞评论');
  }

  // ───────────────────────── 抓取与拼接 ─────────────────────────

  async function fetchListing(pageUrl) {
    var urls = [
      Core.buildJsonUrl(pageUrl, { limit: 150, depth: 2, sort: 'top' }),
      Core.buildJsonUrl(pageUrl, { limit: 150, depth: 2, sort: 'top' }).replace(
        /^https?:\/\/([^/]+)/,
        'https://old.reddit.com'
      )
    ];

    var lastErr = null;
    for (var i = 0; i < urls.length; i++) {
      try {
        var resp = await fetch(urls[i], {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          cache: 'no-store'
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        var raw = await resp.text();
        var json;
        try {
          json = JSON.parse(raw);
        } catch (e) {
          throw new Error('返回内容不是 JSON（可能被风控拦截，稍后重试）');
        }
        return { json: json, source: i === 0 ? 'json' : 'json(old.reddit)' };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('抓取失败');
  }

  async function buildPrompt(settingsOverride) {
    var s = Core.normalizeSettings(settingsOverride || settings);
    var pageUrl = location.href;

    if (!Core.isPostUrl(pageUrl)) {
      throw new Error('当前页面不是 Reddit 帖子详情页');
    }

    var got = await fetchListing(pageUrl);
    var parsed = Core.parseListing(got.json);

    var built = Core.buildPrompt({
      post: parsed.post,
      comments: parsed.comments,
      rawTopLevel: parsed.rawTopLevel,
      template: Core.resolveTemplate(s),
      maxChars: s.maxChars,
      maxTopLevel: s.maxTopLevel,
      maxReplies: s.maxReplies,
      autoReplies: s.autoReplies,
      source: got.source
    });

    built.stats.pageUrl = pageUrl;
    return built;
  }

  // ───────────────────────── 剪贴板（兜底通道） ─────────────────────────

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return { ok: true };
      } catch (e) {
        /* 继续走 execCommand */
      }
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok ? { ok: true } : { ok: false, error: 'execCommand 复制失败' };
    } catch (e) {
      return { ok: false, error: String(e && e.message) };
    }
  }

  // ───────────────────────── 触发 ─────────────────────────

  async function runFromFab() {
    setFabBusy(true);
    toast('正在抓取并清洗评论…', 'info', true);
    try {
      var res = await chrome.runtime.sendMessage({
        type: 'RB_RUN',
        url: location.href,
        source: 'fab'
      });
      if (!res) throw new Error('后台未响应，请刷新页面后重试');
      if (!res.ok) throw new Error(res.error || res.message || '执行失败');
      toast(res.message || '已完成', 'success');
    } catch (e) {
      toast('失败：' + String(e && e.message ? e.message : e), 'error');
    } finally {
      setFabBusy(false);
    }
  }

  // ───────────────────────── 消息 ─────────────────────────

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || !msg.type) return false;

    if (msg.type === 'RB_PING') {
      sendResponse({ ok: true, url: location.href, isPost: Core.isPostUrl(location.href) });
      return false;
    }

    if (msg.type === 'RB_BUILD') {
      buildPrompt(msg.settings)
        .then(function (built) {
          sendResponse({
            ok: true,
            text: built.text,
            stats: built.stats
          });
        })
        .catch(function (e) {
          sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
        });
      return true;
    }

    if (msg.type === 'RB_COPY') {
      copyText(msg.text).then(sendResponse);
      return true;
    }

    if (msg.type === 'RB_SETTINGS') {
      settings = Core.normalizeSettings(msg.settings || {});
      applyFabVisibility();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'RB_TOAST') {
      toast(msg.message || '', msg.kind || 'info');
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  // ───────────────────────── 初始化 ─────────────────────────

  function boot() {
    ensureFab();
    applyFabVisibility();
  }

  Core.loadSettings(chrome.storage.local).then(function (s) {
    settings = s;
    boot();
  });

  // SPA 路由切换：Reddit 站内跳转后重新判断是否展示按钮
  setInterval(function () {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      applyFabVisibility();
    }
  }, 1200);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
