/**
 * Service Worker — создаёт offscreen, инжектит оверлей через scripting.executeScript.
 * Offscreen не имеет доступа к chrome.scripting — поэтому relay через background.
 */
const BACKEND_URL = 'http://localhost:8000';
const STORAGE_KEY = 'captureConfig';
const logs = [];
let activeTabId = null;
let overlayInjected = false;

function addLog(msg) {
  logs.push(msg);
  if (logs.length > 100) logs.shift();
  console.log('[BG]', msg);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case 'START':
      startCapture(msg.tabId).then(() => sendResponse({ ok: true })).catch(e => {
        addLog('START FAIL: ' + e.message);
        sendResponse({ ok: false, error: e.message });
      });
      return true;

    case 'STOP':
      stopCapture().then(() => sendResponse({ ok: true }));
      return true;

    case 'STATUS':
      chrome.storage.session.get(STORAGE_KEY, (data) => {
        sendResponse({ running: !!data[STORAGE_KEY], logs: [...logs] });
      });
      return true;

    case 'OFFSCREEN_READY':
      chrome.storage.session.get(STORAGE_KEY, (data) => sendResponse(data[STORAGE_KEY] || {}));
      return true;

    case 'TRANSLATION':
      // Offscreen получил перевод — инжектим в страницу через scripting API
      if (activeTabId !== null) {
        injectTranslation(activeTabId, msg.ru, msg.en);
      }
      break;

    case 'OFFSCREEN_LOG':
      addLog('[OS] ' + msg.text);
      break;
  }
});

// ---------------------------------------------------------------------------
async function startCapture(tabId) {
  await stopCapture();
  await new Promise(r => setTimeout(r, 500));

  activeTabId = tabId;
  overlayInjected = false;

  addLog('Getting stream ID for tab ' + tabId + '...');
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });

  const config = { streamId, backendUrl: BACKEND_URL, tabId };
  await chrome.storage.session.set({ [STORAGE_KEY]: config });

  addLog('Creating offscreen...');
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Capture tab audio for translation'
  });
  addLog('Offscreen created');
}

async function stopCapture() {
  chrome.runtime.sendMessage({ type: 'STOP_CAPTURE' }).catch(() => {});
  try { await chrome.offscreen.closeDocument(); } catch (e) {}
  await chrome.storage.session.remove(STORAGE_KEY);

  // Hide overlay
  if (activeTabId !== null) {
    chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: () => { const el = document.getElementById('mt-overlay'); if (el) el.remove(); }
    }).catch(() => {});
    activeTabId = null;
  }
  overlayInjected = false;
}

// ---------------------------------------------------------------------------
// Инжекция перевода в DOM через scripting.executeScript
// ---------------------------------------------------------------------------
function injectTranslation(tabId, ru, en) {
  if (!overlayInjected) {
    chrome.scripting.executeScript({
      target: { tabId },
      func: createOverlay
    }).then(() => {
      overlayInjected = true;
      addLog('Overlay injected');
      appendToTab(tabId, ru, en);
    }).catch(e => addLog('ERROR Overlay: ' + e.message));
  } else {
    appendToTab(tabId, ru, en);
  }
}

function appendToTab(tabId, ru, en) {
  chrome.scripting.executeScript({
    target: { tabId },
    func: updateOverlayText,
    args: [ru, en]
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Функции, исполняемые на странице (no innerHTML — Trusted Types safe)
// ---------------------------------------------------------------------------
function createOverlay() {
  if (document.getElementById('mt-overlay')) return;

  const overlay = document.createElement('div');
  overlay.id = 'mt-overlay';
  overlay.style.cssText = 'position:fixed;bottom:24px;right:24px;width:480px;height:140px;background:rgba(0,0,0,0.85);border-radius:8px;z-index:2147483647;font-family:Segoe UI,system-ui,sans-serif;display:flex;flex-direction:column;box-shadow:0 4px 24px rgba(0,0,0,0.5);backdrop-filter:blur(4px);border:1px solid rgba(255,255,255,0.1);min-width:280px;min-height:80px';

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 10px;cursor:move;background:rgba(255,255,255,0.06);border-radius:8px 8px 0 0;flex-shrink:0;font-size:11px;color:#888';
  const titleSpan = document.createElement('span');
  titleSpan.textContent = 'Translator EN>RU';
  titleSpan.style.flex = '1';
  header.appendChild(titleSpan);

  // Font size controls
  const fontDown = document.createElement('button');
  fontDown.textContent = 'A-';
  fontDown.title = 'Decrease font size';
  fontDown.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#888;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px;line-height:1.4';
  fontDown.onclick = (e) => {
    e.stopPropagation();
    const rl = document.getElementById('mt-ru-line');
    if (rl) {
      const sz = parseInt(rl.style.fontSize) || 16;
      rl.style.fontSize = Math.max(10, sz - 2) + 'px';
    }
  };
  header.appendChild(fontDown);

  const fontUp = document.createElement('button');
  fontUp.textContent = 'A+';
  fontUp.title = 'Increase font size';
  fontUp.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#888;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px;line-height:1.4';
  fontUp.onclick = (e) => {
    e.stopPropagation();
    const rl = document.getElementById('mt-ru-line');
    if (rl) {
      const sz = parseInt(rl.style.fontSize) || 16;
      rl.style.fontSize = Math.min(36, sz + 2) + 'px';
    }
  };
  header.appendChild(fontUp);

  // EN toggle button
  const enToggle = document.createElement('button');
  enToggle.textContent = 'EN';
  enToggle.title = 'Toggle English text';
  enToggle.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#888;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 6px;line-height:1.4';
  let enVisible = false;
  enToggle.onclick = (e) => {
    e.stopPropagation();
    enVisible = !enVisible;
    const enLine = document.getElementById('mt-en-line');
    if (enLine) {
      if (enVisible) {
        enLine.style.maxHeight = '60px';
        enLine.style.overflow = 'auto';
        enLine.style.padding = '2px 10px 6px';
        enToggle.style.color = '#4fc3f7';
        enToggle.style.borderColor = 'rgba(79,195,247,0.3)';
      } else {
        enLine.style.maxHeight = '0';
        enLine.style.overflow = 'hidden';
        enLine.style.padding = '0 10px';
        enToggle.style.color = '#888';
        enToggle.style.borderColor = 'rgba(255,255,255,0.15)';
      }
    }
  };
  header.appendChild(enToggle);

  // Close button
  const closeBtn = document.createElement('span');
  closeBtn.textContent = '×';
  closeBtn.style.cssText = 'cursor:pointer;color:#ef5350;font-size:16px;line-height:1;padding:0 2px';
  closeBtn.title = 'Stop translation';
  closeBtn.onclick = (e) => {
    e.stopPropagation();
    document.getElementById('mt-overlay')?.remove();
    if (typeof chrome !== 'undefined' && chrome.runtime) {
      chrome.runtime.sendMessage({ type: 'STOP' });
    }
  };
  header.appendChild(closeBtn);
  let dragging = false, dx = 0, dy = 0;
  header.onmousedown = (e) => {
    dragging = true; dx = e.clientX - overlay.offsetLeft; dy = e.clientY - overlay.offsetTop;
    document.onmousemove = (e) => {
      if (!dragging) return;
      overlay.style.left = Math.max(0, Math.min(window.innerWidth - overlay.offsetWidth, e.clientX - dx)) + 'px';
      overlay.style.top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - dy)) + 'px';
      overlay.style.bottom = 'auto'; overlay.style.right = 'auto';
    };
    document.onmouseup = () => { dragging = false; document.onmousemove = null; };
  };
  overlay.appendChild(header);

  const ruLine = document.createElement('div');
  ruLine.id = 'mt-ru-line';
  ruLine.style.cssText = 'color:#a5d6a7;font-size:16px;line-height:1.45;padding:6px 10px;white-space:pre-wrap;word-wrap:break-word;overflow-y:auto;flex:1';
  ruLine.style.fontSize = '16px'; // explicit for parseInt
  overlay.appendChild(ruLine);

  // EN text — hidden by default, appears when EN text arrives
  const enLine = document.createElement('div');
  enLine.id = 'mt-en-line';
  enLine.style.cssText = 'color:#4fc3f7;font-size:12px;opacity:0.7;padding:0 10px;white-space:pre-wrap;word-wrap:break-word;max-height:0;overflow:hidden;flex-shrink:0;transition:max-height 0.2s';
  overlay.appendChild(enLine);

  // Resize handle — absolute positioning (fix: no movementX/Y jitter)
  const resizer = document.createElement('div');
  resizer.style.cssText = 'position:absolute;bottom:0;right:0;width:18px;height:18px;cursor:nwse-resize';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width','12'); svg.setAttribute('height','12');
  svg.setAttribute('viewBox','0 0 12 12');
  svg.style.cssText = 'position:absolute;bottom:1px;right:1px';
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d','M12 0v12H0l12-12z');
  path.setAttribute('fill','rgba(255,255,255,0.25)');
  svg.appendChild(path);
  resizer.appendChild(svg);
  let resizing = false, rw = 0, rh = 0, sx = 0, sy = 0;
  resizer.onmousedown = (e) => {
    resizing = true;
    rw = overlay.offsetWidth; rh = overlay.offsetHeight;
    sx = e.clientX; sy = e.clientY;
    e.stopPropagation();
    document.onmousemove = (e) => {
      if (!resizing) return;
      overlay.style.width = Math.max(280, rw + (e.clientX - sx)) + 'px';
      overlay.style.height = Math.max(80, rh + (e.clientY - sy)) + 'px';
    };
    document.onmouseup = () => { resizing = false; document.onmousemove = null; };
  };
  overlay.appendChild(resizer);

  document.body.appendChild(overlay);
}

function updateOverlayText(ru, en) {
  const ruLine = document.getElementById('mt-ru-line');
  const enLine = document.getElementById('mt-en-line');
  if (!ruLine) return;
  if (ruLine._buffer === undefined) ruLine._buffer = '';
  if (enLine._buffer === undefined) enLine._buffer = '';
  if (ru) { ruLine._buffer += ru; }
  if (en) { enLine._buffer += en + ' '; }
  ruLine.textContent = ruLine._buffer.replace(/([.!?])\s+/g, '$1\n');
  enLine.textContent = enLine._buffer.replace(/([.!?])\s+/g, '$1\n');
  ruLine.scrollTop = ruLine.scrollHeight;
  if (enLine.style.maxHeight !== '0px') enLine.scrollTop = enLine.scrollHeight;
}
