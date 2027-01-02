# H1-GENERATED-VALIDATORS-ESM-001 — ESM-кодеген сгенерированных валидаторов, v1

Дата: 2027-01-02. Одобрено владельцем к исполнению 2027-01-02 (одобрение ESM-codegen-фикса
и варианта A развёртывания — только TUI/native-путь). Родитель: H1-FOLLOWUPS-EXECUTION-001
пункт 5 (root cause и A/B-верификация формы фиксы — там); направление фикса было записано
коммитом `7cc48f8d`.

## Цель

Устранить падение TUI-композиции плагина в хостах opencode (Bun 2.2.5 и 2.4.2): статический
default-импорт `generated/{service,profile}.cjs` из `wire.ts:4-5` внутри `type:"module"`-
пакета невозможен — рантайм хоста классифицирует `.cjs` как ESM-без-экспортов («Missing
'default' export in module '…/service.cjs'»). Эмитить валидаторы как ESM (`.js` +
`export default`), перевести единственного потребителя, перевыпустить все гейты;
развёртывание — вариант A (TUI/native-путь инсталляции, GUI-путь не трогается).

## Верифицированные входы (измерено; H1-FOLLOWUPS-EXECUTION-001 пункт 5)

- Root cause, отвергнутые альтернативы (bump хоста, namespace-import, `createRequire`) и
  A/B на реальных байтах плагина стенда: ресипт
  `.private/contract-test-audit-001/env-runs/followups001-tui-composition-analysis-receipt.txt`,
  улики `followups001-tui-composition/` (8 файлов).
- Scratch-верифицированная форма фикса (оба хоста, реальные байты): убрать `"use strict";`
  и оба `module.exports`; runtime-`require("ajv/dist/runtime/…")` →
  `import R from "ajv/dist/runtime/R.js";` (ajv без exports map; хелперы — CJS с
  `exports.default`, default-импорт из ESM в Bun/Node даёт функцию); добавить
  `export default validateX;`.
- Потребители сгенерированных валидаторов — только `wire.ts:4-5` (замер графа билда:
  `primary-tui` 51 файл — содержит `wire.js → generated/*.cjs`; `primary-server` 89 файлов —
  нет; GUI — через `dist/gui-experimental.cjs` vite-бандл).
- Для гейта 5: wire и валидаторы входят в gui-closure (`serviceResult`×7, `ucs2length`×7 в
  `dist/gui-experimental.cjs`) — бандл изменится байт-wise; GUI функционально не затронут
  (Electron грузит бандл, не раздельные `.cjs`; GUI-бага не имел).

## Скоуп изменений (4 места)

1. `adapters/opencode/build-schemas.mjs`: эмит `name.js` (ESM) вместо `name.cjs` — без
   `"use strict";` и `module.exports`, с `export default X;`; runtime-requires
   (`ajv/dist/runtime/ucs2length` — service :966 и profile :6,
   `ajv/dist/runtime/equal` — service :2551) → ESM-импорты; эмит `name.d.ts`
   (`export default`) вместо `name.d.cts` (`export =`).
2. `adapters/opencode/tsconfig.json`: include `src/generated/*.cjs` → `src/generated/*.js`.
3. `adapters/opencode/src/wire.ts:4-5`: пути импорта `.cjs` → `.js`.
4. Регенерация: старые `*.cjs`/`*.d.cts` из `src/generated` удаляются, новые файлы на их
   месте.

Развёртывание (вариант A, одобрен): только TUI/native-путь инсталляции —
`~/.cache/writhelm/artifacts/installs/8e481402e429e6f0d6969b6b9057f44aa74f4cebfa6331ba7b3719868a44f681/plugin`
(atomic mv + backup + sha-проверка по admission-deploy-паттерну; суперседенс кэш- рецепта
отметить в ресипте). GUI-путь `p70-plugin-fix` не трогается; расхождение repo↔stand dist
записано до следующего консолидированного развёртывания.

## Перекрываемые записи (supersessions)

- sha256-пины `generated/*.cjs` из H1-WORKER-LAUNCH-ENV-001:210 (service `f0471230…`,
  profile `df26f9d7…`) — перекрываются этим фиксом.
- Гейты байт-идентичности `generated/*.cjs` из H1-SATELLITE-CYCLE-001:317/:357 —
  перекрываются этим фиксом.

## Гейты / приёмка

1. Детерминизм генератора ×2 — байт-идентичный выход на повторных запусках.
2. `tsc6` из `adapters/opencode` (node из codex-primary-runtime на PATH) — 0 ошибок.
3. Полный node-suite: fail-set 3==3 против baseline (`compare-node-suite.py` против
   `baseline-6b8cd1f2-mfjs.log`; известный предсуществующий дрейф —
   review-display-переименования из `72769789`).
4. Ajv-дифференциал: новые ESM-валидаторы принимают/отвергают те же входы, что старые
   CJS-оригиналы (включая `registered-runtime.test.ts:1358`).
5. `vite build` — успешно; бандл меняется байт-wise (ожидаемо, см. входы).
6. Scratch A/B на хосте 2.2.5 с финальным артефактом: импорт композиции OK, регистрация
   живая (инструментация `COMPOSITION-IMPORT-OK` / `COMPOSITION-REGISTERED`); контроль —
   пословное стендовое сообщение.
7. Развёртывание варианта A (требует восстановленного стенда).
8. Живая TUI-проверка через `open-project`: нет «composition is unavailable»,
   композиционный баннер присутствует.

## Ограничения / эскалация

- Никаких live model calls; провайдер excepto не активируется (схемный уровень только).
- Не ослаблять suite/базлайны; новые падения — блокер, не сигнал к правке тестов.
- Publication-граница: `.private/**` не коммитится; `RecoveryDriver.kt` never committed.
- Гейты 7–8 требуют восстановленного стенда (блокер задокументирован в
  H1-FOLLOWUPS-EXECUTION-001-v1, раздел «Блокер стенда 2027-01-02») — эскалация владельцу,
  если восстановление не будет одобрено.
- Расхождение repo↔stand dist после варианта A — явно записано, до консолидированного
  развёртывания не закрывается молча.

## Прогресс исполнения / верификации (заполнено 2027-01-02, всё измерено)

**Supersession внутри таски — форма interop-импорта (измерение исправило входную запись).**
Форма, заявленная в «Верифицированные входы» (`runtime-require → import R from
"ajv/dist/runtime/R.js"` — «default-импорт из ESM в Bun/Node даёт функцию»), верна только
для Bun (Bun разворачивает `__esModule`-default) и **ломается в node**: node в `type:module`
биндит default CJS-модуля на весь `module.exports` → при вызове хелпера `TypeError: … is
not a function`. Наивная форма была развернута и прогнана: canonical node-suite упал с 18
TypeError (лог сохранён `esm001-naive-form-suite-aborted.log`); node-sanity ресипта анализа
хелперы не вызывал, поэтому это было не измерено раньше. Исправленная форма эмиттера:
`import * as fModule from "ajv/dist/runtime/X.js"; const f = typeof fModule.default ===
"function" ? fModule.default : fModule.default.default;` — работает в обоих рантаймах
(измерено: suite стабилен, A/B инструменталка вызывает хелперы). Запись «Верифицированные
входы» о форме перекрывается этим абзацем.

Слои байтов (важно для sha-записей): SRC (`src/generated/*.js` — выход генератора,
коммитится) и BUILD (`build/src/generated/*.js` — tsc6-эмит, который деплоится; tsc
ре-принтит JSON-литералы compact→pretty — та же семантика, другие байты).

- **Гейт 1 (детерминизм ×2, финальная форма, перемерено 2027-01-02)**: два последовательных
  запуска `node build-schemas.mjs` дают байт-идентичный выход, совпадающий с деревом:
  service.js `bb9d0af97008cc5664f2991247d29005219897b4775583149ff0c87aa4448552`,
  profile.js `665c406b1541ee51a893433ee5e0700626d98f14151e07d286a00e4428a7155b`, оба
  `.d.ts` `20f9a98bc89c9d2167797f1e8f28e712e83e81005f1efe8ce0dc654e93506153`.
  (Первоначальный прогон гейта 1 в сводке имел те же sha — слои не были разведены; финальная
  форма перемерена явно, RUN1==RUN2==tree.)
- **Гейт 2 (tsc6)**: 0 ошибок; 80 тестовых файлов; BUILD-эмит:
  service.js `607c5927223d70d114402725d6be0acba893b219dcdf61cc5e5f035de04b48d4`,
  profile.js `bbc4d789bfaba7ae5910452a3a11f3b8fd4eb4ecabad4ba44d06273b7582e5d1`.
- **Гейт 3 (canonical node-suite)**: exit 1 со стабильным fail-set 3==3 против baseline
  (`link-route`, `native`, `retention-regression`), new-failures=[], healed=[], flips=0
  (`esm001-suite-compare.txt`); прямое сравнение с чистым прогоном followups001: added=0,
  removed=0, порядок идентичен, GATE: PASS (`esm001-suite-vs-followups-compare.txt`,
  лог `esm001-canonical-suite.log`). Прогон наивной формы — аборт с 18 TypeError
  (`esm001-naive-form-suite-aborted.log`, сохранён как улика supersession).
- **Гейт 4 (Ajv-дифференциал)**: DIFFERENTIAL_OK — вердикты старых CJS (git HEAD) и новых
  ESM идентичны на каждом входе (service 4/23, profile 5/20 принимает старый; хелперы
  реально вызывались под node). Замерено на SRC-копиях и (аддендум, layer-precision) на
  BUILD/деплой-байтах: 0 расхождений (`esm001-ajv-differential.log`).
- **Гейт 5 (vite build)**: BUILD OK; бандл `dist/gui-experimental.cjs`
  `ed933a85…` → `a1b4265f66489874eeacc0a80092f7fe90aa4fd6e3a16375cc19163ddfb4a9d4`
  (байт-wise, ожидаемо; GUI функционально не затронут — грузит бандл).
- **Гейт 6 (scratch A/B, pinned Bun 2.2.5, deny-all, no providers)**: AB_OK. Контроль
  (байты плагина стенда, старые .cjs) — пословное стендовое сообщение «the presentation
  composition is unavailable in this host (Missing 'default' export in module
  '…/generated/service.cjs'.)»; лечение (repo BUILD-байты) — stderr чистый;
  инструменталка — `COMPOSITION-IMPORT-OK typeof=function` + `COMPOSITION-REGISTERED
  presentation=live` и живой warn зарегистрированной презентации. Драйвер
  `esm001-ab-driver.py`, улики `esm001-ab-{control,treatment,instrumented}-tui.err`.
  (Две измеренные поправки харнесса: тривиальная серверная запись плагина обязана быть
  валидной формой `default.id + setup` — `export default {}` отвергается загрузчиком;
  порт managed-service по умолчанию 49374 коллизирует с рабочим десктопом агента —
  per-variant `opencode service set port <free>`.)
- **Гейт 7 (деплой варианта A)**: выполнен по admission-deploy-паттерну (cp→.new mode 664
  → `mv -f`, бэкапы, sha-верификация): `wire.js`
  `f0c90ef58fe9d897a6f5252e7b543ca45b890e23f52486bc47ed73c8558f15b9`,
  `generated/service.js` `607c5927…`, `generated/profile.js` `bbc4d789…` — байт-идентичны
  repo BUILD; устаревшие `.cjs`/`.d.cts` удалены из инсталляции (бэкапы
  `esm001-deploy-backup/`); `dist/` и `p70-plugin-fix` не тронуты; сервис стенда READY
  на момент деплоя. Ресипт `esm001-deploy-receipt.txt`. Supersession sha-пинов:
  инсталляционные `.cjs` (H1-WORKER-LAUNCH-ENV-001:210: service `f0471230…`, profile
  `df26f9d7…`) и repo-`.cjs` git HEAD (service `e560c8fa…`, profile `0da4c2bc…`) —
  перекрыты ESM-байтами выше; гейты байт-идентичности H1-SATELLITE-CYCLE-001:317/:357 —
  перекрыты.
- **Гейт 8 (живая TUI через open-project, восстановленный стенд)**: два прогона через
  launcher стенда — stderr TUI **0 байт** в обоих (до фикса: пословное сообщение о
  composition-failure); serve-сторона: 0 ошибок загрузки плагина, plugins=15,
  10 живых RPC `/api/rpc/writhelm-owner-order-ui/view` от TUI-процесса; native serve
  (46145) подключён, supervisor жив. Ограничение (записано честно): баннер D2 в
  headless-pty невоспроизводим — список сессий пуст/«Loading plugins…» при слепом
  драйве pty; доказательство живой композиции несёт гейт 6 (инструментальная регистрация
  presentation=live) + чистый stderr гейта 8 на реальном launcher. Драйвер
  `esm001-gate8-driver.py`, улики `esm001-gate8-tui.{err,-capture.raw}`,
  `esm001-gate8b-tui.{err,-capture.raw}`.

Все 8 гейтов закрыты измерением. Расхождение repo↔stand (15 файлов build/src + dist,
эволюция Dec 28→Jan 2) остаётся записанным до консолидированного развёртывания —
вариант A сознательно хирургический.
