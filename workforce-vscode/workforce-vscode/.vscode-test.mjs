import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defineConfig } from '@vscode/test-cli';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

let executable = process.env.VSCODE_TEST_EXECUTABLE;
if (!executable && process.platform === 'darwin') {
    executable = await downloadAndUnzipVSCode();
    if (!existsSync(executable)) executable = join(dirname(executable), 'Code');
}

const userData = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'wf-vsc-'));
process.on('exit', () => rmSync(userData, { force: true, recursive: true }));

export default defineConfig({
    launchArgs: [`--user-data-dir=${userData}`, '--disable-extensions'],
    files: 'out/test/**/*.test.js',
    useInstallation: executable ? { fromPath: executable } : undefined,
});
