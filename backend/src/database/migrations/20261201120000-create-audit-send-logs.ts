import { QueryInterface, DataTypes } from "sequelize";

module.exports = {
  up: async (queryInterface: QueryInterface) => {
    const tables = (await queryInterface.showAllTables()) as any[];
    const names = tables.map(t => (typeof t === "string" ? t : t.tableName));
    if (names.includes("AuditSendLogs")) return;

    await queryInterface.createTable("AuditSendLogs", {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false
      },
      userId: { type: DataTypes.INTEGER },
      userName: { type: DataTypes.STRING },
      userEmail: { type: DataTypes.STRING },
      userProfile: { type: DataTypes.STRING },
      whatsappId: { type: DataTypes.INTEGER },
      whatsappName: { type: DataTypes.STRING },
      ticketId: { type: DataTypes.INTEGER },
      contactId: { type: DataTypes.INTEGER },
      contactNumber: { type: DataTypes.STRING },
      messageId: { type: DataTypes.STRING },
      body: { type: DataTypes.TEXT },
      archivedState: { type: DataTypes.STRING },
      confirmedArchived: { type: DataTypes.BOOLEAN },
      status: { type: DataTypes.STRING },
      errorCode: { type: DataTypes.STRING },
      ip: { type: DataTypes.STRING },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    });
    await queryInterface.addIndex("AuditSendLogs", ["messageId"]);
    await queryInterface.addIndex("AuditSendLogs", ["ticketId"]);
    await queryInterface.addIndex("AuditSendLogs", ["userId"]);
  },

  down: (queryInterface: QueryInterface) => {
    return queryInterface.dropTable("AuditSendLogs");
  }
};
