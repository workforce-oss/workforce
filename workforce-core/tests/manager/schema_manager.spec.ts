import { expect } from "chai";
import { randomUUID } from "crypto";
import { Sequelize } from "sequelize-typescript";
import { GitCheckRunDb } from "../../src/git/db.git_check_run.js";
import { GitRepositoryDb } from "../../src/git/db.git_repository.js";
import { SchemaManager } from "../../src/manager/schema_manager.js";
import { createOrg, newDb } from "../helpers/db.js";

describe("SchemaManager", () => {
    let sequelize: Sequelize;

    beforeEach(() => {
        sequelize = new Sequelize("sqlite::memory:", { logging: false });
    });

    afterEach(async () => {
        await sequelize.close();
    });

    it("renames skills to tags and keeps their data", async () => {
        await sequelize.query(`CREATE TABLE "skills" ("id" TEXT PRIMARY KEY, "name" TEXT)`);
        await sequelize.query(`CREATE TABLE "workers" ("id" TEXT PRIMARY KEY, "skills" JSON)`);
        await sequelize.query(`CREATE TABLE "tasks" ("id" TEXT PRIMARY KEY, "requiredSkills" JSON)`);
        await sequelize.query(`INSERT INTO "skills" VALUES ('1', 'research')`);
        await sequelize.query(`INSERT INTO "workers" VALUES ('w', '["research"]')`);
        await sequelize.query(`INSERT INTO "tasks" VALUES ('t', '["research"]')`);

        await SchemaManager.upgrade(sequelize);
        // A second start changes nothing.
        await SchemaManager.upgrade(sequelize);

        const [tags] = await sequelize.query(`SELECT "name" FROM "tags"`);
        const [workers] = await sequelize.query(`SELECT "tags" FROM "workers"`);
        const [tasks] = await sequelize.query(`SELECT "tags" FROM "tasks"`);
        expect(tags).to.deep.equal([{ name: "research" }]);
        expect(workers).to.deep.equal([{ tags: '["research"]' }]);
        expect(tasks).to.deep.equal([{ tags: '["research"]' }]);
        expect(await sequelize.getQueryInterface().showAllTables()).to.not.include("skills");
    });

    it("gives machines and check runs tags in place of build profiles", async () => {
        await sequelize.query(`CREATE TABLE "coding_agents" ("id" TEXT PRIMARY KEY, "name" TEXT)`);
        await sequelize.query(`CREATE TABLE "coding_agent_repositories" ("id" TEXT PRIMARY KEY, "repository" TEXT, "buildProfiles" JSON NOT NULL)`);
        await sequelize.query(`CREATE TABLE "git_check_runs" ("id" TEXT PRIMARY KEY, "job" TEXT, "profile" TEXT)`);
        await sequelize.query(`INSERT INTO "coding_agents" VALUES ('m', 'Laptop')`);
        await sequelize.query(`INSERT INTO "coding_agent_repositories" VALUES ('r', 'github.com/acme/app', '["test"]')`);
        await sequelize.query(`INSERT INTO "git_check_runs" VALUES ('job', 'build', 'app'), ('broken', 'ci.yaml', NULL)`);

        await SchemaManager.upgrade(sequelize);
        await SchemaManager.upgrade(sequelize);

        const [agents] = await sequelize.query(`SELECT * FROM "coding_agents"`);
        const [repositories] = await sequelize.query(`SELECT * FROM "coding_agent_repositories"`);
        const [runs] = await sequelize.query(`SELECT * FROM "git_check_runs" ORDER BY "id"`);
        expect(agents).to.deep.equal([{ id: "m", name: "Laptop", tags: null }]);
        expect(repositories).to.deep.equal([{ id: "r", repository: "github.com/acme/app" }]);
        // A run of a job can run again; the run that reported a broken ci.yaml can't.
        expect(runs).to.deep.equal([{ id: "broken", job: "ci.yaml", tags: null }, { id: "job", job: "build", tags: '"[]"' }]);
    });

    it("reads an upgraded run of a job back with no tags", async () => {
        await sequelize.close();
        sequelize = newDb();
        await sequelize.sync({ force: true });
        const orgId = randomUUID();
        await createOrg(orgId);
        const repository = await GitRepositoryDb.create({ orgId, name: "app", defaultBranch: "main" });
        const run = await GitCheckRunDb.create({ orgId, repositoryId: repository.id, job: "build", trigger: "push", branch: "main", commit: "a".repeat(40), status: "passed", timeoutMinutes: 30 });
        await sequelize.query(`ALTER TABLE "git_check_runs" ADD COLUMN "profile" TEXT`);
        await sequelize.query(`UPDATE "git_check_runs" SET "profile" = 'app', "tags" = NULL`);

        await SchemaManager.upgrade(sequelize);

        await run.reload();
        expect(run.tagList()).to.deep.equal([]);
        expect(run.toModel().tags).to.deep.equal([]);
    });

    it("leaves a new database alone", async () => {
        await SchemaManager.upgrade(sequelize);
        expect(await sequelize.getQueryInterface().showAllTables()).to.deep.equal([]);
    });
});
