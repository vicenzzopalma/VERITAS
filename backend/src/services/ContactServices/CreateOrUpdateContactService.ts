import { Op } from "sequelize";
import { getIO } from "../../libs/socket";
import Contact from "../../models/Contact";
import { logger } from "../../utils/logger";
import {
  saveLidMapping,
  resolveLidToPhoneNumber
} from "../WbotServices/LidResolutionService";
import { fundirContatos } from "./FundirContatosService";
import {
  lidLimpo,
  lidValido,
  mesmoTelefone,
  lidDoCampo,
  outraFormaDoTelefone,
  registrarConflito,
  telefoneReal,
  travaConflitoLigada
} from "../../helpers/lidConflitos";

interface ExtraInfo {
  name: string;
  value: string;
}

interface Request {
  name: string;
  number: string;
  lid?: string;
  isGroup: boolean;
  email?: string;
  profilePicUrl?: string;
  extraInfo?: ExtraInfo[];
}

const isRealName = (name?: string, number?: string, lid?: string): boolean => {
  if (!name || !name.trim()) return false;
  const cleanName = name.trim();
  if (number && cleanName === number) return false;
  if (lid && (cleanName === lid || cleanName === lid.split("@")[0] || cleanName === lid.split(":")[0])) return false;
  if (/^\d{10,}$/.test(cleanName)) return false;
  return true;
};

const isRealPhoneNumber = (num?: string): boolean => {
  if (!num || !num.trim()) return false;
  const clean = num.replace(/\D/g, "");
  if (clean.length >= 10 && clean.length <= 13) return true;
  return false;
};

const emitContact = (action: "update" | "create", contact: Contact) => {
  try {
    const io = getIO();
    io.emit("contact", { action, contact });
  } catch (err) {
    logger.warn("Socket IO not ready to emit contact");
  }
};

const CreateOrUpdateContactService = async ({
  name,
  number: rawNumber,
  lid: rawLid,
  profilePicUrl,
  isGroup,
  email = "",
  extraInfo = []
}: Request): Promise<Contact> => {
  const isActuallyGroup = Boolean(
    isGroup ||
    rawNumber.includes("@g.us") ||
    rawNumber.startsWith("120363") ||
    rawNumber.replace(/\D/g, "").startsWith("120363") ||
    rawNumber.replace(/\D/g, "").length >= 16
  );

  // Só aceita LID com forma de LID: jid de telefone nunca vai para Contacts.lid.
  const lid = lidValido(rawLid) ? rawLid : undefined;

  let number = isActuallyGroup ? rawNumber.replace(/[^0-9]/g, "") : rawNumber.replace(/[^0-9]/g, "");
  if (!number && !lid) throw new Error("Either number or lid must be provided");

  const baseLid = isActuallyGroup ? "" : (lidValido(lid) || lidLimpo(lidValido(rawNumber)));

  // Se o número recebido for o próprio LID (de qualquer tamanho), tenta resolver para telefone real
  if (!isActuallyGroup && number && (number.length >= 14 || number === baseLid)) {
    const resolvedPhone = await resolveLidToPhoneNumber(`${baseLid || number}@lid`);
    if (resolvedPhone) {
      number = resolvedPhone;
    }
  }

  // LID com 10 a 13 dígitos tem cara de telefone: continuar igual ao LID é não ter telefone.
  const temTelefone = isRealPhoneNumber(number) && number !== baseLid;
  const soTemLid = (c: Contact): boolean =>
    !isRealPhoneNumber(c.number) || c.number.replace(/\D/g, "") === lidDoCampo(c.lid);

  // Se temos LID e telefone real, armazena no mapeamento persistente
  if (!isActuallyGroup && baseLid && temTelefone) {
    await saveLidMapping(`${baseLid}@lid`, number, 0, name);
  }

  // 1. Busca defensiva por número
  let contactByNumber = temTelefone
    ? await Contact.findOne({
        where: {
          number,
          isGroup: isActuallyGroup
        }
      })
    : null;

  // 2. Busca defensiva por LID
  let contactByLid = baseLid
    ? await Contact.findOne({
        where: {
          isGroup: false,
          [Op.or]: [
            { lid: `${baseLid}@lid` },
            { lid: baseLid },
            { lid: { [Op.gte]: `${baseLid}:`, [Op.lt]: `${baseLid};` } },
            // LID curto pode ser igual ao telefone de outra pessoa: só pelo campo lid.
            ...(baseLid.length >= 14 ? [{ number: baseLid }] : [])
          ]
        }
      })
    : null;

  // Contato só com LID prestes a receber o telefone: se a pessoa já está cadastrada com a
  // outra forma do número (9º dígito), junta em vez de criar um segundo contato.
  if (!contactByNumber && temTelefone && contactByLid && soTemLid(contactByLid)) {
    const outraForma = outraFormaDoTelefone(number);
    if (outraForma) {
      contactByNumber = await Contact.findOne({
        where: { number: outraForma, isGroup: false }
      });
    }
  }

  if (contactByNumber && contactByLid && contactByNumber.id !== contactByLid.id) {
    const targetContact = contactByNumber;
    const sourceContact = contactByLid;

    // Fase 0a do negociador (FMEA): o contato achado pelo LID já tem OUTRO telefone real,
    // ou o contato do telefone já tem OUTRO LID. Fundir seria escolher um lado sozinho.
    // Registra sempre e não funde (VERITAS_LID_CONFLITO_TRAVA=0 volta a fundir).
    const telefoneDoLid = soTemLid(sourceContact)
      ? ""
      : telefoneReal(sourceContact.number);
    const lidDoTelefone = lidDoCampo(targetContact.lid);
    let origemConflito: "lid_de_outro_contato" | "telefone_com_outro_lid" | null = null;
    if (telefoneDoLid && !mesmoTelefone(telefoneDoLid, number)) {
      origemConflito = "lid_de_outro_contato";
    } else if (lidDoTelefone && baseLid && lidDoTelefone !== baseLid) {
      origemConflito = "telefone_com_outro_lid";
    }
    if (origemConflito) {
      const bloqueado = travaConflitoLigada();
      registrarConflito({
        lid: baseLid,
        telefones: [number, telefoneDoLid, targetContact.number],
        origem: origemConflito,
        contatos: [targetContact.id, sourceContact.id],
        bloqueado
      });
      if (bloqueado) return targetContact;
    }

    const bestName = isRealName(name, number, lid)
      ? name
      : isRealName(targetContact.name, targetContact.number, targetContact.lid)
      ? targetContact.name
      : isRealName(sourceContact.name, sourceContact.number, sourceContact.lid)
      ? sourceContact.name
      : targetContact.name || sourceContact.name;

    if (!(await fundirContatos(sourceContact, targetContact))) {
      // O contato antigo ficou (recebeu conversa no meio da junção). O LID é único e continua
      // com ele; a próxima mensagem tenta juntar de novo.
      return targetContact;
    }

    await targetContact.update({
      name: bestName,
      lid: (lidValido(sourceContact.lid) && sourceContact.lid) || (baseLid ? `${baseLid}@lid` : targetContact.lid),
      profilePicUrl: profilePicUrl || targetContact.profilePicUrl || sourceContact.profilePicUrl
    });

    emitContact("update", targetContact);
    return targetContact;
  }

  if (contactByNumber) {
    const updateData: any = {
      lid: (baseLid ? `${baseLid}@lid` : contactByNumber.lid) || contactByNumber.lid,
      profilePicUrl: profilePicUrl || contactByNumber.profilePicUrl
    };

    // Fase 0a (FMEA): telefone que já tem outro LID recebendo um LID novo.
    const lidAtual = lidDoCampo(contactByNumber.lid);
    if (lidAtual && baseLid && lidAtual !== baseLid) {
      const bloqueado = travaConflitoLigada();
      registrarConflito({
        lid: baseLid,
        telefones: [number, contactByNumber.number],
        origem: "telefone_com_outro_lid",
        contatos: [contactByNumber.id],
        bloqueado
      });
      if (bloqueado) updateData.lid = contactByNumber.lid;
    }

    // Atualiza o number se o existente era um LID e agora temos o número real
    if (temTelefone && (!isRealPhoneNumber(contactByNumber.number) || contactByNumber.number.length >= 14)) {
      updateData.number = number;
    }

    if (
      isRealName(name, number, lid) &&
      (!isRealName(contactByNumber.name, contactByNumber.number, contactByNumber.lid) || name.length > contactByNumber.name.length)
    ) {
      updateData.name = name;
    }

    await contactByNumber.update(updateData);
    emitContact("update", contactByNumber);
    return contactByNumber;
  }

  if (contactByLid) {
    const updateData: any = {
      profilePicUrl: profilePicUrl || contactByLid.profilePicUrl
    };

    if (baseLid && !contactByLid.lid) {
      updateData.lid = `${baseLid}@lid`;
    }

    // Fase 0a (FMEA): LID resolvido para um telefone diferente do que o contato já tem.
    // O comportamento segue igual (o telefone antigo fica); só registra o conflito.
    const telefoneAtual = soTemLid(contactByLid)
      ? ""
      : telefoneReal(contactByLid.number);
    if (
      telefoneAtual &&
      temTelefone &&
      !mesmoTelefone(telefoneAtual, number)
    ) {
      registrarConflito({
        lid: baseLid,
        telefones: [number, telefoneAtual],
        origem: "lid_de_outro_contato",
        contatos: [contactByLid.id],
        bloqueado: false
      });
    }

    if (temTelefone && soTemLid(contactByLid)) {
      updateData.number = number;
    }

    if (
      isRealName(name, number, lid) &&
      (!isRealName(contactByLid.name, contactByLid.number, contactByLid.lid) || name.length > contactByLid.name.length)
    ) {
      updateData.name = name;
    }

    await contactByLid.update(updateData);
    emitContact("update", contactByLid);
    return contactByLid;
  }

  // 3. Inserção blindada com captura de colisão de chave única (UNIQUE constraint fallback)
  try {
    const created = await Contact.create({
      name,
      number,
      lid,
      profilePicUrl,
      email,
      isGroup: isActuallyGroup,
      extraInfo
    });

    emitContact("create", created);
    return created;
  } catch (err: any) {
    if (err.name === "SequelizeUniqueConstraintError" || err.message?.includes("UNIQUE constraint failed")) {
      logger.warn({
        info: "Unique constraint collision caught in CreateOrUpdateContactService, applying update fallback",
        number,
        lid
      });

      // Busca o registro existente que colidiu
      const existing = await Contact.findOne({
        where: {
          [Op.or]: [
            ...(number ? [{ number }] : []),
            ...(lid ? [{ lid }] : [])
          ]
        }
      });

      if (existing) {
        await existing.update({
          name: isRealName(name, number, lid) ? name : existing.name,
          lid: lid || existing.lid,
          profilePicUrl: profilePicUrl || existing.profilePicUrl
        });
        emitContact("update", existing);
        return existing;
      }
    }
    throw err;
  }
};

export default CreateOrUpdateContactService;
