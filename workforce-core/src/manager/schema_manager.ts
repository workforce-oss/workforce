import { DataTypes, QueryInterface } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { Logger } from "../logging/logger.js";

/**
 * Brings an existing database up to the current models. sync() only creates
 * missing tables, so a renamed table or column needs an upgrade here. Each
 * upgrade checks first and changes nothing when it's done, so they all run
 * on every start, before sync().
 */
export class SchemaManager {
    private static logger = Logger.getInstance("SchemaManager");

    static async upgrade(sequelize: Sequelize): Promise<void> {
        const queryInterface = sequelize.getQueryInterface();
        // Skills became tags.
        await this.renameTable(queryInterface, "skills", "tags");
        await this.renameColumn(queryInterface, "workers", "skills", "tags");
        await this.renameColumn(queryInterface, "tasks", "requiredSkills", "tags");
        // Check jobs came into repositories: machines have tags, not build profiles.
        await this.addColumn(queryInterface, "coding_agents", "tags");
        await this.dropColumn(queryInterface, "coding_agent_repositories", "buildProfiles");
        await this.addColumn(queryInterface, "git_check_runs", "tags");
        if (await this.hasColumn(queryInterface, "git_check_runs", "profile")) {
            // A run of a job had a profile; it needs no tags. A run without one reported a broken ci.yaml.
            // The column holds what jsonStringify wrote, as JSON: the list as a JSON string.
            const q = (name: string) => queryInterface.quoteIdentifier(name);
            await queryInterface.sequelize.query(`UPDATE ${q("git_check_runs")} SET ${q("tags")} = '"[]"' WHERE ${q("profile")} IS NOT NULL AND ${q("tags")} IS NULL`);
            await this.dropColumn(queryInterface, "git_check_runs", "profile");
        }
    }

    // Adds a nullable JSON column to a table that has none by that name.
    private static async addColumn(queryInterface: QueryInterface, table: string, column: string): Promise<void> {
        const tables = await this.tables(queryInterface);
        if (!tables.includes(table) || await this.hasColumn(queryInterface, table, column)) {
            return;
        }
        await queryInterface.addColumn(table, column, {
            type: DataTypes.JSON,
            allowNull: true,
        });
        this.logger.info(`addColumn() table=${table} column=${column}`);
    }

    private static async dropColumn(queryInterface: QueryInterface, table: string, column: string): Promise<void> {
        if (!(await this.hasColumn(queryInterface, table, column))) {
            return;
        }
        // Both SQLite and PostgreSQL drop a column in place.
        await queryInterface.sequelize.query(`ALTER TABLE ${queryInterface.quoteIdentifier(table)} DROP COLUMN ${queryInterface.quoteIdentifier(column)}`);
        this.logger.info(`dropColumn() table=${table} column=${column}`);
    }

    private static async renameTable(queryInterface: QueryInterface, from: string, to: string): Promise<void> {
        const tables = await this.tables(queryInterface);
        if (!tables.includes(from) || tables.includes(to)) {
            return;
        }
        await queryInterface.renameTable(from, to);
        this.logger.info(`renameTable() from=${from} to=${to}`);
    }

    private static async renameColumn(queryInterface: QueryInterface, table: string, from: string, to: string): Promise<void> {
        const tables = await this.tables(queryInterface);
        if (!tables.includes(table)) {
            return;
        }
        const columns = await queryInterface.describeTable(table);
        if (!(from in columns) || to in columns) {
            return;
        }
        // Both SQLite and PostgreSQL rename a column in place, keeping its data.
        await queryInterface.sequelize.query(`ALTER TABLE ${queryInterface.quoteIdentifier(table)} RENAME COLUMN ${queryInterface.quoteIdentifier(from)} TO ${queryInterface.quoteIdentifier(to)}`);
        this.logger.info(`renameColumn() table=${table} from=${from} to=${to}`);
    }

    private static async hasColumn(queryInterface: QueryInterface, table: string, column: string): Promise<boolean> {
        const tables = await this.tables(queryInterface);
        if (!tables.includes(table)) {
            return false;
        }
        const columns = await queryInterface.describeTable(table);
        return column in columns;
    }

    private static async tables(queryInterface: QueryInterface): Promise<string[]> {
        const tables = await queryInterface.showAllTables() as (string | { tableName: string })[];
        return tables.map((table) => typeof table === "string" ? table : table.tableName);
    }
}
