# 🎙️ Meeting Translator EN→RU

Синхронный перевод онлайн-митингов (Teams, Zoom, Meet) с английского на русский язык в реальном времени.

**Технология**: Gemini 3.5 Live Translate API + WASAPI loopback (Windows)

## Возможности

- Захват системного аудио (всё, что слышно в колонках/наушниках)
- Синхронный перевод EN→RU с задержкой 2-4 секунды
- Веб-интерфейс с двумя колонками субтитров (English | Русский)
- Автоопределение loopback-устройств
- Поддержка любого аудио-источника (браузер, Teams, YouTube, etc.)

## Требования

- **Windows 10/11** (WASAPI loopback)
- **Python 3.10+**
- **API-ключ Gemini** (бесплатный — Google AI Studio)

## Установка

```bash
# 1. Клонировать / перейти в папку проекта
cd meeting-translator

# 2. Установить зависимости
pip install -r backend/requirements.txt

# 3. Создать .env с API-ключом
cp backend/.env.example backend/.env
# Отредактировать backend/.env — вставить свой ключ из https://aistudio.google.com/apikey

# 4. Запустить
python backend/main.py
```

Открыть браузер: **http://localhost:8000**

## Использование

1. Открыть веб-интерфейс
2. В выпадающем списке выбрать **loopback-устройство** (системный звук)
   - Если loopback не отображается — установить [VB-Cable](https://vb-audio.com/Cable/)
3. Нажать **Старт**
4. Включить англоязычный источник звука (YouTube, подкаст, митинг)
5. Субтитры появляются в реальном времени: слева English, справа Русский

### Для Microsoft Teams

**Важно**: использовать Teams в браузере (teams.microsoft.com), НЕ десктопное приложение.
Десктопный Teams имеет проблемы с WASAPI process loopback.

## Архитектура

```
[Системный звук] → sounddevice (WASAPI) → Gemini Live Translate API
                                                    │
                                            WebSocket (текст)
                                                    │
                                            [Браузер — субтитры]
```

### Chrome Extension (опционально)

Для захвата аудио из вкладки браузера (лучше, чем WASAPI loopback):

1. Открыть Chrome → `chrome://extensions`
2. Включить **Developer mode**
3. Нажать **Load unpacked** → выбрать `meeting-translator/extension`
4. Запустить `native_host/install.bat` (установка Native Messaging host)
5. **Перезапустить Chrome** (обязательно!)
6. Открыть вкладку с английским аудио → кликнуть иконку расширения → **Start**

## Структура проекта

```
meeting-translator/
├── backend/
│   ├── main.py              # FastAPI сервер
│   ├── audio_capture.py     # Захват системного аудио (WASAPI)
│   ├── gemini_translator.py # Клиент Gemini Live Translate API
│   ├── requirements.txt
│   └── .env.example         # Шаблон для API-ключа
├── frontend/
│   └── index.html           # Веб-интерфейс субтитров
├── extension/               # Chrome Extension (tab audio capture)
│   ├── content.js           # Оверлей на странице
│   ├── offscreen.js         # AudioWorklet захват
│   ├── popup.js             # Popup управление
│   └── README.md            # Инструкция установки
├── native_host/             # Native Messaging Host (автозапуск)
│   ├── install.bat          # Установщик
│   └── native_host.py       # Сервер native messaging
├── docs/
│   └── lessons-learned.md   # Архитектурные инсайты и баги
├── start.bat                # Быстрый запуск
└── README.md
```

## Устранение неполадок

| Проблема | Решение |
|----------|---------|
| Нет loopback-устройств | Установить [VB-Cable](https://vb-audio.com/Cable/) |
| "GEMINI_API_KEY не задан" | Создать `backend/.env` с ключом из Google AI Studio |
| Нет перевода | Проверить интернет, валидность API-ключа |
| Большая задержка | Использовать loopback (не микрофон), проверить скорость интернета |
| Тишина в Teams Desktop | Перейти на Teams Web (teams.microsoft.com) |
