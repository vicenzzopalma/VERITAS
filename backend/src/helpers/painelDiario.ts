import sequelize from "../database";
import PainelConexao from "../models/PainelConexao";
import { logger } from "../utils/logger";
import { conexoesPainel } from "./painelConexoes";

// Diário de mensagens do painel do Esfera (ver models/PainelEvento.ts).
//
// Por que gatilho no SQLite: a linha do diário entra na mesma transação da mensagem, então
// não existe "gravou a mensagem e caiu antes do aviso", e todo caminho de gravação conta
// (tempo real, fila offline, recuperação de histórico, ack).
//
// Com PAINEL_CONEXOES vazia (padrão) os gatilhos não existem e nada muda na gravação.

let pronto = false;

export const diarioPronto = (): boolean => pronto;

const conexaoDoTicket =
  "(SELECT whatsappId FROM Tickets WHERE id = NEW.ticketId)";

const gravar = (nova: 0 | 1): string => `
  INSERT INTO PainelEventos (mensagemId, whatsappId, nova, fromMe, hora)
  VALUES (NEW.id, ${conexaoDoTicket}, ${nova}, COALESCE(NEW.fromMe, 0), NEW.createdAt);`;

const CAMPOS = ["ack", "body", "mediaUrl", "mediaType", "isDeleted", "ticketId"];

const CARGA_MAXIMA_MS = 31 * 24 * 60 * 60 * 1000;

// Carga inicial: mensagens gravadas desde PAINEL_DESDE (ISO com fuso) entram no diário uma
// vez por conexão. Roda antes de o servidor abrir, então nenhuma mensagem é gravada entre a
// criação dos gatilhos e a carga. A leitura vai pelo índice de Messages.createdAt e nunca
// passa de 31 dias, para uma data errada não segurar a subida.
const carregarInicio = async (conexoes: number[]): Promise<void> => {
  const desde = (process.env.PAINEL_DESDE || "").trim();
  // Conexão que saiu da lista perde a marca: se voltar, o período fora é recuperado.
  await sequelize.query(
    "UPDATE PainelConexoes SET cargaDesde = NULL WHERE whatsappId NOT IN (:conexoes)",
    { replacements: { conexoes } }
  );
  if (!desde) return;
  const inicio = /T.*(Z|[+-]\d{2}:\d{2})$/.test(desde)
    ? Date.parse(desde)
    : NaN;
  if (Number.isNaN(inicio)) {
    logger.error({
      info: "painel: PAINEL_DESDE inválida, use data ISO com fuso; carga ignorada"
    });
    return;
  }
  const linhas = await PainelConexao.findAll({
    where: { whatsappId: conexoes }
  });
  const pendentes = conexoes.filter(
    id => !linhas.some(l => l.whatsappId === id && l.cargaDesde === desde)
  );
  if (!pendentes.length) return;

  const comeco = Date.now();
  const corte = new Date(Math.max(inicio, comeco - CARGA_MAXIMA_MS));
  await sequelize.transaction(async transaction => {
    // CROSS JOIN fixa a ordem no SQLite: primeiro Messages pela data, depois o ticket.
    await sequelize.query(
      `INSERT INTO PainelEventos (mensagemId, whatsappId, nova, fromMe, hora)
       SELECT m.id, t.whatsappId, 1, COALESCE(m.fromMe, 0), m.createdAt
         FROM Messages m CROSS JOIN Tickets t ON t.id = m.ticketId
        WHERE m.createdAt >= :corte AND t.whatsappId IN (:pendentes)
          AND m.id NOT IN (
            SELECT mensagemId FROM PainelEventos
             WHERE whatsappId IN (:pendentes) AND nova = 1)
        ORDER BY m.createdAt`,
      {
        replacements: {
          pendentes,
          corte: `${corte.toISOString().replace("T", " ").replace("Z", "")} +00:00`
        },
        transaction
      }
    );
    for (const whatsappId of pendentes) {
      const linha =
        linhas.find(l => l.whatsappId === whatsappId) ||
        PainelConexao.build({ whatsappId, aberta: false });
      linha.cargaDesde = desde;
      // eslint-disable-next-line no-await-in-loop
      await linha.save({ transaction });
    }
  });
  logger.info({
    info: "painel: carga inicial do diário concluída",
    conexoes: pendentes,
    ms: Date.now() - comeco
  });
};

// Chamado na subida, depois do sync() e antes de abrir as conexões. Nunca lança: sem
// diário as rotas do painel respondem 503 e o resto do VERITAS segue igual.
export const prepararDiario = async (): Promise<void> => {
  pronto = false;
  if ((sequelize as any).getDialect() !== "sqlite") return;
  const conexoes = conexoesPainel();
  const ids = conexoes.join(",");
  try {
    await sequelize.transaction(async transaction => {
      const rodar = (sql: string) => sequelize.query(sql, { transaction });
      await rodar("DROP TRIGGER IF EXISTS painel_mensagem_nova");
      await rodar("DROP TRIGGER IF EXISTS painel_mensagem_alterada");
      if (!ids) return;
      await rodar(`CREATE TRIGGER painel_mensagem_nova AFTER INSERT ON Messages
        WHEN ${conexaoDoTicket} IN (${ids})
        BEGIN ${gravar(1)} END`);
      await rodar(`CREATE TRIGGER painel_mensagem_alterada
        AFTER UPDATE OF ${CAMPOS.join(", ")} ON Messages
        WHEN (${CAMPOS.map(c => `OLD.${c} IS NOT NEW.${c}`).join(" OR ")})
          AND ${conexaoDoTicket} IN (${ids})
        BEGIN ${gravar(0)} END`);
    });
    pronto = Boolean(ids);
  } catch (err) {
    logger.error({
      info: "painel: diário de mensagens não foi preparado",
      err: String(err?.message || err).slice(0, 300)
    });
    return;
  }
  if (!pronto) return;
  try {
    await carregarInicio(conexoes);
  } catch (err) {
    // O diário segue valendo daqui para a frente; a carga tenta de novo na próxima subida.
    logger.error({
      info: "painel: carga inicial do diário falhou",
      err: String(err?.message || err).slice(0, 300)
    });
  }
};
