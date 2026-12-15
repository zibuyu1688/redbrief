/*!
 * RedBrief · offscreen.js
 * 离屏文档：唯一职责是把文本写入系统剪贴板（不受页面焦点影响）。
 */
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || msg.type !== 'RB_OFFSCREEN_COPY') return false;

  (async function () {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(msg.text);
          sendResponse({ ok: true, via: 'clipboard' });
          return;
        } catch (e) {
          /* 继续走 execCommand */
        }
      }

      var ta = document.createElement('textarea');
      ta.value = msg.text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);

      if (ok) {
        sendResponse({ ok: true, via: 'execCommand' });
      } else {
        sendResponse({ ok: false, error: 'execCommand 返回 false（系统剪贴板被拒绝）' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  })();

  return true;
});
