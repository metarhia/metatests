'use strict';

const { shuffle } = require('metautil');

const createPrng = (seed) => {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
};

const makeRunId = (parts) =>
  [
    parts.runtimeName,
    parts.caseName,
    parts.implementationName,
    `r${parts.repetition}`,
  ]
    .map((p) => String(p).replace(/[^A-Za-z0-9._-]+/g, '_'))
    .join('__');

function orderPlan(cells, order, seed) {
  if (order === 'grouped') {
    return [...cells].sort((a, b) => {
      if (a.runtimeName !== b.runtimeName) {
        return a.runtimeName.localeCompare(b.runtimeName);
      }
      if (a.caseName !== b.caseName) {
        return a.caseName.localeCompare(b.caseName);
      }
      if (a.implementationName !== b.implementationName) {
        return a.implementationName.localeCompare(b.implementationName);
      }
      return a.repetition - b.repetition;
    });
  }

  if (order === 'randomized') {
    const random = createPrng(seed);
    return shuffle([...cells], random);
  }

  // round-robin (default): for each repetition, rotate implementation order
  // Example with 3 impls and 3 reps:
  //   rep1: A B C
  //   rep2: B C A
  //   rep3: C A B
  const byKey = new Map();
  for (const cell of cells) {
    const key = `${cell.runtimeName}::${cell.caseName}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(cell);
  }

  const result = [];
  for (const group of byKey.values()) {
    const implNames = [
      ...new Set(group.map((c) => c.implementationName)),
    ].sort();
    const maxRep = Math.max(...group.map((c) => c.repetition));
    for (let rep = 1; rep <= maxRep; rep++) {
      const rotation = (rep - 1) % implNames.length;
      const rotated = [
        ...implNames.slice(rotation),
        ...implNames.slice(0, rotation),
      ];
      for (const implName of rotated) {
        const cell = group.find(
          (c) => c.implementationName === implName && c.repetition === rep,
        );
        if (cell) result.push(cell);
      }
    }
  }
  return result;
}

const buildExecutionPlan = (suite, config) => {
  const cells = [];
  const caseNames = Object.keys(suite.cases).sort();
  const runtimes = config.nodes;

  for (const runtime of runtimes) {
    for (const caseName of caseNames) {
      const caseDef = suite.cases[caseName];
      const implNames = Object.keys(caseDef.implementations).sort();
      for (const implementationName of implNames) {
        for (
          let repetition = 1;
          repetition <= config.repetitions;
          repetition++
        ) {
          cells.push({
            runtimeName: runtime.name,
            runtime,
            caseName,
            implementationName,
            implementationPath: caseDef.implementations[implementationName],
            repetition,
            concurrency: caseDef.concurrency || config.concurrency,
            mode: caseDef.mode || config.mode,
          });
        }
      }
    }
  }

  const ordered = orderPlan(cells, config.order, config.seed);
  const plan = ordered.map((entry, index) => {
    const id = makeRunId(entry);
    return Object.freeze({
      id,
      index,
      runtimeName: entry.runtimeName,
      runtime: Object.freeze({
        name: entry.runtime.name,
        executable: entry.runtime.executable,
        args: Object.freeze([...entry.runtime.args]),
        env: Object.freeze({ ...entry.runtime.env }),
      }),
      caseName: entry.caseName,
      implementationName: entry.implementationName,
      implementationPath: entry.implementationPath,
      repetition: entry.repetition,
      concurrency: entry.concurrency,
      mode: entry.mode,
      status: 'pending',
    });
  });

  const ids = new Set(plan.map((e) => e.id));
  if (ids.size !== plan.length) {
    throw new Error('Execution plan contains duplicate run identifiers');
  }

  return Object.freeze({
    createdAt: new Date().toISOString(),
    order: config.order,
    seed: config.seed,
    total: plan.length,
    entries: Object.freeze(plan),
  });
};

const pendingEntries = (plan, completedIds = new Set()) =>
  plan.entries.filter((entry) => !completedIds.has(entry.id));

module.exports = {
  createPrng,
  makeRunId,
  buildExecutionPlan,
  orderPlan,
  pendingEntries,
};
