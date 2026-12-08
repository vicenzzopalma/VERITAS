import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  PrimaryKey,
  AutoIncrement,
  AllowNull,
  DataType,
  Index,
  Unique
} from "sequelize-typescript";

// Link externo (somente leitura) de UMA conversa: contato + conexão.
// O token nunca é guardado; só o sha256 dele (tokenHash).
@Table({ tableName: "SharedConversationLinks" })
class SharedConversationLink extends Model<SharedConversationLink> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @Unique
  @AllowNull(false)
  @Column(DataType.STRING(64))
  tokenHash: string;

  @Index
  @AllowNull(false)
  @Column
  contactId: number;

  @Index
  @AllowNull(false)
  @Column
  whatsappId: number;

  // Ticket a partir do qual o link foi gerado (referência; o link cobre todos
  // os tickets do contato nessa conexão)
  @Column
  ticketId: number;

  @Column
  createdBy: number;

  @Column(DataType.STRING)
  createdByName: string;

  @Column(DataType.DATE)
  expiresAt: Date | null;

  @Column(DataType.DATE)
  revokedAt: Date | null;

  @Column
  revokedBy: number;

  @Column(DataType.DATE)
  lastAccessAt: Date | null;

  @Column({ type: DataType.INTEGER, defaultValue: 0 })
  accessCount: number;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;
}

export default SharedConversationLink;
