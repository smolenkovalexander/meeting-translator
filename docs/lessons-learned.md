# Lessons Learned — Meeting Translator EN→RU

## Архитектурные открытия

### 1. chrome.scripting НЕДОСТУПЕН в offscreen-документах
- **Ошибка**: `Cannot read properties of undefined (reading 'executeScript')`
- **Причина**: Offscreen документы не имеют доступа к `chrome.scripting` API
- **Правильно**: `chrome.scripting.executeScript` работает только из **background service worker**
- **Решение**: Offscreen шлёт переводы в background через `chrome.runtime.sendMessage({type:'TRANSLATION'})`, background вызывает `chrome.scripting.executeScript()`

### 2. Native Messaging: allowed_origins не поддерживает wildcard `*`
- **Ошибка**: `Specified native messaging host not found`
- **Причина**: `"allowed_origins": ["chrome-extension://*"]` не работает. Chrome требует точный ID расширения
- **Правильно**: `"allowed_origins": ["chrome-extension://bbebgjongifoafaooilgghpnjopemhig/"]`
- **Следствие**: При переустановке расширения ID меняется → нужно обновлять манифест

### 3. Native Messaging: одно действие = один ответ
- **Ошибка**: `Error when communicating with the native messaging host`
- **Причина**: Хост отправлял несколько progress-сообщений + финальный ответ. Chrome читает только первый ответ
- **Правильно**: Каждое действие (start/stop/ping) получает ровно ОДИН ответ. Без промежуточных сообщений

### 4. Native Messaging: путь должен указывать на .exe, не на .bat
- **Ошибка**: хост не запускался
- **Причина**: Chrome ожидает исполняемый файл. `.bat` не работает
- **Правильно**: `"path": "C:\\Python312\\python.exe"`, `"args": ["-u", "скрипт.py"]`

### 5. Native Messaging: хост кешируется при старте Chrome
- **Симптом**: Изменения манифеста/реестра не применяются
- **Причина**: Chrome читает реестр NativeMessagingHosts только при запуске
- **Решение**: Полностью закрыть Chrome (все процессы) и открыть заново

## Баги и их исправления

### 6. UnicodeEncodeError в Windows-консоли
- **Ошибка**: `'charmap' codec can't encode character` при запуске main.py
- **Причина**: Эмодзи в `print()` → кодировка cp1251 в Windows-консоли
- **Решение**: Убрать все эмодзи из print-сообщений

### 7. `await connect()` не работает — это async context manager
- **Ошибка**: `TypeError: object _AsyncGeneratorContextManager can't be used in 'await' expression`
- **Причина**: `client.aio.live.connect()` — `@asynccontextmanager`, не async-функция
- **Решение**: Явный вызов `__aenter__()` / `__aexit__()`

### 8. `model_turn is None` отбрасывал транскрипции
- **Ошибка**: Переводы не появлялись
- **Причина**: `input_transcription` и `output_transcription` на уровне `content`, не внутри `model_turn`
- **Решение**: Убрать проверку `if model_turn is None: continue`

### 9. `innerHTML` запрещён на YouTube — Trusted Types CSP
- **Ошибка**: `Failed to set the 'innerHTML' property on 'Element': This document requires 'TrustedHTML' assignment`
- **Причина**: YouTube использует Trusted Types CSP. `innerHTML = '...'` блокируется
- **Решение**: Использовать `document.createElementNS()` для SVG, `textContent` для текста

### 10. `createScriptProcessor` требует степень двойки
- **Ошибка**: `buffer size (1600) must be 0 or a power of two between 256 and 16384`
- **Решение**: 2048 (ближайшая степень двойки для ~100ms при 16kHz)

### 11. AudioWorklet вместо ScriptProcessor — 16x меньше задержка
- **Было**: ScriptProcessorNode — 2048 семплов = 128ms, main thread
- **Стало**: AudioWorklet — 128 семплов = 8ms, dedicated audio thread

### 12. `e.movementX/Y` дёргается при resize
- **Симптом**: Размер окна прыгает при изменении
- **Причина**: `e.movementX/Y` — инкрементальные дельты, нестабильны
- **Решение**: Абсолютная позиция: `e.clientX - startX`

### 13. `getUserMedia` с chromeMediaSource: 'tab' забирает звук
- **Симптом**: Пропал звук в браузере
- **Причина**: `chrome.tabCapture` перенаправляет аудио в расширение, не возвращая
- **Решение**: `source.connect(audioContext.destination)` — играть аудио обратно

### 14. Gemini Live Translate НЕ возвращает аудио в `model_turn` для live-translate модели
- **Наблюдение**: `model_turn.parts[].inlineData` всегда пустой
- **Следствие**: Голосовой перевод недоступен через `gemini-3.5-live-translate-preview`
- **TODO**: Проверить другие модели (`gemini-2.5-flash-live`) или использовать внешний TTS

### 15. Offscreen документы могут воспроизводить аудио
- **Факт**: `audioContext.destination` работает в offscreen
- **Следствие**: Можно миксовать оригинальный звук и голос перевода

### 16. `chrome.tabs.sendMessage` из offscreen требует `tabs` permission
- **Ошибка**: sendMessage не работал
- **Решение**: Добавить `"tabs"` в permissions манифеста

### 17. Content script дублируется при auto-inject + executeScript
- **Ошибка**: `Identifier 'overlay' has already been declared`
- **Причина**: Манифестный `content_scripts` + `chrome.scripting.executeScript` = двойная загрузка
- **Решение**: Убрать `content_scripts` из manifest, оставить только executeScript с IIFE-guard

### 18. Popup логи дублируются при перечитывании
- **Симптом**: Одинаковые строки в логе появляются снова и снова
- **Причина**: Popup перечитывает ВСЕ логи из background каждые 2 секунды
- **Решение**: Хранить `lastLogCount`, показывать только новые записи

## Неудачные подходы

### ❌ Web Speech API для системного аудио
- SpeechRecognition работает только с микрофоном, не с системным звуком

### ❌ WASAPI process loopback для Desktop Teams
- `ms-teams.exe` не отдаёт аудио через process loopback (известный баг)

### ❌ Chrome Extension content_scripts для YouTube
- Trusted Types CSP блокирует `innerHTML`, нужен DOM API

### ❌ `getDisplayMedia()` автоматизация
- Системный диалог выбора экрана нельзя обойти программно

### ❌ `allowed_origins: ["chrome-extension://*"]`
- Chrome не принимает wildcard в native messaging манифесте

## Правильные подходы

### ✅ chrome.tabCapture + offscreen документ
- Единственный способ захватить аудио вкладки в Manifest V3 без диалога

### ✅ WebSocket бинарные фреймы для аудио
- Текстовые JSON + бинарные PCM в одном WebSocket

### ✅ AudioWorklet для минимальной задержки
- 128 семплов при 16kHz = 8ms буфер

### ✅ Native Messaging для автозапуска сервера
- Расширение само стартует и останавливает Python-бэкенд

### ✅ executeScript с функциями (не eval)
- `func: myFunction, args: [...]` — безопасно и надёжно

### ✅ gain-ноды для независимой регулировки громкости
- Отдельные GainNode для оригинала и голоса → микширование
