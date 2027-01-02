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

## Прогресс исполнения / верификации

(заполняется по мере исполнения)
