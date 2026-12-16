'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const metatests = require('../metatests.js');

const f1 = (x) => x * 2;
const f2 = (x) => x + 3;
const f3 = (x) => x;

const namespace = { submodule: { f1, f2, f3 } };

// Top-level assert-style usage (not inside test()).
metatests.case('Declarative example', namespace, {
  'submodule.f1': [
    [1, 2],
    [2, 4],
    [3, 6],
  ],
  'submodule.f2': [
    [1, 4],
    [2, 5],
    [3, 6],
  ],
  'submodule.f3': [['\\', '\\']],
});

test('case supports predicates and method paths', () => {
  class Point {
    constructor(x, y) {
      this.x = x;
      this.y = y;
    }
    add(dx, dy) {
      return new Point(this.x + dx, this.y + dy);
    }
  }

  metatests.case(
    'predicates and methods',
    { Point, submodule: namespace.submodule },
    {
      'Point.prototype.add': [
        [new Point(1, 2), 3, 4, (r) => r.x === 4 && r.y === 6],
      ],
      'submodule.f1': [[5, (r) => r === 10]],
    },
  );

  assert.throws(() => {
    metatests.case('failing case', namespace, {
      'submodule.f1': [[1, 3]],
    });
  }, /Declarative example|failing case|submodule\.f1/);
});
