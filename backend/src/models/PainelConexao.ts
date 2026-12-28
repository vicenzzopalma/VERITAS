import {
  Table,
  Column,
  Model,
  PrimaryKey,
  AllowNull,
  Default
} from "sequelize-typescript";

// Última queda e última volta de cada conexão do painel do Esfera (sobrevive a reinício).
@Table({ tableName: "PainelConexoes", timestamps: false })
class PainelConexao extends Model<PainelConexao> {
  @PrimaryKey
  @AllowNull(false)
  @Column
  whatsappId: number;

  @Default(false)
  @AllowNull(false)
  @Column
  aberta: boolean;

  @Column
  caiuEm: Date;

  @Column
  codigoQueda: number;

  @Column
  voltouEm: Date;

  // PAINEL_DESDE da última carga do diário; nulo = ainda não carregada
  @Column
  cargaDesde: string;
}

export default PainelConexao;
