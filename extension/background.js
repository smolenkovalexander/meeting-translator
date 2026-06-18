/**
 * Service Worker — запуск сервера через Native Messaging, захват аудио, оверлей.
 */
const BACKEND_URL = 'http://localhost:8000';
const STORAGE_KEY = 'captureConfig';
const HOST_NAME = 'com.meetingtranslator.native_host';
const logs = [];
let activeTabId = null;
let overlayInjected = false;
let serverStarting = false;

function addLog(msg) {
  logs.push(msg);
  if (logs.length > 100) logs.shift();
  console.log('[BG]', msg);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case 'START':
      startCapture(msg.tabId).then(() => sendResponse({ ok: true })).catch(e => {
        addLog('FAIL: ' + e.message);
        sendResponse({ ok: false, error: e.message });
      });
      return true;

    case 'STOP':
      stopCapture().then(() => sendResponse({ ok: true }));
      return true;

    case 'STATUS':
      chrome.storage.session.get(STORAGE_KEY, (data) => {
        sendResponse({
          running: !!data[STORAGE_KEY],
          serverStarting,
          logs: [...logs]
        });
      });
      return true;

    case 'OFFSCREEN_READY':
      chrome.storage.session.get(STORAGE_KEY, (data) => sendResponse(data[STORAGE_KEY] || {}));
      return true;

    case 'TRANSLATION':
      if (activeTabId !== null) injectTranslation(activeTabId, msg.ru, msg.en);
      break;

    case 'OFFSCREEN_LOG':
      addLog('[OS] ' + msg.text);
      break;
  }
});

// ---------------------------------------------------------------------------
// Native Messaging — запуск/остановка Python сервера
// ---------------------------------------------------------------------------
function sendNativeMessage(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST_NAME, msg, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response || {});
      }
    });
  });
}

async function ensureServerRunning() {
  // Check if server already responds
  try {
    const r = await fetch(BACKEND_URL + '/api/status');
    if (r.ok) {
      addLog('Server already running');
      return;
    }
  } catch (e) { /* not running */ }

  serverStarting = true;
  addLog('Starting server...');

  try {
    const result = await sendNativeMessage({ action: 'start' });
    if (result.status === 'ok' || result.status === 'already_running') {
      addLog('Server ready');
    } else {
      throw new Error(result.message || 'Server start failed');
    }
  } catch (e) {
    serverStarting = false;
    throw new Error('Cannot start server: ' + e.message +
      '\n\nRun install.bat from native_host folder first.');
  }
  serverStarting = false;
}

async function stopServer() {
  try {
    await sendNativeMessage({ action: 'stop' });
    addLog('Server stopped');
  } catch (e) {
    addLog('Server stop: ' + e.message);
  }
}

// ---------------------------------------------------------------------------
// Захват аудио
// ---------------------------------------------------------------------------
async function startCapture(tabId) {
  await stopCapture();
  await new Promise(r => setTimeout(r, 500));

  // Auto-start server if needed
  await ensureServerRunning();

  activeTabId = tabId;
  overlayInjected = false;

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

  if (activeTabId !== null) {
    chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: () => { const el = document.getElementById('mt-overlay'); if (el) el.remove(); }
    }).catch(() => {});
    activeTabId = null;
  }
  overlayInjected = false;

  // Also stop server
  await stopServer();
}

// ---------------------------------------------------------------------------
// Инжекция перевода в DOM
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
// Функции для executeScript (выполняются в контексте страницы)
// ---------------------------------------------------------------------------
function createOverlay() {
  // Clean up stale handlers
  document.onmousemove = null;
  document.onmouseup = null;

  const old = document.getElementById('mt-overlay');
  if (old) old.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mt-overlay';
  overlay.style.cssText = 'position:fixed;top:80px;left:calc(50% - 240px);width:480px;height:140px;background:rgba(0,0,0,0.85);border-radius:8px;z-index:2147483647;font-family:Segoe UI,system-ui,sans-serif;display:flex;flex-direction:column;box-shadow:0 4px 24px rgba(0,0,0,0.5);backdrop-filter:blur(4px);border:1px solid rgba(255,255,255,0.1);min-width:280px;min-height:80px';

  // === HEADER with drag ===
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 8px;cursor:move;background:rgba(255,255,255,0.06);border-radius:8px 8px 0 0;flex-shrink:0;font-size:11px;color:#888;user-select:none';

  const titleSpan = document.createElement('span');
  titleSpan.textContent = 'Translator EN>RU';
  titleSpan.style.cssText = 'flex:1;pointer-events:none';
  header.appendChild(titleSpan);

  // A- button
  const fontDown = document.createElement('button');
  fontDown.textContent = 'A-';
  fontDown.title = 'Decrease font';
  fontDown.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  fontDown.addEventListener('click', function(e){ e.stopPropagation(); var rl=document.getElementById('mt-ru-line'); if(rl){ var sz=parseInt(rl.style.fontSize)||16; rl.style.fontSize=Math.max(10,sz-2)+'px'; } });
  header.appendChild(fontDown);

  // A+ button
  const fontUp = document.createElement('button');
  fontUp.textContent = 'A+';
  fontUp.title = 'Increase font';
  fontUp.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  fontUp.addEventListener('click', function(e){ e.stopPropagation(); var rl=document.getElementById('mt-ru-line'); if(rl){ var sz=parseInt(rl.style.fontSize)||16; rl.style.fontSize=Math.min(36,sz+2)+'px'; } });
  header.appendChild(fontUp);

  // EN toggle
  const enToggle = document.createElement('button');
  enToggle.textContent = 'EN';
  enToggle.title = 'Toggle English';
  enToggle.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  var enVisible = false;
  enToggle.addEventListener('click', function(e){ e.stopPropagation(); enVisible=!enVisible; var el=document.getElementById('mt-en-line'); if(el){ if(enVisible){ el.style.maxHeight='60px';el.style.overflow='auto';el.style.padding='2px 10px 6px';enToggle.style.color='#4fc3f7';enToggle.style.borderColor='rgba(79,195,247,0.3)'; }else{ el.style.maxHeight='0';el.style.overflow='hidden';el.style.padding='0 10px';enToggle.style.color='#aaa';enToggle.style.borderColor='rgba(255,255,255,0.15)'; } } });
  header.appendChild(enToggle);

  // Close button
  const closeBtn = document.createElement('span');
  closeBtn.textContent = '×';
  closeBtn.title = 'Stop translation';
  closeBtn.style.cssText = 'cursor:pointer;color:#ef5350;font-size:18px;line-height:1;padding:0 3px;font-weight:bold';
  closeBtn.addEventListener('click', function(e){ e.stopPropagation(); var ov=document.getElementById('mt-overlay'); if(ov)ov.remove(); if(typeof chrome!=='undefined'&&chrome.runtime)chrome.runtime.sendMessage({type:'STOP'}); });
  header.appendChild(closeBtn);

  // Drag logic
  var dragging=false, dx=0, dy=0;
  header.addEventListener('mousedown', function(e){
    if (e.target.tagName==='BUTTON'||e.target===closeBtn) return;
    dragging=true; dx=e.clientX-overlay.offsetLeft; dy=e.clientY-overlay.offsetTop;
    document.onmousemove = function(e){
      if(!dragging)return;
      overlay.style.left=Math.max(0,Math.min(window.innerWidth-overlay.offsetWidth,e.clientX-dx))+'px';
      overlay.style.top=Math.max(0,Math.min(window.innerHeight-40,e.clientY-dy))+'px';
    };
    document.onmouseup = function(){ dragging=false; document.onmousemove=null; document.onmouseup=null; };
  });

  overlay.appendChild(header);

  // === RU text line ===
  const ruLine = document.createElement('div');
  ruLine.id = 'mt-ru-line';
  ruLine.style.cssText = 'color:#a5d6a7;font-size:16px;line-height:1.45;padding:6px 10px;white-space:pre-wrap;word-wrap:break-word;overflow-y:auto;flex:1';
  ruLine.style.fontSize = '16px';
  overlay.appendChild(ruLine);

  // === EN text line (hidden) ===
  const enLine = document.createElement('div');
  enLine.id = 'mt-en-line';
  enLine.style.cssText = 'color:#4fc3f7;font-size:12px;opacity:0.7;padding:0 10px;white-space:pre-wrap;word-wrap:break-word;max-height:0;overflow:hidden;flex-shrink:0';
  overlay.appendChild(enLine);

  // === Resize handle ===
  const resizer = document.createElement('div');
  resizer.style.cssText = 'position:absolute;bottom:0;right:0;width:20px;height:20px;cursor:nwse-resize;z-index:1';
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('width','14');svg.setAttribute('height','14');svg.setAttribute('viewBox','0 0 12 12');
  svg.style.cssText = 'position:absolute;bottom:1px;right:1px;pointer-events:none';
  const path = document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d','M12 0v12H0l12-12z');path.setAttribute('fill','rgba(255,255,255,0.3)');
  svg.appendChild(path);resizer.appendChild(svg);

  var resizing=false, rw=0, rh=0, sx=0, sy=0;
  resizer.addEventListener('mousedown', function(e){
    resizing=true; rw=overlay.offsetWidth; rh=overlay.offsetHeight; sx=e.clientX; sy=e.clientY;
    e.stopPropagation(); e.preventDefault();
    document.onmousemove = function(e){
      if(!resizing)return;
      overlay.style.width=Math.max(280,rw+(e.clientX-sx))+'px';
      overlay.style.height=Math.max(80,rh+(e.clientY-sy))+'px';
    };
    document.onmouseup = function(){ resizing=false; document.onmousemove=null; document.onmouseup=null; };
  });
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
