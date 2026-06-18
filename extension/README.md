# Meeting Translator — Chrome Extension

## Установка

1. Открыть Chrome → `chrome://extensions`
2. Включить **Developer mode** (переключатель справа сверху)
3. Нажать **Load unpacked** → выбрать папку `meeting-translator/extension`
4. Расширение появится в тулбаре

## Использование

1. Запустить бэкенд: `python backend/main.py`
2. Открыть вкладку с английским аудио (Teams Web, Meet, YouTube)
3. Кликнуть иконку расширения → нажать **Start**
4. Оверлей с переводом появится внизу страницы

## Архитектура

```
[Popup] → Start/Stop
    ↓
[Background SW] → chrome.tabCapture.getMediaStreamId()
    ↓
[Offscreen] → getUserMedia + AudioWorklet → PCM → WebSocket → Python
    ↓                                                         ↓
[Content Script] ← переводы (RU/EN) ←────────────────────────┘
    ↓
[Оверлей на странице]
```
