import { QueryInterface, DataTypes } from "sequelize";

// Tabelas do painel do Esfera (o server também cria via sync()). Idempotente.
// Os gatilhos do diário são criados na subida, só com PAINEL_CONEXOES preenchida.
module.exports = {
  up: async (queryInterface: QueryInterface) => {
    const tables = (await queryInterface.showAllTables()) as any[];
    const names = tables.map(t => (typeof t === "string" ? t : t.tableName));

    if (!names.includes("PainelEventos")) {
      await queryInterface.createTable("PainelEventos", {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        mensagemId: { type: DataTypes.STRING, allowNull: false },
        whatsappId: { type: DataTypes.INTEGER, allowNull: false },
        nova: { type: DataTypes.BOOLEAN, allowNull: false },
        fromMe: { type: DataTypes.BOOLEAN, allowNull: false },
        hora: { type: DataTypes.STRING }
      });
      await queryInterface.addIndex("PainelEventos", {
        name: "idx_painel_eventos_novas",
        fields: ["whatsappId", "nova", "fromMe", "id"]
      } as any);
      await queryInterface.addIndex("PainelEventos", {
        name: "idx_painel_eventos_hora",
        fields: ["whatsappId", "nova", "fromMe", "hora"]
      } as any);
    }

    if (!names.includes("PainelEnvios")) {
      await queryInterface.createTable("PainelEnvios", {
        chave: { type: DataTypes.STRING, primaryKey: true, allowNull: false },
        resumo: { type: DataTypes.STRING, allowNull: false },
        whatsappId: { type: DataTypes.INTEGER, allowNull: false },
        destino: { type: DataTypes.STRING, allowNull: false },
        tipo: { type: DataTypes.STRING, allowNull: false },
        autor: { type: DataTypes.STRING, allowNull: false },
        mensagemId: { type: DataTypes.STRING, allowNull: false },
        estado: { type: DataTypes.STRING, allowNull: false },
        createdAt: { type: DataTypes.DATE, allowNull: false },
        updatedAt: { type: DataTypes.DATE, allowNull: false }
      });
      await queryInterface.addIndex("PainelEnvios", ["mensagemId"]);
    }

    if (!names.includes("PainelConexoes")) {
      await queryInterface.createTable("PainelConexoes", {
        whatsappId: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          allowNull: false
        },
        aberta: {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: false
        },
        caiuEm: { type: DataTypes.DATE },
        codigoQueda: { type: DataTypes.INTEGER },
        voltouEm: { type: DataTypes.DATE },
        cargaDesde: { type: DataTypes.STRING }
      });
    }
  },

  down: async (queryInterface: QueryInterface) => {
    // Os gatilhos saem antes: gatilho apontando para tabela inexistente quebraria a
    // gravação de toda mensagem.
    if ((queryInterface.sequelize as any).getDialect() === "sqlite") {
      await queryInterface.sequelize.query(
        "DROP TRIGGER IF EXISTS painel_mensagem_nova"
      );
      await queryInterface.sequelize.query(
        "DROP TRIGGER IF EXISTS painel_mensagem_alterada"
      );
    }
    await queryInterface.dropTable("PainelConexoes");
    await queryInterface.dropTable("PainelEnvios");
    await queryInterface.dropTable("PainelEventos");
  }
};
