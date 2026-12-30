import { Op, QueryTypes } from "sequelize";
import { generateMessageIDV2 } from "whaileys";

import sequelize from "../../database";
import LidMapping from "../../models/LidMapping";
import Message from "../../models/Message";
import PainelEnvio, { EstadoEnvio } from "../../models/PainelEnvio";
import { conferirEnvioLid } from "../../helpers/contactJid";
import { notHiddenMessageSql } from "../../helpers/hiddenMessages";
import {
  digitos,
  lidLimpo,
  mesmoTelefone,
  telefoneCanonico
} from "../../helpers/lidConflitos";
import { numeroConectado } from "../../helpers/painelNumero";
import { EnvioValidado, RecusaPainel } from "../../helpers/painelPedido";
import { sessaoAberta } from "../../helpers/painelSessao";
import { getWbot } from "../../providers/WhatsApp/Implementations/whaileys";
import { logger } from "../../utils/logger";
import { ultimoCursor } from "./ListarMensagensPainelService";

export interface ResultadoEnvio {
  mensagem_id: string;
  repetido: boolean;
}

// Pedidos em curso neste processo: a repetição simultânea espera o mesmo resultado.
const emCurso = new Map<string, { resumo: string; envio: Promise<string> }>();

const chaveReutilizada = (): RecusaPainel =>
  new RecusaPainel(
    409,
    "ERR_CHAVE_REUTILIZADA",
    "chave já usada em outro pedido"
  );

const incerto = (mensagemId: string): RecusaPainel =>
  new RecusaPainel(
    502,
    "ERR_ENVIO_INCERTO",
    "pode ter saído; confira a conversa antes de enviar de novo",
    { mensagem_id: mensagemId }
  );

const conexaoFora = (): RecusaPainel =>
  new RecusaPainel(503, "ERR_CONEXAO_FORA", "conexão fora do ar, nada foi enviado");

// A pessoa escreveu nesta conversa depois do que o operador viu? O contato pode estar
// gravado por telefone (com ou sem o 9), por LID ou pelos dois.
const recusarSeChegouMensagem = async (p: EnvioValidado): Promise<void> => {
  if (p.cursorVisto > (await ultimoCursor())) {
    throw new RecusaPainel(
      409,
      "ERR_CURSOR_ADIANTADO",
      "cursor_visto maior que o último cursor"
    );
  }
  const chegaram: any[] = await sequelize.query(
    `SELECT e.id AS cursor, c.number AS number, c.lid AS lid
       FROM PainelEventos e
       JOIN Messages m ON m.id = e.mensagemId
       JOIN Tickets t ON t.id = m.ticketId
       JOIN Contacts c ON c.id = t.contactId
      WHERE e.whatsappId = :whatsappId AND e.nova = 1 AND e.fromMe = 0
        AND e.id > :cursor AND ${notHiddenMessageSql("m.id")}
      ORDER BY e.id`,
    {
      replacements: { whatsappId: p.whatsappId, cursor: p.cursorVisto },
      type: QueryTypes.SELECT
    }
  );
  if (!chegaram.length) return;

  const lidDe = (c: any): string => lidLimpo(c.lid) || lidLimpo(c.number);
  const lidDestino = p.jid.endsWith("@lid") ? digitos(p.jid) : "";
  const lids = [...new Set([lidDestino, ...chegaram.map(lidDe)])].filter(
    Boolean
  );
  const mapa = new Map<string, string>();
  // Em blocos: o SQLite limita os valores por consulta.
  for (let i = 0; i < lids.length; i += 500) {
    // eslint-disable-next-line no-await-in-loop
    const linhas = await LidMapping.findAll({
      where: { lid: { [Op.in]: lids.slice(i, i + 500) } }
    });
    linhas.forEach(l => mapa.set(l.lid, telefoneCanonico(l.phoneNumber)));
  }
  const telefoneDestino = lidDestino
    ? mapa.get(lidDestino) || ""
    : telefoneCanonico(p.jid);

  const novas = chegaram.filter(c => {
    const lid = lidDe(c);
    if (lidDestino && lid === lidDestino) return true;
    return (
      Boolean(telefoneDestino) &&
      (telefoneCanonico(c.number) === telefoneDestino ||
        mapa.get(lid) === telefoneDestino)
    );
  });
  if (novas.length) {
    throw new RecusaPainel(
      409,
      "ERR_MENSAGEM_NOVA",
      "chegou mensagem nesta conversa depois do cursor visto",
      { novas: novas.length, cursor: novas[novas.length - 1].cursor }
    );
  }
};

const marcar = async (
  registro: PainelEnvio,
  estado: EstadoEnvio
): Promise<void> => {
  try {
    await registro.update({ estado });
  } catch (err) {
    // A linha fica em "enviando": uma repetição confere em Messages antes de decidir.
    logger.warn({
      info: "painel: situação do envio não foi gravada",
      whatsappId: registro.whatsappId,
      estado,
      err: String(err?.message || err).slice(0, 300)
    });
  }
};

const enviar = async (
  p: EnvioValidado,
  anterior: PainelEnvio | null
): Promise<string> => {
  // Só a conexão pedida, nunca outra.
  if (!sessaoAberta(p.whatsappId)) throw conexaoFora();
  let wbot: ReturnType<typeof getWbot>;
  try {
    wbot = getWbot(p.whatsappId);
  } catch {
    throw conexaoFora();
  }
  // A conexão pode ter sido pareada com outro chip desde que o painel a conheceu.
  const conectado = numeroConectado(p.whatsappId);
  if (!mesmoTelefone(conectado, p.numeroEsperado)) {
    throw new RecusaPainel(
      409,
      "ERR_NUMERO_DIVERGENTE",
      "a conexão está com outro número",
      { numero_conectado: conectado }
    );
  }
  // O whaileys só endereça por LID quando a própria conta também tem LID.
  if (p.jid.endsWith("@lid") && !(wbot.user as any)?.lid) {
    throw new RecusaPainel(
      409,
      "ERR_LID_NAO_SUPORTADO",
      "esta conexão ainda não envia para conversa só com LID"
    );
  }
  // Mesma conferência das outras rotas. Vem antes de gravar o pedido: recusa ou falha na
  // consulta não deixa rastro, e a mesma chave pode tentar de novo.
  try {
    await conferirEnvioLid(wbot, p.jid);
  } catch (err) {
    if (err?.output?.statusCode === 428) throw conexaoFora();
    if (/^ERR_LID_/.test(String(err?.message))) {
      throw new RecusaPainel(
        409,
        "ERR_LID_NAO_SUPORTADO",
        "não dá para enviar para esta conversa só com LID, nada foi enviado"
      );
    }
    throw err;
  }
  await recusarSeChegouMensagem(p);

  // O id do WhatsApp é gravado antes do envio: se o processo cair no meio, dá para saber
  // depois, pelo eco em Messages, se a mensagem saiu.
  const registro =
    anterior ||
    (await PainelEnvio.create({
      chave: p.chave,
      resumo: p.resumo,
      whatsappId: p.whatsappId,
      destino: digitos(p.jid),
      tipo: p.tipo,
      autor: p.autor,
      mensagemId: generateMessageIDV2(wbot.user?.id),
      estado: "enviando"
    }));
  if (anterior) await anterior.update({ estado: "enviando" });

  try {
    await wbot.sendMessage(p.jid, p.conteudo, {
      messageId: registro.mensagemId
    });
  } catch (err) {
    // 428 é o "Connection Closed" do whaileys, lançado antes de escrever a mensagem no
    // socket: nada saiu e a mesma chave pode tentar de novo. Qualquer outro erro é incerto.
    const naoSaiu = err?.output?.statusCode === 428;
    logger.warn({
      info: "painel: envio falhou",
      whatsappId: p.whatsappId,
      tipo: p.tipo,
      naoSaiu,
      err: String(err?.message || err).slice(0, 300)
    });
    await marcar(registro, naoSaiu ? "falhou" : "incerto");
    throw naoSaiu ? conexaoFora() : incerto(registro.mensagemId);
  }
  await marcar(registro, "enviado");
  return registro.mensagemId;
};

const EnviarPainelService = async (
  p: EnvioValidado
): Promise<ResultadoEnvio> => {
  const simultaneo = emCurso.get(p.chave);
  if (simultaneo) {
    if (simultaneo.resumo !== p.resumo) throw chaveReutilizada();
    return { mensagem_id: await simultaneo.envio, repetido: true };
  }

  let repetido = false;
  // Entra em `emCurso` antes de qualquer await, então não há corrida na mesma chave.
  const envio = (async () => {
    const anterior = await PainelEnvio.findByPk(p.chave);
    if (anterior) {
      if (anterior.resumo !== p.resumo) throw chaveReutilizada();
      if (anterior.estado !== "falhou") {
        repetido = true;
        if (anterior.estado !== "enviado") {
          if (!(await Message.count({ where: { id: anterior.mensagemId } }))) {
            throw incerto(anterior.mensagemId);
          }
          await marcar(anterior, "enviado");
        }
        return anterior.mensagemId;
      }
    }
    return enviar(p, anterior);
  })();
  emCurso.set(p.chave, { resumo: p.resumo, envio });
  try {
    return { mensagem_id: await envio, repetido };
  } finally {
    emCurso.delete(p.chave);
  }
};

export default EnviarPainelService;
