import { QueryInterface, DataTypes } from "sequelize";

// Acessos ao link externo de conversa (o server também cria via sync()). Idempotente.
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    const tables = (await queryInterface.showAllTables()) as any[];
    const names = tables.map(t => (typeof t === "string" ? t : t.tableName));
    if (names.includes("SharedConversationAccesses")) return;

    await queryInterface.createTable("SharedConversationAccesses", {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false
      },
      linkId: { type: DataTypes.INTEGER, allowNull: false },
      kind: { type: DataTypes.STRING(16) },
      ip: { type: DataTypes.STRING(64) },
      userAgent: { type: DataTypes.STRING(300) },
      createdAt: { type: DataTypes.DATE, allowNull: false }
    });
    await queryInterface.addIndex("SharedConversationAccesses", ["linkId"]);
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.dropTable("SharedConversationAccesses");
  }
};
