import { literal, Op } from "sequelize";
import { getIO } from "../../libs/socket";
import AuditSendLog from "../../models/AuditSendLog";
import Contact from "../../models/Contact";
import ContactCustomField from "../../models/ContactCustomField";
import HiddenMessage from "../../models/HiddenMessage";
import Message from "../../models/Message";
import MessageInteraction from "../../models/MessageInteraction";
import SharedConversationLink from "../../models/SharedConversationLink";
import Ticket from "../../models/Ticket";
import { logger } from "../../utils/logger";

// Junta o contato que só tinha LID ao contato do telefone, sem perder mensagem.
//
// Tickets.contactId e Messages.ticketId apagam em cascata, e uma mensagem pode chegar no
// meio da troca. Por isso toda remoção é uma instrução só, condicionada a não haver mais
// nada pendurado: se chegou algo, a linha fica e a troca termina na próxima vez.

const ESPERA_CONSOLIDAR_MS = 30 * 1000;

const semParar = async (
  oque: string,
  acao: () => PromiseLike<unknown>
): Promise<void> => {
  try {
    await acao();
  } catch (err) {
    logger.warn({
      info: "fusão de contato: referência não movida",
      oque,
      err: (err as Error)?.message
    });
  }
};

const abertoOuPendente = (t: Ticket): boolean =>
  t.status === "open" || t.status === "pending";

// A mesma escolha do FindOrCreateTicketService: é nesta conversa que a próxima mensagem cai.
const escolherConversa = (a: Ticket, b: Ticket): Ticket => {
  const abertos = [a, b].filter(abertoOuPendente);
  if (abertos.length === 1) return abertos[0];
  if (abertos.length === 2) return a.id > b.id ? a : b;
  return +new Date(a.updatedAt) >= +new Date(b.updatedAt) ? a : b;
};

const juntarConversas = async (a: Ticket, b: Ticket): Promise<void> => {
  // Dois atendentes com a conversa aberta: não escolhe um lado sozinho.
  if (
    a.status === "open" &&
    b.status === "open" &&
    a.userId &&
    b.userId &&
    a.userId !== b.userId
  ) {
    logger.info({
      info: "[Auto-Merge] conversas mantidas separadas (dois atendentes)",
      tickets: [a.id, b.id]
    });
    return;
  }

  const fica = escolherConversa(a, b);
  const sai = fica.id === a.id ? b : a;
  const de = { where: { ticketId: sai.id } };
  const para = { ticketId: fica.id };

  const [mensagens] = await Message.update(para, { ...de, silent: true } as any);
  await semParar("HiddenMessages", () => HiddenMessage.update(para, de));
  await semParar("MessageInteractions", () =>
    MessageInteraction.update(para, de)
  );
  await semParar("SharedConversationLinks", () =>
    SharedConversationLink.update(para, de)
  );
  await semParar("AuditSendLogs", () => AuditSendLog.update(para, de));

  const removidos = await Ticket.destroy({
    where: {
      id: sai.id,
      [Op.and]: [
        literal(
          `NOT EXISTS (SELECT 1 FROM Messages WHERE Messages.ticketId = ${Number(
            sai.id
          )})`
        )
      ]
    } as any
  });

  const maisNova = +new Date(sai.updatedAt) > +new Date(fica.updatedAt);
  await fica.update(
    {
      unreadMessages: (fica.unreadMessages || 0) + (sai.unreadMessages || 0),
      ...(maisNova
        ? { lastMessage: sai.lastMessage, updatedAt: sai.updatedAt }
        : {}),
      ...(sai.status === "open" && fica.status !== "open"
        ? { status: "open", userId: sai.userId, queueId: sai.queueId }
        : {})
    },
    { silent: true }
  );

  logger.info({
    info: "[Auto-Merge] conversas do mesmo contato juntadas",
    fica: fica.id,
    sai: sai.id,
    mensagens,
    removida: removidos > 0
  });

  if (!removidos) return;
  try {
    getIO()
      .to(sai.status)
      .to(String(sai.id))
      .to("notification")
      .emit("ticket", { action: "delete", ticketId: sai.id });
  } catch {
    /* socket ainda não iniciado */
  }
};

// Só mexe nas conversas que vieram do contato antigo. Conversas que o contato do telefone
// já tinha repetidas continuam como estavam.
export const consolidarConversas = async (
  contactId: number,
  ticketsMovidos: number[]
): Promise<void> => {
  for (const id of ticketsMovidos) {
    const movido = await Ticket.findByPk(id);
    if (movido && movido.contactId === contactId && movido.whatsappId) {
      const outras = await Ticket.findAll({
        where: {
          contactId,
          whatsappId: movido.whatsappId,
          id: { [Op.ne]: id }
        }
      });
      if (outras.length) {
        await juntarConversas(outras.reduce(escolherConversa), movido);
      }
    }
  }
};

// Devolve true quando o contato antigo saiu (e o LID dele, que é único, ficou livre).
export const fundirContatos = async (
  origem: Contact,
  destino: Contact
): Promise<boolean> => {
  const daOrigem = { where: { contactId: origem.id } };
  const paraDestino = { contactId: destino.id };

  const movidos = await Ticket.findAll({ ...daOrigem, attributes: ["id"] });
  // silent: mover não é atividade nova, a conversa não pode subir na lista por isso.
  await Ticket.update(paraDestino, { ...daOrigem, silent: true } as any);
  await Message.update(paraDestino, { ...daOrigem, silent: true } as any);
  await semParar("ContactCustomFields", () =>
    ContactCustomField.update(paraDestino, daOrigem)
  );
  await semParar("SharedConversationLinks", () =>
    SharedConversationLink.update(paraDestino, daOrigem)
  );
  await semParar("AuditSendLogs", () =>
    AuditSendLog.update(paraDestino, daOrigem)
  );

  await semParar("Contacts", () =>
    Contact.destroy({
      where: {
        id: origem.id,
        [Op.and]: [
          literal(
            `NOT EXISTS (SELECT 1 FROM Tickets WHERE Tickets.contactId = ${Number(
              origem.id
            )})`
          )
        ]
      } as any
    })
  );
  const removido = (await Contact.count({ where: { id: origem.id } })) === 0;

  if (movidos.length) {
    // Espera quem já estava gravando na conversa antiga terminar.
    const espera = setTimeout(() => {
      consolidarConversas(
        destino.id,
        movidos.map(t => t.id)
      ).catch(err =>
        logger.warn({
          info: "[Auto-Merge] conversas não juntadas",
          contactId: destino.id,
          err: err?.message
        })
      );
    }, ESPERA_CONSOLIDAR_MS);
    espera.unref();
  }
  return removido;
};
