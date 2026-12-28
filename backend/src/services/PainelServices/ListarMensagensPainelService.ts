import { Op, QueryTypes } from "sequelize";

import sequelize from "../../database";
import Contact from "../../models/Contact";
import Message from "../../models/Message";
import PainelEnvio from "../../models/PainelEnvio";
import PainelEvento from "../../models/PainelEvento";
import Ticket from "../../models/Ticket";
import { notHiddenMessageId } from "../../helpers/hiddenMessages";
import { lidLimpo, telefoneReal } from "../../helpers/lidConflitos";
import { conexoesPainel } from "../../helpers/painelConexoes";

export const LIMITE_PADRAO = 200;
export const LIMITE_MAXIMO = 500;

const TIPOS: Record<string, string> = {
  chat: "texto",
  image: "imagem",
  video: "video",
  audio: "audio",
  ptt: "audio",
  document: "documento",
  application: "documento",
  sticker: "figurinha",
  location: "localizacao",
  vcard: "contato"
};

// Messages.ack de mensagem nossa segue o status do WhatsApp.
const ENTREGA = ["pendente", "enviando", "enviada", "entregue", "lida", "ouvida"];

export interface MensagemPainel {
  cursor: number;
  nova: boolean;
  id: string;
  whatsappId: number;
  telefone: string | null;
  lid: string | null;
  nome: string | null;
  sentido: "entrada" | "saida";
  autor: string | null;
  tipo: string;
  texto: string;
  hora: string;
  entrega: string | null;
  arquivo_id: string | null;
  arquivo_nome: string | null;
  responde_a: string | null;
  apagada: boolean;
}

export interface PaginaPainel {
  cursor: number;
  tem_mais: boolean;
  mensagens: MensagemPainel[];
}

// Cópia da mensagem em outro ticket recebe o prefixo "<ticket>_" (CreateMessageService).
export const idDoWhatsapp = (id: string): string => id.replace(/^\d+_/, "");

export const ultimoCursor = async (): Promise<number> =>
  Number(await PainelEvento.max("id")) || 0;

// saveMediaFile grava "<nome>.<5 sorteados>.<ext>" ou "<5 sorteados>-<hora>.<ext>".
export const nomeDeExibicao = (gravado: string): string =>
  gravado
    .replace(/^[A-Za-z0-9]{5}-\d{13}(?=\.)/, "arquivo")
    .replace(/\.[A-Za-z0-9]{5}(\.[^.]+)$/, "$1");

export const arquivoGravado = (mensagem: Message): string | null => {
  const nome = mensagem.getDataValue("mediaUrl") as string | null;
  return nome && !/^https?:\/\//i.test(nome) ? nome : null;
};

const ListarMensagensPainelService = async (
  cursor: number,
  limite: number
): Promise<PaginaPainel> => {
  const conexoes = conexoesPainel();
  // O topo é lido antes da página: o cursor nunca passa de uma linha que não foi olhada.
  const topo = await ultimoCursor();

  // "+whatsappId" tira o índice por conexão do plano: a leitura anda pela chave primária
  // a partir do cursor, então consulta sem novidade não custa quase nada.
  const eventos: any[] = await sequelize.query(
    `SELECT id, mensagemId, whatsappId, nova FROM PainelEventos
      WHERE id > :cursor AND id <= :topo AND +whatsappId IN (:conexoes)
      ORDER BY id LIMIT :limite`,
    {
      replacements: { cursor, topo, conexoes, limite },
      type: QueryTypes.SELECT
    }
  );
  const cheia = eventos.length === limite;
  const fim = cheia ? eventos[eventos.length - 1].id : Math.max(topo, cursor);
  const pagina = { cursor: fim, tem_mais: cheia && fim < topo };
  if (!eventos.length) return { ...pagina, mensagens: [] };

  // Uma mensagem com vários eventos na página sai uma vez só, na posição do último.
  const porMensagem = new Map<string, any>();
  eventos.forEach(e => {
    const antes = porMensagem.get(e.mensagemId);
    porMensagem.delete(e.mensagemId);
    porMensagem.set(e.mensagemId, {
      ...e,
      nova: Boolean(e.nova) || Boolean(antes?.nova)
    });
  });

  const ids = [...porMensagem.keys()];
  const [linhas, envios] = await Promise.all([
    Message.findAll({
      where: { id: { [Op.in]: ids, ...notHiddenMessageId() } },
      include: [{ model: Ticket, include: [Contact] }]
    }),
    PainelEnvio.findAll({
      where: { mensagemId: ids.map(idDoWhatsapp) },
      attributes: ["mensagemId", "whatsappId", "autor"]
    })
  ]);
  const mensagens = new Map(linhas.map(m => [m.id, m]));
  const autores = new Map(
    envios.map(e => [`${e.whatsappId}:${e.mensagemId}`, e.autor])
  );

  const saida: MensagemPainel[] = [];
  porMensagem.forEach((evento, id) => {
    const m = mensagens.get(id);
    const contato = m?.ticket?.contact;
    if (!m || !contato || m.ticket.isGroup || contato.isGroup) return;
    const arquivo = arquivoGravado(m);
    saida.push({
      cursor: evento.id,
      nova: evento.nova,
      id,
      whatsappId: evento.whatsappId,
      telefone: telefoneReal(contato.number) || null,
      lid: lidLimpo(contato.lid) || lidLimpo(contato.number) || null,
      nome: contato.name || null,
      sentido: m.fromMe ? "saida" : "entrada",
      autor:
        (m.fromMe &&
          autores.get(`${evento.whatsappId}:${idDoWhatsapp(id)}`)) ||
        null,
      tipo: TIPOS[m.mediaType] || m.mediaType || "texto",
      // Mídia sem legenda guarda o nome do arquivo no corpo.
      texto: arquivo && m.body === arquivo ? "" : m.body || "",
      hora: m.createdAt.toISOString(),
      entrega: m.fromMe ? ENTREGA[m.ack] || null : null,
      arquivo_id: arquivo ? id : null,
      arquivo_nome: arquivo ? nomeDeExibicao(arquivo) : null,
      responde_a: m.quotedMsgId || null,
      apagada: Boolean(m.isDeleted)
    });
  });
  return { ...pagina, mensagens: saida };
};

export default ListarMensagensPainelService;
