'use strict';

module.exports = {
  run(state, context) {
    context.metrics.increment('fixture.ops');
    context.metrics.add('fixture.bytes', 8);
    context.metrics.observe('fixture.latency', 1.5);
    context.metrics.set('fixture.gauge', 42);
    return 1;
  },
};
