// De onde sai o par LID e telefone. Só extração: não grava, não consulta o WhatsApp.
//
// A whaileys 6.5.1 lê parte dos atributos e descarta o resto (recipient_pn, participantes de
// grupo, resposta do usync, phoneNumberToLidMappings do histórico, lidJid/pnJid dos contatos).
// Aqui o par é lido do nó e do proto originais.
//
// Regra: quem decide se é LID ou telefone é o sufixo do JID, nunca a quantidade de dígitos
// (há LID com 11, 12 e 13 dígitos). E os dois lados vêm sempre do MESMO papel (remetente,
// participante ou destinatário): cruzar papéis daria o telefone de uma pessoa ao LID de outra.

export interface ParLid {
  lid: string;
  telefone: string;
}

export const ehJidLid = (v?: unknown): v is string =>
  typeof v === "string" && /^\d+(_\d+)?(:\d+)?@(hosted\.)?lid$/i.test(v);

export const ehJidTelefone = (v?: unknown): v is string =>
  typeof v === "string" &&
  /^\d+(_\d+)?(:\d+)?@(s\.whatsapp\.net|c\.us|hosted)$/i.test(v);

const usuario = (jid: string): string => jid.split("@")[0].split(/[:_]/)[0];

// Monta o par com o primeiro LID e o primeiro telefone da lista (todos do mesmo papel).
export const montarPar = (...jids: unknown[]): ParLid | null => {
  const lid = jids.find(ehJidLid) as string | undefined;
  const telefone = jids.find(ehJidTelefone) as string | undefined;
  if (!lid || !telefone) return null;
  return {
    lid: `${usuario(lid)}@lid`,
    telefone: `${usuario(telefone)}@s.whatsapp.net`
  };
};

const somar = (pares: ParLid[], ...jids: unknown[]): void => {
  const par = montarPar(...jids);
  if (par && !pares.some(p => p.lid === par.lid && p.telefone === par.telefone))
    pares.push(par);
};

const PROFUNDIDADE_MAXIMA = 6;

const percorrer = (no: any, pares: ParLid[], nivel: number): void => {
  if (!no || typeof no !== "object" || nivel > PROFUNDIDADE_MAXIMA) return;
  const a = no.attrs || {};
  const filhos: any[] = Array.isArray(no.content) ? no.content : [];

  // Participante de grupo: jid + phone_number (grupo em LID) ou jid + lid (grupo em telefone).
  if (no.tag === "participant") somar(pares, a.jid, a.phone_number, a.lid);
  // Resposta do usync: <user jid="telefone"><lid val/></user> (envio e onWhatsApp) ou
  // <user jid="lid" pn_jid="telefone"/> (pergunta por LID, só quando o servidor revela).
  if (no.tag === "user") {
    const lid = filhos.find(f => f?.tag === "lid");
    somar(pares, a.jid, a.pn_jid, lid?.attrs?.val);
  }
  // Chamada: quem ligou.
  if (a["call-creator"] && a.caller_pn)
    somar(pares, a["call-creator"], a.caller_pn);

  filhos.forEach(f => percorrer(f, pares, nivel + 1));
};

// Nó bruto do WhatsApp: message, receipt, notification, call e iq.
export const paresDoNo = (no: any): ParLid[] => {
  const pares: ParLid[] = [];
  const a = no?.attrs || {};
  somar(
    pares,
    a.participant || a.from,
    a.participant_pn,
    a.participant_lid,
    a.sender_pn,
    a.sender_lid
  );
  somar(
    pares,
    a.recipient,
    a.recipient_pn,
    a.recipient_lid,
    a.peer_recipient_pn,
    a.peer_recipient_lid
  );
  percorrer(no, pares, 0);
  return pares;
};

export interface LadosDoContato {
  lid?: string;
  telefone?: string;
}

// Chave da mensagem (whaileys): LID e telefone de QUEM É O CONTATO da conversa.
// Mensagem nossa: o contato é o destinatário; senderLid/senderPn seriam a própria conta.
export const ladosDaChave = (chave: any): LadosDoContato => {
  const k = chave || {};
  let jids: unknown[];
  if (/@(g\.us|broadcast)$/.test(k.remoteJid || "")) {
    jids = [
      k.participantLid,
      k.participant_lid,
      k.participantPn,
      k.participant_pn,
      k.participant
    ];
  } else if (k.fromMe) {
    jids = [
      k.recipientLid,
      k.recipient_lid,
      k.recipientPn,
      k.recipient_pn,
      k.peerRecipientPn,
      k.peer_recipient_pn,
      k.remoteJid
    ];
  } else {
    jids = [k.senderLid, k.sender_lid, k.senderPn, k.sender_pn, k.remoteJid];
  }
  const lid = jids.find(ehJidLid) as string | undefined;
  const telefone = jids.find(ehJidTelefone) as string | undefined;
  return {
    lid: lid && `${usuario(lid)}@lid`,
    telefone: telefone && `${usuario(telefone)}@s.whatsapp.net`
  };
};

// proto.HistorySync já decodificado: a lista pronta de pares e o que cada conversa traz.
export const paresDoHistorico = (historico: any): ParLid[] => {
  const pares: ParLid[] = [];
  const vistos = new Set<string>();
  const juntar = (...jids: unknown[]): boolean => {
    const par = montarPar(...jids);
    if (!par) return false;
    const chave = `${par.lid}|${par.telefone}`;
    if (!vistos.has(chave)) {
      vistos.add(chave);
      pares.push(par);
    }
    return true;
  };
  (historico?.phoneNumberToLidMappings || []).forEach((m: any) =>
    juntar(m?.lidJid, m?.pnJid)
  );
  (historico?.conversations || []).forEach((c: any) => {
    if (juntar(c?.id, c?.pnJid, c?.lidJid) || !ehJidLid(c?.id)) return;
    // Conversa em LID sem pnJid: o recibo da mensagem que NÓS enviamos traz o destinatário.
    const enviada = (c.messages || []).find(
      (m: any) =>
        m?.message?.key?.fromMe &&
        ehJidTelefone(m.message.userReceipt?.[0]?.userJid)
    );
    if (enviada) juntar(c.id, enviada.message.userReceipt[0].userJid);
  });
  return pares;
};

// proto.SyncActionData já decodificado: contato salvo no celular e "telefone deste LID".
export const paresDaAcao = (acao: any): ParLid[] => {
  const contato = acao?.value?.contactAction;
  const doLid = acao?.value?.pnForLidChatAction;
  if (!contato && !doLid) return [];
  let jid: unknown;
  try {
    [, jid] = JSON.parse(Buffer.from(acao.index).toString());
  } catch {
    return [];
  }
  const par = contato
    ? montarPar(jid, contato.lidJid, contato.pnJid)
    : montarPar(jid, doLid.pnJid);
  return par ? [par] : [];
};
