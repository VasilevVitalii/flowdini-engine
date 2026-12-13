# flowdini-engine

Мотор исполнения для flowdini. Зависит от [`flowdini-spec`](https://github.com/VasilevVitalii/flowdini-spec) (карта: типы, парсер/сериализатор, файловый доступ).

## API

### `taskCheck(taskDir, opts?)`

Проверка всех `.md`-файлов каталога: дубли заголовков, заголовки без номера, сиротские заголовки, битые ссылки (внутри файла и на другие файлы), ожидание от нескольких ролей, терминальность `DONE`, матрица `ISSUE` (отправитель → адресат), полнота/согласованность `OBJECT` (`obj-kind`/`obj-action`/`obj-path`), гибридный гейт (`## Q` в `REVIEW`), ссылки `fd-knowledge`. Возвращает `Promise<{ relativeFileName, error }[]>` — плоский список, одна запись на ошибку; `relativeFileName` — относительное имя файла (с `.md`). Несуществующий `taskDir` отклоняется (`rejects`), а не даёт пустой список.

`opts.exclude` — имена файлов (с `.md`), которые не являются fd-файлами и не проверяются. Нужен для сырья, которое не обязано быть структурным: человеческого (`issue-draft.md`, пишется как есть) и бизнес-ТЗ (`issue-dom.md`, формируется кодом, но не строго структурно). Исключённый файл не индексируется как fd-файл (его заголовки/структура не проверяются), но `[[file]]`-ссылка на него остаётся валидной — проверяется только существование файла.

`opts.knowledgeRoot` — корень knowledge: если задан, файлы из `fd-knowledge` (`[fd-knowledge:: file1.md,file2.md]`) проверяются на существование; без него такие ссылки пропускаются (проверить нечем — knowledge вне каталога задачи).

Категории ошибок (текст на английском):

- `duplicate heading: "<addr>"` — два заголовка с одинаковым текстом и номером в одном scope;
- `heading without number: "<title>"` — заголовок без числового суффикса (`idx === 0`); сообщается один раз на заголовок, а не на каждый подтопик;
- `field on heading line: "<title>"` — inline-поле на строке заголовка (запрещено: свойства только отдельной строкой, иначе Obsidian не может сослаться на заголовок);
- `orphan heading: "<level>"` — заголовок уровня 2/3 без родителя (неадресуем);
- `broken link: "[[...]]"` — ссылка на несуществующий заголовок или файл; `[[file]]` без `#` — ссылка на файл целиком (проверяется существование файла). Проверяются преамбула (текст до первого заголовка), поля и тела; дубли ссылок схлопываются. Ссылки внутри fenced-блоков (примеры кода) не проверяются;
- `multiple roles awaited: "<roles>"` — `fd-to` указывает несколько ролей, среди которых есть не-`HUMAN.*` (несколько `HUMAN.*` допустимо); проверяется только в свойствах (поля в заголовке запрещены);
- `section after DONE: "<level>"` — за `# DONE n` идёт раздел, отличный от `# ISSUE n` (переоткрытие); `DONE` — терминальный;
- `non-HUMAN reopen after DONE: "<level>"` — переоткрытие после `DONE` не от человека (допустим только `# ISSUE n` с `fd-from`, покрываемым `HUMAN.*`);
- `DONE fd-from must be HUMAN.*: "<role>"` — `DONE` создаёт человек;
- `DONE must have fd-from` — у `DONE` нет `fd-from`;
- `DONE must not have fd-to` — у `DONE` нет адресата;
- `invalid ISSUE transfer: "<from>" → "<to>"` — пара отправитель→адресат не из матрицы `ISSUE` (`AI.WRITER→AI.ANALYST`, `HUMAN.*→AI.ANALYST`, `AI.ANALYST→AI.CODER|AI.REVIEWER`);
- `OBJECT incomplete: missing ... ("<level>")` — у `## OBJECT n` нет одного из `obj-kind`/`obj-action`/`obj-path`;
- `invalid obj-action: "<v>"` — `obj-action` не `create` и не `edit`;
- `duplicate obj-path: "<v>"` — `obj-path` встречается в файле повторно;
- `gate Q must be first in REVIEW: "<level>"` — `## Q` в `REVIEW` (гибридный гейт) идёт не первым;
- `gate Q must be to HUMAN.CODER: "<role>"` — `## Q` в `REVIEW` адресован не человеку-кодеру;
- `gate Q must have fd-to (HUMAN.CODER)` — у `## Q` в `REVIEW` нет `fd-to`;
- `knowledge root not found: "<v>"` — заданный `opts.knowledgeRoot` не существует;
- `knowledge file outside knowledge: "<v>"` — файл из `fd-knowledge` вне корня knowledge;
- `knowledge entry is not a file: "<v>"` — элемент `fd-knowledge` — каталог, а не файл;
- `knowledge file not found: "<v>"` — файл из `fd-knowledge` не существует (только при заданном `opts.knowledgeRoot`).

```ts
import { taskCheck } from 'flowdini-engine';

const errors = await taskCheck('/path/to/task', { exclude: ['issue-draft.md', 'issue-dom.md'] });
```

### `contentPretty(content, now?)`

Каноническая сериализация для записи в файл. Правила:

1. перед каждым заголовком — одна пустая строка, если выше есть контент;
2. после заголовка — свойства одной строкой (если есть), затем пустая строка и тело (если есть);
3. порядок свойств: `fd-from`, `fd-createdAt` (создаётся в UTC, если его нет и есть `fd-from`), `fd-to`, `fd-reply`, затем остальные в исходном порядке.

Текст преамбулы (`content.text`) выводится перед полями преамбулы (`inlineList`); перед первым заголовком — одна пустая строка.

`fd-createdAt` создаётся только у топиков-сообщений (есть `fd-from`) с телом и только если его нет ни в одном поле топика (проверка по всем индексированным полям, включая тело, — иначе продублируется); объектные описания (`obj-*`) без `fd-from` метку времени не получают. Формат — UTC ISO (`YYYY-MM-DDTHH:MM:SSZ`). Необязательный `now: () => Date` задаёт источник времени для детерминированного вывода (тесты, кеш); по умолчанию — текущее время.

### Адресация

Низкоуровневые утилиты (для собственных проверок/резолвера):

- `parseAddr(raw)` — распарсить содержимое `[[...]]` в `{ filePath, parts }`;
- `extractLinks(text)` — все `[[...]]`-ссылки в строке;
- `topicAddr(topic)` / `levelText(level)` — текст адреса топика/заголовка;
- `buildIndex(files)` — индекс адресов проекта; `makeResolver(index)` — `resolveExternal` для проверки ссылок.

### Роли

Идентификатор роли — `PART1.PART2[.PART3]` (2–3 сегмента):

- `PART1` строго фиксирован: `AI` (модель), `HUMAN` (человек), `PROC` (внешний процесс);
- `PART2` — уточнение роли, определяется в рамках конкретного SPEC;
- `PART3` (опционален) — INSTANCE, перекрывающий FUNC наследованием по полям (см. `resolveRoleSetting`).

Примеры: `AI.ARCHITECT`, `AI.CODER`, `AI.CODER.SENIOR`, `HUMAN.CODER`, `HUMAN.ANALYST`, `PROC.TESTS`.

Роли задаются только через `fd-from`/`fd-to` (отдельного раздела объявления ролей нет). `fd-to` перечисляет роли, от которых ждём ответ: несколько `HUMAN.*` одновременно допустимо, любое другое сочетание нескольких ролей — ошибка `multiple roles awaited`.

### Покрытие ролей

`roleCovers(pattern, role)` — `pattern` покрывает `role` тогда и только тогда, когда `pattern` — префикс `role` по сегментам (граница — точка): `AI.CODER` покрывает `AI.CODER.JUNIOR`, а `AI.CODERX` не покрывает `AI.CODER`. Используется матрицей `ISSUE` и гибридным гейтом.

### Производное состояние (`state.ts`)

Детерминированные вычисления над журналом (в md не хранятся, выводятся из последовательности разделов):

- `level1List(content)` — заголовки уровня 1 в порядке появления;
- `sections(content)` — секции уровня 1 с их подзаголовками уровня 2;
- `reviewFixIterations(content)` — число завершённых итераций REVIEW→FIX с последнего прерывания (`ISSUE`/`QUESTIONS`/`DONE` сбрасывают). Итерация = REVIEW, на который кодер ответил FIX, стоящим ПОСЛЕ него и ссылающимся на его подзаголовок (`REVIEW N#BUG k`, не на контейнер); автора не проверяем (его ставит хост). `## A` — ответ человека на `Q`, не итерация. Порог итераций — настройка SPEC; движок лишь считает счётчик;
- `isDone(content)` — таск завершён: последний раздел — `# DONE n`.
- `isCrashed(content)` — в журнале есть `# CRASH n` (терминальный маркер аварии, процесс стоит);
- `isAccept(text)` — тело ровно `+` после trim (детерминированный accept человека);
- `acceptOf(content, arcAddr)` — accept дуги-ответа человека (`ANSWERS n#A m`, `fd-from` HUMAN.*): `true` (тело `+`) / `false` (иной ответ) / `null` (дуга не ответ человека);
- `fixReference(content, arcAddr, now?)` — справка кодеру для `fix-mode: item`: предыдущие пункты этого `REVIEW` + ответы кодера на них (в порядке документа); `now` — источник времени для детерминированного вывода.

### Снапшот определений (`snapshot.ts`)

`captureSnapshot(taskDir, iteration, objects, now?)` пишет `<taskDir>/snapshots/<iteration>/<objPath>.sql` и `manifest.json` (sha256 каждого файла + таймстамп). `iteration` — положительное целое или `'baseline'` (иначе отклоняется); имя файла — `safeName(objPath)` (инъективное, без коллизий `dbo.sp x` vs `dbo.sp_x`); `now` — ISO-таймстамп снимка (по умолчанию — текущее время). Движок сам в БД не ходит: определения получает MCP-агент (`get_definition`), движок фиксирует готовый текст. Снапшот read-only; дифф между итерациями и сверка с живой БД — по манифесту.

```ts
import { captureSnapshot } from 'flowdini-engine';

const { manifestPath, files } = await captureSnapshot('/path/to/task', 2, [
  { objPath: 'dbo.sp_x', definition: 'CREATE PROCEDURE dbo.sp_x AS ...' },
]);
```

### SPEC-конфиг (`spec.ts`)

Декларативный контракт исполнения проекта — YAML-файл `fd.spec.yaml` (один на проект, в корне): единственный верхнеуровневый ключ `spec:` (как `model:`/`role:`/`provider:`/`db:` в соседних конфигах), внутри — оси цикла (`review-limit`/`fix-mode`/`fix-reference`), лимиты/контекст по ролям и язык ответа (`language`). Модель роли живёт в `fd.role.yaml`, инструменты и права MCP — в `fd.mcp.yaml` (оба — зона cli, не ядра).

```yaml
spec:
  review-limit: 2        # порог итераций REVIEW→FIX; после него в REVIEW идёт ## Q к HUMAN.CODER (0 — гейт с первого REVIEW)
  fix-mode: item         # item (дефолт): отдельный FIX на замечание; bulk: один FIX на все
  fix-reference: false   # при fix-mode: item — подавать кодеру справку (предыдущие пункты + ответы)
  language: ru           # язык тел разделов (ISO-код); не задан — ru
  answers-skeleton: false # true — хост при формировании QUESTIONS дописывает `# ANSWERS n` с пустыми `## A k` (`fd-state:: draft`) под каждый вопрос

  budget:                # лимит tool-calling ходов роли за шаг (INSTANCE наследует FUNC)
    AI.CODER:
      max-turns: 20
    AI.CODER.SENIOR:
      max-turns: 8
  context:               # SPEC-биндинги — обязательный минимум контекста роли (fail-closed)
    AI.ANALYST: [knowledge/gi/schema.md]
```

API:

- `parseSpec(text)` — YAML → `TFdSpecConfig`; единственный верхнеуровневый ключ — `spec` (как `model:`/`role:`/`provider:`/`db:` в соседних конфигах); внутри него неизвестный ключ, неверный тип скалярных полей (`review-limit`/`fix-mode`/`fix-reference`/`language`/`answers-skeleton`) и структурно невалидные секции `budget`/`context` (значение — объект; `budget.<роль>.max-turns` — число; `context.<роль>` — массив строк) бросают до каста — диапазоны и нотацию ролей проверяет `validateSpec`;
- `readSpec(path)` — прочитать `fd.spec.yaml`;
- `validateSpec(config)` — `TFdSpecError[]`: нотация роли (`KIND.FUNC[.INSTANCE]`, 2–3 сегмента), типы полей, `review-limit` (целое ≥ 0), `fix-mode` (`bulk`|`item`), `budget.max-turns` (целое ≥ 1), `context` (массив строк), `language` (непустая строка), `answers-skeleton` (boolean);
- `resolveRoleSetting(map, role)` — резолв настройки роли из карты (`budget`/`context`) с наследованием: `AI.CODER.SENIOR` без собственной записи наследует `AI.CODER`; точный ключ `INSTANCE` побеждает.

`budget` (лимиты исполнения) и `context` (SPEC-биндинги — обязательный минимум контекста роли) — карты по ролям с наследованием `INSTANCE`→`FUNC`. Все опциональны; `review-limit` не задан → гейт `## Q` выключен; `review-limit: 0` → гейт с первого REVIEW; `fix-mode` не задан → `item` (дефолт в драйвере, парсер копирует поле только если задано). Модель роли и инструменты MCP в SPEC не входят — они в `fd.role.yaml` и `fd.mcp.yaml` (зона cli).

### Оркестратор (`orchestrator.ts`)

Детерминированное ядро runtime-планирования: читает журнал как состояние (открытые дуги) и говорит, кто ходит следующим и с какими осями. LLM/MCP-исполнение ролей — снаружи, здесь только планирование.

- `openArcs(content)` — состояние: топики с `fd-to`, не закрытые ни одним `fd-reply` (внутри файла), в причинном порядке. Дуга закрывается ответом с `fd-reply` на адрес `L1#L2[#L3]`, стоящим позже в документе, от автора, покрываемого адресатом (`roleCovers(to, from)`) — ответ из прошлого или от постороннего дугу не закрывает. Всё до последнего рулевого `ISSUE` от `HUMAN.*` или до `# DONE n` отбрасывается (`steeringCutoff`); дуги ПОСЛЕ `DONE` (переоткрытие) учитываются. Автор дуги — `fd-from` топика.
- `nextStep(content)` — следующий ход: HUMAN-дуги приоритетнее (гибридный гейт — пока человек не ответил, AI не приступает), иначе первая оставшаяся дуга (не обязательно AI — в т.ч. `PROC.*`). Рекомендуемый раздел: `ISSUE→CODE/REVIEW`, `CODE/FIX→REVIEW`, `REVIEW→FIX`, `QUESTIONS→ANSWERS`; `ISSUE→AI.ANALYST` — `null` (аналитик решает сам).
- `gateDue(content, spec)` — нужен ли `## Q` в следующем `REVIEW`: число REVIEW-итераций достигло `spec.reviewLimit` (без порога — выключен).
- `roleBrief(spec, role, content)` — поручение роли: budget (резолв с наследованием), SPEC-биндинги `context`, `fd-knowledge` из адресованных `ISSUE`, открытые дуги этой роли.

Цикл исполнения (вне ядра): `nextStep` → `roleBrief` → агент-роль пишет раздел → `taskCheck` → снапшот после `CODE`/`FIX` → снова `nextStep`, пока не `DONE`.

### Рантайм БД (`db.ts`)

Детерминированная сверка `OBJECT` с живой БД. Ядро в БД не ходит: факты существования/типа и текст определения передаёт MCP-агент (`vv-db-mcp`) через колбэки — так ядро остаётся тестируемым без сети.

- `extractDbObjects(content)` — объекты из `## OBJECT`-топиков (`obj-path`/`obj-kind`/`obj-action`); неполные пропускаются (их ловит `taskCheck`).
- `validateDbObject(objects, lookup)` — сверка против фактов БД: `obj-kind` ∈ {`procedure`,`function`,`view`}, `obj-action` ∈ {`create`,`edit`}; `create` ⇒ объекта нет; `edit` ⇒ объект есть; тип в БД совпадает с `obj-kind`. Факт `exists: true` с `kind: null` (тип не определили) и `exists: null` с `reason` — ошибки, не исключения; исключение из `lookup` тоже превращается в `TFdDbError`. Возвращает `TFdDbError[]` (`objPath` + `error`).
- `collectSnapshot(objects, getDefinition, { onError? })` — определения (`get_definition` MCP) → `TFdSnapshotObject[]` для `captureSnapshot`; `onError` ловит сбой (объект пропускается) вместо throw.
- `resolveRoleSetting(map, role)` (в `spec.ts`) — резолв настройки роли (`budget`/`context`) с наследованием `INSTANCE`→`FUNC`.

Колбэки: `TFdDbLookup = (objPath) => Promise<TFdDbFact>`, `TFdGetDefinition = (objPath) => Promise<string>`. `TFdDbFact` — `{ exists: true, kind }` (kind может быть `null`: тип не определили) | `{ exists: false, kind: null }` | `{ exists: null, kind: null, reason? }` (не удалось проверить, с причиной). Адаптер нетипизирован: его исключения `validateDbObject` ловит и превращает в ошибки.

## Разработка

```sh
npm install        # ставит flowdini-spec из npm (^0.5.0)
npm test
npm run build
npm run test:smoke
```
