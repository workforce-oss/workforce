import { expect } from "chai";
import { Sequelize } from "sequelize-typescript";
import { SchemaManager } from "../../src/manager/schema_manager.js";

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

    it("leaves a new database alone", async () => {
        await SchemaManager.upgrade(sequelize);
        expect(await sequelize.getQueryInterface().showAllTables()).to.deep.equal([]);
    });
});
