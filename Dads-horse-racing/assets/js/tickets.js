/* Local research only. No IO, account access, export, or wager submission.
 * Browser: window.TicketEngine. Node: require(absolutePathToThisFile).
 *
 * await createPlan({poolCode:"FCT", meetingId:"synthetic-meeting",
 *   legs:[{raceId:"R1", bankers:[2], selectedHorseNos:[1,3]}],
 *   stakePerUnitCents:100, unitCount:1, budgetCents:400});
 *
 * selectedHorseNos is the FIELD when the convenience `bankers` is supplied.
 * The spec-shaped bankerHorseNos/fieldHorseNos accepts selectedHorseNos as
 * their union. Opaque race IDs require an explicit raceNo. No dates are guessed.
 * expandSelections(input) -> {expression, scope, selections, expandedLineCount}.
 * settle(plan, {resultSnapshots, dividendSnapshots, marketSnapshots}) is async.
 * Missing snapshot IDs are never invented; missingRequirements identifies
 * unresolved scopes when expected snapshot IDs have not yet been assigned.
 *
 * Local adapter extensions (not inferred HKJC rules):
 * - DividendSnapshot.refunds: [{selection, selectionKey, status}], where status
 *   is refunded/void/cancelled. They explicitly authorize stake-only returns.
 * - complete:false prevents treating an absent dividend as a losing selection.
 * - manualVerified:true is required to settle manual_only pool snapshots.
 * - A withdrawn selection needs an explicit refund or dividend. A partly
 *   cancelled multi-leg pool needs an explicit disposition; rules are not guessed.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.TicketEngine = api;
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  function freeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  function fail(code, message, field) {
    const error = new Error(message);
    error.name = "TicketValidationError";
    error.code = code;
    if (field) error.field = field;
    throw error;
  }
  function check(condition, code, message, field) {
    if (!condition) fail(code, message, field);
  }
  function integer(value, name, minimum = 1) {
    check(Number.isSafeInteger(value) && value >= minimum, "INVALID_INTEGER",
      `${name} must be a safe integer >= ${minimum}`, name);
    return value;
  }
  function text(value, name) {
    check(typeof value === "string" && value.trim().length > 0,
      "INVALID_ID", `${name} must be a nonempty string`, name);
    return value;
  }
  function safeBig(value, name) {
    check(value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER),
      "AMOUNT_OVERFLOW", `${name} exceeds safe integer range`, name);
    return Number(value);
  }
  function sumCents(values) {
    return safeBig(values.reduce((sum, v) => sum + BigInt(integer(v, "cents", 0)), 0n), "sumCents");
  }
  function multiply(a, b, name) {
    return safeBig(BigInt(integer(a, name)) * BigInt(integer(b, name)), name);
  }
  function horseList(values, name, allowEmpty = false) {
    check(Array.isArray(values) && (allowEmpty || values.length > 0),
      "INVALID_SELECTION", `${name} must be ${allowEmpty ? "an" : "a nonempty"} array`, name);
    check(values.length <= LIMITS.maxHorsesPerLeg, "INPUT_CAP", `${name} is too large`, name);
    values.forEach(v => integer(v, name));
    check(new Set(values).size === values.length, "DUPLICATE_HORSE", `${name} contains duplicates`, name);
    return [...values];
  }
  const sameSet = (a, b) => a.length === b.length && a.every(v => b.includes(v));
  const equalArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const unique = values => [...new Set(values)];
  const LIMITS = freeze({ maxLines: 10000, maxHorsesPerLeg: 64, maxSnapshotEntries: 100000 });
  const definitions = [
    ["WIN", [1], false, "win"], ["PLA", [1], false, "place"],
    ["QIN", [2], false, "quinella"], ["QPL", [2], false, "quinella-place"],
    ["FCT", [2], true, "forecast"], ["TCE", [3], true, "tierce"],
    ["TRI", [3], false, "trio"], ["FF", [4], false, "first-four"],
    ["QTT", [4], true, "quartet"], ["DBL", [1, 1], false, "double"],
    ["TBL", [1, 1, 1], false, "treble"],
    ["DT", [3, 3], false, "double-trio", true],
    ["TT", [3, 3, 3], false, "triple-trio", true],
    ["SixUP", [1, 1, 1, 1, 1, 1], false, "six-up", true]
  ];
  const POOL_DEFINITION_REGISTRY_V1 = freeze(definitions.map(([code, slots, ordered, rule, manual]) => ({
    version: "pool-definition-v1", sourceCode: code, canonicalCode: code,
    raceLegCount: slots.length, selectionSlotsPerLeg: slots,
    orderWithinLeg: ordered ? "ordered" : "unordered", legOrder: "fixed_sequence",
    allowedExpansionRules: [slots.every(k => k === 1) ? "single" : ordered ? "permutation" : "combination", "full_cover"],
    dividendRuleVersion: `hkjc-${rule}-v1`, supportStatus: manual ? "manual_only" : "supported"
  })));
  const POOL_ALIASES = freeze({ SIXUP: "SixUP", "6UP": "SixUP" });
  const HKJC_EXTENDED_RULES = freeze({
    unitBetPresetsHkd: [10, 20, 50, 100],
    maxAllUpLegs: 8,
    maxFctTriAllUpLegs: 3,
    fctTriPoolCodes: ["FCT", "TRI"],
    singleRaceTenDollarPools: ["WIN", "PLA", "QIN", "QPL", "FCT", "TCE", "TRI", "FF", "QTT"],
    supplementaryPoolLabels: {
      WP: "獨贏及位置",
      QQP: "連贏及位置Q",
      IWN: "保險獨贏",
      CW: "組合獨贏",
      AUP: "過關",
      XAUP: "混合過關",
    },
  });

  function roundTo50CentsCents(tenThousandthsInput) {
    // Mirrors HKJC APK FN 51473: truncate to 4 decimal places, then <0.2500 -> +0, <0.7500 -> +0.50, >=0.7500 -> +1.00
    const scaled = BigInt(integer(tenThousandthsInput, "tenThousandthsInput", 0));
    const intHkd = scaled / 10000n;
    const frac = Number(scaled % 10000n);
    const halfSteps = frac < 2500 ? 0n : (frac < 7500 ? 50n : 100n);
    return safeBig(intHkd * 100n + halfSteps, "roundTo50CentsCents");
  }

  function roundTo50Cents(amount) {
    check(typeof amount === "number" && Number.isFinite(amount) && amount >= 0, "INVALID_AMOUNT", "Amount must be finite >= 0");
    // Convert string decimal safely up to 4 decimals by truncation (no binary rounding upward across .25/.75)
    const str = amount.toFixed(8);
    const [intPart, decPart = ""] = str.split(".");
    const frac4 = decPart.slice(0, 4).padEnd(4, "0");
    const tenThousandths = BigInt(intPart) * 10000n + BigInt(frac4);
    return roundTo50CentsCents(safeBig(tenThousandths, "roundTo50Cents")) / 100;
  }

  function getPoolDefinition(code) {
    const resolved = POOL_ALIASES[code] || code;
    const definition = POOL_DEFINITION_REGISTRY_V1.find(p => p.canonicalCode === resolved || p.sourceCode === resolved);
    check(definition && definition.supportStatus !== "unavailable", "UNSUPPORTED_POOL", `Unknown or unavailable pool: ${code}`);
    return definition;
  }
  function raceNoFromId(id) {
    if (typeof id === "number") return integer(id, "raceId");
    text(id, "raceId");
    const match = /^(?:[1-9]\d*)$/.test(id) ? [id, id]
      : id.match(/(?:^|[-:/])R([1-9]\d*)$/i) || id.match(/\/races\/([1-9]\d*)$/);
    check(match, "RACE_NUMBER_REQUIRED", "Opaque raceId requires an explicit raceNo", "raceId");
    return integer(Number(match[1]), "raceNo");
  }
  function scopeFor(input, legs, definition) {
    check(Array.isArray(legs) && legs.length === definition.raceLegCount,
      "INVALID_LEGS", `${definition.canonicalCode} needs ${definition.raceLegCount} legs`);
    const sequence = legs.map(leg => integer(leg.raceNo ?? raceNoFromId(leg.raceId), "raceNo"));
    check(new Set(sequence).size === sequence.length, "DUPLICATE_RACE", "Race legs must be unique");
    const supplied = input.scope || input.marketScope;
    const meetingId = text(supplied ? supplied.meetingId : input.meetingId, "meetingId");
    if (input.meetingId !== undefined) check(input.meetingId === meetingId, "SCOPE_MISMATCH", "Meeting differs from scope");
    const poolDefinition = sequence.length === 1 ? "single_race" : "multi_race";
    if (supplied) {
      check(Array.isArray(supplied.sequence) && equalArray(supplied.sequence, sequence),
        "INVALID_SEQUENCE", "Legs must follow the exact scope sequence");
      const raceNos = horseList(supplied.raceNos, "scope.raceNos");
      check(sameSet(raceNos, sequence), "INVALID_SEQUENCE", "raceNos and sequence must be identical sets");
      check(supplied.poolDefinition === poolDefinition, "SCOPE_MISMATCH", "Invalid pool scope type");
    }
    if (input.sequence) check(equalArray(input.sequence, sequence), "INVALID_SEQUENCE", "Sequence differs from legs");
    return { meetingId, raceNos: [...sequence].sort((a, b) => a - b), sequence, poolDefinition };
  }
  function scopeEqual(a, b) {
    return !!a && !!b && a.meetingId === b.meetingId && a.poolDefinition === b.poolDefinition
      && Array.isArray(a.sequence) && Array.isArray(b.sequence) && equalArray(a.sequence, b.sequence)
      && Array.isArray(a.raceNos) && Array.isArray(b.raceNos) && sameSet(a.raceNos, b.raceNos);
  }

  async function sha256Base64url(value) {
    let bytes;
    const cryptoObject = root.crypto || globalThis.crypto;
    if (cryptoObject && cryptoObject.subtle) {
      const Encoder = root.TextEncoder || globalThis.TextEncoder;
      bytes = new Uint8Array(await cryptoObject.subtle.digest("SHA-256", new Encoder().encode(value)));
    } else if (typeof require === "function") {
      bytes = require("node:crypto").createHash("sha256").update(value, "utf8").digest();
    } else {
      fail("CRYPTO_UNAVAILABLE", "Local SHA-256 needs WebCrypto (available on file:// in current browsers)");
    }
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64url");
    return root.btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function canonicalParts(input) {
    const definition = getPoolDefinition(input.pool || input.poolCode);
    const scope = scopeFor(input, input.legs, definition);
    if (input.orderWithinLeg !== undefined) check(input.orderWithinLeg === definition.orderWithinLeg,
      "ORDER_MISMATCH", "Pool order cannot be overridden");
    const legs = input.legs.map((leg, i) => {
      const k = definition.selectionSlotsPerLeg[i];
      let horses;
      if (leg.slots) {
        check(Array.isArray(leg.slots) && leg.slots.length === k, "INVALID_SLOTS", "Incorrect slot count");
        const slots = [...leg.slots].sort((a, b) => a.position - b.position);
        check(slots.every((slot, j) => slot.position === j + 1), "INVALID_SLOTS", "Positions must be exactly 1..k");
        horses = horseList(slots.map(slot => slot.horseNo), "slots.horseNo");
      } else {
        horses = horseList(leg.selectedHorseNos, "selectedHorseNos");
        check(horses.length === k, "INVALID_SLOTS", "Atomic selection must have exactly k horses");
      }
      if (definition.orderWithinLeg === "unordered") horses.sort((a, b) => a - b);
      return { raceNo: scope.sequence[i], slots: horses.map((horseNo, j) => ({ position: j + 1, horseNo })) };
    });
    const payload = { version: "canonical-selection-v1", pool: definition.canonicalCode,
      meetingId: scope.meetingId, sequence: scope.sequence, legs };
    return { definition, scope, legs, canonicalJson: JSON.stringify(payload) };
  }
  async function canonicalizeSelection(input) {
    const { definition, scope, legs, canonicalJson } = canonicalParts(input);
    const selectionKey = `cs1_${await sha256Base64url(canonicalJson)}`;
    if (input.selectionKey !== undefined) check(input.selectionKey === selectionKey,
      "SELECTION_KEY_MISMATCH", "Caller-provided selectionKey does not match canonical content");
    return { id: selectionKey, pool: definition.canonicalCode, scope,
      orderWithinLeg: definition.orderWithinLeg, legs, selectionKey };
  }
  async function validateSelectionReference(entry, pool, scope) {
    check(entry && entry.selection, "MISSING_SELECTION", "A canonical selection is required");
    const selection = await canonicalizeSelection(entry.selection);
    check(entry.selection.selectionKey === selection.selectionKey, "SELECTION_KEY_MISMATCH", "Missing or invalid inner key");
    if (entry.selectionKey !== undefined) check(entry.selectionKey === selection.selectionKey,
      "SELECTION_KEY_MISMATCH", "Outer key differs from inner key");
    check(selection.pool === pool && scopeEqual(selection.scope, scope),
      "SCOPE_MISMATCH", "Selection belongs to a different pool or scope");
    return selection;
  }

  function chooseCount(n, k) {
    integer(n, "n", 0); integer(k, "k", 0);
    check(n <= LIMITS.maxHorsesPerLeg, "INPUT_CAP", "Combination input exceeds cap");
    if (k > n) return 0n;
    k = Math.min(k, n - k);
    let count = 1n;
    for (let i = 1; i <= k; i++) count = count * BigInt(n - k + i) / BigInt(i);
    return count;
  }
  function permutationCount(n, k) {
    integer(n, "n", 0); integer(k, "k", 0);
    check(n <= LIMITS.maxHorsesPerLeg, "INPUT_CAP", "Permutation input exceeds cap");
    if (k > n) return 0n;
    let count = 1n;
    for (let i = 0; i < k; i++) count *= BigInt(n - i);
    return count;
  }
  function* combinations(values, k, start = 0, prefix = []) {
    if (prefix.length === k) { yield prefix; return; }
    for (let i = start; i <= values.length - (k - prefix.length); i++) {
      yield* combinations(values, k, i + 1, [...prefix, values[i]]);
    }
  }
  function* permutations(values, k, prefix = []) {
    if (prefix.length === k) { yield prefix; return; }
    for (let i = 0; i < values.length; i++) {
      yield* permutations([...values.slice(0, i), ...values.slice(i + 1)], k, [...prefix, values[i]]);
    }
  }
  function normalizeExpansion(input) {
    const definition = getPoolDefinition(input.poolCode || input.pool);
    check(definition.supportStatus === "supported", "MANUAL_ONLY", "This pool requires manual atomic import, not expansion");
    const raw = input.expression || input;
    const scope = scopeFor(input, raw.legs, definition);
    if (raw.order !== undefined) check(raw.order === definition.orderWithinLeg, "ORDER_MISMATCH", "Wrong expression order");
    if (raw.inputMode !== undefined) check(raw.inputMode === "banker_field", "INVALID_INPUT_MODE", "Unknown input mode");
    const bankerMode = raw.inputMode === "banker_field" || raw.legs.some(l =>
      l.bankers !== undefined || l.bankerHorseNos !== undefined || l.fieldHorseNos !== undefined);
    let rule = raw.expansionRule || "full_cover";
    check(["single", "combination", "permutation", "full_cover"].includes(rule), "INVALID_RULE", "Unknown expansion rule");
    if (bankerMode) rule = definition.orderWithinLeg === "ordered" ? "permutation" : "combination";
    else check(definition.allowedExpansionRules.includes(rule), "INVALID_RULE", "Rule is not allowed by pool registry");
    const legs = raw.legs.map((leg, i) => {
      check(leg.role === undefined || ["banker", "leg", "field", "all"].includes(leg.role),
        "INVALID_ROLE", "Invalid leg role");
      check(bankerMode || !["banker", "field"].includes(leg.role), "INVALID_ROLE", "Banker/field role needs banker_field input");
      const normalized = { raceNo: scope.sequence[i], role: leg.role || "leg" };
      if (bankerMode) {
        check(!(leg.bankers !== undefined && leg.bankerHorseNos !== undefined),
          "AMBIGUOUS_BANKER", "Use bankers or bankerHorseNos, not both");
        const bankers = horseList(leg.bankers ?? leg.bankerHorseNos ?? [], "bankerHorseNos", true);
        const field = horseList(leg.fieldHorseNos ?? leg.selectedHorseNos ?? [], "fieldHorseNos", true);
        check(!bankers.some(h => field.includes(h)), "BANKER_FIELD_OVERLAP", "Bankers and field must be disjoint");
        check(bankers.length <= definition.selectionSlotsPerLeg[i], "TOO_MANY_BANKERS", "More bankers than slots");
        const selected = [...bankers, ...field].sort((a, b) => a - b);
        horseList(selected, "normalizedSelectedHorseNos");
        if (leg.fieldHorseNos !== undefined && leg.selectedHorseNos !== undefined) {
          check(sameSet(horseList(leg.selectedHorseNos, "selectedHorseNos"), selected),
            "BANKER_FIELD_MISMATCH", "selectedHorseNos must equal the banker/field union");
        }
        Object.assign(normalized, { bankerHorseNos: bankers.sort((a, b) => a - b),
          fieldHorseNos: field.sort((a, b) => a - b), selectedHorseNos: selected });
      } else {
        normalized.selectedHorseNos = horseList(leg.selectedHorseNos, "selectedHorseNos");
        if (rule !== "single") normalized.selectedHorseNos.sort((a, b) => a - b);
        if (rule === "single") check(normalized.selectedHorseNos.length === definition.selectionSlotsPerLeg[i],
          "INVALID_SINGLE", "single requires exactly k horses in each leg");
      }
      return normalized;
    });
    return { definition, scope, expression: { id: raw.id || input.expressionId || "local-expression",
      order: definition.orderWithinLeg, ...(bankerMode ? { inputMode: "banker_field" } : {}),
      legs, expansionRule: rule } };
  }
  function preflight(input) {
    const normalized = normalizeExpansion(input);
    const { definition, expression } = normalized;
    const cap = input.maxLines === undefined ? LIMITS.maxLines : integer(input.maxLines, "maxLines");
    check(cap <= LIMITS.maxLines, "INPUT_CAP", "A caller may lower, but not raise, the hard line cap");
    const counts = expression.legs.map((leg, i) => {
      const k = definition.selectionSlotsPerLeg[i];
      if (expression.inputMode === "banker_field") {
        return chooseCount(leg.fieldHorseNos.length, k - leg.bankerHorseNos.length)
          * (definition.orderWithinLeg === "ordered" ? permutationCount(k, k) : 1n);
      }
      if (expression.expansionRule === "single") return 1n;
      return definition.orderWithinLeg === "ordered"
        ? permutationCount(leg.selectedHorseNos.length, k) : chooseCount(leg.selectedHorseNos.length, k);
    });
    const count = counts.reduce((a, b) => a * b, 1n);
    check(count > 0n, "ZERO_EXPANSIONS", "Not enough horses to fill the pool slots");
    check(count <= BigInt(cap), "EXPANSION_CAP", `Expansion would produce ${count} lines; cap is ${cap}`);
    const result = { ...normalized, expandedLineCount: Number(count), legLineCounts: counts.map(Number) };
    if (input.stakePerUnitCents !== undefined) {
      result.stakeCentsPerLine = multiply(input.stakePerUnitCents, input.unitCount ?? 1, "stakeCents");
      result.totalStakeCents = multiply(result.stakeCentsPerLine, result.expandedLineCount, "totalStakeCents");
      if (input.budgetCents !== undefined) check(result.totalStakeCents <= integer(input.budgetCents, "budgetCents", 0),
        "BUDGET_EXCEEDED", "Total stake exceeds the hard budget", "budgetCents");
    }
    return result;
  }
  async function expandSelections(input) {
    const prepared = preflight(input); // Counts and budget checked before allocating or hashing lines.
    const { definition, expression, scope } = prepared;
    const perLeg = expression.legs.map((leg, i) => {
      const k = definition.selectionSlotsPerLeg[i];
      if (expression.expansionRule === "single") return [leg.selectedHorseNos];
      if (expression.inputMode === "banker_field") {
        const selections = [];
        for (const field of combinations(leg.fieldHorseNos, k - leg.bankerHorseNos.length)) {
          const horses = [...leg.bankerHorseNos, ...field].sort((a, b) => a - b);
          if (definition.orderWithinLeg === "ordered") selections.push(...permutations(horses, k));
          else selections.push(horses);
        }
        return selections;
      }
      return [...(definition.orderWithinLeg === "ordered"
        ? permutations(leg.selectedHorseNos, k) : combinations(leg.selectedHorseNos, k))];
    });
    let products = [[]];
    for (const list of perLeg) products = products.flatMap(prefix => list.map(horses => [...prefix, horses]));
    const selections = [];
    const seen = new Set();
    for (const product of products) {
      const selection = await canonicalizeSelection({ pool: definition.canonicalCode, scope,
        legs: product.map((selectedHorseNos, i) => ({ raceNo: scope.sequence[i], selectedHorseNos })) });
      if (!seen.has(selection.selectionKey)) {
        seen.add(selection.selectionKey);
        selections.push(selection);
      }
    }
    check(selections.length === prepared.expandedLineCount, "EXPANSION_MISMATCH", "Expansion count does not match preflight");
    return { ...prepared, selections };
  }

  function snapshotList(values, name) {
    check(Array.isArray(values) && values.length <= LIMITS.maxSnapshotEntries, "INVALID_SNAPSHOTS", `${name} must be a capped array`);
    const ids = new Set();
    for (const value of values) {
      text(value.id, `${name}.id`);
      check(!ids.has(value.id), "DUPLICATE_SNAPSHOT", `Duplicate ${name} ID`);
      ids.add(value.id);
    }
    return values;
  }
  async function marketIndex(snapshots) {
    const index = new Map();
    for (const snapshot of snapshotList(snapshots, "marketSnapshots")) {
      const definition = getPoolDefinition(snapshot.pool);
      check(Array.isArray(snapshot.entries) && snapshot.entries.length <= LIMITS.maxSnapshotEntries,
        "INVALID_MARKET", "Market entries must be a capped array");
      check(["open", "suspended", "closed", "unavailable"].includes(snapshot.status), "INVALID_MARKET", "Invalid market status");
      const entries = new Map();
      for (const entry of snapshot.entries) {
        const selection = await validateSelectionReference(entry, definition.canonicalCode, snapshot.scope);
        check(!entries.has(selection.selectionKey), "DUPLICATE_QUOTE", "Market has more than one quote for the same selection");
        entries.set(selection.selectionKey, entry);
      }
      index.set(snapshot.id, { snapshot, entries });
    }
    return index;
  }
  async function buildPlan(input, expanded, imported = false) {
    const { definition, scope, expression, selections } = expanded;
    const stakePerUnitCents = integer(input.stakePerUnitCents, "stakePerUnitCents");
    const unitCount = integer(input.unitCount ?? 1, "unitCount");
    const minimumUnitCents = integer(input.minimumUnitCents ?? 1, "minimumUnitCents");
    check(stakePerUnitCents >= minimumUnitCents, "MINIMUM_STAKE", "Stake is below the configured research minimum");
    const stakeCents = multiply(stakePerUnitCents, unitCount, "stakeCents");
    const totalStakeCents = multiply(stakeCents, selections.length, "totalStakeCents");
    const budgetCents = integer(input.budgetCents, "budgetCents", 0);
    check(totalStakeCents <= budgetCents, "BUDGET_EXCEEDED", "Total stake exceeds budget");
    const snapshots = input.marketSnapshots || [];
    const markets = await marketIndex(snapshots);
    const expressionId = text(expression.id, "expression.id");
    const id = input.id || `plan_${await sha256Base64url(JSON.stringify({
      meetingId: scope.meetingId, expressionId, keys: selections.map(s => s.selectionKey),
      stakePerUnitCents, unitCount, budgetCents, markets: snapshots.map(s => s.id),
      analysisRunId: input.analysisRunId || null
    }))}`;
    const lines = selections.map((selection, i) => {
      const requestedId = input.marketSnapshotIdBySelectionKey?.[selection.selectionKey] || input.marketSnapshotId;
      const candidates = [...markets.values()].filter(({ snapshot, entries }) =>
        (!requestedId || snapshot.id === requestedId) && snapshot.pool === definition.canonicalCode
        && scopeEqual(snapshot.scope, scope) && entries.has(selection.selectionKey));
      check(candidates.length <= 1, "AMBIGUOUS_MARKET", "Select one market snapshot for each atomic line");
      return { lineId: `${id}:line:${i + 1}`, sourceExpressionId: expressionId,
        marketSnapshotId: candidates[0]?.snapshot.id || null, pool: definition.canonicalCode,
        marketScope: scope, selection, selectionKey: selection.selectionKey, stakePerUnitCents, unitCount, stakeCents };
    });
    const linked = lines.every(l => l.marketSnapshotId !== null);
    return freeze({
      id: text(id, "plan.id"), meetingId: scope.meetingId, poolCode: definition.canonicalCode,
      raceLegs: (input.legs || input.expression?.legs || selections[0].legs).map((leg, i) => ({
        raceNo: scope.sequence[i], raceId: String(leg.raceId ?? scope.sequence[i])
      })),
      raceSnapshotIds: [...(input.raceSnapshotIds || [])], analysisRunId: input.analysisRunId || null,
      marketSnapshotIds: unique(lines.map(l => l.marketSnapshotId).filter(Boolean)),
      externalSignalSnapshotIds: [], modelVersion: input.modelVersion || "unavailable",
      scenario: input.scenario || "normal", generatedAt: input.generatedAt || new Date().toISOString(),
      currency: "HKD", minimumUnitCents, evFormulaVersion: "gross-return-v1",
      payoutAssumption: "gross_includes_stake",
      sensitivity: { oddsChangePct: [], probabilityChangePct: [] },
      expression, lines, expandedLineCount: lines.length, totalStakeCents, budgetCents,
      mode: "fixed_units", status: "draft", dataStatus: linked ? "available" : "insufficient_data",
      canExport: false, localOnly: true, manualImport: imported,
      marketSnapshots: JSON.parse(JSON.stringify(snapshots))
    });
  }
  async function createPlan(input) {
    integer(input.stakePerUnitCents, "stakePerUnitCents");
    integer(input.budgetCents, "budgetCents", 0);
    return buildPlan(input, await expandSelections(input));
  }
  async function importPlan(input) {
    check(input.manualVerified === true && ["manual", "synthetic_fixture"].includes(input.importSource),
      "MANUAL_VERIFICATION_REQUIRED", "Atomic imports require manual verification and provenance");
    check(Array.isArray(input.selections) && input.selections.length > 0 && input.selections.length <= LIMITS.maxLines,
      "INPUT_CAP", "Atomic imports must be nonempty and within the line cap");
    const selections = [];
    const seen = new Set();
    for (const raw of input.selections) {
      const selection = await canonicalizeSelection(raw);
      if (!seen.has(selection.selectionKey)) { seen.add(selection.selectionKey); selections.push(selection); }
    }
    const { pool, scope } = selections[0];
    check(selections.every(s => s.pool === pool && scopeEqual(s.scope, scope)),
      "SCOPE_MISMATCH", "Imported plan must have one pool and scope");
    if (input.poolCode !== undefined) check(input.poolCode === pool, "SCOPE_MISMATCH", "Imported pool differs");
    if (input.meetingId !== undefined) check(input.meetingId === scope.meetingId, "SCOPE_MISMATCH", "Imported meeting differs");
    const definition = getPoolDefinition(pool);
    const expression = { id: input.expressionId || "manual-expression", order: definition.orderWithinLeg,
      expansionRule: definition.allowedExpansionRules[0],
      legs: selections[0].legs.map(l => ({ raceNo: l.raceNo, selectedHorseNos: l.slots.map(s => s.horseNo), role: "leg" })) };
    return buildPlan(input, { definition, scope, expression, selections }, true);
  }
  async function validatePlan(plan) {
    text(plan.id, "plan.id");
    check(plan.currency === "HKD" && plan.payoutAssumption === "gross_includes_stake"
      && plan.evFormulaVersion === "gross-return-v1", "MONETARY_SEMANTICS", "Unsupported monetary semantics");
    check(Array.isArray(plan.lines) && plan.lines.length > 0 && plan.lines.length <= LIMITS.maxLines,
      "INVALID_PLAN", "Plan must contain capped atomic lines");
    const lineIds = new Set(), keys = new Set();
    for (const line of plan.lines) {
      text(line.lineId, "lineId"); text(line.sourceExpressionId, "sourceExpressionId");
      check(!lineIds.has(line.lineId) && !keys.has(line.selectionKey), "DUPLICATE_LINE", "Duplicate atomic line");
      lineIds.add(line.lineId); keys.add(line.selectionKey);
      check(line.sourceExpressionId === plan.expression.id, "EXPRESSION_MISMATCH", "Unknown expression provenance");
      const selection = await validateSelectionReference(line, line.pool, line.marketScope);
      check(line.selectionKey === selection.selectionKey, "SELECTION_KEY_MISMATCH", "Missing outer key");
      check(line.stakeCents === multiply(line.unitCount, line.stakePerUnitCents, "stakeCents"),
        "STAKE_MISMATCH", "Line amount differs from unitCount × stakePerUnitCents");
      if (getPoolDefinition(line.pool).supportStatus === "manual_only") check(plan.manualImport === true,
        "MANUAL_ONLY", "Manual-only pool must be imported");
    }
    check(plan.expandedLineCount === plan.lines.length, "EXPANSION_MISMATCH", "Incorrect expandedLineCount");
    check(plan.totalStakeCents === sumCents(plan.lines.map(l => l.stakeCents)), "STAKE_MISMATCH", "Plan total differs from lines");
    check(plan.totalStakeCents <= integer(plan.budgetCents, "budgetCents", 0), "BUDGET_EXCEEDED", "Plan exceeds budget");
    return true;
  }
  function grossReturn(dividendCents, stakeCents, baseStakeCents) {
    return safeBig(BigInt(integer(dividendCents, "dividendCents", 0))
      * BigInt(integer(stakeCents, "stakeCents")) / BigInt(integer(baseStakeCents, "baseStakeCents")), "grossReturnCents");
  }
  async function dividendIndex(snapshots) {
    const index = new Map();
    for (const snapshot of snapshotList(snapshots, "dividendSnapshots")) {
      getPoolDefinition(snapshot.pool);
      check(["provisional", "final", "cancelled", "unavailable"].includes(snapshot.status),
        "INVALID_DIVIDEND", "Invalid dividend status");
      const dividends = new Map(), refunds = new Map();
      for (const [list, target, isRefund] of [[snapshot.dividends, dividends, false], [snapshot.refunds || [], refunds, true]]) {
        check(Array.isArray(list) && list.length <= LIMITS.maxSnapshotEntries, "INVALID_DIVIDEND", "Invalid dividend/refund array");
        for (const entry of list) {
          const selection = await validateSelectionReference(entry, snapshot.pool, snapshot.marketScope);
          check(entry.selectionKey === selection.selectionKey, "SELECTION_KEY_MISMATCH", "Dividend needs matching outer key");
          check(!dividends.has(selection.selectionKey) && !refunds.has(selection.selectionKey),
            "DUPLICATE_DIVIDEND", "Duplicate or conflicting dividend disposition");
          if (isRefund) check(["refunded", "void", "cancelled"].includes(entry.status), "INVALID_REFUND", "Invalid refund status");
          else {
            integer(entry.dividendCents, "dividendCents", 0); integer(entry.baseStakeCents, "baseStakeCents");
            check(entry.includesStake === true, "MONETARY_SEMANTICS", "Dividends must include stake");
          }
          target.set(selection.selectionKey, entry);
        }
      }
      index.set(snapshot.id, { snapshot, dividends, refunds });
    }
    return index;
  }
  function resultIndex(snapshots) {
    const index = new Map();
    for (const result of snapshotList(snapshots, "resultSnapshots")) {
      text(String(result.raceId ?? ""), "result.raceId");
      check(["provisional", "final", "dead_heat", "cancelled", "void"].includes(result.status),
        "INVALID_RESULT", "Invalid result status");
      check(!index.has(String(result.raceId)), "AMBIGUOUS_RESULT", "Supply one selected result snapshot per race");
      const withdrawals = horseList(result.withdrawals || [], "withdrawals", true);
      check(Array.isArray(result.placings), "INVALID_RESULT", "Result placings must be an array");
      const horses = horseList(result.placings.map(p => p.horseNo), "placings", true);
      result.placings.forEach(p => integer(p.position, "position"));
      check(!horses.some(h => withdrawals.includes(h)), "INVALID_RESULT", "Withdrawn horse cannot be a finisher");
      index.set(String(result.raceId), result);
    }
    return index;
  }
  async function settle(plan, options = {}) {
    await validatePlan(plan);
    const markets = await marketIndex(options.marketSnapshots || plan.marketSnapshots || []);
    const results = resultIndex(options.resultSnapshots || []);
    const dividends = await dividendIndex(options.dividendSnapshots || []);
    const lineSettlements = [], missingRequirements = [];
    const missingResults = new Set(), missingDividends = new Set(), usedResults = new Set(), usedDividends = new Set();
    let provisional = false;
    for (const line of plan.lines) {
      const lineResults = [];
      let blocked = false;
      for (const raceNo of line.marketScope.sequence) {
        const raceId = plan.raceLegs?.find(leg => leg.raceNo === raceNo)?.raceId;
        const result = raceId === undefined ? undefined : results.get(String(raceId));
        const expectedId = options.expectedResultSnapshotIdsByRaceId?.[raceId];
        if (result && expectedId) check(result.id === expectedId, "SNAPSHOT_MISMATCH", "Unexpected result snapshot");
        if (result) usedResults.add(result.id);
        if (!result || result.status === "provisional") {
          blocked = true;
          provisional ||= result?.status === "provisional";
          if (result?.id || expectedId) missingResults.add(result?.id || expectedId);
          missingRequirements.push({ kind: "result", lineId: line.lineId, raceId: raceId ?? null,
            reason: result ? "provisional" : "missing_snapshot" });
        } else lineResults.push(result);
      }
      const requestedId = options.dividendSnapshotIdByLineId?.[line.lineId] || options.dividendSnapshotId;
      const candidates = [...dividends.values()].filter(({ snapshot }) =>
        (!requestedId || snapshot.id === requestedId) && snapshot.pool === line.pool
        && scopeEqual(snapshot.marketScope, line.marketScope));
      check(candidates.length <= 1, "AMBIGUOUS_DIVIDEND", "Select one dividend snapshot per line");
      const table = candidates[0], snapshot = table?.snapshot;
      if (snapshot) usedDividends.add(snapshot.id);
      if (!snapshot || !["final", "cancelled"].includes(snapshot.status)
        || (getPoolDefinition(line.pool).supportStatus === "manual_only" && snapshot.manualVerified !== true)) {
        blocked = true;
        provisional ||= snapshot?.status === "provisional";
        if (snapshot?.id || requestedId) missingDividends.add(snapshot?.id || requestedId);
        missingRequirements.push({ kind: "dividend", lineId: line.lineId, reason:
          snapshot?.status === "provisional" ? "provisional" : "missing_or_unverified_snapshot" });
      }
      const market = markets.get(line.marketSnapshotId);
      if (!market || market.snapshot.pool !== line.pool || !scopeEqual(market.snapshot.scope, line.marketScope)
        || !market.entries.has(line.selectionKey)) {
        blocked = true;
        missingRequirements.push({ kind: "market", lineId: line.lineId, reason: "missing_snapshot" });
      }
      if (blocked) continue;
      const refund = table.refunds.get(line.selectionKey), dividend = table.dividends.get(line.selectionKey);
      let status;
      if (snapshot.status === "cancelled") status = "cancelled";
      else if (refund) status = refund.status;
      else if (lineResults.length === 1 && ["void", "cancelled"].includes(lineResults[0].status)) status = lineResults[0].status;
      else if (lineResults.some(result => ["void", "cancelled"].includes(result.status))) {
        missingRequirements.push({ kind: "disposition", lineId: line.lineId, reason: "multi_leg_refund_rule_required" });
        missingDividends.add(snapshot.id);
        continue;
      } else if (dividend) status = "won";
      else if (snapshot.complete === false || lineResults.some((result, i) =>
        line.selection.legs[i].slots.some(slot => result.withdrawals?.includes(slot.horseNo)))) {
        missingRequirements.push({ kind: "disposition", lineId: line.lineId, reason: "incomplete_dividend_or_refund" });
        missingDividends.add(snapshot.id);
        continue;
      } else status = "lost";
      const grossReturnCents = ["refunded", "void", "cancelled"].includes(status) ? line.stakeCents
        : status === "lost" ? 0 : grossReturn(dividend.dividendCents, line.stakeCents, dividend.baseStakeCents);
      lineSettlements.push({ lineId: line.lineId, dividendSnapshotId: snapshot.id,
        resultSnapshotIds: lineResults.map(r => r.id), marketSnapshotId: line.marketSnapshotId,
        selection: line.selection, selectionKey: line.selectionKey, unitCount: line.unitCount,
        stakeCents: line.stakeCents, grossReturnCents, netProfitCents: grossReturnCents - line.stakeCents, status });
    }
    const settledStakeCents = sumCents(lineSettlements.map(l => l.stakeCents));
    const unsettledStakeCents = plan.totalStakeCents - settledStakeCents;
    const base = { ticketPlanId: plan.id, resultSnapshotIds: [...usedResults], dividendSnapshotIds: [...usedDividends],
      lineSettlements, missingResultSnapshotIds: [...missingResults], missingDividendSnapshotIds: [...missingDividends],
      missingRequirements, unsettledStakeCents };
    if (!lineSettlements.length) return freeze({ ...base, status: provisional ? "provisional" : "unavailable" });
    const grossReturnCents = sumCents(lineSettlements.map(l => l.grossReturnCents));
    const totals = { settledAt: options.settledAt || new Date().toISOString(), stakeCents: settledStakeCents,
      grossReturnCents, netProfitCents: grossReturnCents - settledStakeCents };
    if (unsettledStakeCents) return freeze({ ...base, ...totals, settledStakeCents, status: "partially_settled" });
    const statuses = unique(lineSettlements.map(l => l.status));
    // Mixed refund/win/loss plans are excluded from official aggregates too.
    const status = statuses.includes("void") ? "void" : statuses.includes("cancelled") ? "cancelled"
      : statuses.includes("refunded") ? "refunded" : "settled";
    return freeze({ ...base, ...totals, status });
  }

  async function simulate(plan, options = {}) {
    await validatePlan(plan);
    const base = { ticketPlanId: plan.id, generatedAt: options.generatedAt || new Date().toISOString(),
      modelVersion: options.modelVersion || plan.modelVersion, marketSnapshotIds: plan.marketSnapshotIds,
      evFormulaVersion: "gross-return-v1", assumptions: [...(options.assumptions || []),
        "Theoretical research only; market quotes are not official dividends.",
        "Line probabilities must be supplied; no multiplication of marginal horse probabilities."] };
    const markets = await marketIndex(options.marketSnapshots || plan.marketSnapshots || []);
    const supplied = options.probabilities || [];
    check(Array.isArray(supplied) && supplied.length <= LIMITS.maxLines, "INVALID_PROBABILITY", "Probabilities must be a capped array");
    const probabilities = new Map();
    for (const probability of supplied) {
      check(!probabilities.has(probability.selectionKey), "DUPLICATE_PROBABILITY", "Duplicate selection probability");
      probabilities.set(probability.selectionKey, probability);
    }
    const lineSimulations = [], unavailableReasons = [];
    let stale = options.stale === true;
    for (const line of plan.lines) {
      const market = markets.get(line.marketSnapshotId);
      const quote = market?.entries.get(line.selectionKey)?.quote;
      const probability = probabilities.get(line.selectionKey);
      stale ||= market?.snapshot.stale === true || probability?.calibrationStatus === "stale";
      const composite = line.pool !== "WIN" && line.pool !== "PLA";
      const p = probability?.probability;
      const amount = quote?.value?.value;
      const valid = market?.snapshot.status === "open" && scopeEqual(market.snapshot.scope, line.marketScope)
        && market.snapshot.pool === line.pool && quote?.version === "price-quote-v1" && quote.currency === "HKD"
        && quote.status === "available" && quote.includesStake === true && quote.semantics === "dividend_per_base_stake"
        && ["official", "manual_verified"].includes(quote.value?.status)
        && Number.isSafeInteger(amount) && amount >= 0
        && Number.isSafeInteger(quote.baseStakeCents) && quote.baseStakeCents > 0
        && probability?.calibrationStatus === "validated" && Number.isFinite(p) && p >= 0 && p <= 1
        && (!composite || ["joint", "monte_carlo"].includes(probability.method));
      if (!valid) { unavailableReasons.push({ lineId: line.lineId, reason: "missing_valid_probability_or_quote" }); continue; }
      const winningGrossReturnCents = grossReturn(amount, line.stakeCents, quote.baseStakeCents);
      lineSimulations.push({ lineId: line.lineId, selectionKey: line.selectionKey,
        winningGrossReturnCents, probability: p, expectedGrossReturnCents: p * winningGrossReturnCents,
        expectedEvCents: p * winningGrossReturnCents - line.stakeCents });
    }
    if (stale || unavailableReasons.length) return freeze({ ...base,
      status: stale ? "stale" : "insufficient_data", unavailableReasons });
    // Expectations may contain fractional cents; they are not monetary settlements.
    const simulatedGrossReturnCents = lineSimulations.reduce((sum, line) => sum + line.expectedGrossReturnCents, 0);
    check(Number.isFinite(simulatedGrossReturnCents) && simulatedGrossReturnCents <= Number.MAX_SAFE_INTEGER,
      "AMOUNT_OVERFLOW", "Expected return exceeds safe range");
    return freeze({ ...base, status: "simulated", lineSimulations, simulatedGrossReturnCents,
      simulatedEvCents: simulatedGrossReturnCents - plan.totalStakeCents });
  }

  return freeze({ version: "ticket-engine-v1", registry: POOL_DEFINITION_REGISTRY_V1,
    POOL_DEFINITION_REGISTRY_V1, POOL_ALIASES, HKJC_EXTENDED_RULES, LIMITS, getPoolDefinition, raceNoFromId,
    roundTo50Cents, roundTo50CentsCents,
    sha256Base64url, canonicalizeSelection, canonicalJson: input => canonicalParts(input).canonicalJson,
    chooseCount, permutationCount, preflight, expandSelections, createPlan, importPlan,
    validatePlan, validateSelectionReference, grossReturn, settle, simulate, sumCents, scopeEqual });
});
