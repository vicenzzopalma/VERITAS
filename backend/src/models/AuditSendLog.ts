import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  PrimaryKey,
  AutoIncrement,
  DataType,
  Index
} from "sequelize-typescript";

// Registro de cada tentativa de envio feita pela tela de Auditoria:
// quem, quando, por qual conexão, para qual conversa/contato e o resultado.
@Table({ tableName: "AuditSendLogs" })
class AuditSendLog extends Model<AuditSendLog> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @Index
  @Column
  userId: number;

  @Column
  userName: string;

  @Column
  userEmail: string;

  @Column
  userProfile: string;

  @Index
  @Column
  whatsappId: number;

  @Column
  whatsappName: string;

  @Index
  @Column
  ticketId: number;

  @Column
  contactId: number;

  @Column
  contactNumber: string;

  @Index
  @Column
  messageId: string;

  @Column(DataType.TEXT)
  body: string;

  @Column
  archivedState: string;

  @Column
  confirmedArchived: boolean;

  // sent | failed | blocked
  @Column
  status: string;

  @Column
  errorCode: string;

  @Column
  ip: string;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;
}

export default AuditSendLog;
