import { Op, literal } from "sequelize";
import HiddenMessage from "../models/HiddenMessage";

// Mensagens escondidas (tabela HiddenMessages) somem de todas as telas:
// atendimento, Auditoria (conversa, contagens, busca), laudo e busca de tickets.
// O "IS NOT NULL" protege o NOT IN: um NULL na subconsulta esconderia tudo.
export const HIDDEN_MESSAGES_SUBQUERY =
  "(SELECT id FROM HiddenMessages WHERE id IS NOT NULL)";

/** Condição Sequelize para o campo id: `id: notHiddenMessageId()` */
export const notHiddenMessageId = (): any => ({
  [Op.notIn]: literal(HIDDEN_MESSAGES_SUBQUERY)
});

/** Trecho SQL cru: `AND ${notHiddenMessageSql("m.id")}` */
export const notHiddenMessageSql = (column: string): string =>
  `${column} NOT IN ${HIDDEN_MESSAGES_SUBQUERY}`;

export const isMessageHidden = async (id: string): Promise<boolean> => {
  if (!id) return false;
  try {
    return (await HiddenMessage.count({ where: { id } })) > 0;
  } catch {
    return false;
  }
};
