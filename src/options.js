/*!
 * RedBrief · options.js
 */
(function () {
  'use strict';

  var Core = window.RedBriefCore;
  var $ = function (id) { return document.getElementById(id); };

  var FIELDS = [
    'target', 'floatingButton', 'promptMode', 'customPrompt',
    'maxTopLevel', 'maxReplies', 'autoReplies', 'maxChars'
  ];
  var BOOLEANS = ['floatingButton', 'autoReplies'];
  var NUMBERS = ['maxTopLevel', 'maxReplies', 'maxChars'];
  var API_INPUTS = [
    { id: 'apiEnabled', key: 'enabled', bool: true },
    { id: 'apiKey', key: 'apiKey' },
    { id: 'apiBaseUrl', key: 'baseUrl' },
    { id: 'apiModel', key: 'model' },
    { id: 'apiEffort', key: 'effort' }
  ];

  var settings = null;
  var saveTimer = null;

  function readField(id, key) {
    var node = $(id);
    if (!node) return undefined;
    if (BOOLEANS.indexOf(key) !== -1) return node.checked;
    if (NUMBERS.indexOf(key) !== -1) return Core.toInt(node.value);
    return node.value;
  }

  function currentId() {
    var sel = $('activeProvider');
    return (sel && sel.value) || 'minimax';
  }

  function readApiConfig(id) {
    var cfg = {};
    var old = (settings && settings.apiConfigs && settings.apiConfigs[id]) || {};
    Object.keys(old).forEach(function (k) { cfg[k] = old[k]; });
    API_INPUTS.forEach(function (f) {
      var node = $(f.id);
      if (!node) return;
      cfg[f.key] = f.bool ? node.checked : node.value;
    });
    return cfg;
  }

  function renderProvider(id) {
    var p = Core.API_PROVIDERS[id];
    var cfg = (settings.apiConfigs && settings.apiConfigs[id]) || {};
    $('apiEnabled').checked = !!cfg.enabled;
    $('apiKey').value = cfg.apiKey || '';
    $('apiBaseUrl').value = cfg.baseUrl || p.baseUrl;
    $('apiModel').value = cfg.model || p.model;
    $('apiEffort').value = cfg.effort || 'default';
    $('effort-row').hidden = !p.supportsEffort;

    var dl = $('api-model-list');
    dl.textContent = '';
    p.models.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m;
      dl.appendChild(o);
    });

    $('api-note').textContent = p.note || '';
    var linkBox = $('api-key-link');
    linkBox.textContent = '';
    var a = document.createElement('a');
    a.href = p.keyUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.className = 'home-link';
    a.textContent = '获取 ' + p.label + ' API Key ↗';
    linkBox.appendChild(a);
  }

  function render(s) {
    settings = Core.normalizeSettings(s);
    FIELDS.forEach(function (key) {
      var node = $(key);
      if (!node) return;
      if (BOOLEANS.indexOf(key) !== -1) node.checked = !!settings[key];
      else node.value = settings[key];
    });
    var sel = $('activeProvider');
    sel.textContent = '';
    Object.keys(Core.API_PROVIDERS).forEach(function (id) {
      var o = document.createElement('option');
      o.value = id;
      o.textContent = Core.API_PROVIDERS[id].label;
      sel.appendChild(o);
    });
    sel.value = settings.activeProvider;
    renderProvider(settings.activeProvider);
  }

  function flash(text) {
    var el = $('save-state');
    el.textContent = text;
    el.className = 'flash';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      el.textContent = '修改后自动保存';
      el.className = '';
    }, 1500);
  }

  function collect() {
    var patch = {};
    FIELDS.forEach(function (key) { patch[key] = readField(key, key); });
    var id = currentId();
    var defaults = Core.defaultApiConfigs();
    var configs = {};
    Object.keys(Core.API_PROVIDERS).forEach(function (pid) {
      configs[pid] = (settings.apiConfigs && settings.apiConfigs[pid]) || defaults[pid];
    });
    configs[id] = readApiConfig(id);
    patch.apiConfigs = configs;
    patch.activeProvider = id;
    return Core.normalizeSettings(patch);
  }

  function save() {
    var s = collect();
    settings = s;
    chrome.runtime.sendMessage({ type: 'RB_SAVE_SETTINGS', patch: s }, function (res) {
      if (res && res.settings) settings = res.settings;
      flash('已保存 ✓');
    });
  }

  function bind() {
    FIELDS.forEach(function (key) {
      var node = $(key);
      if (!node) return;
      var evt = node.tagName === 'SELECT' || node.type === 'checkbox' ? 'change' : 'input';
      node.addEventListener(evt, save);
    });
    API_INPUTS.forEach(function (f) {
      var node = $(f.id);
      if (!node) return;
      var evt = node.tagName === 'SELECT' || node.type === 'checkbox' ? 'change' : 'input';
      node.addEventListener(evt, save);
    });

    $('activeProvider').addEventListener('change', function () {
      var old = settings.activeProvider;
      if (old && old !== currentId() && settings.apiConfigs) {
        settings.apiConfigs[old] = readApiConfig(old);
      }
      save();
      renderProvider(currentId());
    });

    $('btn-reset-prompt').addEventListener('click', function () {
      $('customPrompt').value = Core.DEFAULT_PROMPT;
      $('promptMode').value = 'deep';
      save();
    });

    $('btn-reset-all').addEventListener('click', function () {
      chrome.storage.local.clear(function () {
        Core.loadSettings(chrome.storage.local).then(function (s) {
          render(s);
          flash('已恢复默认设置');
        });
      });
    });

    $('btn-test').addEventListener('click', function () {
      var el = $('test-state');
      el.textContent = '测试中…';
      var s = collect();
      chrome.runtime.sendMessage({ type: 'RB_SAVE_SETTINGS', patch: s }, function () {
        chrome.runtime.sendMessage({ type: 'RB_TEST_DIRECT' }, function (res) {
          if (!res) {
            el.textContent = '后台未响应';
            return;
          }
          if (res.ok) {
            el.textContent = '✓ 连接成功：' + res.model + ' — ' + String(res.content).slice(0, 40);
          } else {
            el.textContent = '✗ ' + (res.error || '连接失败');
          }
        });
      });
    });
  }

  Core.loadSettings(chrome.storage.local).then(function (s) {
    render(s);
    bind();
  });
})();
