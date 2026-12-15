/*!
 * RedBrief · popup.js
 */
(function () {
  'use strict';

  var Core = window.RedBriefCore;
  var $ = function (id) { return document.getElementById(id); };

  var stateEl = $('page-state');
  var runBtn = $('btn-run');
  var resultEl = $('result');
  var promptMode = $('prompt-mode');
  var modeDesc = $('mode-desc');
  var counter = $('counter');
  var settings = Core.normalizeSettings({});

  var DESCS = {
    deep: '按「背景 / 共识 / 争议 / 实操建议」四块输出，适合系统性读懂一个帖子。',
    brief: '只要 5 条要点 + 1 个争议点，适合快速扫帖。',
    action: '聚焦能落地的做法、被验证的经验与风险点。',
    custom: '在「设置 → 提示词模板」中编辑你自己的 Prompt。'
  };

  function renderSettings(s) {
    settings = s;
    Array.prototype.forEach.call(
      document.querySelectorAll('#target-group button, #api-target-group button'),
      function (b) {
        b.classList.toggle('active', b.getAttribute('data-value') === s.target);
      }
    );
    promptMode.value = s.promptMode;
    modeDesc.textContent = DESCS[s.promptMode] || '';
    counter.textContent = s.maxTopLevel + ' 条一级 · 每条 ' + s.maxReplies + ' 条回复 · ≤ ' +
      (s.maxChars >= 1000 ? Math.round(s.maxChars / 1000) + 'k' : s.maxChars) + ' 字符';
  }

  function showState(text, kind) {
    stateEl.textContent = text;
    stateEl.className = 'state state--' + (kind || 'muted');
  }

  function showResult(res) {
    resultEl.hidden = false;
    resultEl.className = 'result' + (res.ok ? '' : ' result--error');
    resultEl.textContent = '';

    var title = document.createElement('div');
    title.className = 'result__title';
    title.textContent = res.ok ? '✅ ' + (res.message || '已完成') : '❌ ' + (res.error || '执行失败');
    resultEl.appendChild(title);

    var stats = res.stats || {};
    var bits = [];
    if (stats.source) bits.push('来源 ' + stats.source);
    if (stats.topLevel != null) bits.push('已提取 ' + stats.topLevel + ' 条一级评论');
    if (stats.replies) bits.push(stats.replies + ' 条二级回复');
    if (stats.chars) bits.push(stats.chars.toLocaleString() + ' 字符');
    if (stats.copied === false) bits.push('剪贴板写入失败');
    if (bits.length) {
      var s = document.createElement('div');
      s.className = 'result__stats';
      s.textContent = bits.join(' · ');
      resultEl.appendChild(s);
    }

    if (res.needsApiKey) {
      var label = (Core.API_PROVIDERS[res.provider] || {}).label || '该服务商';
      var w = document.createElement('div');
      w.className = 'result__warn';
      w.textContent = '去设置里开启 ' + label + ' 并填入 API Key，即可直接出中文总结。';
      resultEl.appendChild(w);
    }

    if (res.ok && res.direct && res.direct.content) {
      var box = document.createElement('div');
      box.className = 'result__stats';
      box.style.marginTop = '8px';
      box.style.whiteSpace = 'pre-wrap';
      box.style.color = '#1a1a1b';
      box.style.maxHeight = '150px';
      box.style.overflowY = 'auto';
      box.textContent = res.direct.content;
      resultEl.appendChild(box);

      var act = document.createElement('div');
      act.className = 'result__actions';
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.textContent = '复制总结';
      copyBtn.addEventListener('click', function () {
        copyText(res.direct.content).then(function () {
          copyBtn.textContent = '已复制 ✓';
        });
      });
      act.appendChild(copyBtn);

      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.textContent = '打开完整结果';
      openBtn.addEventListener('click', function () {
        chrome.runtime.sendMessage({ type: 'RB_OPEN_RESULT' });
      });
      act.appendChild(openBtn);
      resultEl.appendChild(act);
    }

    if (res.ok && stats.copyError) {
      var ce = document.createElement('div');
      ce.className = 'result__warn';
      ce.textContent = '剪贴板未写入：' + stats.copyError;
      resultEl.appendChild(ce);
    }
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return false; });
    }
    return Promise.resolve(false);
  }

  async function detectPage() {
    try {
      var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      var tab = tabs[0];
      if (!tab) {
        showState('未找到当前标签页', 'bad');
        return;
      }
      var isPost = Core.isPostUrl(tab.url || '');
      showState(
        isPost ? '✓ 已识别 Reddit 帖子：' + (new URL(tab.url).hostname) : '当前不是 Reddit 帖子详情页，请先打开帖子',
        isPost ? 'ok' : 'bad'
      );
      runBtn.disabled = !isPost;
    } catch (e) {
      showState('页面检测失败：' + e.message, 'bad');
      runBtn.disabled = true;
    }
  }

  function bind() {
    $('btn-options').addEventListener('click', function () {
      chrome.runtime.openOptionsPage();
    });

    document.querySelectorAll('#target-group button, #api-target-group button').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-value');
        chrome.storage.local.set({ target: v }).then(function () {
          settings.target = v;
          renderSettings(settings);
        });
      });
    });

    promptMode.addEventListener('change', function () {
      var v = promptMode.value;
      chrome.storage.local.set({ promptMode: v }).then(function () {
        settings.promptMode = v;
        renderSettings(settings);
      });
    });

    runBtn.addEventListener('click', async function () {
      runBtn.disabled = true;
      var label = runBtn.querySelector('.run-btn__label');
      var old = label.textContent;
      label.textContent = '正在抓取并清洗…';
      resultEl.hidden = true;

      try {
        var res = await chrome.runtime.sendMessage({ type: 'RB_RUN', source: 'popup' });
        showResult(res || { ok: false, error: '后台未响应' });
        if (res && res.ok && res.direct) {
          chrome.runtime.sendMessage({ type: 'RB_OPEN_RESULT' });
        }
      } catch (e) {
        showResult({ ok: false, error: String(e && e.message ? e.message : e) });
      } finally {
        label.textContent = old;
        if (runBtn.classList.contains('should-stay-disabled')) return;
        runBtn.disabled = false;
      }
    });
  }

  Core.loadSettings(chrome.storage.local).then(function (s) {
    renderSettings(s);
    bind();
    detectPage();
  });
})();
