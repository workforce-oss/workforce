const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { checkoutBranch, commitAndPush } = require('../src/git.ts');

test('commits on the requested branch, pushes to a local remote, and checks it out again', async t => {
    const root = await mkdtemp(join(tmpdir(), 'wf-git-'));
    const previous = process.env.WORKSPACE_ROOT;
    process.env.WORKSPACE_ROOT = root;
    t.after(async () => {
        if (previous === undefined) delete process.env.WORKSPACE_ROOT;
        else process.env.WORKSPACE_ROOT = previous;
        await rm(root, { recursive: true, force: true });
    });
    const repo = join(root, 'sample');
    const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['init', '-q', '--bare', join(root, 'remote.git')]);
    git('config', 'user.name', 'Workforce Test');
    git('config', 'user.email', 'test@example.com');
    git('config', 'commit.gpgsign', 'false');
    git('commit', '--allow-empty', '-m', 'Initial');
    const initial = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', join(root, 'remote.git'));
    await writeFile(join(repo, 'summary.txt'), 'Approved');
    const message = 'Review "meeting notes"';
    const branch = await commitAndPush({ repoName: 'sample', branchName: 'notes', message });
    assert.equal(git('log', '-1', '--format=%s'), message);
    git('checkout', '-q', 'main');
    assert.equal(git('rev-parse', 'HEAD'), initial);
    await checkoutBranch({ repoName: 'sample', branchName: branch });
    assert.equal(git('branch', '--show-current'), branch);
});
