/**
 * Content script — плавающий оверлей субтитров.
 * Можно перетаскивать за заголовок, менять размер за правый-нижний угол.
 */
(() => {
if (window.__mt_loaded) { console.log('[Content] Already loaded, skipping'); return; }
window.__mt_loaded = true;

let overlay = null;
let header = null;
let ruLine = null;
let enLine = null;
let ruBuffer = '';
let enBuffer = '';
let visible = false;
let msgCount = 0;

// Drag state
let dragging = false;
let dragX = 0, dragY = 0;

// Resize state
let resizing = false;
let resizeStartW = 0, resizeStartH = 0;

console.log('[Content] Translator loaded on', location.hostname);
chrome.runtime.sendMessage({ type: 'CONTENT_READY' }).catch(() => {});

// ---------------------------------------------------------------------------
// Сообщения от background
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case 'PING':
      sendResponse({ ok: true });
      break;

    case 'SUBTITLE':
      msgCount++;
      if (!visible) showOverlay();
      appendText(msg.en, msg.ru);
      if (msgCount <= 3) console.log('[Content] Subtitle:', msg.ru?.substring(0, 60));
      break;
    case 'HIDE_OVERLAY':
      hideOverlay();
      break;
  }
});

// ---------------------------------------------------------------------------
// Оверлей
// ---------------------------------------------------------------------------
function showOverlay() {
  if (overlay) return;

  // Контейнер
  overlay = document.createElement('div');
  overlay.id = 'mt-overlay';
  overlay.style.cssText = `
    position: fixed;
    bottom: 24px;
    right: 24px;
    width: 480px;
    height: 140px;
    background: rgba(0,0,0,0.85);
    border-radius: 8px;
    z-index: 2147483647;
    font-family: 'Segoe UI', system-ui, sans-serif;
    display: flex;
    flex-direction: column;
    box-shadow: 0 4px 24px rgba(0,0,0,0.5);
    backdrop-filter: blur(4px);
    border: 1px solid rgba(255,255,255,0.1);
    min-width: 280px;
    min-height: 80px;
    user-select: none;
  `;

  // Заголовок (drag handle)
  header = document.createElement('div');
  header.id = 'mt-header';
  header.style.cssText = `
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 10px;
    cursor: move;
    background: rgba(255,255,255,0.06);
    border-radius: 8px 8px 0 0;
    flex-shrink: 0;
    font-size: 11px;
    color: #888;
  `;
  header.innerHTML = '<span>Translator EN&rarr;RU</span><span id="mt-close" style="cursor:pointer;color:#ef5350;font-size:14px;line-height:1">&times;</span>';
  header.addEventListener('mousedown', onDragStart);
  overlay.appendChild(header);

  // Русский текст
  ruLine = document.createElement('div');
  ruLine.id = 'mt-ru-line';
  ruLine.style.cssText = `
    color: #a5d6a7;
    font-size: 16px;
    line-height: 1.45;
    padding: 6px 10px 2px;
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-y: auto;
    flex: 1;
  `;
  overlay.appendChild(ruLine);

  // Английский текст
  enLine = document.createElement('div');
  enLine.id = 'mt-en-line';
  enLine.style.cssText = `
    color: #4fc3f7;
    font-size: 12px;
    opacity: 0.7;
    padding: 2px 10px 6px;
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-y: hidden;
    max-height: 0;
    flex-shrink: 0;
  `;
  overlay.appendChild(enLine);

  // Ручка изменения размера
  const resizer = document.createElement('div');
  resizer.id = 'mt-resizer';
  resizer.style.cssText = `
    position: absolute;
    bottom: 0;
    right: 0;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
  `;
  resizer.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" style="position:absolute;bottom:0;right:0"><path d="M12 0v12H0l12-12z" fill="rgba(255,255,255,0.25)"/></svg>';
  resizer.addEventListener('mousedown', onResizeStart);
  overlay.appendChild(resizer);

  // Кнопка закрытия
  document.getElementById('mt-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    hideOverlay();
  });

  document.body.appendChild(overlay);
  visible = true;
}

function hideOverlay() {
  if (overlay) {
    overlay.remove();
    overlay = null;
    header = null;
    ruLine = null;
    enLine = null;
    ruBuffer = '';
    enBuffer = '';
  }
  visible = false;
}

function appendText(en, ru) {
  if (ru) {
    ruBuffer += ru;
    ruLine.textContent = ruBuffer.replace(/([.!?])\s+/g, '$1\n');
    ruLine.scrollTop = ruLine.scrollHeight; // автоскролл вниз
  }
  if (en) {
    enBuffer += en + ' ';
    enLine.textContent = enBuffer.replace(/([.!?])\s+/g, '$1\n');

    // Показываем EN текст если он есть
    if (enLine.style.maxHeight === '0px') {
      enLine.style.maxHeight = '60px';
      enLine.style.overflowY = 'auto';
    }
  }
}

// ---------------------------------------------------------------------------
// Drag
// ---------------------------------------------------------------------------
function onDragStart(e) {
  if (e.target.id === 'mt-close') return;
  dragging = true;
  dragX = e.clientX - overlay.offsetLeft;
  dragY = e.clientY - overlay.offsetTop;
  document.addEventListener('mousemove', onDragMove);
  document.addEventListener('mouseup', onDragEnd);
  e.preventDefault();
}

function onDragMove(e) {
  if (!dragging) return;
  const left = Math.min(window.innerWidth - overlay.offsetWidth, Math.max(0, e.clientX - dragX));
  const top = Math.min(window.innerHeight - 40, Math.max(0, e.clientY - dragY));
  overlay.style.left = left + 'px';
  overlay.style.top = top + 'px';
  overlay.style.bottom = 'auto';
  overlay.style.right = 'auto';
}

function onDragEnd() {
  dragging = false;
  document.removeEventListener('mousemove', onDragMove);
  document.removeEventListener('mouseup', onDragEnd);
}

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------
function onResizeStart(e) {
  resizing = true;
  resizeStartW = overlay.offsetWidth;
  resizeStartH = overlay.offsetHeight;
  document.addEventListener('mousemove', onResizeMove);
  document.addEventListener('mouseup', onResizeEnd);
  e.preventDefault();
  e.stopPropagation();
}

function onResizeMove(e) {
  if (!resizing) return;
  const w = Math.max(280, resizeStartW + (e.clientX - (overlay.offsetLeft + resizeStartW)));
  const h = Math.max(80, resizeStartH + (e.clientY - (overlay.offsetTop + resizeStartH)));
  overlay.style.width = w + 'px';
  overlay.style.height = h + 'px';
}

function onResizeEnd() {
  resizing = false;
  document.removeEventListener('mousemove', onResizeMove);
  document.removeEventListener('mouseup', onResizeEnd);
}

})(); // IIFE — предотвращает повторную загрузку
