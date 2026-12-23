import {
  Table,
  Column,
  Model,
  PrimaryKey,
  AutoIncrement,
  AllowNull,
  DataType
} from "sequelize-typescript";

// Diário do painel do Esfera: uma linha por mensagem gravada (nova = true) ou alterada
// (nova = false) nas conexões de PAINEL_CONEXOES. Quem escreve são os gatilhos criados em
// helpers/painelDiario.ts. O `id` é o cursor: só cresce e nunca é reaproveitado, ao
// contrário de Messages.createdAt (hora do WhatsApp, que chega fora de ordem).
@Table({
  tableName: "PainelEventos",
  timestamps: false,
  indexes: [
    {
      name: "idx_painel_eventos_novas",
      fields: ["whatsappId", "nova", "fromMe", "id"]
    },
    {
      name: "idx_painel_eventos_hora",
      fields: ["whatsappId", "nova", "fromMe", "hora"]
    }
  ]
})
class PainelEvento extends Model<PainelEvento> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  // Messages.id
  @AllowNull(false)
  @Column
  mensagemId: string;

  @AllowNull(false)
  @Column
  whatsappId: number;

  @AllowNull(false)
  @Column
  nova: boolean;

  @AllowNull(false)
  @Column
  fromMe: boolean;

  // Cópia de Messages.createdAt, no formato gravado pelo SQLite
  @Column(DataType.STRING)
  hora: string;
}

export default PainelEvento;
