"use strict";
// Arquivo do VERITAS, copiado para whaileys/lib/Utils pelo scripts/remendo-whaileys.js.
// Não edite a cópia em node_modules: edite a de backend/scripts/remendo-whaileys.
Object.defineProperty(exports, "__esModule", { value: true });
const util_1 = require("util");
const zlib_1 = require("zlib");
const boom_1 = require("@hapi/boom");
const WAProto_1 = require("../../WAProto");
const WABinary_1 = require("../WABinary");

exports.VERSAO_REMENDO = 1;

const inflar = (0, util_1.promisify)(zlib_1.inflate);
const { Type } = WAProto_1.proto.Message.ProtocolMessage;

// Tamanho máximo do histórico já aberto. O evento "historico_tamanho" registra o uso real,
// para rever este número.
const LIMITE_MB = Number(process.env.WHAILEYS_LIMITE_HISTORICO_MB) || 128;
exports.LIMITE_HISTORICO = LIMITE_MB * 1024 * 1024;

const avisar = (config, evento) => {
    try {
        if (config && config.registroSeguranca)
            config.registroSeguranca(evento);
    }
    catch (_a) {
        // o registro é auxiliar: nunca pode atrapalhar a mensagem
    }
};

// ---------------------------------------------------------------- remetente

/** "usuario@tipo", sem o aparelho; undefined se não for telefone nem LID. */
const enderecoPessoa = (jid) => {
    const d = (0, WABinary_1.jidDecode)(jid);
    if (!d || !d.user)
        return undefined;
    const tipo = d.server === "c.us" ? "s.whatsapp.net" : d.server;
    return tipo === "s.whatsapp.net" || tipo === "lid" ? `${d.user}@${tipo}` : undefined;
};
exports.enderecoPessoa = enderecoPessoa;

/** Compara usuário E tipo: um LID com os mesmos dígitos do nosso telefone não somos nós. */
const somosNos = (jid, me) => {
    const alvo = enderecoPessoa(jid);
    return !!alvo && !!me && (alvo === enderecoPessoa(me.id) || alvo === enderecoPessoa(me.lid));
};
exports.somosNos = somosNos;

// O remetente é o informado pelo servidor e fica guardado fora da mensagem.
// Mensagem sem marca (não passou pelo decode) não é tratada como nossa.
const remetentes = new WeakMap();

/** Guarda quem o servidor disse que mandou. `fromMe` não serve: pode dar falso no nosso
 * celular quando o aviso chega pelo telefone com o LID ao lado. */
const marcarRemetente = (mensagem, attrs, me) => {
    const conversa = attrs.from;
    const coletiva = (0, WABinary_1.isJidGroup)(conversa) || (0, WABinary_1.isJidBroadcast)(conversa);
    const jid = coletiva ? attrs.participant : conversa;
    remetentes.set(mensagem, { jid, nosso: somosNos(jid, me), semLidProprio: !(me && me.lid) });
};
exports.marcarRemetente = marcarRemetente;

const veioDeNos = (mensagem) => {
    const r = remetentes.get(mensagem);
    return !!r && r.nosso;
};
exports.veioDeNos = veioDeNos;

// ------------------------------------------------- avisos só do nosso celular

/** Aviso interno da conta: histórico, chaves ou resposta de reenvio. */
const tipoReservado = (mensagem) => {
    const { normalizeMessageContent } = require("./messages");
    const conteudo = normalizeMessageContent(mensagem && mensagem.message);
    const p = conteudo && conteudo.protocolMessage;
    if (!p)
        return undefined;
    if (p.type === Type.HISTORY_SYNC_NOTIFICATION || p.historySyncNotification)
        return "historico";
    if (p.type === Type.APP_STATE_SYNC_KEY_SHARE || p.appStateSyncKeyShare)
        return "chaves";
    if (p.type === Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE ||
        p.peerDataOperationRequestResponseMessage)
        return "reenvio";
    return undefined;
};
exports.tipoReservado = tipoReservado;

/** true = aviso reservado que não veio do nosso número nem do nosso LID: não processar. */
const deveRecusar = (mensagem, config) => {
    const tipo = tipoReservado(mensagem);
    if (!tipo || veioDeNos(mensagem))
        return false;
    const r = remetentes.get(mensagem) || {};
    const d = (0, WABinary_1.jidDecode)(r.jid);
    avisar(config, {
        evento: "aviso_recusado",
        tipo,
        id: mensagem.key && mensagem.key.id,
        // só o tipo do endereço: telefone e LID não vão para o log
        remetente: d ? d.server : "desconhecido",
        semLidProprio: r.semLidProprio
    });
    return true;
};
exports.deveRecusar = deveRecusar;

// ------------------------------------------------------- tamanho do histórico

const grandeDemais = (config, etapa) => {
    avisar(config, { evento: "historico_grande_demais", etapa, limite: exports.LIMITE_HISTORICO });
    return new boom_1.Boom("histórico acima do limite de tamanho", { statusCode: 413 });
};

/** Junta o download sem passar do limite. */
const juntarHistorico = async (stream, config) => {
    const partes = [];
    let total = 0;
    for await (const parte of stream) {
        total += parte.length;
        if (total > exports.LIMITE_HISTORICO) {
            stream.destroy();
            throw grandeDemais(config, "download");
        }
        partes.push(parte);
    }
    return Buffer.concat(partes);
};
exports.juntarHistorico = juntarHistorico;

const descompactarHistorico = async (compactado, config) => {
    let aberto;
    try {
        aberto = await inflar(compactado, { maxOutputLength: exports.LIMITE_HISTORICO });
    }
    catch (erro) {
        if (erro && erro.code === "ERR_BUFFER_TOO_LARGE")
            throw grandeDemais(config, "descompactar");
        throw erro;
    }
    avisar(config, {
        evento: "historico_tamanho",
        compactado: compactado.length,
        aberto: aberto.length
    });
    return aberto;
};
exports.descompactarHistorico = descompactarHistorico;

// ---------------------------------------------------------- endereço da mídia

/** Devolve o endereço normalizado, ou undefined se não for https em *.whatsapp.net. */
const enderecoWhatsApp = (endereco) => {
    let u;
    try {
        u = new URL(String(endereco));
    }
    catch (_a) {
        return undefined;
    }
    const doWhatsApp = u.hostname === "whatsapp.net" || u.hostname.endsWith(".whatsapp.net");
    if (u.protocol !== "https:" || !doWhatsApp || u.port || u.username || u.password)
        return undefined;
    return u.href;
};
exports.enderecoWhatsApp = enderecoWhatsApp;

const recusarEndereco = () => new boom_1.Boom("endereço de mídia fora do WhatsApp", { statusCode: 400 });

/** `url` do WhatsApp; senão o caminho no servidor padrão; senão recusa. */
const escolherEndereco = (url, directPath, montar) => {
    const escolhido = enderecoWhatsApp(url) ||
        (typeof directPath === "string" && directPath.startsWith("/")
            ? enderecoWhatsApp(montar(directPath))
            : undefined);
    if (!escolhido)
        throw recusarEndereco();
    return escolhido;
};
exports.escolherEndereco = escolherEndereco;

/** Baixa conferindo também cada redirecionamento, que o axios seguiria sem perguntar. */
const abrirMidia = async (baixar, endereco, opcoes) => {
    let atual = endereco;
    for (let saltos = 0; saltos <= 5; saltos++) {
        const permitido = enderecoWhatsApp(atual);
        if (!permitido)
            throw recusarEndereco();
        try {
            return await baixar(permitido, { ...opcoes, maxRedirects: 0 });
        }
        catch (erro) {
            const r = erro && erro.response;
            const destino = r && r.status >= 300 && r.status < 400 && r.headers && r.headers.location;
            if (!destino)
                throw erro;
            if (r.data && r.data.destroy)
                r.data.destroy();
            atual = new URL(destino, permitido).href;
        }
    }
    throw new boom_1.Boom("redirecionamentos demais na mídia", { statusCode: 400 });
};
exports.abrirMidia = abrirMidia;

// ------------------------------------------------------------ pedido de reenvio

// Para quem cada mensagem foi: conta + id -> endereços. Vale por processo, como os caches de
// mensagem que ele protege.
const MAX_ENVIOS = 10000;
const envios = new Map();
const chaveEnvio = (me, id) => `${enderecoPessoa(me && me.id)}|${id}`;

const registrarEnvio = (me, id, conversas, aparelhos) => {
    const chave = chaveEnvio(me, id);
    const quem = envios.get(chave) || new Set();
    for (const jid of [...conversas, me && me.id, me && me.lid]) {
        const e = enderecoPessoa(jid) || jid;
        if (e)
            quem.add(e);
    }
    for (const { user, lid } of aparelhos) {
        if (lid)
            quem.add(`${lid}@lid`);
        if (user && user !== lid)
            quem.add(`${user}@s.whatsapp.net`);
    }
    envios.delete(chave);
    envios.set(chave, quem);
    if (envios.size > MAX_ENVIOS)
        envios.delete(envios.keys().next().value);
};
exports.registrarEnvio = registrarEnvio;

/** A mensagem `id`, enviada por esta conta, foi para `jid`? (telefone, LID ou grupo) */
const foiEnviadaPara = (me, id, jid) => {
    const quem = envios.get(chaveEnvio(me, id));
    return !!quem && !!jid && quem.has(enderecoPessoa(jid) || jid);
};
exports.foiEnviadaPara = foiEnviadaPara;

/** O cache de enviadas da lib é achado só pelo id e é comum a todas as conexões: só vale
 * para quem recebeu a mensagem. Fora disso quem decide é o getMessage. */
const buscarParaReenvio = (key, id, me, cache, getMessage) => {
    const quemPede = (0, WABinary_1.isJidGroup)(key.remoteJid) ? key.remoteJid : key.participant || key.remoteJid;
    const doCache = cache && foiEnviadaPara(me, id, quemPede) ? cache.get(id) : undefined;
    return doCache || getMessage({ ...key, id });
};
exports.buscarParaReenvio = buscarParaReenvio;
