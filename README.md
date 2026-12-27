<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=5865F2,8B5CF6&height=180&section=header&text=VoiceRadar&fontSize=54&fontColor=ffffff&animation=fadeIn&fontAlignY=38" alt="VoiceRadar">

# VoiceRadar Phoenix

### Радар собеседников для Discord Phoenix

[![Последний релиз](https://img.shields.io/github/v/release/ayanamisuicide/VoiceRadar-Phoenix?display_name=tag&label=релиз&color=5865F2)](https://github.com/ayanamisuicide/VoiceRadar-Phoenix/releases/latest)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?logo=windows&logoColor=white)](#установка)
[![Sunbird](https://img.shields.io/badge/Sunbird-plugin-8B5CF6?logo=discord&logoColor=white)](#установка)
[![Лицензия](https://img.shields.io/github/license/ayanamisuicide/VoiceRadar-Phoenix?label=лицензия&color=22C55E)](LICENSE)

[Скачать](https://github.com/ayanamisuicide/VoiceRadar-Phoenix/releases/latest) · [Установка](#установка) · [Сообщить о проблеме](https://github.com/ayanamisuicide/VoiceRadar-Phoenix/issues)

</div>

![Окно VoiceRadar](VoiceRadarWindow.png)

## Что это

VoiceRadar показывает, кто из знакомых сейчас находится в голосовых каналах, где вы пересекались и в какой комнате появилось свободное место.

Это **плагин для Discord Phoenix/Sunbird**, а не отдельный Discord-клиент.

<div align="center">

### ✨ Всё важное — в одном окне

</div>

## Возможности

| | Возможность | Описание |
|---|---|---|
| 👥 | **Собеседники** | Недавние и закреплённые люди, поиск по голосовым каналам |
| 🕘 | **История** | Встречи, переходы, время вместе и состав комнаты |
| 🔔 | **Уведомления** | Вход, выход, эфир и появление свободного места |
| 🪟 | **Отдельное окно** | WebView2 с сохранением размера и позиции |
| 🧭 | **Управление** | Следование и перенос при поддержке голосового моста |
| ⌨️ | **Быстрый доступ** | Горячая клавиша <kbd>Alt</kbd> + <kbd>2</kbd> |

## Установка

### Требования

- Windows x64;
- Discord Phoenix с установленным и работающим [Sunbird](https://github.com/sunbird-tools/sunbird);
- [.NET Framework 4.8](https://dotnet.microsoft.com/download/dotnet-framework/net48);
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

### Быстрый старт

1. Скачайте ZIP из раздела [Releases](https://github.com/ayanamisuicide/VoiceRadar-Phoenix/releases/latest).
2. Распакуйте архив в отдельную папку.
3. Откройте PowerShell в этой папке и выполните:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\Install.ps1"
```

4. Запустите созданный файл:

```text
%LOCALAPPDATA%\VoiceRadarWindow\Discord + VoiceRadar.cmd
```

5. Включите **VoiceRadar** в списке плагинов Sunbird и нажмите <kbd>Alt</kbd> + <kbd>2</kbd>.

> Перед обновлением полностью закройте Discord Phoenix и VoiceRadar через меню в трее.

## Важно

Без расширенного голосового моста часть действий может быть недоступна: вход в канал из состояния «вне звонка», локальное отключение звука и перемещения между серверами. История и уведомления при этом работают.

Все данные радара хранятся локально на компьютере.

## Для разработчиков

<div align="center">

[![JavaScript](https://skillicons.dev/icons?i=js)](https://developer.mozilla.org/docs/Web/JavaScript)
[![Rust](https://skillicons.dev/icons?i=rust)](https://www.rust-lang.org/)
[![Windows](https://skillicons.dev/icons?i=windows)](https://www.microsoft.com/windows)

</div>

```powershell
node --test test.cjs
.\BuildWindow.cmd
```

- [Технические заметки](PORT-STATUS.md)
- [Сравнение с оригинальным VoiceRadar](PARITY.md)
- [Лицензия](LICENSE)
