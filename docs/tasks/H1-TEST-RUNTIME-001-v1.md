# H1-TEST-RUNTIME-001 — Runtime нативных component-тестов (main)

Status: implemented (v1; применённые пункты B1/D/C верифицированы полными
прогонами; A/E отклонены измерением; B2/B3 и продуктовый дефект застоя —
отдельные задачи). База: merged main `e819fbcd`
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
  `:506` имел запас 7s (38.1s при бюджете 45s, c5-era); на merged-дереве
  цепочка медленнее ~2x → ручные бюджеты срабатывают (подтверждено трассировкой
  2026-12-10: подготовка 25s + каденс активации ~16s; см. Escalated).
  Атрибуция: `.private/merge-import-docs-001/README.md` (deep-attribution).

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

- **A. Перекалибровка дедлайнов journey-тестов** — ВОССТАНОВЛЕНА (2026-12-10,
  исправление ошибки атрибуции). Отмена 2026-12-09 опиралась на неверную
  посылку «AssertionFailedError ≠ дедлайн»: у journey-тестов дедлайны
  ручные (`child.waitFor(N)` + assert), они дают именно assertion, а не
  TimeoutException аннотации @Timeout. Измеренный механизм (fresh repro
  2026-12-10, receipts `gradle-nct-stall-repro3.log` + трассировка границ
  в руте): у `:506` бюджет child-ожидания **45s** (`:702`), фактическая
  цепочка — подготовка→binding **25.0s** (execute#1 15.7s→40.8s,
  `binding-confirmed`), затем ~15.6s каденса фронтира до старта активации
  (poll/throttle), сама активация не успевает стартовать — тест умирает на
  61-69s во всех четырёх полных прогонах (60.9/65.6/69.0s; c5-era проходил
  за 38.1s при том же бюджете — цепочка на merged main медленнее ~2x).
  :507 флaky на границе бюджетов (53-67s). Это НЕ дедлок: каждый шаг
  происходит, диспатч bound, активация стартует — но позже бюджета.
  Перекалибровка (например, 45s → 120s для launchAfterOwner-семейства с
  измеренным запасом) позеленит семейство; альтернатива — продуктовое
  снижение латентности (B). Требует owner-решения (тестовые контракты
  main).
- **B. Снижение латентности сервисного пути** (направление owner: «копаем до
  причин в коде»; измерено в deep profile `:525`):
  - **B1. Poll-машина planner-wait** — ПРИМЕНЕНО (2026-12-09, три раунда с
    контролем; receipts `.private/h1-test-runtime-001/README.md`):
    применён **только hoist снапшота native-state** — один лениво fetched
    снапшот на scan вместо per-row `registry.inspect + native.session.get`
    (2 roundtrip/строка/poll; измерено scan 3-4.5s при ~9 строках → на лёгких
    джорнях :505 17.3s → 14-15s, ~15-20%). Интервал 3.0s **оставлен**:
    раунд с 300ms сломал admission (быстрые отказы в 4 harness-семействах);
    раунд с откатом интервала и pristine-контроль доказали, что (а) каденс —
    несущий: guard-окно idle/status/retain должно оставаться редкой
    коллизией для in-flight input (`permitted()` отказывает input, чья
    execution ушла от anchor — by design, последний recheck; 300ms делает
    отказ детерминированным — задокументировано в исходнике), (б) hoist
    невиновен (node-suite 443/399/36/8 побуквенно дважды; pristine
    воспроизводит те же фейлы без hoist). Кандидаты bulk-read/событийное
    retirement — остаются открытыми для отдельной задачи (нужен другой
    механизм, не сжатие каденса).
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
  интерим-политика): зафиксирован canonical command + список таргетированных
  методов (швы + представители зелёных семейств) в тестовой документации.
  Пример формы: `./gradlew nativeComponentTest --offline --tests
  "*NativeWorkerPreparationJourneyTest.<методы>*"`.
  Каноническая команда fast-gate (измерена, ~12-15 мин суммарно; env-блок NCT как в
  receipts `.private/h1-test-runtime-001/README.md`):
  ```
  ./gradlew test --offline
  ./gradlew nativeComponentTest --offline \
    --tests "*NativeWorkerPreparationJourneyTest.unifiedClientLauncherOwnsProvisioningServiceAndNativeRestart" \
    --tests "*NativeWorkerPreparationJourneyTest.installedNoGitOnboardingRefusalPreservesSourceWithoutModelCalls" \
    --tests "*NativeWorkerPreparationJourneyTest.installedNoGitImporterReopensDiscoversAndReadsCanonicalStateWithoutModelCalls" \
    --tests "*NativeScriptedPreparationLadderJourneyTest.ordinaryScriptedPromptUsesActualPreparationTool"
  ```
  (scripted-методы после партиционирования D живут в
  `NativeScripted*JourneyTest`-классах).
  Каноническая команда ПОЛНОГО nightly-прогона обязана нести
  `-Dorg.gradle.workers.max=7`: локальный (untracked) `gradle.properties`
  держит `org.gradle.workers.max=1`, который молча капитирует все worker-
  процессы, включая Test-форки — без флага `maxParallelForks` игнорируется и
  полный прогон сериализован (измерено: 1h59m45s, идеально
  последовательные XML-timestamps; probe с флагом стартовал 3 класса в одну
  секунду). Полная форма в receipts README.
- **D. Партиционирование/параллелизация** — ПРИМЕНЕНО И ВЕРИФИЦИРОВАНО
  (2026-12-09, четыре полных прогона; receipts `.private/h1-test-runtime-001/`):
  scripted-семейство `:505-:526` (12 однострочных методов
  `installedScriptedPreparationJourney(...)`) перемещено one-to-one (без
  изменения тел) в 5 классов-пулов
  `NativeScripted{PreparationLadder,Candidate,GroupedAcceptance,ServiceInterruption,ServiceRecovery}JourneyTest`
  с балансом по измеренным XML-весам; в `nativeComponentTest`
  `maxParallelForks = 7`; оба таска (`test`/`nativeComponentTest`) обновлены
  на новые include/exclude. Жёсткий гейт (red set не растёт) — PASS на
  финальной конфигурации: 39 → 35, 0 добавленных. Измеренные rejected-
  варианты: 10 форков (21m49s, но `:525` десинхронизация recovery-окна →
  гейт FAIL), 5 форков (41m8s, PASS — медленнее из-за очереди NWPJ).
  Обязательное условие: canonical команда несёт `-Dorg.gradle.workers.max=7`
  (локальный untracked `gradle.properties` держит `workers.max=1` и молча
  отключает форки — первый after-прогон из-за этого сериализовался,
  1h59m45s). Распределение классов по форкам у Gradle нестабильно между
  сборками — точная настройка под конкретный порядок не робастна; 7 форков
  дают каждому scripted-полюсу свой форк в t=0 в наблюдавшихся порядках.
  Обоснование жизнеспособности (измерено): NWPJ без static-состояния
  (инстанс-методы; JUnit-инстанс на тест), порты эпемеральные
  (`ServerSocket(0)`), per-test рутины уникальны
  (`Files.createTempDirectory(root,…)`), фикстуры read-only. Wiring проверен
  одиночным тестом из нового класса (`gradle-nct-split-wiring.log` PASS).
- **E. Переиспользование тёплых фикстур** — ЗАКРЫТО АНАЛИЗОМ (2026-12-09,
  без изменения кода): кумулятивные флаги вариантов изменяют траекторию джорни
  с самого первого turn — `InstalledScriptedPreparationJourney.kt:56` печёт
  `expectActivationHold`/`pauseForRestart`/`inspectRecovery` в скрипт
  провайдера ДО старта, скрипт ветвится по флагам (:78-:128), длина скрипта
  зависит от `grouped` (:115). Общего префикса между вариантами не существует:
  checkpoint-переисользование :521/:523/:525 из состояния :519 воспроизводило
  бы НЕ ту траекторию (префикс должен исполняться под семантикой флага
  варианта — hold-окна и restart-готовность меняют поведение провайдера с
  turn 0). Тёплые фикстуры ослабляли бы per-test cold-start инвариант
  (каждый вариант сегодня доказывает полный путь cold→своя фаза). Отклонено
  по constraint «изменения, ослабляющие проверяемые инварианты, запрещены».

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

## Escalated (2026-12-09, переквалифицировано 2026-12-10) — латентность продуктового пути vs бюджеты journey-тестов

Первоначальная квалификация «продуктовый дефект застоя planner-потока»
опровергнута глубокой трассировкой (fresh repro 2026-12-10, standalone `:506`,
466 записей границ в руте scripted-preparation-5828067694285874400):

- Цепочка НЕ мертва: owner-selection успешен → диспатч-план подтверждён →
  execute#1 (planned preparation) возвращает `binding-confirmed` за **25.0s**
  (15.7s→40.8s) → assignment `bound` → фронтир стартует активацию
  (`initial.runController`, bound→active) на отметке +56.4s.
- `:506` умирает на 45s child-бюджете (`InstalledScriptedPreparationJourney:702`)
  ДО завершения активации — во всех четырёх полных прогонах 60.9/65.6/69.0s;
  последний execute обрывается AbortError'ом уже ОТ teardown (frontier.close),
  то есть это следствие, а не причина.
- Единственная строка `PLANNER_CONTINUATION` в provider.log и «held:true»
  coldAudit-хендлера — симптомы исчерпания бюджета, не дедлока.
- Ошибка моей атрибуции 2026-12-09: ручные дедлайны (`waitFor`+assert) дают
  `AssertionFailedError`, а не `TimeoutException` — вывод «не дедлайны» был
  неверен.

Продуктовая суть (эскалация условия 2 сохраняется, предмет другой): латентность
пути owner-gate на merged main ≈ 61-69s (25s подготовка + ~16s каденс фронтира
до активации + сама активация) против c5-era 38.1s — рост ~2x делает ручные
бюджеты (45s/:506, 30s observer/:507, 90s/:509) несостоятельными. Два
направления: A — перекалибровка бюджетов по измерениям (тестовые контракты,
owner-решение); B — снижение латентности продуктового пути (подготовка 25s,
каденс активации ~16s, 3s-квантование planner-wait — deep profile `:525`:
171 раунд × ~7s). Оба вне закрытой runtime-задачи; цепочка «от и до» при
достаточных бюджетах (:519/:525, 5400s) зелёная.

## Expected output

Versioned task report: measured baseline-таблица, применённые пункты,
before/after receipts, canonical fast-gate command, обновлённая тестовая
документация; решение owner по судьбе полного NCT (быстрый/ночной/цель).

## Result (2026-12-09, всё измерено; receipts `.private/h1-test-runtime-001/`)

**Полный NCT: 1h52m40s → 38m45s (2.9x), red set 39 → 35, 0 добавленных
(жёсткий гейт PASS).** 87 = 47 pass / 35 fail / 5 skip (skip — desktop-gated
by design, без изменений).

### Before/after (полный прогон, одна машина, offline, без моделей)

| Конфигурация | Wall | pass/fail/skip | Red set vs baseline | Гейт |
|---|---|---|---|---|
| Baseline (main `e819fbcd`+`08ea1d98`, сериализовано) | 1h52m40s | 43/39/5 | — | — |
| After, D+B1, форки молча отключены (`workers.max=1`) | 1h59m45s | 47/35/5 | 0 added, 4 removed | PASS |
| After, D+B1, 5 форков | 41m08s | 46/36/5 | 0 added, 3 removed | PASS |
| After, D+B1, **7 форков (финал)** | **38m45s** | **47/35/5** | **0 added, 4 removed** | **PASS** |
| After, D+B1, 10 форков | 21m49s | 45/37/5 | **1 added** (`:525` desync) | **FAIL — отклонено** |

Per-test XML-таблицы: `{serialized,parallel5,forks10,forks7}-xml-table-after.md`
+ `redset-before.txt` + скрипт `make-before-after.py` (receipts).

### Применено

- **B1** — hoist снапшота native-state на scan в
  `adapters/opencode/src/native-planner-wait.ts` (interval 3000ms не тронут:
  несущий каденс кооперативного admission; 300ms отвергнут измерением).
- **D** — split 12 scripted-джорни в 5 классов-пулов + `maxParallelForks = 7`
  + обязательный `-Dorg.gradle.workers.max=7` в canonical команде полного
  прогона (локальный `gradle.properties` с `workers.max=1` молча отключает
  форки — измеренный урок).

### Не применено / отклонено (по измерениям)

- **A** — отменён: latency-красные — застой (AssertionFailedError), не
  дедлайны; перекалибровка их не позеленит.
- **E** — отклонён анализом: общего префикса у вариантов джорни нет.
- **10 форков** — отклонён гейтом (десинхронизация recovery-окна `:525`).
- **B2/B3** — отдельные задачи (сервисное инструментирование / store-контракт).

### Терминальное состояние по runtime

Полный NCT ≤15 мин **структурно недостижим** конфигурацией прогона: два
тяжелейших зелёных полюса сами по себе ~24 мин каждый (grouped 1444s,
recovery 1446s в финальном прогоне). Дальнейшая редукция требует продуктовых
изменений latency journey-рантайма (см. Escalated). Принятая политика
остаётся: **fast-gate — канонический девелоперский гейт** (пункт C,
~12-15 мин), **полный NCT — nightly** (38m45s, canonical команда в пункте C).
Platform scope of evidence: Linux (offline, одна машина, 16 ядер); кросс-
платформенная квалификация полных прогонов — отдельная задача.
