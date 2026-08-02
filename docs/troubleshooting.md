# Troubleshooting: Native Messaging Host

## Симптом

Расширение показывает ошибку при нажатии Start:
```
Server stop: Error when communicating with the native messaging host.
FAIL: Cannot start server: Error when communicating with the native messaging host.
Run install.bat from native_host folder first.
```

Сервер, запущенный вручную через `start.bat`, работает — расширение подключается по HTTP.

## Основные причины

### 1. Deadlock в native_host.py

Главный цикл `while True` после отправки ответа возвращается к `read_message()`. Chrome держит stdin открытым → `read_message()` блокируется навсегда. Chrome ждёт завершения процесса → таймаут → ошибка.

**Симптом в логе:** Есть `Received: ping`, `Sending: pong`, но нет `Done, exiting`.

**Решение:** Добавить `break` после `send_message()` — хост должен выходить после обработки одного сообщения. Chrome для каждого вызова `sendNativeMessage()` запускает новый процесс.

### 2. Chrome не запускает python.exe напрямую

На Windows с корпоративным ПО безопасности (SentinelOne, Defender ATP и т.п.) Chrome может быть не в состоянии запустить `python.exe` как дочерний процесс.

**Симптом в логе:** Вообще нет записей от Chrome (только ручные тесты).

**Решение:** Использовать `.bat` файл как `path` в манифесте. `.bat` запускается системой через `cmd.exe` — более надёжно.

### 3. Несовпадение ID расширения

Chrome сверяет origin расширения с `allowed_origins` в манифесте native host. Если ID не совпадает — хост не запускается.

**Решение:** Проверить ID в `chrome://extensions/` и сверить с `allowed_origins`.

## Диагностика

### Шаг 1: Проверить лог native host
```
%TEMP%\meeting_translator_host.log
```
- Нет записей вообще → Chrome не запускает хост (проблема в манифесте/реестре/allowed_origins)
- Есть `Received: ping` но нет `Done, exiting` → deadlock (причина 1)
- Есть `Received: ping` + `Done, exiting` → хост работает, проблема в другом

### Шаг 2: Проверить реестр
```
HKCU\Software\Google\Chrome\NativeMessagingHosts\com.meetingtranslator.native_host
```
Значение должно указывать на `%APPDATA%\meeting-translator\manifest.json`

### Шаг 3: Проверить манифест
```
%APPDATA%\meeting-translator\manifest.json
```
- Валидный JSON
- `path` указывает на существующий `.bat` файл
- `allowed_origins` содержит правильный ID расширения

### Шаг 4: Проверить ID расширения
Открыть `chrome://extensions/`, найти Meeting Translator, скопировать ID.
Должен совпадать с `allowed_origins` в манифесте.

### Шаг 5: Проверить политики Chrome
Открыть `chrome://policy`. Искать `NativeMessaging` — не должно быть блокирующих политик.

### Шаг 6: Ручной тест native host
```python
import json, struct, subprocess

proc = subprocess.Popen(
    [r"путь\к\native_host.bat"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE
)
msg = json.dumps({"action": "ping"}).encode("utf-8")
proc.stdin.write(struct.pack("<I", len(msg)) + msg)
proc.stdin.flush()
raw_len = proc.stdout.read(4)
resp_len = struct.unpack("<I", raw_len)[0]
resp = json.loads(proc.stdout.read(resp_len))
print(resp)  # Должно быть {'status': 'pong'}
```

## Структура манифеста (правильная)

```json
{
  "name": "com.meetingtranslator.native_host",
  "description": "Meeting Translator server launcher",
  "path": "C:\\Users\\...\\native_host\\native_host.bat",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://bbebgjongifoafaooilgghpnjopemhig/"
  ]
}
```

**Важно:** `path` указывает на `.bat`, не на `.exe`. Никаких `args` не нужно.

## Важные замечания

- После изменения манифеста или кода расширения — **перезагрузить расширение** в `chrome://extensions/`
- После изменения native host манифеста (`%APPDATA%`) — **полностью перезапустить Chrome** (все окна + трей)
- При установке на новом компьютере — запустить `native_host\install.bat` от администратора
