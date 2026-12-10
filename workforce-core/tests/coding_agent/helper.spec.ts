import { expect } from "chai";
import { CodingAgentHelper } from "../../src/coding_agent/helper.js";

describe("Coding agent helper", () => {
    describe("normalizeRepository", () => {
        // The same cases as workforce-agent's Repositories.normalize, which must agree with it.
        const cases: [string, string | undefined][] = [
            ["https://github.com/acme/app.git", "github.com/acme/app"],
            ["https://user:token@GitHub.com/acme/app/", "github.com/acme/app"],
            ["git@github.com:acme/app.git", "github.com/acme/app"],
            ["ssh://git@github.com:22/acme/app", "github.com/acme/app"],
            ["github.com/acme/app", "github.com/acme/app"],
            ["https://gitlab.com/group/sub/app.git", "gitlab.com/group/sub/app"],
            ["https://github.com/acme", undefined],
            ["file:///tmp/app", undefined],
            ["/tmp/app", undefined],
            ["https://github.com/acme/../app", undefined],
            ["https://github.com/acme/app?x=1", undefined],
            ["", undefined],
        ];
        for (const [url, expected] of cases) {
            it(`reads ${url || "an empty URL"} as ${expected ?? "nothing"}`, () => {
                expect(CodingAgentHelper.normalizeRepository(url)).to.equal(expected);
            });
        }
    });
});
