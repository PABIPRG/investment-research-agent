import { selectionQuoteMaxLength } from '../../selection-reference.js'
import {
  pendingSelectionStorageKey,
  selectionAskChannelName,
} from '../references/selection-context.js'

export const evidenceSelectionScriptPath = '/api/huohuo/evidence-selection.js'

const evidenceSelectionScript = `(() => {
  const MAX_LEN = ${selectionQuoteMaxLength};
  const CHANNEL = ${JSON.stringify(selectionAskChannelName)};
  const STORAGE_KEY = ${JSON.stringify(pendingSelectionStorageKey)};
  const bar = document.createElement('div');
  bar.className = 'hh-sel-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '选中文本操作');
  bar.setAttribute('data-huohuo-selection-bar', '');
  bar.hidden = true;
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'hh-sel-btn';
  copyBtn.dataset.huohuoSelectionAction = 'copy';
  copyBtn.textContent = '复制';
  const sep = document.createElement('span');
  sep.className = 'hh-sel-sep';
  sep.setAttribute('aria-hidden', 'true');
  const askBtn = document.createElement('button');
  askBtn.type = 'button';
  askBtn.className = 'hh-sel-btn hh-sel-primary';
  askBtn.dataset.huohuoSelectionAction = 'ask';
  askBtn.textContent = '问火火';
  bar.append(copyBtn, sep, askBtn);
  document.body.append(bar);

  const toast = document.createElement('p');
  toast.className = 'hh-sel-toast';
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  document.body.append(toast);

  let current = null, selecting = false, raf = 0, copyTimer = 0, toastTimer = 0;

  const notify = (msg) => {
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
  };

  const hide = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (copyTimer) { clearTimeout(copyTimer); copyTimer = 0; }
    current = null;
    copyBtn.textContent = '复制';
    bar.hidden = true;
  };

  const readSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node && node.nodeType === 1 ? node : node && node.parentElement;
    if (!el || el.closest('[data-huohuo-selection-bar],input,textarea,[contenteditable]')) return null;
    const text = sel.toString().trim();
    if (!text) return null;
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return { text, rect };
  };

  const show = (snap) => {
    current = snap;
    copyBtn.textContent = '复制';
    askBtn.title = [...snap.text].length > MAX_LEN
      ? '新开对话询问火火（超过 ' + MAX_LEN + ' 字将截取前 ' + MAX_LEN + ' 字）'
      : '带着选中内容新开对话询问火火';
    bar.hidden = false;
    const size = bar.getBoundingClientRect();
    const w = size.width || 156, h = size.height || 40;
    const left = Math.max(12, Math.min(snap.rect.left + snap.rect.width / 2 - w / 2, window.innerWidth - w - 12));
    const above = snap.rect.top - h - 10;
    const top = above >= 12 ? above : Math.max(12, Math.min(snap.rect.bottom + 10, window.innerHeight - h - 12));
    bar.style.left = Math.round(left) + 'px';
    bar.style.top = Math.round(top) + 'px';
  };

  const sync = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (selecting) return;
      const snap = readSelection();
      if (!snap) hide();
      else show(snap);
    });
  };

  const copyText = async (text) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const a = document.createElement('textarea');
      a.value = text;
      a.setAttribute('readonly', '');
      a.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(a);
      a.select();
      const ok = document.execCommand('copy');
      a.remove();
      return ok;
    } catch { return false; }
  };

  const sendToHuohuo = (text) => {
    const pageTitle = document.body.dataset.evidenceTitle || document.title || '资料出处';
    let entity;
    try {
      if (document.body.dataset.evidenceContext) entity = JSON.parse(document.body.dataset.evidenceContext);
    } catch {}
    const context = entity ? { section: pageTitle, entity } : undefined;
    const requestId = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : String(Date.now()) + '-' + Math.random().toString(16).slice(2);
    const openFallback = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          createdAt: Date.now(),
          source: 'evidence',
          pageTitle,
          text,
          ...(context ? { context } : {}),
        }));
      } catch {}
      window.location.assign('/');
    };
    if (typeof BroadcastChannel !== 'function') {
      openFallback();
      return;
    }
    const ch = new BroadcastChannel(CHANNEL);
    let acked = false;
    const timer = setTimeout(() => {
      ch.close();
      if (!acked) openFallback();
    }, 260);
    ch.onmessage = (e) => {
      if (e.data && e.data.type === 'ack' && e.data.requestId === requestId) {
        acked = true;
        clearTimeout(timer);
        ch.close();
        try { if (window.opener && !window.opener.closed) window.opener.focus(); } catch {}
        notify('已发送到火火新对话，可切回主页面输入问题。');
      }
    };
    ch.postMessage({ type: 'ask', requestId, source: 'evidence', pageTitle, text, ...(context ? { context } : {}) });
  };

  bar.addEventListener('pointerdown', (e) => e.preventDefault());
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  copyBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const text = (current && current.text) || (window.getSelection() ? window.getSelection().toString().trim() : '');
    if (!text) return hide();
    void copyText(text).then((ok) => {
      copyBtn.textContent = ok ? '已复制' : '复制失败';
      clearTimeout(copyTimer);
      copyTimer = setTimeout(hide, 1100);
    });
  });
  askBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const snap = current || readSelection();
    if (!snap) return hide();
    const text = snap.text;
    hide();
    if (window.getSelection) window.getSelection().removeAllRanges();
    sendToHuohuo(text);
  });

  document.addEventListener('pointerdown', (e) => {
    if (bar.contains(e.target)) return;
    selecting = true;
    hide();
  }, true);
  document.addEventListener('pointerup', (e) => {
    if (bar.contains(e.target)) return;
    selecting = false;
    sync();
  }, true);
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Escape') return hide();
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.key === 'a' || e.key === 'A') sync();
  }, true);
  document.addEventListener('selectionchange', () => {
    if (selecting) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) hide();
  });
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
})();
`

export function evidenceSelectionScriptResponse(): Response {
  return new Response(evidenceSelectionScript, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
