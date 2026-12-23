import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  PrimaryKey,
  AllowNull,
  Index
} from "sequelize-typescript";

export type EstadoEnvio = "enviando" | "enviado" | "falhou" | "incerto";

// Pedidos de envio do painel do Esfera: idempotência pela chave e autor de cada mensagem.
@Table({ tableName: "PainelEnvios" })
class PainelEnvio extends Model<PainelEnvio> {
  @PrimaryKey
  @AllowNull(false)
  @Column
  chave: string;

  // Resumo do pedido: a mesma chave com outro conteúdo é recusada
  @AllowNull(false)
  @Column
  resumo: string;

  @AllowNull(false)
  @Column
  whatsappId: number;

  @AllowNull(false)
  @Column
  destino: string;

  @AllowNull(false)
  @Column
  tipo: string;

  @AllowNull(false)
  @Column
  autor: string;

  // Id do WhatsApp, escolhido antes do envio
  @Index
  @AllowNull(false)
  @Column
  mensagemId: string;

  @AllowNull(false)
  @Column
  estado: string;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;
}

export default PainelEnvio;
