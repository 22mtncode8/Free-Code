# Что из опыта Codex и Claude Code применено в Free Code

Сравнение по открытой документации от 30 декабря 2026 года. Возможности конкретного приложения зависят от версии, платформы и конфигурации.

| Задача | Codex | Claude Code | Free Code |
| --- | --- | --- | --- |
| Передача навыка | [SKILL.md и выбор через $](https://learn.chatgpt.com/docs/build-skills) | [SKILL.md и команды /](https://code.claude.com/docs/en/skills) | Импорт текстовой части, выбор по тексту запроса, закрепление навыка в чате и экспорт |
| Создание навыка | [Skill Creator и запись примеров](https://learn.chatgpt.com/docs/build-skills) | [Редактор и оценка навыков](https://code.claude.com/docs/en/skills) | Редактор, сохранение ответа, повтор параметров выполненного инструмента |
| Установка | [Плагины, MCP и хуки](https://developers.openai.com/plugins/concepts/plugins) | [Плагины, хуки и каталоги](https://code.claude.com/docs/en/plugins/overview) | Встроенные локальные модули и пользовательские текстовые инструкции. Сторонний код из SKILL.md не загружается |
| Разрешения | [Режимы доступа и подтверждений](https://learn.chatgpt.com/docs/config-file/config-advanced) | [Правила для инструментов и путей](https://code.claude.com/docs/en/permissions) | Три режима доступа, 12 категорий разрешений, одноразовые решения и история изменений |
| Рабочий стол | [Управление приложениями](https://learn.chatgpt.com/use-cases/use-your-computer-with-codex) | [Computer Use](https://code.claude.com/docs/en/computer-use) | Windows, проверка окна, позиционирование курсора, снимок и ввод |
| Браузер | [Встроенный браузер и расширение](https://learn.chatgpt.com/docs/browser) | [Интеграция Chrome](https://code.claude.com/docs/en/chrome) | Изолированный профиль Chrome или Edge, DOM, ввод, клики и чтение страниц |
| Локальная генерация | [Провайдеры CLI](https://learn.chatgpt.com/docs/config-file/config-advanced) | [Подключение через Ollama со стороны поставщика](https://docs.ollama.com/integrations/claude-code) | Один GGUF через llama.cpp, Ollama и локальный OpenAI-совместимый API |
| Работа по расписанию | [Задания Codex](https://learn.chatgpt.com/docs/automations?surface=app) | [Повторяющиеся задачи](https://code.claude.com/docs/en/scheduled-tasks) | В этой версии все действия запускаются из чата или формы |

Примеры специализации у конкурентов включают [генерацию изображений, ревью и материалы для разработки у OpenAI](https://github.com/openai/skills) и [документы, дизайн и тестирование у Anthropic](https://github.com/anthropics/skills). Для Free Code приоритетными стали локальные изменения проекта, интерактивная работа с браузером, медиа и игровые редакторы.

## Совместимость

Основой текстового обмена служит [Agent Skills](https://agentskills.io/specification). Free Code читает ограниченное подмножество формата. Папки ресурсов, динамические подстановки, вложенные YAML-объекты, агенты, внешние MCP-серверы и хуки не исполняются. Инструкции повышают воспроизводимость работы, но не гарантируют одинаковую точность на всех моделях. Для отдельных действий есть ручная форма и прямой запуск без генерации JSON моделью.
