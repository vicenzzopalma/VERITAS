import sequelize from "../database";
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

// Chamado na subida, depois do sync() e antes de abrir as conexões. Nunca lança: sem
// diário as rotas do painel respondem 503 e o resto do VERITAS segue igual.
export const prepararDiario = async (): Promise<void> => {
  pronto = false;
  if ((sequelize as any).getDialect() !== "sqlite") return;
  const ids = conexoesPainel().join(",");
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
  }
};
