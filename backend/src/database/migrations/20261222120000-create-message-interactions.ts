import { QueryInterface, DataTypes } from "sequelize";

// Botões/lista enviados e opção tocada (o server também cria via sync()). Idempotente.
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    const tables = (await queryInterface.showAllTables()) as any[];
    const names = tables.map(t => (typeof t === "string" ? t : t.tableName));
    if (names.includes("MessageInteractions")) return;

    await queryInterface.createTable("MessageInteractions", {
      id: {
        type: DataTypes.STRING,
        primaryKey: true,
        allowNull: false
      },
      ticketId: { type: DataTypes.INTEGER },
      tipo: { type: DataTypes.STRING },
      opcaoId: { type: DataTypes.TEXT },
      opcaoTitulo: { type: DataTypes.TEXT },
      dataJson: { type: DataTypes.TEXT },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    });
    await queryInterface.addIndex("MessageInteractions", ["ticketId"]);
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.dropTable("MessageInteractions");
  }
};
