// Envio para @lid SEM sessão anterior, com o messages-send e o libsignal de verdade do
// whaileys. Só a rede é falsa: as consultas (usync e chaves) são respondidas por aparelhos
// simulados e a mensagem que iria para o socket é aberta com a chave de cada aparelho.
const mockRede: any = {};
jest.mock("whaileys/lib/Socket/groups", () => ({
  makeGroupsSocket: () => mockRede.sock
}));

import {
  Curve,
  decryptSignalProto,
  initAuthCreds,
  jidDecode,
  proto,
  unpadRandomMax16,
  xmppPreKey,
  xmppSignedPreKey
} from "whaileys";
import { conferirEnvioLid } from "../../../helpers/contactJid";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { makeMessagesSocket } = require("whaileys/lib/Socket/messages-send");

const LID = "123456789012345";
const FONE = "554799990000";
const MEU_FONE = "554799991111";
const MEU_LID = "200000000000009";

const chaves = (): any => {
  const dados: any = {};
  return {
    dados,
    get: async (tipo: string, ids: string[]) =>
      ids.reduce((r: any, id) => ({ ...r, [id]: dados[tipo]?.[id] }), {}),
    set: async (d: any) =>
      Object.entries(d).forEach(([t, v]: any) => {
        dados[t] = { ...dados[t], ...v };
      }),
    transaction: async (f: any) => f()
  };
};

const numeroBytes = (n: number, t: number): Buffer => {
  const b = Buffer.alloc(t);
  b.writeUIntBE(n, 0, t);
  return b;
};

// Um aparelho com chaves próprias, capaz de abrir o que foi cifrado para ele.
const aparelho = (): any => {
  const creds = initAuthCreds();
  const pre = Curve.generateKeyPair();
  const keys = chaves();
  keys.dados["pre-key"] = { 1: pre };
  return { creds, keys, pre };
};

interface Cenario {
  // jid consultado -> resposta do usync
  usync: Record<string, { jid: string; lid?: string; ids: number[] }>;
}

const montar = (c: Cenario, meuLid: string | undefined = `${MEU_LID}:5@lid`): any => {
  const aparelhos: Record<string, any> = {};
  const enviados: any[] = [];
  const creds: any = initAuthCreds();
  creds.me = { id: `${MEU_FONE}:5@s.whatsapp.net`, lid: meuLid };
  creds.account = {
    details: Buffer.from("a"),
    accountSignatureKey: Buffer.alloc(32),
    accountSignature: Buffer.alloc(64),
    deviceSignature: Buffer.alloc(64)
  };
  const keys = chaves();
  const pedidosChave: string[] = [];
  const query = async (iq: any): Promise<any> => {
    if (iq.attrs.xmlns === "usync") {
      const lista = iq.content[0].content[1].content;
      return {
        tag: "iq",
        attrs: {},
        content: [
          {
            tag: "usync",
            attrs: {},
            content: [
              {
                tag: "list",
                attrs: {},
                content: lista
                  .map((u: any) => c.usync[u.attrs.jid])
                  .filter(Boolean)
                  .map((r: any) => ({
                    tag: "user",
                    attrs: { jid: r.jid },
                    content: [
                      {
                        tag: "devices",
                        attrs: {},
                        content: [
                          {
                            tag: "device-list",
                            attrs: {},
                            content: r.ids.map((id: number) => ({
                              tag: "device",
                              attrs: { id: String(id), "key-index": "1" }
                            }))
                          }
                        ]
                      },
                      ...(r.lid ? [{ tag: "lid", attrs: { val: r.lid } }] : [])
                    ]
                  }))
              }
            ]
          }
        ]
      };
    }
    const users = iq.content[0].content;
    return {
      tag: "iq",
      attrs: {},
      content: [
        {
          tag: "list",
          attrs: {},
          content: users.map((u: any) => {
            const { jid } = u.attrs;
            pedidosChave.push(jid);
            const a = (aparelhos[jid] = aparelhos[jid] || aparelho());
            return {
              tag: "user",
              attrs: { jid },
              content: [
                { tag: "registration", attrs: {}, content: numeroBytes(a.creds.registrationId, 4) },
                { tag: "identity", attrs: {}, content: Buffer.from(a.creds.signedIdentityKey.public) },
                xmppSignedPreKey(a.creds.signedPreKey),
                xmppPreKey(a.pre, 1)
              ]
            };
          })
        }
      ]
    };
  };
  const logger: any = { child: () => logger, debug: jest.fn(), trace: jest.fn(), warn: jest.fn(), info: jest.fn(), fatal: jest.fn(), error: jest.fn() };
  mockRede.sock = {
    ev: { on: jest.fn(), emit: jest.fn(), off: jest.fn() },
    authState: { creds, keys },
    user: creds.me,
    upsertMessage: jest.fn(),
    query,
    generateMessageTag: () => "1",
    sendNode: async (n: any) => {
      enviados.push(n);
    },
    fetchPrivacySettings: jest.fn(),
    groupMetadata: jest.fn(),
    groupToggleEphemeral: jest.fn()
  };
  const wbot = makeMessagesSocket({ logger, emitOwnEvents: false });
  const abrir = async (jid: string, no: any): Promise<any> => {
    const a = aparelhos[jid];
    const enc = no.content[0];
    const claro = await decryptSignalProto(`${MEU_LID}:5@lid`, enc.attrs.type, enc.content, a);
    return proto.Message.decode(unpadRandomMax16(claro));
  };
  return { wbot, enviados, pedidosChave, abrir, keys };
};

const eu = { jid: `${MEU_FONE}@s.whatsapp.net`, lid: `${MEU_LID}@lid`, ids: [0, 5, 8] };
const destinos = (no: any): any[] =>
  no.content.find((n: any) => n.tag === "participants").content;

describe("whaileys 6.5.1: envio para @lid sem sessão anterior", () => {
  it("busca as chaves pelo LID, cifra para todos os aparelhos e o contato abre", async () => {
    const t = montar({
      usync: {
        [`${MEU_FONE}@s.whatsapp.net`]: eu,
        [`${LID}@lid`]: { jid: `${LID}@lid`, ids: [0, 3] }
      }
    });
    await conferirEnvioLid(t.wbot, `${LID}@lid`);
    await t.wbot.sendMessage(`${LID}@lid`, { text: "oi" });

    expect(t.enviados).toHaveLength(1);
    const [msg] = t.enviados;
    expect(msg.attrs.to).toBe(`${LID}@lid`);
    expect(msg.content.some((n: any) => n.tag === "device-identity")).toBe(true);

    const nos = destinos(msg);
    expect(nos.map(n => n.attrs.jid).sort()).toEqual(
      [`${LID}@lid`, `${LID}:3@lid`, `${MEU_LID}@lid`, `${MEU_LID}:8@lid`].sort()
    );
    expect(nos.every(n => n.content[0].attrs.type === "pkmsg")).toBe(true);
    expect(t.pedidosChave.every((j: string) => j.endsWith("@lid"))).toBe(true);
    expect(Object.keys(t.keys.dados.session)).toContain(`${LID}.0`);

    for (const no of nos) {
      const m = await t.abrir(no.attrs.jid, no);
      if (jidDecode(no.attrs.jid)!.user === LID) {
        expect(m.extendedTextMessage?.text).toBe("oi");
      } else {
        // Cópia para os nossos aparelhos: aponta para a conversa @lid.
        expect(m.deviceSentMessage?.destinationJid).toBe(`${LID}@lid`);
        expect(m.deviceSentMessage?.message?.extendedTextMessage?.text).toBe("oi");
      }
    }
  });

  it("telefone com LID já saía cifrado para os mesmos endereços @lid", async () => {
    const t = montar({
      usync: {
        [`${MEU_FONE}@s.whatsapp.net`]: eu,
        [`${FONE}@s.whatsapp.net`]: { jid: `${FONE}@s.whatsapp.net`, lid: `${LID}@lid`, ids: [0] }
      }
    });
    await conferirEnvioLid(t.wbot, `${FONE}@s.whatsapp.net`);
    await t.wbot.sendMessage(`${FONE}@s.whatsapp.net`, { text: "oi" });
    const [msg] = t.enviados;
    expect(msg.attrs.to).toBe(`${LID}@lid`);
    expect(msg.attrs.peer_recipient_pn).toBe(`${FONE}@s.whatsapp.net`);
    expect(destinos(msg).map(n => n.attrs.jid)).toContain(`${LID}@lid`);
  });

  it("consulta sem o LID da própria conta: a biblioteca erraria o destino", async () => {
    const usync = {
      [`${MEU_FONE}@s.whatsapp.net`]: { ...eu, lid: undefined },
      [`${LID}@lid`]: { jid: `${LID}@lid`, ids: [0] }
    };
    const semTrava = montar({ usync });
    await semTrava.wbot.sendMessage(`${LID}@lid`, { text: "oi" });
    expect(destinos(semTrava.enviados[0]).map(n => n.attrs.jid)).toContain(
      `${LID}@s.whatsapp.net`
    );

    // Com o preparo, o LID da conta vem das credenciais e tudo sai por @lid.
    const t = montar({ usync });
    await conferirEnvioLid(t.wbot, `${LID}@lid`);
    await t.wbot.sendMessage(`${LID}@lid`, { text: "oi" });
    const nos = destinos(t.enviados[0]);
    expect(nos.map(n => n.attrs.jid).sort()).toEqual(
      [`${LID}@lid`, `${MEU_LID}@lid`, `${MEU_LID}:8@lid`].sort()
    );
    const doContato = nos.find(n => n.attrs.jid === `${LID}@lid`);
    const m = await t.abrir(`${LID}@lid`, doContato);
    expect(m.extendedTextMessage?.text).toBe("oi");
  });

  it("conta que ainda não tem LID recusa em vez de errar o destino", async () => {
    const t = montar(
      {
        usync: {
          [`${MEU_FONE}@s.whatsapp.net`]: { ...eu, lid: undefined },
          [`${LID}@lid`]: { jid: `${LID}@lid`, ids: [0] }
        }
      },
      ""
    );
    await expect(conferirEnvioLid(t.wbot, `${LID}@lid`)).rejects.toMatchObject({
      message: "ERR_LID_NAO_SUPORTADO"
    });
    expect(t.enviados).toHaveLength(0);
  });

  it("LID sem aparelho: a trava recusa em vez de mandar só a nossa cópia", async () => {
    const t = montar({ usync: { [`${MEU_FONE}@s.whatsapp.net`]: eu } });
    await expect(conferirEnvioLid(t.wbot, `${LID}@lid`)).rejects.toMatchObject({
      message: "ERR_LID_SEM_APARELHO"
    });
    expect(t.enviados).toHaveLength(0);
  });

  it("telefone não passa pela consulta extra", async () => {
    const wbot = { user: { id: "x" }, getUSyncDevices: jest.fn() };
    await conferirEnvioLid(wbot, `${FONE}@s.whatsapp.net`);
    await conferirEnvioLid(wbot, "120363000000000000@g.us");
    expect(wbot.getUSyncDevices).not.toHaveBeenCalled();
  });
});
