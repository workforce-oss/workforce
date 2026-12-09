import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { Auth } from '../auth/auth';

suite('Workforce extension', () => {
    test('activates and resumes with an empty task history', async () => {
        const extension = vscode.extensions.getExtension('workforce-oss.workforce-vscode');
        assert.ok(extension);
        await extension.activate();
        assert.ok(extension.isActive);
        const commands = await vscode.commands.getCommands(true);
        assert.ok(commands.includes('workforce.logout'));
        assert.ok(commands.includes('workforce.resume'));
        await vscode.commands.executeCommand('workforce.resume');
    });

    test('exchanges an encoded authorization code with PKCE and clears the saved session on logout', async () => {
        const previousFetch = globalThis.fetch;
        const previousAuth = Auth.instance;
        const secrets = new Map<string, string>();
        const context = {
            extension: { id: 'workforce-oss.workforce-vscode' },
            secrets: {
                store: async (key: string, value: string) => { secrets.set(key, value); },
                delete: async (key: string) => { secrets.delete(key); },
            }
        } as unknown as vscode.ExtensionContext;
        const issuer = 'https://issuer.example';
        const channel = vscode.window.createOutputChannel('Workforce sign-in test');
        let challenge: string | null = null;
        try {
            Auth.instance = undefined;
            Auth.init(issuer, 'workforce-ui', context);
            globalThis.fetch = async (url, options) => {
                if (String(url) === issuer + '/.well-known/openid-configuration') {
                    return Response.json({ authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token' });
                }
                assert.equal(String(url), issuer + '/token');
                const form = new URLSearchParams(String(options?.body));
                assert.equal(form.get('code'), 'abc+/=');
                assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), challenge);
                return Response.json({ access_token: 'test-access', token_type: 'Bearer', expires_in: 3600 });
            };
            const authorize = new URL(await Auth.GetAuthUrl());
            challenge = authorize.searchParams.get('code_challenge');
            const callback = new URL(authorize.searchParams.get('redirect_uri')!);
            callback.searchParams.set('code', 'abc+/=');
            callback.searchParams.set('state', authorize.searchParams.get('state')!);
            await Auth.instance!.handleRedirect(callback.toString(), channel);
            assert.equal(JSON.parse(secrets.get('session')!).auth.accessToken, 'test-access');
            await Auth.logout();
            assert.equal(secrets.has('session'), false);
        } finally {
            Auth.instance = previousAuth;
            globalThis.fetch = previousFetch;
            channel.dispose();
        }
    });
});
