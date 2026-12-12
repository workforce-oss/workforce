import { QueryInterface } from "sequelize";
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

    private static async tables(queryInterface: QueryInterface): Promise<string[]> {
        const tables = await queryInterface.showAllTables() as (string | { tableName: string })[];
        return tables.map((table) => typeof table === "string" ? table : table.tableName);
    }
}
