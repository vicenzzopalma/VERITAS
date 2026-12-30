import { Op } from "sequelize";
import Contact from "../../models/Contact";
import Ticket from "../../models/Ticket";
import LidMapping from "../../models/LidMapping";
import { logger } from "../../utils/logger";
import { getIO } from "../../libs/socket";
import {
  digitos,
  lidDoCampo,
  lidLimpo,
  mesmoTelefone,
  outraFormaDoTelefone,
  registrarConflito,
  telefoneReal,
  travaConflitoLigada
} from "../../helpers/lidConflitos";
import { filtroContatosPorLid } from "../RetornoIaServices/ConsultarLidsService";
import { fundirContatos } from "../ContactServices/FundirContatosService";

// In-memory cache de resolução ultra-rápida (LID -> Phone)
const lidPhoneCache = new Map<string, string>();

const emitirContato = (contact: Contact): void => {
  try {
    getIO().emit("contact", { action: "update", contact });
  } catch {
    /* socket ainda não iniciado */
  }
};

// Decide pelo sufixo do JID antes dos dígitos (ver helpers/lidConflitos).
export const extractCleanLid = (val?: string): string => lidLimpo(val);

export const extractCleanPhone = (val?: string): string => telefoneReal(val);

// novo: par gravado agora. confirmado: já estava no banco (primeira vez neste processo).
// igual: já conhecido. conflito: o LID já é de outro telefone, nada foi trocado.
export type ResultadoPar =
  | "novo"
  | "confirmado"
  | "igual"
  | "conflito"
  | "invalido"
  | "falhou";

const gravando = new Map<string, Promise<ResultadoPar>>();
const conflitosAvisados = new Set<string>();

const gravarPar = async (
  cleanLid: string,
  cleanPhone: string,
  whatsappId?: number,
  name?: string
): Promise<ResultadoPar> => {
  let anterior = lidPhoneCache.get(cleanLid) || "";
  if (anterior === cleanPhone) return "igual";
  const vistoAntes = Boolean(anterior);
  if (!anterior) {
    try {
      const linha = await LidMapping.findByPk(cleanLid);
      anterior = (linha && extractCleanPhone(linha.phoneNumber)) || "";
    } catch (err) {
      // Sem ler o que já existe não dá para saber se há conflito: não grava.
      logger.debug({ info: "Error reading LidMapping", err });
      return "falhou";
    }
  }

  if (anterior && !mesmoTelefone(anterior, cleanPhone)) {
    const bloqueado = travaConflitoLigada();
    // O mesmo par divergente chega em toda mensagem da pessoa: registra uma vez.
    const chave = `${cleanLid}|${cleanPhone}`;
    if (!conflitosAvisados.has(chave)) {
      if (conflitosAvisados.size > 5000) conflitosAvisados.clear();
      conflitosAvisados.add(chave);
      registrarConflito({
        lid: cleanLid,
        telefones: [anterior, cleanPhone],
        origem: "mapeamento_divergente",
        bloqueado
      });
    }
    if (bloqueado) {
      lidPhoneCache.set(cleanLid, anterior);
      return "conflito";
    }
  }

  if (anterior === cleanPhone) {
    lidPhoneCache.set(cleanLid, cleanPhone);
    return "confirmado";
  }

  try {
    await LidMapping.upsert({
      lid: cleanLid,
      phoneNumber: cleanPhone,
      whatsappId: whatsappId || 0,
      name: name || ""
    });
  } catch (err) {
    logger.debug({ info: "Error saving LidMapping in DB", err });
    return "falhou";
  }
  lidPhoneCache.set(cleanLid, cleanPhone);
  return vistoAntes ? "igual" : "novo";
};

// rawLid com o sufixo @lid quando houver: é ele que permite LID com menos de 14 dígitos.
export const saveLidMapping = (
  rawLid: string,
  rawPhone: string,
  whatsappId?: number,
  name?: string
): Promise<ResultadoPar> => {
  const cleanLid = extractCleanLid(rawLid);
  const cleanPhone = extractCleanPhone(rawPhone);

  if (!cleanLid || !cleanPhone || cleanLid === cleanPhone)
    return Promise.resolve("invalido" as ResultadoPar);
  if (lidPhoneCache.get(cleanLid) === cleanPhone)
    return Promise.resolve("igual" as ResultadoPar);

  // Uma gravação por vez por LID: duas ao mesmo tempo leriam "não existe" e a segunda
  // sobrescreveria a primeira sem ver o conflito.
  const antes: Promise<unknown> = gravando.get(cleanLid) || Promise.resolve();
  const atual = antes.then(() =>
    gravarPar(cleanLid, cleanPhone, whatsappId, name)
  );
  gravando.set(cleanLid, atual);
  const liberar = () => {
    if (gravando.get(cleanLid) === atual) gravando.delete(cleanLid);
  };
  atual.then(liberar, liberar);
  return atual;
};

/**
 * LID para telefone, só com o que já foi aprendido:
 * 1. Cache RAM (O(1))
 * 2. Tabela LidMapping no SQLite
 * 3. Base de Contatos já cadastrados no SQLite
 * 4. Catálogo de Contatos em RAM sincronizado pelo celular (wbot.store.contacts)
 *
 * Não pergunta ao WhatsApp. A antiga camada 5 mandava consultas a cada mensagem e a cada
 * listagem, sem ler pn_jid (o único campo que revela o telefone), e a resposta trazia o
 * próprio LID, que com menos de 14 dígitos passava por telefone. A pergunta agora é uma só,
 * com limite, em LidAprendizadoService.perguntarTelefone.
 */
export const resolveLidToPhoneNumber = async (
  rawLid?: string,
  wbot?: any
): Promise<string | null> => {
  const cleanLid = extractCleanLid(rawLid);
  if (!cleanLid) return null;

  // Par chegando agora (nó da própria mensagem): espera a gravação terminar.
  await gravando.get(cleanLid);

  // 1. Cache de Memória
  const cached = lidPhoneCache.get(cleanLid);
  if (cached) return cached;

  // 2. Tabela de Mapeamento Persistente LidMapping
  try {
    const mapping = await LidMapping.findByPk(cleanLid);
    if (mapping && mapping.phoneNumber) {
      const cleanPhone = extractCleanPhone(mapping.phoneNumber);
      if (cleanPhone) {
        lidPhoneCache.set(cleanLid, cleanPhone);
        return cleanPhone;
      }
    }
  } catch {
    /* ignore */
  }

  // 3. Busca em Contacts (registro que tenha o LID e um número válido de 10-13 dígitos)
  try {
    const dbContact = await Contact.findOne({
      where: {
        [Op.and]: [
          filtroContatosPorLid([cleanLid]),
          { number: { [Op.notIn]: [cleanLid, ""] } }
        ]
      }
    });

    if (dbContact && dbContact.number) {
      const clean = extractCleanPhone(dbContact.number);
      if (clean) {
        await saveLidMapping(`${cleanLid}@lid`, clean, 0, dbContact.name);
        return clean;
      }
    }
  } catch {
    /* ignore */
  }

  // 4. Busca Reversa no store.contacts do Baileys
  if (wbot?.store?.contacts) {
    try {
      const lidJid = `${cleanLid}@lid`;
      const allContacts = Object.values(wbot.store.contacts) as any[];
      const found = allContacts.find(
        c =>
          c?.lid === lidJid ||
          c?.lid === cleanLid ||
          c?.id === lidJid ||
          (c?.lid && extractCleanLid(c.lid) === cleanLid)
      );

      if (found) {
        const candidatePn =
          extractCleanPhone(found.id) ||
          extractCleanPhone(found.phoneNumber) ||
          extractCleanPhone(found.pn);

        if (candidatePn) {
          await saveLidMapping(
            `${cleanLid}@lid`,
            candidatePn,
            wbot.id,
            found.name || found.notify
          );
          return candidatePn;
        }
      }
    } catch {
      /* ignore */
    }
  }

  return null;
};

// Contato que só tem LID: o campo number guarda o próprio LID.
export const contatoSoLid = (
  contato: Pick<Contact, "number" | "lid">,
  cleanLid: string
): boolean =>
  digitos(contato.number) === cleanLid &&
  (cleanLid.length >= 14 || lidDoCampo(contato.lid) === cleanLid);

// Uma fusão por vez no processo: duas fontes podem trazer o mesmo par juntas.
let filaFusao: Promise<unknown> = Promise.resolve();

/**
 * Telefone conhecido para um LID: completa o contato que só tinha LID ou, se já existe
 * contato com o telefone, junta os dois (só com VERITAS_LID_JUNTAR=1). Em conflito não muda
 * nada, só registra. Devolve null quando nada mudou.
 */
export const resolveAndAutoMerge = (
  rawLid: string,
  rawPhone: string
): Promise<Contact | null> => {
  const vez = filaFusao.then(() => completarOuFundir(rawLid, rawPhone));
  filaFusao = vez.catch(() => undefined);
  return vez;
};

const completarOuFundir = async (
  rawLid: string,
  rawPhone: string
): Promise<Contact | null> => {
  const cleanLid = extractCleanLid(rawLid);
  const cleanPhone = extractCleanPhone(rawPhone);

  if (!cleanLid || !cleanPhone || cleanLid === cleanPhone) return null;

  const gravado = await saveLidMapping(`${cleanLid}@lid`, cleanPhone);
  if (gravado === "conflito") return null;

  // Procura contato que ficou registrado com o LID no campo number
  const achado = await Contact.findOne({
    where: {
      number: cleanLid,
      isGroup: false
    }
  });
  const soLid = achado && contatoSoLid(achado, cleanLid) ? achado : null;

  // Procura contato com o telefone real (com ou sem o 9º dígito)
  let realContact = await Contact.findOne({
    where: {
      number: cleanPhone,
      isGroup: false
    }
  });
  const outraForma = outraFormaDoTelefone(cleanPhone);
  if (!realContact && outraForma) {
    realContact = await Contact.findOne({
      where: { number: outraForma, isGroup: false }
    });
  }

  if (!soLid) return realContact;

  if (!realContact) {
    logger.info({
      info: "[Auto-Repair] Contato só com LID recebeu o telefone",
      contactId: soLid.id
    });
    await soLid.update({ number: cleanPhone, lid: `${cleanLid}@lid` });
    emitirContato(soLid);
    return soLid;
  }

  // Fase 0a (FMEA): o contato do telefone já tem OUTRO LID. Registra; com a trava não funde.
  const lidDoReal = lidDoCampo(realContact.lid);
  if (lidDoReal && lidDoReal !== cleanLid) {
    const bloqueado = travaConflitoLigada();
    registrarConflito({
      lid: cleanLid,
      telefones: [cleanPhone],
      origem: "telefone_com_outro_lid",
      contatos: [realContact.id, soLid.id],
      bloqueado
    });
    if (bloqueado) return null;
  }

  const semNome = !realContact.name || /^\d{10,}$/.test(realContact.name);
  const { juntou } = await fundirContatos(soLid, realContact, {
    lid: `${cleanLid}@lid`,
    ...(semNome && soLid.name && !/^\d{10,}$/.test(soLid.name)
      ? { name: soLid.name }
      : {})
  });
  // Junção desligada, ou chegou conversa nova no contato antigo durante a troca.
  if (!juntou) return null;

  logger.info({
    info: "[Auto-Merge] Contato só com LID juntado ao contato do telefone",
    soLidId: soLid.id,
    realId: realContact.id
  });
  emitirContato(realContact);
  return realContact;
};

/**
 * Resolução assíncrona em segundo plano de tickets com LID via USync
 */
export const resolvePendingLidTickets = async (wbot: any): Promise<number> => {
  if (!wbot || !wbot.id) return 0;
  let resolvedCount = 0;
  try {
    const pendingTickets = await Ticket.findAll({
      where: {
        whatsappId: wbot.id
      },
      include: [
        {
          model: Contact,
          as: "contact",
          where: {
            isGroup: false
          }
        }
      ],
      limit: 60
    });

    for (const t of pendingTickets) {
      const currentNumber = (t.contact?.number || "").replace(/\D/g, "");
      if (currentNumber.length >= 14) {
        const lid = t.contact.lid || `${currentNumber}@lid`;
        const resolved = await resolveLidToPhoneNumber(lid, wbot);
        if (resolved) {
          await resolveAndAutoMerge(lid, resolved);
          resolvedCount++;
          logger.info(`[LidWorker] Ticket #${t.id} resolvido de LID ${lid} -> Telefone ${resolved}`);
        }
        await new Promise(r => setTimeout(r, 200));
      }
    }
  } catch (err: any) {
    logger.debug({ info: "Error in resolvePendingLidTickets", error: err.message });
  }
  return resolvedCount;
};

