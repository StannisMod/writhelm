# H1-STORE-WITNESS-EXIT-001 — установленный выход из состояния leftover `runtime-active`, v1

Дата: 2027-01-02. Авторизовано владельцем 2027-01-02 директивой «У нас НЕ должно быть
состояний, из которых writhelm не в состоянии выйти. <…> Запиши это в обязательные правила»
(записана как RUN-09 в docs/contracts/launch-recovery.md и в AGENTS.md «Work contracts»).
Родитель: H1-FOLLOWUPS-EXECUTION-001 (блокер стенда 2027-01-02); механизм —
H1-STORE-STARTUP-REPAIR-001 (квалифицированный trusted read-only reconciliation port).

## Цель

Сделать состояние «store `runtime-active` остался от убитого (ребут/краш) read-only
аудита/чистого закрытия, `publication-in-flight` отсутствует, git-lock'ов нет» выходимым
УСТАНОВЛЕННЫМИ management-глаголами (`--recover-service`/`--retry-service`/`stop-service`),
а не только приватным one-off драйвером прецедента. Владелец: такие состояния не имеют
права быть тупиковыми.

## Верифицированный инцидент (всё измерено)

- Стенд import-001-live-8e481402e429, генерация `5c8d53d5`: ребут 2027-01-01T17:04:37Z убил
  STOPPING/resource-reconciliation после того, как audit переписал `runtime-active`
  (60 байт, mtime = минута ребута), close не дошёл. Recover-супервизор жив,
  `FAILED/admission/IllegalStateException` на `check(!runtime-active…)`
  (`SupervisedClient.kt:45`); все глаголы идут через тот же reconcile; `--audit-store`
  отказывает на маркере; `open-gui` требует registration-файл готового сервиса. Публикация
  не затронута: барьер отсутствует, git-lock'ов нет, head цел.
- Хронология и трассировка кода — H1-FOLLOWUPS-EXECUTION-001-v1, раздел «Блокер стенда
  2027-01-02».

## Дизайн (минимальная реализация уже квалифицированного механизма)

В `LinuxSupervisedClient.reconcile()` ветка «runtime-active существует» вместо безусловного
отказа выполняет доверенный read-only reconciliation под непрерывно удерживаемым fence:

- **Fence** — контрольный сокет супервизора: удерживается самим JVM супервизора всё время
  reconciliation (структурно: `listening`-latch перед reconcile, сервер жив до CLOSED; в
  одном JVM reconcile исполняется на single-thread executor — `/control/*` не может
  произвести эффект параллельно). `admitWhileFenced` = recheck, что байты owner-маркера
  не изменились (никакой посторонний писатель не подменил генерацию).
- **exact binding**: `expectedWitness` = текущие байты `runtime-active` (1..4096);
  `expectedHead` = опубликованный ref `refs/heads/state`, прочитанный как файл
  (loose ref; fallback packed-refs; отсутствие ref → старый отказ).
- **Вызов**: `H1Application.reconcileReadOnlyStartup(storeDir, storeId, options,
  expectedHead, expectedWitness, admitWhileFenced)` — закоммиченный API; storeId из
  instance-дескриптора (`writhelm.test-client.instance.v1`), options — тот же full-facts
  surface, что у обычного аудита (`SharedH1ControllerFacts(InstalledImportRuntime(imports),
  controllers).options()`).
- **Семантика очистки неизменна**: свидетель сохраняется на всё время полного temporal
  audit; убирается только ordinary owned close после успешного финального
  head/witness/fence recheck; любая неудача — свидетель остаётся, статус FAILED
  (fail-closed сохранён).
- **Не расширяет доверие**: `publication-in-flight` → по-прежнему отказ (unknown
  publication — held gate PB-01); git-lock → по-прежнему отказ; занятый owner.lock →
  `RECOVERY_REQUIRED` от `acquireReadOnlyReconciliation`; ошибочный witness/head →
  integrity-отказ, свидетель остаётся. Это НЕ generic auto-recovery: без exact binding и
  полного аудита выхода нет.
- После успешного reconciliation прежний поток продолжается: git-lock проверка → обычный
  audit-open (нормальный open теперь проходит) → старт приложения.

## Приёмка / гейты

1. Фокусная сборка + затронутые существующие тесты зелёные (supervisor/store selection).
2. Новые тесты:
   - положительный: leftover-witness (child-JVM halt после открытия store — паттерн
     RealCrashRecoveryPinTest) → ветка reconciliation очищает свидетель, head/ref не
     изменились, обычный open после этого проходит;
   - негативные: барьер присутствует → отказ, свидетель остаётся; занятый owner.lock →
     отказ; tampered witness (не те байты) → integrity-отказ, свидетель остаётся;
     отсутствующий ref → старый отказ; fence-recheck (изменённый owner-маркер) → отказ.
3. Детерминизм/байтовые паритеты затронутых путей не меняются (кодоген не затронут).
4. Живое исполнение на стенде (инцидент реальный): retirement живого старого
   FAILED-супервизора кооперативным SIGTERM через kernel-handle (сокет-держатель,
   pidfd; прецедентом одобренная операция; PID не authority — authority =
   аутентифицированный контрольный канал) → `--recover-service` НОВОЙ сборкой (ветка
   включена) → READY; проверить: свидетель удалён, `refs/heads/state` неизменен,
   полный аудит прошёл, статус READY, heartbeat жив.
5. После READY: open-project (registration-файл, detached-сервис), open-gui, пробник
   пункта 0 родительской таски.

## Ограничения / записи

- Дивергенция: инсталляция стенда (кэш-рецепт 3d5e071b) остаётся на старом jar до
  отдельного решения о redeploy сервиса; живое исполнение гейта 4 использует новую сборку
  напрямую (env WRITHELM_TEST_CLIENT_PROFILE стенда). Записать в ресипт.
- Retirement-скрипт — приватный (`.private/`), не коммитится; логика retirement уже
  квалифицирована прецедентом (wrong-capability/changed-witness/changed-state не сигналят
  оригинал).
- Publication-граница: `.private/**` не коммитится; `RecoveryDriver.kt` never committed.
- Никаких live model calls.

## Прогресс исполнения / верификации (заполнено 2027-01-02, всё измерено)

- Реализация: коммит `79a39421` (LinuxSupervisedClient.kt — runtime-active ветка reconcile
  запускает `H1Application.reconcileReadOnlyStartup` под контролем супервизора; fence =
  recheck байтов маркера; storeId из instance-дескриптора полными 8 полями StrictJson —
  3-полевая форма бросает INVALID_SHAPE, измерено). Тесты: `SupervisedWitnessExitTest`
  4/4 ✔ в 26-тестовом targeted-прогоне (`gradle-test-followups001-toctou-fix-targeted.*`
  контекст; same selection). Запушено.
- Живое исполнение (гейт 4, инцидент реальный, стенд import-001-live): retirement живого
  старого FAILED-супервизора кооперативным SIGTERM через socket-holder + pidfd
  (RETIREMENT_OK; hook старого супервизора честно не смог остановить свидетеля — маркер
  сохранён, что и ожидалось) → `--recover-service` НОВОЙ сборкой (jar с веткой,
  `--recover-startup`) → **READY**. Измерено после: трейс
  `runtime-active witness reconciliation beginning…` (08:58:32.700Z) и
  `…reconciled; published ref unchanged` (08:58:40.304Z); head `e7bd7721…` неизменен;
  маркер-свидетель удалён, sha live-маркера `0b189879…` (это уже маркер живого владельца
  store — mtime совпадает со строкой трейса открытия store, owner.lock held); генерация
  `5c8d53d5` удержана; registration-файл создан (native serve 2.2.5, порт 46145,
  pid 1187963); супервизор pid 1173672 (classpath нового jar), heartbeat растёт. Стенд
  пережил два рестарта харнесса. Гейт 5 родительской цепочки выполнен: open-project и
  open-gui подняты, пробник пункта 0 исполнен (см. H1-FOLLOWUPS-EXECUTION-001-v1).
- Дивергенция (записана): кэш-инсталляция стенда (рецепт 3d5e071b) остаётся на старом jar
  до отдельного решения о redeploy сервиса; живое исполнение шло новой сборкой напрямую.
- Retirement-скрипт приватный (`.private/contract-test-audit-001/env-runs/`), не
  коммитится.
