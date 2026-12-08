import {
  Table,
  Column,
  CreatedAt,
  Model,
  PrimaryKey,
  AutoIncrement,
  AllowNull,
  DataType,
  Index
} from "sequelize-typescript";

// Registro de cada acesso ao link externo (página ou zip). Guarda o IP e o
// navegador de quem abriu; nunca o token.
@Table({ tableName: "SharedConversationAccesses", updatedAt: false })
class SharedConversationAccess extends Model<SharedConversationAccess> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @Index
  @AllowNull(false)
  @Column
  linkId: number;

  // "page" ou "zip"
  @Column(DataType.STRING(16))
  kind: string;

  @Column(DataType.STRING(64))
  ip: string;

  @Column(DataType.STRING(300))
  userAgent: string;

  @CreatedAt
  createdAt: Date;
}

export default SharedConversationAccess;
