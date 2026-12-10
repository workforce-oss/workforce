import { expect } from "chai";
import { realpathSync } from "fs";
import { join } from "path";
import { claudeModelAliases } from "workforce-core/model";
import { ProviderHelper } from "../src/provider.js";
import { installFakeProviders } from "./helpers/fixtures.js";

describe("ProviderHelper", () => {
    describe("modelArgs", () => {
        it("passes a model id or alias as one argument", () => {
            expect(ProviderHelper.modelArgs(undefined)).to.deep.equal([]);
            expect(ProviderHelper.modelArgs(null)).to.deep.equal([]);
            expect(ProviderHelper.modelArgs("gpt-5.1-codex")).to.deep.equal(["--model", "gpt-5.1-codex"]);
            expect(ProviderHelper.modelArgs("claude-opus-4[1m]")).to.deep.equal(["--model", "claude-opus-4[1m]"]);
        });

        it("rejects values that could be read as flags or are not model ids", () => {
            for (const model of ["--another-flag", "-m", "", "a b", "model;rm", "x".repeat(201), 42]) {
                expect(() => ProviderHelper.modelArgs(model), String(model)).to.throw(/valid model/);
            }
        });
    });

    describe("modelOptions", () => {
        it("offers Claude Code's documented aliases, each passed through unchanged", async () => {
            const path = process.env.PATH;
            process.env.PATH = "";
            try {
                const options = await ProviderHelper.modelOptions();
                expect(options.codex).to.deep.equal([]);
                expect(options.claude).to.deep.equal([...claudeModelAliases]);
            } finally {
                process.env.PATH = path;
            }
            for (const alias of claudeModelAliases) {
                expect(ProviderHelper.modelArgs(alias)).to.deep.equal(["--model", alias]);
            }
        });
    });

    describe("subscriptions", () => {
        it("lists the subscriptions whose CLI is on PATH", async function () {
            if (process.platform === "win32") {
                this.skip();
            }
            const path = process.env.PATH;
            process.env.PATH = "";
            try {
                expect(ProviderHelper.subscriptions()).to.deep.equal([]);
            } finally {
                process.env.PATH = path;
            }
            const fake = await installFakeProviders();
            try {
                process.env.PATH = fake.dir;
                expect(ProviderHelper.subscriptions()).to.deep.equal(["openai", "anthropic"]);
            } finally {
                await fake.restore();
            }
        });
    });

    describe("command", () => {
        it("rejects programs other than the providers", () => {
            expect(() => ProviderHelper.command("bash")).to.throw(/Choose/);
            expect(() => ProviderHelper.command("../codex")).to.throw(/Choose/);
        });

        it("resolves the provider from PATH without a shell", async function () {
            if (process.platform === "win32") {
                this.skip();
            }
            const fake = await installFakeProviders();
            try {
                const command = ProviderHelper.command("codex");
                expect(realpathSync(command.file)).to.equal(realpathSync(join(fake.dir, "codex")));
                expect(command.args).to.deep.equal([]);
            } finally {
                await fake.restore();
            }
        });

        it("ignores relative PATH entries", () => {
            const path = process.env.PATH;
            process.env.PATH = ".";
            try {
                expect(() => ProviderHelper.command("codex")).to.throw(/Install codex/);
            } finally {
                process.env.PATH = path;
            }
        });
    });
});
