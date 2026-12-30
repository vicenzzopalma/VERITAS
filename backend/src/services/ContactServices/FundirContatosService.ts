import { literal, Op, Sequelize } from "sequelize";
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
import { abrirDiario, Diario, lerLinha } from "./DiarioJuncaoService";

// Único ponto que junta contatos e conversas. Desligado por padrão: sem VERITAS_LID_JUNTAR=1
// nada é movido nem apagado, só fica no log o que seria juntado (ids e contagem).
//
// Ligado, cada passo é gravado no diário antes de acontecer e só os ids gravados são movidos,
// então dá para desfazer (scripts/desfazerJuncaoLid.ts).
//
// Tickets.contactId e Messages.ticketId apagam em cascata, e uma mensagem pode chegar no
// meio da troca. Por isso toda remoção é uma instrução só, condicionada a não haver mais
// nada pendurado: se chegou algo, a linha fica e a troca termina na próxima vez.

const ESPERA_CONSOLIDAR_MS = 30 * 1000;
const LOTE = 500;

export const juntarLigado = (): boolean =>
  process.env.VERITAS_LID_JUNTAR === "1";

const banco = (): Sequelize => Contact.sequelize as any;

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

const mover = async (
  diario: Diario,
  modelo: any,
  coluna: "contactId" | "ticketId",
  de: number,
  para: number
): Promise<number[]> => {
  const movidos: any[] = [];
  for (;;) {
    const ids = (
      await modelo.findAll({
        where: { [coluna]: de },
        attributes: ["id"],
        limit: LOTE,
        raw: true
      })
    ).map((l: any) => l.id);
    if (!ids.length) return movidos;
    diario.gravar({
      t: "mover",
      tabela: modelo.getTableName(),
      coluna,
      de,
      para,
      ids
    });
    // silent: mover não é atividade nova, a conversa não pode subir na lista por isso.
    const [n] = await modelo.update(
      { [coluna]: para },
      { where: { id: ids, [coluna]: de }, silent: true }
    );
    if (!n) return movidos;
    movidos.push(...ids);
  }
};

const alterar = async (
  diario: Diario,
  registro: any,
  dados: Record<string, unknown>
): Promise<void> => {
  const tabela = registro.constructor.getTableName();
  const campos = [...new Set([...Object.keys(dados), "updatedAt"])];
  const antes = await lerLinha(banco(), tabela, registro.id, campos);
  if (!antes) return;
  diario.gravar({ t: "antes", tabela, id: registro.id, campos: antes });
  await registro.update(dados, { silent: true });
  const depois = await lerLinha(banco(), tabela, registro.id, campos);
  if (depois) {
    diario.gravar({ t: "depois", tabela, id: registro.id, campos: depois });
  }
};

// Apaga só se ninguém mais aponta para a linha. Devolve true se ela saiu.
const apagarSeVazio = async (
  diario: Diario,
  modelo: any,
  id: number,
  filha: "Tickets" | "Messages",
  coluna: "contactId" | "ticketId"
): Promise<boolean> => {
  const tabela = modelo.getTableName();
  const linha = await lerLinha(banco(), tabela, id);
  if (!linha) return true;
  diario.gravar({ t: "apagar", tabela, id, linha });
  await semParar(tabela, () =>
    modelo.destroy({
      where: {
        id,
        [Op.and]: [
          literal(
            `NOT EXISTS (SELECT 1 FROM ${filha} WHERE ${filha}.${coluna} = ${Number(
              id
            )})`
          )
        ]
      }
    })
  );
  return (await modelo.count({ where: { id } })) === 0;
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

const juntarConversas = async (
  diario: Diario,
  a: Ticket,
  b: Ticket
): Promise<void> => {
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

  const mensagens = await mover(diario, Message, "ticketId", sai.id, fica.id);
  for (const modelo of [
    HiddenMessage,
    MessageInteraction,
    SharedConversationLink,
    AuditSendLog
  ]) {
    await semParar(modelo.name, () =>
      mover(diario, modelo, "ticketId", sai.id, fica.id)
    );
  }
  const removida = await apagarSeVazio(
    diario,
    Ticket,
    sai.id,
    "Messages",
    "ticketId"
  );

  const maisNova = +new Date(sai.updatedAt) > +new Date(fica.updatedAt);
  await alterar(diario, fica, {
    unreadMessages: (fica.unreadMessages || 0) + (sai.unreadMessages || 0),
    ...(maisNova
      ? { lastMessage: sai.lastMessage, updatedAt: sai.updatedAt }
      : {}),
    ...(sai.status === "open" && fica.status !== "open"
      ? { status: "open", userId: sai.userId, queueId: sai.queueId }
      : {})
  });

  logger.info({
    info: "[Auto-Merge] conversas do mesmo contato juntadas",
    fica: fica.id,
    sai: sai.id,
    mensagens: mensagens.length,
    removida
  });

  if (!removida) return;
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

// Uma troca por vez no processo.
let fila: Promise<unknown> = Promise.resolve();
const emFila = <T>(acao: () => Promise<T>): Promise<T> => {
  const vez = fila.then(acao);
  fila = vez.catch(() => undefined);
  return vez;
};

// Só mexe nas conversas que vieram do contato antigo. Conversas que o contato do telefone
// já tinha repetidas continuam como estavam.
export const consolidarConversas = (
  contactId: number,
  ticketsMovidos: number[],
  diario: Diario
): Promise<void> =>
  emFila(async () => {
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
          await juntarConversas(diario, outras.reduce(escolherConversa), movido);
        }
      }
    }
  });

const avisados = new Set<string>();

const avisarOQueJuntaria = async (
  origem: Contact,
  destino: Contact
): Promise<void> => {
  // O mesmo par volta em toda mensagem da pessoa: uma linha por par.
  const par = `${origem.id}>${destino.id}`;
  if (avisados.has(par)) return;
  avisados.add(par);
  const tickets = await Ticket.findAll({
    where: { contactId: [origem.id, destino.id] },
    attributes: ["id", "contactId", "whatsappId"],
    raw: true
  });
  const daOrigem = tickets.filter(t => t.contactId === origem.id);
  logger.info({
    info: "[LID] juntaria (VERITAS_LID_JUNTAR desligada)",
    contatoSai: origem.id,
    contatoFica: destino.id,
    conversasMudariamDeContato: daOrigem.map(t => t.id),
    conversasSeriamJuntadas: daOrigem
      .filter(
        t =>
          t.whatsappId &&
          tickets.some(
            o =>
              o.whatsappId === t.whatsappId &&
              // Repetida com o outro contato ou com outra conversa do próprio.
              (o.contactId === destino.id || o.id < t.id)
          )
      )
      .map(t => t.id),
    paresAcumulados: avisados.size
  });
};

// Sem juntar, a mensagem continua na conversa que está em uso, não na do outro cadastro.
const contatoEmUso = async (
  origem: Contact,
  destino: Contact
): Promise<Contact> => {
  const ultima = await Ticket.findOne({
    where: { contactId: [origem.id, destino.id] },
    attributes: ["contactId"],
    order: [["updatedAt", "DESC"]]
  });
  return ultima?.contactId === origem.id ? origem : destino;
};

export interface ResultadoFusao {
  juntou: boolean;
  // Em qual contato a mensagem deve cair.
  contato: Contact;
}

const fundir = async (
  origem: Contact,
  destino: Contact,
  dados: Record<string, unknown>
): Promise<ResultadoFusao> => {
  // Outra mensagem da mesma pessoa pode ter juntado enquanto esta esperava a vez.
  if (!(await Contact.count({ where: { id: origem.id } }))) {
    await destino.reload();
    return { juntou: true, contato: destino };
  }

  const diario = abrirDiario(banco(), origem.id, destino.id);
  const tickets = await mover(
    diario,
    Ticket,
    "contactId",
    origem.id,
    destino.id
  );
  await mover(diario, Message, "contactId", origem.id, destino.id);
  // Apaga em cascata com o contato: se não mover, não pode seguir.
  await mover(diario, ContactCustomField, "contactId", origem.id, destino.id);
  for (const modelo of [SharedConversationLink, AuditSendLog]) {
    await semParar(modelo.name, () =>
      mover(diario, modelo, "contactId", origem.id, destino.id)
    );
  }
  const juntou = await apagarSeVazio(
    diario,
    Contact,
    origem.id,
    "Tickets",
    "contactId"
  );
  // O LID é único: só passa para o destino depois que o contato antigo saiu.
  if (juntou) await alterar(diario, destino, dados);

  if (tickets.length) {
    // Espera quem já estava gravando na conversa antiga terminar.
    const espera = setTimeout(() => {
      consolidarConversas(destino.id, tickets, diario).catch(err =>
        logger.warn({
          info: "[Auto-Merge] conversas não juntadas",
          contactId: destino.id,
          err: err?.message
        })
      );
    }, ESPERA_CONSOLIDAR_MS);
    espera.unref();
  }
  return { juntou, contato: destino };
};

// `dados` é o que muda no contato que fica, gravado só se o antigo saiu. Nunca lança: uma
// junção que falha não pode impedir a mensagem de ser gravada.
export const fundirContatos = async (
  origem: Contact,
  destino: Contact,
  dados: Record<string, unknown>
): Promise<ResultadoFusao> => {
  try {
    if (!juntarLigado()) {
      await avisarOQueJuntaria(origem, destino);
      return { juntou: false, contato: await contatoEmUso(origem, destino) };
    }
    return await emFila(() => fundir(origem, destino, dados));
  } catch (err) {
    logger.warn({
      info: "[Auto-Merge] contatos não juntados",
      contatoSai: origem.id,
      contatoFica: destino.id,
      err: (err as Error)?.message
    });
    return { juntou: false, contato: destino };
  }
};
