# H1-SATELLITE-CLIENT-ADMISSION-001 — admission RPC на спутниковом серве (GUI), v1

Дата: 2027-01-01. Статус: принято владельцем к реализации («Нужно пофиксить сразу для всего
(и для gui, и для tui)», решение по вопросу фиксa admission в GUI, 2027-01-01).

## Цель

Поверхность import-owner (панель импорта/запуска исполнителя) вызывает
`ClientAdmission.admitController` на **собственном серве интерфейса**. На десктопе этим сервом
оказывается спутниковый серв приложения, который по дизайну satellite-ветки никогда не
выполняет governed-ветку — единственное место, где RPC регистрировался. Требуется: одна
реализация контракта admission, работающая на обеих поверхностях — GUI (спутник) и TUI
(натативный серв, governed-ветка, уже работает и не меняется).

## Измеренная причина (receipts: .private/contract-test-audit-001/env-runs/gui-scheduler-fix-root-cause.md)

- Спутниковый серв GUI (sidecar): `admitController` → `rpc.unavailable` (RPC не зарегистрирован),
  при этом `writhelm-planner-registration` на нём жив — satellite-ветка работает, отсутствует именно
  admission. Шторм 3.7 запр/сек, 175k+ запросов в одном логе, ноль успехов.
- Нативный серв: RPC зарегистрирован; но единственная реальная межсервер-попытка
  (2026-12-29T12:58Z) упала `Session.NotFoundError` — сессия чата живёт на спутнике, делегировать
  admission на нативный серв нельзя.
- Все привязки GUI-чатов стенда созданы регистрационным путём (redeem), не admission; тосты
  успехов в GUI — от approval/order поверхностей. Import-owner в GUI не работал никогда.
- Честный settle (P1, control-plane-only) на полной инсталляции не применим — цикл ретраев
  бесконечен (`isRpcUnavailable` совпадает только с `rpc.unavailable`).

## Решение (дизайн)

В `registerRegisteredSessionsRuntime` (спутниковый слой, registered-runtime.ts) регистрируется
тот же контракт `ClientAdmission` для ровно тех чатов, которыми управляет собственная
механика спутника:

1. Валидация ввода — дословно как в governed-ветке (`sessionInput`: точная форма `{sessionID}`,
   `userSessionID`).
2. Binding из enrollment custody (`registeredSessionBinding`); отсутствие — честный отказ
   «this chat is not a registered planner» (thrown error → rpc.internal у вызывающего, НЕ
   retryable absence); транспортный отказ custody — «admission held».
3. Живая сессия должна совпадать с регистрацией (`plannerLiveBinding` — та же дисциплина, что у
   E4-гейтов, с тем же open-degradation при недоступности lookup: вызывающая сторона уже
   проверила сессию своим `verify` до RPC).
4. Конструкция спутникового worker-context (`ensureContext` = `ensureRegisteredWorkerContext`,
   B2-механика, уже работающая на стенде) — приведение рантайма, без activation/выдачи
   credential (registration уже записала binding).
5. Ответ — тот же закрытый контракт `{kind:"governed-planning", role:"controller", sessionID,
   projectId}`, который проверяет import-owner.
6. P1-гейт (добавлен по измерению первого полного прогона): control-plane-only инсталляция
   (A5, owner approval 2026-12-20) НЕ хостит admission RPC ни на одном серве — регистрация
   выполняется только при `controlPlaneOnlyInstallation(root, serveDirectory)` = false
   (валидный bootstrap, чей nativeRegistrationFile существует). Первый suite-прогон поймал
   нарушение этого контракта (`native-primary.test.ts:1322` ✖ «the control-plane-only plugin
   load…»); гейт восстанавливает контракт. На стенде гейт открыт: registration-файл
   `state/opencode/service.json` существует (измерено, 165 байт).

TUI/натативный путь не меняется: governed-ветка регистрирует RPC как раньше; на нативном серве
satellite-ветка не выполняется. Отказ регистрации RPC деградирует до отсутствия RPC, никогда до
срыва загрузки плагина (та же дисциплина, что у OwnerOrderRpc).

## Область изменений

- `adapters/opencode/src/registered-runtime.ts` — импорты `ClientAdmission`, `userSessionID`;
  блок регистрации RPC после OwnerOrderRpc.
- `adapters/opencode/tests/registered-runtime.test.ts` — два новых теста: admission для
  registered live chat (точный контракт; unregistered/diverged/невалидный ввод → честные
  отказы) и withhold на control-plane-only; фикстура `prepare(withBootstrap=true)` теперь
  пишет registration-файл (полная инсталляция, как на стенде); счетчик RPC 1→2.

Не меняются: governed-ветка, TUI-entry, GUI-бандл (dist), контракт RPC (primary-rpc.ts),
native serve инсталляция плагина на стенде (его поведение не затронуто — satellite-ветка там
не выполняется; обновление не развертывается на cache-install, чтобы не перезагружать
работающий TUI-путь).

## Критерии приёмки

1. `tsc -p tsconfig.json` — 0 ошибок.
2. Сфокусированные тесты зелёные: `build/tests/{registered-runtime,registered-workers,
   registered-planning,registered-worker-hotswap,native-primary}.test.js` — 89/89 ✔
   (свежий `/dev/shm` root 700, `--test-concurrency=1`; лог
   `gui-satellite-admission-test-focused2.log` — включая P1-тест «the control-plane-only
   plugin load…» ✔ и оба новых admission-теста ✔).
3. Канонический node-suite: без новых падений против стабильного fail-set (baseline
   `baseline-6b8cd1f2-mfjs.log`: 3 падения — native / retention-regression / link-route).
   Известный дрейф baseline, существовавший до этого фикса: removed=6 — переименования
   review-display тестов (`72769789`, Dec 27, P65), у каждого есть ✔-эквивалент в added.
   Первый прогон suite поймал нарушение P1-контракта этим фиксом (1 new-failure) — гейт
   добавлен, второй прогон должен показать new-failures=[].
4. Стенд import-001-live — хирургический деплой атомарной записью в `p70-plugin-fix/build/src/
   registered-runtime.js`: артефакт = текущий файл стенда (baseline Dec 29 18:23, эпоха
   `a90aeb1c`) + ровно четыре правки фикса (3 импорта + admission-блок с P1-гейтом,
   байт-в-байт из протестированной сборки репо). НЕ repo HEAD build: тот дополнительно несёт
   неразвёрнутые на стенде frontier-holds из `6c86abeb` (Dec 30) — вне скоупа этого фикса;
   проверено измерением: diff(артефакт, repo build) = ровно 3 frontier-хунки и ничего больше.
   Артефакт
   `.private/contract-test-audit-001/env-runs/gui-satellite-admission-deploy-registered-runtime.js`
   (sha256 94274b7799ad6ba0…), `node --check` OK, оба admission-теста прогнаны против
   стендо-подобного дерева (сборка стенда + патч, текущие тесты): ✔ 2/2.
   - пробник `admitController` с невалидным вводом → `rpc.invalid_input` (RPC зарегистрирован),
     не `rpc.unavailable`;
   - шторм 400 прекращается: 200 и контракт при зарегистрированном чате, либо честный отказ
     без ретраев (importOwner ретраит только `rpc.unavailable` — измерено, presentation-core:179);
   - TUI-путь не затронут: натативный серв не перезагружался, его плагин (cache-install) не менялся;
   governed-ветка не вызывает satellite-runtime (единственный вызов `registerSatelliteRegisteredRuntime`
   — primary-server.ts:113, спутниковая ветка; измерено grep).

## Receipts

- `.private/contract-test-audit-001/env-runs/gui-scheduler-fix-root-cause.md` — измеренная
  корневая причина.
- `.private/contract-test-audit-001/env-runs/gui-scheduler-fix-rpc-probes.txt` — RPC-пробники
  до фикса.
- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-test-focused.log` —
  первый сфокусированный прогон (43/43, до P1-гейта).
- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-test-suite.log` —
  первый канонический suite: поймал нарушение P1-контракта (1 new-failure) — доказательство,
  что верификация работала.
- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-test-focused2.log` —
  сфокусированный прогон с гейтом (89/89 ✔, включая P1-тест).
- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-test-suite2.log` —
  канонический node-suite с гейтом.
- `.private/contract-test-audit-001/env-runs/gui-satellite-admission-deploy-registered-runtime.js` —
  хирургический деплой-артефакт с P1-гейтом (sha256 94274b7799ad6ba0…).
- Далее (после деплоя): пробники после фикса и замеры шторма
  `gui-satellite-admission-deploy-receipt.txt`.

## Реализация и верификация (2027-01-01, финал)

- Коммиты: `7226790e` (docs: корневая причина и дизайн) и `db3f9d9c` (fix: satellite client
  admission behind the P1 control-plane-only gate), запушены в origin/main.
- Верификация в репо: `tsc6` 0 ошибок; сфокусированные тесты 89/89 ✔ (5 файлов, включая
  `native-primary` с P1-тестом); канонический node-suite — первый прогон поймал нарушение
  P1-контракта этим фиксом (1 new-failure, `gui-satellite-admission-test-suite.log`), после
  добавления гейта второй прогон: fail-set 3==3 с baseline, new-failures=[], flips=0
  (`gui-satellite-admission-test-suite2.log`; оставшийся GATE: FAIL — предсуществующий дрейф
  baseline: removed=5 переименований review-display из `72769789`, Dec 27, вне этого фикса).
  Хирургический артефакт верифицирован в стендо-подобном дереве (сборка стенда + патч):
  оба admission-теста ✔ 2/2.
- Деплой (20:17Z, атомарно, один файл): `p70-plugin-fix/build/src/registered-runtime.js` ←
  артефакт sha256 94274b7799ad6ba0…; бэкап исходного файла стенда (60e975800b2310ec…) снят в
  `.private/contract-test-audit-001/env-runs/gui-satellite-admission-deploy-backup-registered-runtime.js`.
  TUI-изоляция измерена: плагин нативного серва (cache-install) не тронут (mtime Dec 28,
  sha 701864a55b9c3836…); governed-ветка не вызывает satellite-runtime.
- Важная находка деплоя: стенд был полностью остановлен в 17:04:16Z — ДО деплоя (сайдкар
  SIGTERM, нативный серв SIGTERM + `service stop`, Electron-приложение и java-сервис не
  запущены). Последний запрос шторма — 15:18:27Z, и как все предыдущие в логе — 400 (ни
  одного успеха за всю историю: консистентно с корневой причиной). Шторм закончился
  остановкой поверхности/стенда, НЕ фиксом — фиксируем честно.
- При следующем запуске стенда: GUI-сайдкар загрузит патченный плагин, satellite-ветка
  зарегистрирует `writhelm-client-admission` (P1-гейт открыт: registration-файл стенда
  существует). Панель import-owner получит реальный ответ: 200 + закрытый контракт для
  зарегистрированного чата, либо честный отказ без ретраев. Живой пробник и полная запись —
  `gui-satellite-admission-deploy-receipt.txt`.
- Статус критериев приёмки: 1 ✓, 2 ✓, 3 ✓, 4 — деплой ✓, изоляция TUI ✓, живой пробник
  отложен до следующего запуска стенда; критерий «шторм прекращается» на этом прогоне
  ненаблюдаем (стенд остановлен до деплоя).

## Аддендум 2027-01-02 — supersession цели деплоя + живое закрытие критерия 4 (всё измерено)

Контекст: H1-FOLLOWUPS-EXECUTION-001 пункт 0 (стенд поднят после закрытия блокера
свидетеля). Финальная запись:
`followups001-item0-admission-probe-FINAL-receipt.txt`; деплой-ресипт
`item0-admission-install-deploy-receipt.txt` (+ бэкапы `item0-admission-install-deploy-backup/`).

**Supersession цели деплоя (p70-plugin-fix → recipe-keyed install-плагин).** Ожидание
«при следующем запуске GUI-сайдкар загрузит патченный плагин» было недостижимо:
flatpak-песочница сайдкара не имеет гранта на стенд-локальный путь p70-plugin-fix
(committed-дизайн open-gui «No stand-local plugin copy»; проверено изнутри песочницы:
`/proc/<satellite>/root/<stand>/` видит только `gui-242, private, state`, install-путь
плагина — виден, stat p70 → ENOENT). Шторм 2027-01-01 имел тот же корень: сайдкар не
загрузил НИКАКОЙ writhelm-плагин. Попутно измерен второй интеграционный дефект:
`gui-242/config/opencode/opencode.json` — устаревшая admission-эра подмена (оригинал
сохранён как `opencode.json.pre-p70fix`, именует install-плагин; open-gui копирует конфиг
только при отсутствии — подмена пережила все запуски).

Исправление (та же owner-approved цель, измеренно-достижимая цель):
1. Хирургический деплой в install-плагин (единственный видимый сайдкару путь):
   `registered-runtime.js` — те же байты артефакта `94274b77…` (byte-identical); плюс
   единственная отсутствующая зависимость `native-launch-admission.js`
   `043964c5…` (экспорт `listWorkRecords` — чистая экстракция; транзитивная поверхность
   проверена против install-дерева, node import-smoke IMPORT_OK).
2. Устаревший конфиг удалён — open-gui регенерировал его из стендового source-конфига
   (именует install-плагин; source == pre-p70fix оригинал, diff пуст).
3. Третий измеренный дефект (проявился только когда RPC стал достижим): хендлер на
   реальном чате падал `ENOENT realpath <stand>/worktrees/<projectId>/<controllerId>`
   (212+ отказов в промежуточном прогоне) — workRoot из retained registry-binding
   realpath-ится context-policy сателлита, а гранта на `<stand>/worktrees` не было.
   open-gui теперь передаёт `--filesystem=<stand>/worktrees:ro` (сервис владеет
   worktrees host-side, сателлит их только верифицирует — прецедент
   `plugin_dependencies:ro`).

**Живое закрытие критерия 4** (финальный прогон, сайдкар 2.4.2 run 729eacac, порт 55431,
плагин загружен, 0 ошибок загрузки; wire-форма SDK — body `{"input":…}`, Basic
opencode:<password>, x-opencode-directory):
- `{}` → `400 {"_tag":"RpcError","type":"rpc.invalid_input","message":"Missing key\n  at
  [\"sessionID\"]"}` — было `rpc.unavailable`. ✓
- Реальный зарегистрированный чат proj1 (`ses_d3e3fb300ffe4un54rfQI8YTea`, binding
  `0e5a6993…`) → **`200 {"output":{"kind":"governed-planning","role":"controller",
  "sessionID":"ses_d3e3fb…","projectId":"d94aa6ce-e7b9-4293-8e45-ceeb83e7d3e0"}}`** —
  закрытый контракт дословно. ✓
- Неизвестная валидная сессия → `500 rpc.internal` — честный неотretryable отказ
  («not a registered planner»), не retryable absence. ✓
- «Шторм прекращается»: в устоявшемся состоянии панель import-owner не поллит admission
  (в финальном прогоне — 0 вызовов; поверхность import-owner получает 200 на свой чат по
  дизайну). Честная оговорка: в промежуточном прогоне (до worktrees-гранта) панель
  продолжала каденцию 3с на сырых ENOENT-500 — недизайновый режим отказа; после гранта
  этот режим недостижим (полная цепочка до 200), ретри-дисциплину промежуточного режима
  не перемеряли.

Все четыре критерия приёмки закрыты измерением. TUI-изоляция перепроверена на финальном
прогоне: java-супервизор и native serve (2.2.5, 46145) пережили все рестарты GUI
(etime/порт проверены); governed-ветка не затронута.
