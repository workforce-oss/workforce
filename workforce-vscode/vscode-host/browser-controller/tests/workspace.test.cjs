const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openWorkspace } = require('../src');
test('opens the configured workspace on the local VS Code server', async () => {
    let address;
    const page = { setViewport() {}, goto(url) { address = url; } };
    assert.equal(await openWorkspace({ newPage: async () => page }, '/workspaces/sample'), page);
    assert.equal(address, 'http://localhost:3000/workspaces/sample');
});
