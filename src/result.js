/* RedBrief · result.js —— 展示最后一次 API 直连中文总结结果 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var current = '';
  var LABELS = {
    minimax: 'MiniMax', openai: 'ChatGPT / OpenAI', claude: 'Claude',
    deepseek: 'DeepSeek', qwen: '通义千问 Qwen', kimi: 'Kimi'
  };

  chrome.storage.local.get('lastSummary', function (data) {
    var r = data && data.lastSummary;
    if (!r || !r.content) {
      $('meta').textContent = '暂无结果，请先在 Reddit 帖子页点击 RedBrief。';
      $('content').textContent = '暂无结果';
      $('btn-copy').disabled = true;
      return;
    }
    current = r.content;
    var meta = [r.provider && LABELS[r.provider], r.model || 'API'].filter(Boolean).join(' · ');
    if (r.elapsedMs) meta += ' · 耗时 ' + (r.elapsedMs / 1000).toFixed(1) + ' 秒';
    if (r.usage && r.usage.totalTokens) meta += ' · ' + r.usage.totalTokens.toLocaleString() + ' tokens';
    if (r.at) meta += ' · ' + new Date(r.at).toLocaleString('zh-CN');
    $('meta').textContent = meta;
    $('content').textContent = r.content;

    if (r.reasoning) {
      var box = $('reasoning');
      box.hidden = false;
      box.textContent = '思考过程（节选）：\n' + r.reasoning.slice(0, 1500);
    }
  });

  $('btn-copy').addEventListener('click', function () {
    var btn = this;
    if (!current) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(current).then(function () {
        btn.textContent = '已复制 ✓';
      }).catch(function () {
        btn.textContent = '复制失败，请手动选择';
      });
    } else {
      btn.textContent = '请手动选择复制';
    }
  });
})();
