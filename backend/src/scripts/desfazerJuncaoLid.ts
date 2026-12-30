import fs from "fs";
import path from "path";
import { Transaction } from "sequelize";
import sequelize from "../database";
import {
  desfazerJuncao,
  lerDiario,
  pastaDiario,
  ResumoDesfazer
} from "../services/ContactServices/DiarioJuncaoService";

// Desfaz junções de contato feitas com VERITAS_LID_JUNTAR=1, da mais nova para a mais antiga.
// Antes: desligue VERITAS_LID_JUNTAR e reinicie, senão a próxima mensagem junta de novo.
//
//   npx ts-node --transpile-only src/scripts/desfazerJuncaoLid.ts            (só simula, todas)
//   npx ts-node --transpile-only src/scripts/desfazerJuncaoLid.ts --aplicar
//   ... --aplicar 1767000000000-000001-20-10.jsonl                           (só essa)
//
// Cada junção é uma transação: ou volta inteira ou não muda nada.

class SoSimulacao extends Error {}

const desfazerUm = async (
  arquivo: string,
  aplicar: boolean
): Promise<ResumoDesfazer> => {
  let resumo: ResumoDesfazer | undefined;
  try {
    await sequelize.transaction(
      // IMMEDIATE: com o backend gravando ao lado, espera a vez em vez de perder a leitura.
      { type: Transaction.TYPES.IMMEDIATE },
      async transaction => {
        await sequelize.query("PRAGMA busy_timeout = 15000", { transaction });
        resumo = await desfazerJuncao(
          sequelize as any,
          lerDiario(arquivo),
          transaction
        );
        if (!aplicar) throw new SoSimulacao();
      }
    );
  } catch (err) {
    if (!(err instanceof SoSimulacao)) throw err;
  }
  return resumo as ResumoDesfazer;
};

const tentar = async (
  arquivo: string,
  aplicar: boolean,
  restam = 20
): Promise<ResumoDesfazer> => {
  try {
    return await desfazerUm(arquivo, aplicar);
  } catch (err) {
    if (!restam || !/SQLITE_BUSY/.test((err as Error)?.message)) throw err;
    await new Promise(r => setTimeout(r, 500));
    return tentar(arquivo, aplicar, restam - 1);
  }
};

export const desfazerArquivos = async (
  pasta: string,
  aplicar: boolean,
  escolhidos: string[] = []
): Promise<Record<string, number>> => {
  const total: Record<string, number> = { juncoes: 0, falhas: 0 };
  const arquivos = fs
    .readdirSync(pasta)
    .filter(a => a.endsWith(".jsonl"))
    .filter(a => !escolhidos.length || escolhidos.includes(a))
    .sort()
    .reverse();

  for (const arquivo of arquivos) {
    const completo = path.join(pasta, arquivo);
    try {
      const r = await tentar(completo, aplicar);
      Object.entries(r).forEach(([k, v]) => {
        total[k] = (total[k] || 0) + v;
      });
      total.juncoes += 1;
      // Fora da lista, para não desfazer duas vezes.
      if (aplicar) fs.renameSync(completo, `${completo}.desfeita`);
    } catch (err) {
      total.falhas += 1;
      console.error(arquivo, (err as Error)?.message);
    }
  }
  return total;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const aplicar = args.includes("--aplicar");
  desfazerArquivos(
    pastaDiario(sequelize as any),
    aplicar,
    args.filter(a => !a.startsWith("--")).map(a => path.basename(a))
  )
    .then(total => {
      console.log(aplicar ? "aplicado" : "simulação", JSON.stringify(total));
      process.exit(total.falhas ? 1 : 0);
    })
    .catch(err => {
      console.error(err?.message);
      process.exit(1);
    });
}
