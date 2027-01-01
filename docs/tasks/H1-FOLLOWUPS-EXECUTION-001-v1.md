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
- Пункт 1 исполнен (2027-01-02): аудит + фиксы + дифференциальные измерения —
  `followups001-toctou-fix-receipt.txt` (драйвер `followups001-toctou-stress.java`,
  логи `followups001-{pre,post}fix-*.log`, targeted-прогон
  `run-followups001-toctou-fix-targeted.sh` + `gradle-test-followups001-toctou-fix-targeted.*`).

## Исполнение пункта 1 — TOCTOU-аудит (2027-01-02, всё измерено)

Вердикты по четырём местам (доказательства в ресипте):

1. **LocalH1Runtime.directory (:1055) — гонка достижима, пофикшено** (adopt-паттерн 656125f9):
   живые create-вызовы `open():1128` (operational root на пути запуска) и `:1153`;
   `secretRecord:1068` проходит только по существующим корням. Дифференциальный замер
   8×400: пре-фикс **1826** необработанных `FileAlreadyExistsException` из 3200 прибытий;
   пост-фикс **0** (дважды), режимы `rwx------` сохранены, дефект-отказы (symmlink/файл/
   небезопасный уровень) идентичны базлайну.
2. **LocalSetup:66 — не TOCTOU, без фикса**: атомарный `createDirectory` с контрактом
   «refuses ANY existing target»; конкурент получает чистый «refused» + exit 2.
3. **LocalSetup:138 — в жизненном цикле недостижима, без фикса**: блок под
   `instance.lock` tryLock (:106); cross-process — чистый отказ, same-JVM — громкий
   OFLE без коррупции; lockless-конкурент только LocalSetup CLI (misuse).
4. **NativeGit:194 — недостижима, без фикса**: эксклюзивный `RuntimeOwner.acquire`
   до `git.initialize()` (GitCommandStore:739→745) + гейт пустой директории :742
   отвергает leftover template до достижения места.
5. **InstalledImportRuntime.retainNative (:58) — контеншн/stale-lock достижим, пофикшено**
   (типизированный hold, паритет с TS-эталоном `unavailable()`): пре-фикс stale-lock →
   raw `FileAlreadyExistsException` (перманентный клин после краша держателя — прецедент
   отключения питания 2026-12-24); пост-фикс → `StoreFault(UNAVAILABLE)`; гонка 8×100:
   {OK=110, StoreFault=690}, последовательный повтор после победителя всегда OK
   (SEQ_OK_AFTER=100 — hold ретраебелен, не клин); зелёный путь и контракт
   идемпотентности неизменны.

Targeted Gradle (изолированная форма): LocalH1SetupTest 16 + RegisteredControllerLocator
4 + H1ImportCleanupPlans 17 + ServiceTrace 7 + ConcurrentRecoveryOwnership 3 =
**47 тестов, 0 падений, exit 0**. Коммит фикса: см. git log
`fix(H1-FOLLOWUPS-EXECUTION-001)`.

## Исполнение пункта 2 — диагностируемость exitProcess(2) (2027-01-02, всё измерено)

Аудит 6 мест: два уже являются эталоном (`AutomaticClientService:224-231`,
`LocalH1Runtime:203-210` — без изменений); пофикшено 4: `LocalSetup:75-78` (причина в
stderr, stdout-JSON «refused» — нетронутый wire-контракт), `LocalH1Runtime:78` (класс +
фреймы к сообщению), оба тест-драйвера `ServicePanelSurfaceTest:30` и
`ConcurrentRecoveryOwnershipTest:44` (последний — ровно предписание recovery-дока
:280-284). Паттерн: класс исключения + топ-writhelm-фреймы в stderr; сырые
сообщения/причины не печатаются (правило credential-bearing payloads,
`LocalH1Runtime:205-206`).

Дифференциальные замеры пробниками: LocalSetup (пустой stdin) — exit=2 и stdout JSON
байт-в-байт до/после, stderr 0 байт → `CodecFault` + 6 фреймов до `LocalSetup.kt:28`;
PanelSurfaceChild (bogus root) — exit=2 и stdout «armed» неизменны, stderr 0 байт →
`IllegalStateException` + `ServicePanelSurfaceTest.kt:28`. Отмечена граница (вне скоупа):
`catch(_:Exception)` не ловит Error — NoClassDefFoundError улетает в JVM-обработчик.
Targeted Gradle: **26 тестов, 0 падений, exit 0**. Ресипт:
`followups001-diag-fix-receipt.txt`.

## Исполнение пунктов 3+4 — самосоздаваемые корни /dev/shm (2027-01-02, всё измерено)

Пункт 3: сеттера `WRITHELM_NATIVE_TEST_ROOT` в репо нет (корень подаёт запускающий; прошлые
прогоны подавали `/tmp/…`), конвенция — свежие `/dev/shm` 700 (H1-TUI-PARITY :82-83,185-190).
По оговорке таски пункт слит с пунктом 4: дефолт закреплён за /dev/shm конструктивно.

Пункт 4: новый `tests/native-test-root.ts` — явный env всегда побеждает (каноническая форма
раннера неизменна); без env каждый тест-процесс самосоздаёт свой свежий корень
(`mkdtemp` /dev/shm, 0700), публикует его обратно в `process.env` (дети с
`{...process.env}` делят тот же корень, как и раньше) и убирает за собой на exit
(раннерский корень не трогается); не-Linux без env — явная ошибка, не тихий /tmp-fallback.
Механика: 123 строки-читателя в 54 файлах (включая 6 файлов с именем `baseRoot`); оба
`WRITHELM_NATIVE_CLI`-файла уже скипаются без env. Найдены и починены при правке: импорт,
попавший в многострочные import (planner-registration, owner-model-selection) и в
template-literal дочернего скрипта (import-panel — маркер перенесён в module scope,
шаблонный ребёнок корень получает подстановкой/env, не чтением).

Измерения: `tsc6` 0 ошибок; **suite без единого WRITHELM_-env** — проходит, fail-set ровно
стабильные 3, новых падений нет, CLI-тесты скипаются, `/dev/shm` чист до и после
(самосозданные корни удаляются); **канонический suite с env** — fail-set 3==3,
new-failures=[], healed=[], flips=0 против baseline (GATE: FAIL — только известный
предсуществующий дрейф review-display-переименований из `72769789`). Ресипт:
`followups001-testroots-receipt.txt`, логи `followups001-{noenv,canonical}-suite.log`.
