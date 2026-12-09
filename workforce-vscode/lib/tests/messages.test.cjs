const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requestMessageTypes, responseMessageTypes } = require('../dist');
test('publishes the health check and branch operations used by the socket server', () => {
    for (const operation of ['HealthCheck', 'CommitAndPush', 'CheckOutBranch']) {
        assert.ok(requestMessageTypes.includes(operation + 'Request'));
        assert.ok(responseMessageTypes.includes(operation + 'Response'));
    }
});
