import { QueryInterface, DataTypes } from "sequelize";

// Links externos de conversa (o server também cria via sync()). Idempotente.
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    const tables = (await queryInterface.showAllTables()) as any[];
    const names = tables.map(t => (typeof t === "string" ? t : t.tableName));
    if (names.includes("SharedConversationLinks")) return;

    await queryInterface.createTable("SharedConversationLinks", {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false
      },
      tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      contactId: { type: DataTypes.INTEGER, allowNull: false },
      whatsappId: { type: DataTypes.INTEGER, allowNull: false },
      ticketId: { type: DataTypes.INTEGER },
      createdBy: { type: DataTypes.INTEGER },
      createdByName: { type: DataTypes.STRING },
      expiresAt: { type: DataTypes.DATE },
      revokedAt: { type: DataTypes.DATE },
      revokedBy: { type: DataTypes.INTEGER },
      lastAccessAt: { type: DataTypes.DATE },
      accessCount: { type: DataTypes.INTEGER, defaultValue: 0 },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    });
    await queryInterface.addIndex("SharedConversationLinks", ["contactId"]);
    await queryInterface.addIndex("SharedConversationLinks", ["whatsappId"]);
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.dropTable("SharedConversationLinks");
  }
};
