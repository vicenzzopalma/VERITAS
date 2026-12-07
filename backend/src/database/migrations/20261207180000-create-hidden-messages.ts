import { QueryInterface, DataTypes } from "sequelize";

// Tabela de mensagens escondidas das telas (o server também cria via sync()).
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    const tables = (await queryInterface.showAllTables()) as any[];
    const names = tables.map(t => (typeof t === "string" ? t : t.tableName));
    if (names.includes("HiddenMessages")) return;

    await queryInterface.createTable("HiddenMessages", {
      id: {
        type: DataTypes.STRING,
        primaryKey: true,
        allowNull: false
      },
      ticketId: { type: DataTypes.INTEGER },
      reason: { type: DataTypes.STRING },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    });
    await queryInterface.addIndex("HiddenMessages", ["ticketId"]);
    await queryInterface.addIndex("HiddenMessages", ["reason"]);
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.dropTable("HiddenMessages");
  }
};
