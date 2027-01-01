# H1-FOLLOWUPS-EXECUTION-001 — исполнение открытых пунктов, v1

Дата: 2027-01-01. Статус: принято владельцем к исполнению («пиши в таску и делай всё по
порядку», 2027-01-01, ответ на список открытых пунктов 0–6).

## Цель

Исполнить по порядку открытые пункты, накопленные из H1-RECOVERY-OWNERSHIP-ONE-OFF-001
(follow-ups :347-357), H1-SATELLITE-CLIENT-ADMISSION-001 (живой пробник) и записанных
held gates. Каждый пункт закрывается измерением; скоуп не расширяется без явной записи.
Основа одобрения: распоряжение владельца 2027-01-01 «делай всё по порядку» по списку, где
пункт 1 явно описан как «анализ достижимости по каждому месту, потом фикс где достижимо».

## Пункты (порядок исполнения)

0. **Живой пробник admission на стенде** (H1-SATELLITE-CLIENT-ADMISSION-001, критерий 4):
   BLOCKED до запуска стенда (остановлен 17:04:16Z). Исполняется владельцем/при запуске:
   `admitController` с `{}` → `rpc.invalid_input` (было `rpc.unavailable`), реальный чат →
   200 + контракт. Команда и запись: `gui-satellite-admission-deploy-receipt.txt`.
   Стенд не запускается агентом — владельческая операция.
1. **TOCTOU-аудит** (recovery-док :347-351): raw check-then-`createDirectory` в
   `LocalH1Runtime.kt:1055` (operational-root `directory()`), `LocalSetup.kt:66,138`,
   `InstalledImportRuntime.kt:58`, `NativeGit.kt:194`. По каждому месту: анализ достижимости
   конкуренции (кто вызывает, потоки/процессы, какие пути, режим отказа), затем тот же
   race-tolerant паттерн, что в `656125f9`, — только где гонка достижима. Приёмка: анализ
   записан для всех 4 мест; фиксы только по достижимости; компиляция и затронутые тесты
   зелёные.
2. **Диагностируемость exitProcess(2)** (6 мест, замер 2027-01-01): тест-драйверы
   `ServicePanelSurfaceTest.kt:30`, `ConcurrentRecoveryOwnershipTest.kt:44` глотают
   исключение молча; `LocalSetup.kt:77`, `LocalH1Runtime.kt:78` (уже печатает сообщение),
   `LocalH1Runtime.kt:210`, `AutomaticClientService.kt:230` — проверить и привести к образцу
   «причина/frames в stderr перед выходом» (recovery-док :282). Приёмка: ни одного
   молчаливого `exitProcess(2)`; компиляция и тесты зелёные.
3. **TS-гейт тест-корней /tmp → /dev/shm** (recovery-док :355a): найти, где тест-корень
   назначается на /tmp (zfs-диск), перевести на /dev/shm — конвенция свежих корней 700
   (H1-TUI-PARITY-IPC-SPLIT-001-v1.md). Если сеттера в репо нет — пункт сливается с
   пунктом 4 (самосоздаваемые корни в /dev/shm).
4. **Env-root тест-файлы → самосоздаваемые корни** (recovery-док :355b; записано 29,
   замер 2027-01-01: 52 файла с `WRITHELM_NATIVE_TEST_ROOT`, 58 с любым `WRITHELM_*` env):
   корни самосоздаются (mkdtemp в /dev/shm, 700) с сохранением явного env-override.
   Приёмка: node-suite запускается без предварительной установки env; канонический suite —
   без новых падений против стабильного fail-set.
5. **TUI-композиция на стенде** (recovery-док :341-346): открытый вопрос владельцу —
   квалифицировать ли TUI-композицию («Missing 'default' export in …/generated/service.cjs»).
   Здесь: код-анализ причины и рекомендация; живые проверки — при запуске стенда. По правилу
   «Stand surfaces» (AGENTS.md) это TUI-артефакт, не GUI-проблема.
6. **RecoveryDriver.kt** — ✅ закрыт 2027-01-01 до этой таски: перенесён в
   `.private/h1-satellite-cycle-001/RecoveryDriver.kt` по записанному контракту самого
   файла («never committed, moved to .private afterwards») и held gate
   docs/publication.md («RecoveryDriver.kt never committed», P48–P60).

## Ограничения

- Publication-граница: `.private/**` не коммитится; `RecoveryDriver.kt` never committed.
- Пункт 0 не запускает стенд и не трогает GUI/TUI поверхности.
- Никаких изменений за пределами записанных пунктов; каждый фикс — минимальный и
  сопровождённый измерением.

## Receipts

- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-deploy-receipt.txt` —
  пункт 0 (команда пробника, состояние стенда).
- Далее добавляются по мере исполнения пунктов 1–5.
