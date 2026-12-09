# H1-TEST-RUNTIME-001 — Runtime нативных component-тестов (main)

Status: proposed (рабочая версия v1; пункты A/B/D/E требуют owner-решения —
это изменения тестовых контрактов main). База: merged main `e819fbcd`
(merge-import-docs-001). Создана по решению owner от 2026-12-09:
«Не должны столько времени задачи выполняться, особенно на тестах без моделей».

## Owner decisions (2026-12-09)

- Файл задачи разрешён к коммиту в docs/tasks/ (опрос merge-отчёта, «1 и 4
  разрешаю»).
- Направление исполнения: «копаем до причин в коде» — приоритет пункту B
  (латентность сервисного пути в коде), не только перекалибровке дедлайнов.

## Objective

Полный `gradle nativeComponentTest` на merged main идёт **1h52m40s на 87 тестов
при полном отсутствии моделей**. Цель задачи — привести время прогона нативных
component-тестов к приемлемому (ориентир owner: минуты, не часы; рабочий
ориентир для полного suite — ≤ 15 мин) **без ослабления проверяемых контрактов**.

Принятая интерим-политика (owner, 2026-12-09): стандартный быстрый гейт =
`gradle test --offline` + таргетированные NWPJ-методы (швы + зелёные
представители), ~15 минут суммарно; полный NCT — только по явному запросу
(например, ночной прогон). Эта политика фиксируется в задаче как принятое
решение; остальное — предложения.

## Measured baseline (receipts, merge-import-docs-001)

- Полный NCT: 1h52m40s, 87 = 43 pass / 39 fail / 5 skip (desktop-gated by
  design). Receipt: `.private/merge-import-docs-001/gradle-nct-full.log`.
- Топ-5 тяжёлых scripted-journey тестов (NativeWorkerPreparationJourneyTest):
  `:525` 1523s, `:519` 1420s, `:523` 654s, `:515` 431s, `:513` 341s —
  **≈ 73 минуты на пятерых**. Остальные 82 теста суммарно ≈ 39 мин.
- `gradle test` (JVM-suite): 10m11s, 0 FAILED (gradle-test-full.log).
- Adapter node-suite: 443 теста ≈ 55 s (adapter-node-test-run6.log).
- Внутренние дедлайны by design (тестовые контракты main): grouped 2700s,
  acceptResult 420s, handoff 240s; жёсткий child-дедлайн `:506` 45s.
- Поллинг ожидания квантован 3.0s (`adapters/opencode/src/native-planner-wait.ts:91`),
  наблюдаемые окна до 11.6s.
- Латентность сервисного пути (без моделей): context-delivery gap 10-18s,
  execute 26s, session→context-delivered 17.7s, LaunchAdmission до 4.7s/вызов.
- Latency-семейство красных (`:506/:507/:509/:511/:517`): исторически зелёный
  `:506` имел запас 7s (38.1s при дедлайне 45s, c5-era); на merged-дереве цепочка
  медленнее ~2x → дедлайны срабатывают. Атрибуция:
  `.private/merge-import-docs-001/README.md` (deep-attribution).

### Deep profile `:525` (2026-12-09, owner: «копай 2»; receipts `.private/h1-test-runtime-001/`)

Standalone-прогон тяжелейшего теста: **1419.6s (XML), PASS** (в полном suite
1523s — воспроизводимо). Полный timeline 16 адаптерных границ (18044 записи,
epoch-ms). Атрибуция span 1414s:

- `NativeWorkerPreparation.execute`: 171 раунд × ~7s = 1197s — 85% wall;
  внутри раунда floor 3-6s — poll-машина planner-wait.
- Self-time адаптера 655s (46%); вне трассируемых границ 759s (54%) —
  poll-сны, повороты провайдера, JVM-харнесс, HTTP + сервисная обработка.
- Poll-квантование: 70% интервалов скана ровно 3s; scan avg 3-4.5s и
  **сброс до 0.2s сразу после рестарта** (planner-state свежий) → стоимость
  скана ∝ накопленному состоянию (end-state 51 файл planner-state).
- Фиксированное: bootstrap-бакет execute avg 47s (первые 150s);
  `NativeInitialAdapter.prepare` 323s/17 (max 98s, staged holds);
  admitContext max 62s (gate.wait, designed fail-closed окна).
- Объём roundtrip-ов: 6876 admission-проб (105s), 755 preparation, 203 observe.
- Рестарты дёшевы: окно ~14s (stop 4.06s вкл. open-аудит ~50 коммитов,
  start 0.3s); стор за весь прогон 76 коммитов / 1079 объектов.
- Гипотезы, отклонённые измерением: (1) «полный аудит на каждое движение
  head» — write-path инкрементален (`GitCommandStore.kt:174`), fast-path в
  `capture()` (`:236-237`); (2) «git ходит в сеть» — remotes пусты,
  `ls-tree -r` 2.7ms/op, `fsck --strict` 17ms (локальный object DB);
  (3) «монотонный квадратичный рост» — кривые не растут, spikes
  сбрасываются рестартом.

## Candidate work items (каждый — отдельное owner-решение)

- **A. Перекалибровка дедлайнов journey-тестов** под фактическую латентность
  (запас, а не впритык). Изменение тестовых контрактов main — owner approval
  обязателен. Может позеленить latency-семейство reds.
- **B. Снижение латентности сервисного пути** (направление owner: «копаем до
  причин в коде»; измерено в deep profile `:525`):
  - **B1. Poll-машина planner-wait** (`adapters/opencode/src/native-planner-wait.ts:57-91`):
    интервальный poll 3.0s + на каждую same-scope строку отдельный HTTP-read
    retired-проверки (`:65`) + SHA-256/parse каждой строки на каждый poll
    (`:61-63`); retired-строки не удаляются (потолок 512). Измерено: floor 3s
    на wait-transition (70% интервалов ровно 3s), scan avg 3-4.5s со сбросом
    до 0.2s на свежем planner-state. Кандидаты: bulk-read retired-статуса,
    серверный индекс, event-driven retirement. Ожидаемый эффект — снятие
    floor 3-6s с каждого из ~171 раунда (крупнейший одиночный выигрыш).
  - **B2. Per-request стоимость read-пути сервиса**: scan = O(rows) HTTP-reads
    (~9-17 на late-run скан при 4s) → оценка сотни ms на read; требуется
    сервисное инструментирование policy-стека (KnowledgeProtocol/Auth2Policy/
    H1LegacyReads) — отдельная подзадача с измерением. Второй кандидат:
    `NativeInitialAdapter.prepare` 19s avg (max 98s).
  - **B3. Префикс-кэш аудита стора** (направление owner, 2026-12-09): `audit()`
    re-walkает всю first-parent историю на каждый open
    (`GitCommandStore.kt:335-356`: rev-list от genesis, ls-tree на каждый
    коммит, decode+валидация каждого receipt-эджа). Persist последнего
    валидированного head + валидация только дельты. В тестах сегодня это
    4s/рестарт (не драйвер общего runtime), но линейно растёт на длинных
    живых стендах. Изменение store-контракта — отдельное owner-решение.
  - Context-delivery gap 10-18s и LaunchAdmission 4.7s/вызов — прежние
    наблюдения, покрываются B1/B2 после инструментирования.
  Продуктовый код — отдельное решение и отдельная верификация по каждому
  подпункту.
- **C. Fast-gate как канонический гейт** (ПРИНЯТО owner 2026-12-09 как
  интерим-политика): зафиксировать canonical command + список таргетированных
  методов (швы + представители зелёных семейств) в тестовой документации.
  Пример формы: `./gradlew nativeComponentTest --offline --tests
  "*NativeWorkerPreparationJourneyTest.<методы>*"`.
- **D. Партиционирование/параллелизация** полного NCT: сейчас один общий
  `WRITHELM_NATIVE_TEST_ROOT`; проверить изоляцию per-test-root и
  безопасную параллельность (проверить, не нарушает ли JVM-фикстуры).
- **E. Переиспользование тёплых фикстур** между тестами (сейчас cold-restart
  per test by design — реальная стоимость топ-5). Проверить, какие гарантии
  cold-restart реально проверяет каждым тестом, и где допустим тёплый старт.

Первый шаг исполнения (независимо от выбранных пунктов): **измеренная
per-test таблица runtime** (из XML test-results, не console) до изменений —
базлайн для всех последующих сравнений.

## Read / write / decision scope

- Read: `backend/server/src/test/...` (NWPJ, journey-харнессы),
  `adapters/opencode/src/native-planner-wait.ts`, receipts
  `.private/merge-import-docs-001/`.
- Write: тестовые харнессы/дедлайны/конфигурацию прогонов — только по
  утверждённым owner пунктам. Продуктовый код — только через пункт B с
  отдельным решением. Новая задача-директория `.private/h1-test-runtime-001/`.
- Decisions: A, B, D, E — owner (тестовые контракты main / продуктовый путь).
  C — принято (интерим). Изменения, ослабляющие проверяемые инварианты,
  запрещены в любом пункте.

## Constraints

- Без live-моделей, GUI, платных вызовов; offline-сборка.
- Дедлайны — не случайные таймауты, а контракты ожидания: изменение только с
  измеренным обоснованием и owner-решением.
- Red set полного прогона не должен расти от изменений задачи (сравнение
  до/после обязательное).
- Cross-platform: квалификация изменений на Windows/macOS отдельно, Linux-прогон
  не является кросс-платформенной верификацией.
- Кэширование тяжёлых артефактов по контракту `.private/artifact-cache.py`;
  не запускать параллельные gradle-инстансы.

## Dependencies

- merge-import-docs-001 (merged main `e819fbcd`) — база и все receipts.
- Latency-семейство reds (`:506/:507/:509/:511/:517`) — частично пересекается
  с пунктом A: перекалибровка может закрыть их без отдельных мер.

## Acceptance criteria

- Измеренная таблица per-test runtime до/после (XML-based) в задаче-директории.
- Полный NCT ≤ целевого времени (число задаёт owner; ориентир 15 мин) ИЛИ
  зафиксированное owner-решение, почему полный NCT остаётся длительным
  (ночной) при быстром гейте.
- Canonical fast-gate command задокументирован и воспроизводим (~15 мин).
- Полный прогон до/после: red set не вырос; все зелёные остались зелёными.
- Receipts в `.private/h1-test-runtime-001/`.

## Escalation conditions

- Снижение runtime требует ослабления проверяемого контракта → стоп, owner-решение.
- Латентность сервисного пути оказывается продуктовым дефектом, а не тестовым
  артефактом → отдельная задача на main (пункт B выделяется).
- JVM-фикстуры не позволяют безопасную параллелизацию (D) → эскалация с
  измерением, не форсировать.

## Expected output

Versioned task report: measured baseline-таблица, применённые пункты,
before/after receipts, canonical fast-gate command, обновлённая тестовая
документация; решение owner по судьбе полного NCT (быстрый/ночной/цель).
