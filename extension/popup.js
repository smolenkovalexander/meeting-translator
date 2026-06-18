const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');

const logDiv = document.createElement('div');
logDiv.id = 'mt-log';
logDiv.style.cssText = 'margin-top:8px;font-size:10px;color:#888;max-height:120px;overflow-y:auto;border-top:1px solid #333;padding-top:6px';
document.body.appendChild(logDiv);

function log(msg) {
  const line = document.createElement('div');
  line.textContent = new Date().toLocaleTimeString().slice(0,8) + ' ' + msg;
  logDiv.appendChild(line);
  logDiv.scrollTop = logDiv.scrollHeight;
}

let pollTimer = null;
let lastLogCount = 0;

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    chrome.runtime.sendMessage({ type: 'STATUS' }, (resp) => {
      if (!resp) return;
      if (resp.logs && resp.logs.length > lastLogCount) {
        for (let i = lastLogCount; i < resp.logs.length; i++) log(resp.logs[i]);
        lastLogCount = resp.logs.length;
      }
      // Update UI based on real status
      if (resp.running) {
        statusDot.className = 'dot on';
        statusText.textContent = 'Running';
        startBtn.disabled = true;
        stopBtn.disabled = false;
      } else {
        statusDot.className = 'dot off';
        statusText.textContent = 'Idle';
        startBtn.disabled = false;
        stopBtn.disabled = true;
      }
    });
  }, 2000);
}

// Check status immediately on open
chrome.runtime.sendMessage({ type: 'STATUS' }, (resp) => {
  if (resp && resp.running) {
    statusDot.className = 'dot on';
    statusText.textContent = 'Running';
    startBtn.disabled = true;
    stopBtn.disabled = false;
  }
});

// Poll for logs and status
startPolling();

startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  log('START requested...');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { log('ERROR: No active tab'); startBtn.disabled = false; return; }
    log('Tab: ' + tab.url?.substring(0, 50));
    chrome.runtime.sendMessage({ type: 'START', tabId: tab.id }, (resp) => {
      if (resp && resp.ok) {
        statusDot.className = 'dot on';
        statusText.textContent = 'Running';
        stopBtn.disabled = false;
        log('OK');
      } else {
        log('FAIL: ' + (resp?.error || 'unknown'));
        startBtn.disabled = false;
      }
    });
  } catch (e) {
    log('ERROR: ' + e.message);
    startBtn.disabled = false;
  }
});

stopBtn.addEventListener('click', () => {
  log('STOP requested...');
  chrome.runtime.sendMessage({ type: 'STOP' }, () => {
    statusDot.className = 'dot off';
    statusText.textContent = 'Idle';
    startBtn.disabled = false;
    stopBtn.disabled = true;
    lastLogCount = 0;
    log('Stopped');
  });
});
