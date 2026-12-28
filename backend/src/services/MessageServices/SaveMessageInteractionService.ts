import MessageInteraction from "../../models/MessageInteraction";
import { DadosInterativos } from "../../helpers/mensagemInterativa";
import { logger } from "../../utils/logger";

// Guarda o id da opção (ou as opções oferecidas) ao lado da mensagem já gravada.
// Falha aqui não pode derrubar o tratamento da mensagem.
const SaveMessageInteractionService = async (
  messageId: string,
  ticketId: number,
  dados?: DadosInterativos
): Promise<void> => {
  if (!dados) return;
  try {
    await MessageInteraction.upsert({
      id: messageId,
      ticketId,
      tipo: dados.tipo,
      opcaoId: dados.opcaoId,
      opcaoTitulo: dados.opcaoTitulo,
      dataJson: dados.opcoes ? JSON.stringify(dados.opcoes) : undefined
    } as any);
  } catch (err) {
    logger.error({
      info: "Erro ao guardar botão/lista da mensagem",
      messageId,
      err: err?.message
    });
  }
};

export default SaveMessageInteractionService;
