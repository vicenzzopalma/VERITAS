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

// Botões/lista enviados e opção tocada pela pessoa. Tabela separada para não
// mexer em Messages (o corpo legível continua em Messages.body).
@Table({ tableName: "MessageInteractions" })
class MessageInteraction extends Model<MessageInteraction> {
  // Mesmo id de Messages.id
  @PrimaryKey
  @AllowNull(false)
  @Column(DataType.STRING)
  id: string;

  @Index
  @Column
  ticketId: number;

  // "botoes" ou "lista" (enviada) e "resposta" (opção tocada)
  @Column
  tipo: string;

  // Só em "resposta": id e título da opção escolhida
  @Column(DataType.TEXT)
  opcaoId: string;

  @Column(DataType.TEXT)
  opcaoTitulo: string;

  // Só em "botoes"/"lista": opções oferecidas, em JSON [{id,titulo,descricao}]
  @Column(DataType.TEXT)
  dataJson: string;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;
}

export default MessageInteraction;
