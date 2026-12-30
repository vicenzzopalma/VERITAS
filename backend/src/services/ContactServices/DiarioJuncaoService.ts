import fs from "fs";
import path from "path";
import { QueryTypes, Sequelize, Transaction } from "sequelize";

// Diário da junção de contatos: um arquivo por junção, com o estado anterior de cada registro
// gravado em disco ANTES de mexer nele. É o que permite desfazer (scripts/desfazerJuncaoLid).
// Guarda dados de contato: pasta 700 e arquivo 600, ao lado do banco e fora do Git.
//
// Os valores são literais do próprio SQLite (função quote), para voltarem idênticos.

type Id = number | string;
type Linha = Record<string, string>;

export type Entrada =
  | { t: "inicio"; em: string; origem: number; destino: number }
  | { t: "mover"; tabela: string; coluna: string; de: number; para: number; ids: Id[] }
  | { t: "apagar"; tabela: string; id: Id; linha: Linha }
  | { t: "antes"; tabela: string; id: Id; campos: Linha }
  | { t: "depois"; tabela: string; id: Id; campos: Linha };

export interface Diario {
  arquivo: string;
  gravar: (entrada: Entrada) => void;
}

export const pastaDiario = (sequelize: Sequelize): string =>
  process.env.VERITAS_LID_JUNTAR_DIR ||
  path.join(
    path.dirname(path.resolve((sequelize as any).options.storage || ".")),
    "juncoes-lid"
  );

let sequencia = 0;

export const abrirDiario = (
  sequelize: Sequelize,
  origem: number,
  destino: number
): Diario => {
  // quote() e a leitura de colunas são do SQLite. Sem diário fiel, não junta.
  if (sequelize.getDialect() !== "sqlite") {
    throw new Error("diário da junção só existe para SQLite");
  }
  const pasta = pastaDiario(sequelize);
  fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
  sequencia += 1;
  const nome = [
    Date.now(),
    String(sequencia).padStart(6, "0"),
    origem,
    destino
  ].join("-");
  const arquivo = path.join(pasta, `${nome}.jsonl`);
  const gravar = (entrada: Entrada): void => {
    const fd = fs.openSync(arquivo, "a", 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(entrada)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };
  gravar({ t: "inicio", em: new Date().toISOString(), origem, destino });
  return { arquivo, gravar };
};

const colunas = async (
  sequelize: Sequelize,
  tabela: string,
  transaction?: Transaction
): Promise<string[]> =>
  (
    (await sequelize.query(`SELECT name FROM pragma_table_info('${tabela}')`, {
      type: QueryTypes.SELECT,
      transaction
    })) as any[]
  ).map(c => c.name);

export const lerLinha = async (
  sequelize: Sequelize,
  tabela: string,
  id: Id,
  so?: string[],
  transaction?: Transaction
): Promise<Linha | null> => {
  const cols = so || (await colunas(sequelize, tabela, transaction));
  const [linha] = (await sequelize.query(
    `SELECT ${cols
      .map(c => `quote(\`${c}\`) AS \`${c}\``)
      .join(", ")} FROM \`${tabela}\` WHERE id = ${sequelize.escape(id as any)}`,
    { type: QueryTypes.SELECT, transaction }
  )) as any[];
  return linha || null;
};

export interface ResumoDesfazer {
  movidos: number;
  naoMovidos: number;
  recriados: number;
  camposRestaurados: number;
  // Mudaram depois da junção (ex.: mensagem nova): ficam como estão.
  camposMantidos: number;
}

export const lerDiario = (arquivo: string): Entrada[] =>
  fs
    .readFileSync(arquivo, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l, i, todas) => {
      try {
        return JSON.parse(l);
      } catch (err) {
        // Queda no meio da última gravação: aquele passo não chegou a ser feito.
        if (i === todas.length - 1) return null;
        throw err;
      }
    })
    .filter(Boolean);

// Refaz o caminho de trás para a frente. Só mexe no que continua como a junção deixou.
export const desfazerJuncao = async (
  sequelize: Sequelize,
  entradas: Entrada[],
  transaction: Transaction
): Promise<ResumoDesfazer> => {
  const r: ResumoDesfazer = {
    movidos: 0,
    naoMovidos: 0,
    recriados: 0,
    camposRestaurados: 0,
    camposMantidos: 0
  };
  const executar = async (sql: string): Promise<number> => {
    await sequelize.query(sql, { transaction });
    const [{ n }] = (await sequelize.query("SELECT changes() AS n", {
      type: QueryTypes.SELECT,
      transaction
    })) as any[];
    return Number(n);
  };
  const igual = (id: Id) => `id = ${sequelize.escape(id as any)}`;
  let depois: Extract<Entrada, { t: "depois" }> | null = null;

  for (const e of [...entradas].reverse()) {
    if (e.t === "depois") {
      depois = e;
    } else if (e.t === "antes") {
      const posterior: Linha | null =
        depois && depois.tabela === e.tabela && depois.id === e.id
          ? depois.campos
          : null;
      depois = null;
      const atual = await lerLinha(
        sequelize,
        e.tabela,
        e.id,
        Object.keys(e.campos),
        transaction
      );
      const mudar = Object.keys(e.campos).filter(
        c => atual && atual[c] !== e.campos[c]
      );
      const voltar = mudar.filter(
        c => !posterior || (atual as Linha)[c] === posterior[c]
      );
      r.camposMantidos += mudar.length - voltar.length;
      if (voltar.length) {
        await executar(
          `UPDATE \`${e.tabela}\` SET ${voltar
            .map(c => `\`${c}\` = ${e.campos[c]}`)
            .join(", ")} WHERE ${igual(e.id)}`
        );
        r.camposRestaurados += voltar.length;
      }
    } else if (e.t === "apagar") {
      if (!(await lerLinha(sequelize, e.tabela, e.id, ["id"], transaction))) {
        const cols = Object.keys(e.linha);
        r.recriados += await executar(
          `INSERT INTO \`${e.tabela}\` (${cols
            .map(c => `\`${c}\``)
            .join(", ")}) VALUES (${cols.map(c => e.linha[c]).join(", ")})`
        );
      }
    } else if (e.t === "mover") {
      const n = await executar(
        `UPDATE \`${e.tabela}\` SET \`${e.coluna}\` = ${Number(e.de)}
         WHERE \`${e.coluna}\` = ${Number(e.para)}
           AND id IN (${e.ids.map(i => sequelize.escape(i as any)).join(", ")})`
      );
      r.movidos += n;
      r.naoMovidos += e.ids.length - n;
    }
  }
  return r;
};
