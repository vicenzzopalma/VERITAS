import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  PrimaryKey,
  AllowNull,
  DataType,
  Index
} from "sequelize-typescript";

// Mensagem escondida de todas as telas por pedido do dono. A linha em Messages
// continua no banco (ack, deduplicação e reimportação seguem funcionando);
// as consultas das telas filtram por esta tabela. Reverter = apagar a linha aqui.
@Table({ tableName: "HiddenMessages" })
class HiddenMessage extends Model<HiddenMessage> {
  // Mesmo id de Messages.id
  @PrimaryKey
  @AllowNull(false)
  @Column(DataType.STRING)
  id: string;

  @Index
  @Column
  ticketId: number;

  // Identifica o pedido (ex.: "pedido-dono-20261207"), usado para reverter em lote
  @Index
  @Column
  reason: string;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;
}

export default HiddenMessage;
