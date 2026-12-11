import { expect } from "chai";
import { GitCiConfig } from "../../src/git/ci_config.js";

describe("ci.yaml", () => {
    it("reads jobs with their triggers, profiles and timeouts", () => {
        const jobs = GitCiConfig.parse(`jobs:
  build:
    on: [pull_request]
    profile: workforce
  deploy:
    on:
      push: [v2]
    profile: deploy-personal
    timeout_minutes: 45
  both:
    on:
      pull_request: [main, "release/*"]
      push: main
    profile: app
`);
        expect(jobs).to.deep.equal([
            { name: "build", profile: "workforce", timeoutMinutes: 30, pullRequest: ["*"] },
            { name: "deploy", profile: "deploy-personal", timeoutMinutes: 45, push: ["v2"] },
            { name: "both", profile: "app", timeoutMinutes: 30, pullRequest: ["main", "release/*"], push: ["main"] },
        ]);
    });

    it("picks the jobs a push to a branch, or a pull request into one, starts", () => {
        const jobs = GitCiConfig.parse("jobs:\n  a:\n    on: [pull_request]\n    profile: p\n  b:\n    on:\n      push: [\"release/*\"]\n      pull_request: [main]\n    profile: p\n");
        expect(GitCiConfig.jobsFor(jobs, "pull_request", "dev").map((job) => job.name)).to.deep.equal(["a"]);
        expect(GitCiConfig.jobsFor(jobs, "pull_request", "main").map((job) => job.name)).to.deep.equal(["a", "b"]);
        expect(GitCiConfig.jobsFor(jobs, "push", "release/1.2").map((job) => job.name)).to.deep.equal(["b"]);
        expect(GitCiConfig.jobsFor(jobs, "push", "main")).to.deep.equal([]);
    });

    it("picks the required jobs of pull requests into a branch", () => {
        const jobs = GitCiConfig.parse("jobs:\n  build:\n    on: [pull_request]\n    profile: p\n    required: true\n  lint:\n    on: [pull_request]\n    profile: p\n  release:\n    on:\n      pull_request: [main]\n    profile: p\n    required: true\n");
        expect(jobs[0]).to.deep.equal({ name: "build", profile: "p", timeoutMinutes: 30, pullRequest: ["*"], required: true });
        expect(GitCiConfig.requiredFor(jobs, "dev").map((job) => job.name)).to.deep.equal(["build"]);
        expect(GitCiConfig.requiredFor(jobs, "main").map((job) => job.name)).to.deep.equal(["build", "release"]);
    });

    it("matches * as anything, and nothing else as a pattern", () => {
        expect(GitCiConfig.matches("release/*", "release/a/b")).to.equal(true);
        expect(GitCiConfig.matches("v2", "v2")).to.equal(true);
        expect(GitCiConfig.matches("v.", "v2")).to.equal(false);
        expect(GitCiConfig.matches("main", "main2")).to.equal(false);
    });

    it("says what's wrong with a file it can't use", () => {
        const problems: [string, string][] = [
            ["jobs: [", "isn't valid YAML"],
            ["build: {}", "needs a jobs map"],
            ["jobs:\n  build:\n    on: [pull_request]\n", "needs the name of a build profile"],
            ["jobs:\n  build:\n    on: [pull_request]\n    profile: \"rm -rf /\"\n", "needs the name of a build profile"],
            ["jobs:\n  build:\n    profile: p\n", "needs on"],
            ["jobs:\n  build:\n    on: [push]\n    profile: p\n", "push: [branches]"],
            ["jobs:\n  build:\n    on:\n      push: []\n    profile: p\n", "takes a list of branches"],
            ["jobs:\n  build:\n    on:\n      tag: [v1]\n    profile: p\n", "no trigger tag"],
            ["jobs:\n  build:\n    on: [pull_request]\n    profile: p\n    timeout_minutes: 500\n", "timeout_minutes"],
            ["jobs:\n  build:\n    on:\n      push: [main]\n    profile: p\n    required: true\n", "only a pull_request job can be required"],
            ["jobs:\n  build:\n    on: [pull_request]\n    profile: p\n    required: yes please\n", "required is true or false"],
            ["jobs:\n  \"bad name\":\n    on: [pull_request]\n    profile: p\n", "name it with letters"],
        ];
        for (const [text, message] of problems) {
            expect(() => GitCiConfig.parse(text), text).to.throw(message);
        }
    });
});
