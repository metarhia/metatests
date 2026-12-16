'use strict';

const assert = require('node:assert/strict');
const { namespaceByPath } = require('metautil');

const checkCase = (caption, namespace, list) => {
  const prefix = caption ? `${caption}: ` : '';

  for (const functionName in list) {
    const conditions = list[functionName];
    let className, methodName, target, targetType;

    if (functionName.includes('.prototype.')) {
      const functionPath = functionName.split('.');
      className = functionPath[0];
      methodName = functionPath[2];
      targetType = 'method';
    } else {
      target = namespaceByPath(namespace, functionName);
      targetType = typeof target;
    }

    for (let i = 0; i < conditions.length; i++) {
      const definition = [...conditions[i]];

      const expected = definition.pop();
      const expectedType = typeof expected;

      if (targetType === 'method') target = definition.shift();

      const parameters = definition;
      let result;
      let currentType = targetType;
      if (currentType === 'function') {
        result = target.apply(target, parameters);
      } else if (currentType === 'method') {
        result = target === null ? null : target[methodName](...parameters);
      } else {
        currentType = 'value';
        result = target;
      }

      let msg;
      if (currentType === 'method') {
        const targetValue = target === null ? '' : JSON.stringify(target);
        msg = `${currentType} of ${className}: ${targetValue}.${methodName}`;
      } else {
        msg = `${currentType} ${functionName}`;
      }

      if (currentType === 'function' || currentType === 'method') {
        const sParameters = JSON.stringify(parameters);
        msg += `(${sParameters.substring(1, sParameters.length - 1)})`;
      }

      msg = prefix + msg;

      if (expectedType === 'function') {
        assert.ok(expected(result), msg);
      } else {
        assert.deepStrictEqual(result, expected, msg);
      }
    }
  }
};

module.exports = {
  case: checkCase,
};
