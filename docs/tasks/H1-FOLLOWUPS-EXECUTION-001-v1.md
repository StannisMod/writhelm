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
   *(Обновление 2027-01-02: запуск стенда — обычная агентская операция, не владельческая
   (распоряжение владельца 2027-01-02, записано в AGENTS.md «Stand surfaces»); пробник
   исполняет агент после подъёма стенда. Текущий статус: подъём заблокирован fail-closed
   восстановлением store-свидетеля после ребута сервера — см. раздел «Блокер стенда
   2027-01-02» ниже.)*
   *(РЕШЕНО 2027-01-02, всё измерено: блокер снят исполнением
   H1-STORE-WITNESS-EXIT-001 (retirement старого супервизора → `--recover-service` новой
   сборкой → READY); стенд поднят (open-project + open-gui); пробник исполнен в точной
   wire-форме SDK (`body {"input":…}`, Basic opencode:<password>,
   x-opencode-directory) и дал все три исхода: `{}` → 400 `rpc.invalid_input`
   «Missing key at ["sessionID"]» (было `rpc.unavailable`); реальный зарегистрированный чат
   proj1 → **200 + закрытый контракт** `{"kind":"governed-planning","role":"controller",
   "sessionID":"ses_d3e3fb…","projectId":"d94aa6ce…"}`; неизвестная сессия → 500
   `rpc.internal` (честный неотretryable отказ). Для достижимости пришлось закрыть три
   измеренных интеграционных дефекта (deploy-target supersession p70→install, устаревший
   конфиг сайдкара, read-грант worktrees) — полная запись:
   `followups001-item0-admission-probe-FINAL-receipt.txt` + аддендум в
   H1-SATELLITE-CLIENT-ADMISSION-001-v1.)*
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
   *(Исполнено 2027-01-02: root cause измерен до конца, fix-форма A/B-верифицирована —
   раздел ниже; решение о фиксе за владельцем.)*
6. **RecoveryDriver.kt** — ✅ закрыт 2027-01-01 до этой таски: перенесён в
   `.private/h1-satellite-cycle-001/RecoveryDriver.kt` по записанному контракту самого
   файла («never committed, moved to .private afterwards») и held gate
   docs/publication.md («RecoveryDriver.kt never committed», P48–P60).

## Ограничения

- Publication-граница: `.private/**` не коммитится; `RecoveryDriver.kt` never committed.
- Пункт 0 не запускает стенд и не трогает GUI/TUI поверхности. *(Заменено 2027-01-02:
  запуск стенда — обычная агентская операция по распоряжению владельца; см. AGENTS.md
  «Stand surfaces» и заметку в пункте 0.)*
- Никаких изменений за пределами записанных пунктов; каждый фикс — минимальный и
  сопровождённый измерением.

## Receipts

- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-deploy-receipt.txt` —
  пункт 0 (команда пробника, состояние стенда).
- Пункт 1 исполнен (2027-01-02): аудит + фиксы + дифференциальные измерения —
  `followups001-toctou-fix-receipt.txt` (драйвер `followups001-toctou-stress.java`,
  логи `followups001-{pre,post}fix-*.log`, targeted-прогон
  `run-followups001-toctou-fix-targeted.sh` + `gradle-test-followups001-toctou-fix-targeted.*`).
- Пункты 2–4 исполнены (2027-01-02): `followups001-diag-fix-receipt.txt`,
  `followups001-testroots-receipt.txt` (+ логи `followups001-{noenv,canonical}-suite.log`).
- Пункт 5 исполнен (2027-01-02, анализ + рекомендация):
  `followups001-tui-composition-analysis-receipt.txt`; улики — каталог
  `followups001-tui-composition/` (A/B контроля/лечения, probe-логи обеих версий хоста,
  стендовый TUI-лог `54a64608`).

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

## Исполнение пункта 5 — TUI-композиция: root cause + рекомендация (2027-01-02, всё измерено)

Симптом — наш собственный soft-catch (`primary-tui.ts:577-583`): динамический импорт
`tui-presentation.js` падает в TUI-процессе хоста. Направление фикса уже записано в репо:
коммит `7cc48f8d` («wire.ts default imports of service.cjs/profile.cjs still need ESM
codegen scoped fix»); здесь оно подтверждено измерениями до конца (стенд не запускался и
не менялся — всё в scratch).

Механизм (минимальный probe-плагин): хост 2.2.5 грузит `./tui`-entry в СВОЁМ процессе;
статический default-импорт `.cjs` внутри динамически импортированной ESM-цепочки падает
ровно стендовой ошибкой «Missing 'default' export in module '…cjs'»; dynamic-import того
же `.cjs` даёт пустой namespace; `createRequire` — отказ («require() async module … is
unsupported»). Runtime хоста классифицирует `.cjs` в `type:"module"`-пакете как
ESM-без-экспортов; node (тестовый раннер репо) обрабатывает те же файлы корректно — потому
suite зелёный, а TUI-композиция на стенде падает. **То же в 2.4.2** (измерено на opencode-cli
GUI-стороны) — bump хоста НЕ лечит; фикс только на стороне плагина. Графы (build/src):
только `primary-tui` (51 файл) содержит `wire.js → generated/{service,profile}.cjs`
(единственные потребители — `wire.ts:4-5`); `primary-server` (89 файлов) — нет; GUI идёт
через `dist/gui-experimental.cjs`. Видимость: stderr TUI-процесса → java `inheritIO`
(`LocalH1Runtime.kt:252`, тот же pinned 2.2.5 из `.command`-профиля) → вывод ланчера;
стендовый TUI-запуск `54a64608` 2027-01-01T13:30 (5-я reconciliation, 2148 мс, plugins
14→15). Наивный scratch не воспроизводил сообщение: без стендового bootstrap-состояния
serve-side `.`-entry умирал на native-гейте → TUI не грузит `./tui` (probe с тривиальным
`.`-entry — грузит).

A/B на РЕАЛЬНОМ плагине стенда (копия в scratch, scratch-only package.json с тривиальным
`.`-entry; единственная переменная — формат валидаторов): **контроль** — сообщение стенда
пословно (`ab-control-tui.err`); **лечение** (`service/profile.cjs` → ESM `.js`:
`module.exports` → `export default`, 2+1 runtime-`require("ajv/dist/runtime/…")` →
ESM-импорты, пути в `wire.js`) — stderr чист, инструментированный прогон:
`COMPOSITION-IMPORT-OK typeof=function`, `COMPOSITION-REGISTERED presentation=live`;
node-sanity — функции, согласие с `.cjs`-оригиналами на невалидных входах. Отвергнуты
измерением: bump хоста (тот же баг в 2.4.2), namespace-import (пустой namespace),
`createRequire` (отказ).

Рекомендация (совпадает с записанным направлением `7cc48f8d`): **ESM-кодеген** —
`build-schemas.mjs` эмитит `name.js` + `name.d.ts` вместо `name.cjs` + `name.d.cts`;
`wire.ts:4-5` — пути; других потребителей нет (замер). Фикс-таска после одобрения включает:
регенерацию, `tsc6`, полный node-suite (fail-set 3==3), Ajv-дифференциал
(`registered-runtime.test.ts:1358`), `vite build` — измерено: wire и валидаторы входят в
gui-closure (`serviceResult`×7, `ucs2length`×7 в `dist/gui-experimental.cjs`), бандл
меняется байт-wise, но GUI функционально не затронут (Electron грузит бандл, не `.cjs`;
GUI-бага не имел); гейты байт-идентичности и sha256-пины `generated/*.cjs` из чужих ресиптов
(H1-SATELLITE-CYCLE-001:317/:357; H1-WORKER-LAUNCH-ENV-001:210) эро-скоупированы и
перекрываются фиксом; scratch A/B на 2.2.5; редеплой на стенд + живая TUI-проверка
владельцем. **Решение о фиксе — за владельцем** (design change). *(Одобрено владельцем
2027-01-02: ESM-codegen-фикс + вариант A развёртывания — только TUI/native-путь
(`installs/8e481402…/plugin`), GUI-путь `p70-plugin-fix` не трогается. Таска фикса:
`H1-GENERATED-VALIDATORS-ESM-001-v1`.)* Ресипт:
`followups001-tui-composition-analysis-receipt.txt`, улики —
`followups001-tui-composition/`.

## Блокер стенда 2027-01-02 — store `runtime-active` после ребута (fail-closed, ждёт решения владельца)

Хронология (всё измерено): генерация `5c8d53d5` была READY с 2027-01-01T13:30Z; ребут
сервера 2027-01-01T17:04:37Z (boot `uptime -s` = 2027-01-01 20:04:37 local) убил её на
`STOPPING/resource-reconciliation`: shutdown hook успел application-stop → native-stop →
вход в reconcile, audit успел открыть store и переписать `runtime-active` (mtime = минута
ребута), но close не дошёл — свидетель остался. `--recover-service` (2027-01-02T07:57:28Z)
перезапустил супервизор с retained-генерацией, однако admission-reconcile
(`SupervisedClient.kt:109-110`, `beforeApplication=false`) упал на
`check(!runtime-active…)` («Store effects require reconciliation», `SupervisedClient.kt:45`)
→ `FAILED/admission/IllegalStateException`; супервизор жив (pid 1042486), контрольный
канал 127.0.0.1:46167 отвечает, heartbeat идёт (seq растёт). Все management-глаголы
(`--retry-service`, `--recover-service`, `stop-service`) идут через тот же reconcile → та
же проверка; `--audit-store` отказывает на маркере («Stop the managed installation before
offline audit», `LocalH1Runtime.kt:189-190`); обычный `RuntimeOwner.acquire` отказывает на
`runtime-active` (`RECOVERY_REQUIRED`, `NativeGit.kt:47`) — свидетель убирается только
чистым close. `open-gui` требует `state/opencode/service.json` (создаётся только на
`native-start` готового сервиса, `open-gui` fail-closed без него) — пробник пункта 0 тоже
заблокирован восстановлением. Публикация не затронута: `publication-in-flight` отсутствует,
git-lock'ов нет, head цел (проверено).

Единственный поддерживаемый позитивный маршрут — механизм прецедента
H1-STORE-STARTUP-REPAIR-001 (owner-approved one-time continuation): retirement живого
FAILED-супервизора кооперативным SIGTERM через kernel-handle (без PID-identity как
authority) → эксклюзивный ребинд контрольного сокета как непрерывный fence → доверенный
read-only `reconcileReadOnlyStartup` (exact head/witness, полный temporal audit, свидетель
убирается только после успешного финального recheck) → `--recover-service` → READY.
Авторизация прецедента была instance-scoped; применение к этому инциденту ожидает явного
решения владельца. Ручное удаление маркера и SIGKILL запрещены контрактом
(RUN-02/04/07/08; NativeGit.kt:29-30 «Operator reconciliation is a held gate»).

**РЕШЕНО 2027-01-02** (владелец утвердил RUN-09 как binding directive «no unescapable
states» + задачу H1-STORE-WITNESS-EXIT-001 — реализованную и проверенную этим же днём):
свидетель-выход реализован как постоянная ветка кода (commit `79a39421`), а не one-off;
инцидент закрыт по этому маршруту: retirement старого супервизора (кооперативный SIGTERM
через socket-holder, RETIREMENT_OK) → `--recover-service` новой сборкой → READY
(полную измеренную запись см. H1-STORE-WITNESS-EXIT-001-v1, «Прогресс исполнения»).
После READY стенд поднят (open-project, open-gui), пункт 0 исполнен и закрыт
измерением (см. выше). Класс «unescapable fail-closed» этим закрыт контрактно: выход
теперь часть установленного кода супервизора.
