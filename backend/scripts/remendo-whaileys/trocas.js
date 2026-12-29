// Trocas de texto do remendo da whaileys 6.5.1. Cada `de` aparece uma única vez no arquivo
// original; os sha256 dizem se o arquivo está original, remendado ou desconhecido.
// Depois de mudar qualquer `para`, rode: node scripts/remendo-whaileys.js --calcular
const TRAVA = 'const trava_veritas_1 = require("./trava-veritas");\n';
const TRAVA_SOCKET = 'const trava_veritas_1 = require("../Utils/trava-veritas");\n';

module.exports = {
  versao: "6.5.1",
  arquivos: [
    {
      arquivo: "lib/Utils/decode-wa-message.js",
      antes: "0e25e387b4d564180b65b85714f1e570f9a4f80df25fefaf37b178e9df345a0b",
      depois: "c52e456092c809dde1671f819fb43daa35691d9c6732e8614b06a3ec0fd1cc6b",
      trocas: [
        {
          de: 'const signal_1 = require("./signal");\n',
          para: `const signal_1 = require("./signal");\n${TRAVA}`
        },
        {
          de: "    if (key.fromMe) {\n        fullMessage.status =",
          para:
            "    (0, trava_veritas_1.marcarRemetente)(fullMessage, stanza.attrs, auth.creds.me);\n" +
            "    if (key.fromMe) {\n        fullMessage.status ="
        }
      ]
    },
    {
      arquivo: "lib/Socket/chats.js",
      antes: "2eb8d764d0c476f2b3db1be1595b431000c6113b060bd811219b87af0e7f3e3d",
      depois: "ccc61bb03c01badd36ef5d9ad2880c963cd9060bd0ade9b27c213cbe19c30281",
      trocas: [
        {
          de: 'const WABinary_1 = require("../WABinary");\n',
          para: `const WABinary_1 = require("../WABinary");\n${TRAVA_SOCKET}`
        },
        {
          de: '        var _a;\n        ev.emit("messages.upsert", { messages: [msg], type });\n',
          para:
            "        var _a;\n" +
            "        // histórico, chaves e reenvio só valem se vierem do nosso número ou LID\n" +
            "        if ((0, trava_veritas_1.deveRecusar)(msg, config))\n" +
            "            return;\n" +
            '        ev.emit("messages.upsert", { messages: [msg], type });\n'
        }
      ]
    },
    {
      arquivo: "lib/Utils/process-message.js",
      antes: "87156ab09922c19947c6a20089a7fbba85727dfbbc820f7bbe5bed9a9e36d0da",
      depois: "8d8d82ec9ecaf5c75a26b2442be4620f1b470d6e71b14020710bb15c9cca32ba",
      trocas: [
        {
          de: 'const reporting_utils_1 = require("./reporting-utils");\n',
          para: `const reporting_utils_1 = require("./reporting-utils");\n${TRAVA}`
        },
        {
          de: "    var _a, _b, _c, _d, _e, _f;\n    const meId = creds.me.id;\n",
          para:
            "    var _a, _b, _c, _d, _e, _f;\n" +
            "    if ((0, trava_veritas_1.deveRecusar)(message, config))\n" +
            "        return;\n" +
            "    const meId = creds.me.id;\n"
        },
        {
          de: "downloadAndProcessHistorySyncNotification)(histNotification, options);",
          para: "downloadAndProcessHistorySyncNotification)(histNotification, options, config);"
        }
      ]
    },
    {
      arquivo: "lib/Utils/history.js",
      antes: "7e1a18720b713426499cd0165df88af5d441da7319fcbc6a27db216a025d112c",
      depois: "428bda438d8c3d6bab13ee73189506adac5e83577fd97afad3c411f476b12702",
      trocas: [
        {
          de:
            'const util_1 = require("util");\nconst zlib_1 = require("zlib");\n',
          para: ""
        },
        {
          de:
            'const messages_media_1 = require("./messages-media");\n' +
            "const inflatePromise = (0, util_1.promisify)(zlib_1.inflate);\n" +
            "const downloadHistory = async (msg, options) => {\n",
          para:
            `const messages_media_1 = require("./messages-media");\n${TRAVA}` +
            "const downloadHistory = async (msg, options, config) => {\n"
        },
        {
          de:
            "    const bufferArray = [];\n" +
            "    for await (const chunk of stream) {\n" +
            "        bufferArray.push(chunk);\n" +
            "    }\n" +
            "    let buffer = Buffer.concat(bufferArray);\n" +
            "    // decompress buffer\n" +
            "    buffer = await inflatePromise(buffer);\n",
          para:
            "    const compactado = await (0, trava_veritas_1.juntarHistorico)(stream, config);\n" +
            "    const buffer = await (0, trava_veritas_1.descompactarHistorico)(compactado, config);\n"
        },
        {
          de: "const downloadAndProcessHistorySyncNotification = async (msg, options) => {\n",
          para: "const downloadAndProcessHistorySyncNotification = async (msg, options, config) => {\n"
        },
        {
          de:
            "HistorySync.decode(await inflatePromise(msg.initialHistBootstrapInlinePayload))\n" +
            "        : await (0, exports.downloadHistory)(msg, options);\n",
          para:
            "HistorySync.decode(await (0, trava_veritas_1.descompactarHistorico)(msg.initialHistBootstrapInlinePayload, config))\n" +
            "        : await (0, exports.downloadHistory)(msg, options, config);\n"
        }
      ]
    },
    {
      arquivo: "lib/Utils/messages-media.js",
      antes: "99f0e47004b8889a79c6d9a5ec4f1ede6ad42a9acd4a84a8ff8178ad8faad4f0",
      depois: "b0946ff94372af0757dce17073baf7687e58b86dd409b8c4959c376c7ef6c24e",
      trocas: [
        {
          de: 'const generics_1 = require("./generics");\n',
          para: `const generics_1 = require("./generics");\n${TRAVA}`
        },
        {
          de: "    const downloadUrl = url || (0, exports.getUrlFromDirectPath)(directPath);\n",
          para:
            "    const downloadUrl = (0, trava_veritas_1.escolherEndereco)(url, directPath, exports.getUrlFromDirectPath);\n"
        },
        {
          de: "    const fetched = await (0, exports.getHttpStream)(downloadUrl, {\n",
          para:
            "    const fetched = await (0, trava_veritas_1.abrirMidia)(exports.getHttpStream, downloadUrl, {\n"
        }
      ]
    },
    {
      arquivo: "lib/Socket/messages-send.js",
      antes: "d8edc7593ec173bc7f99e1cb12e3a02058b1b50dbc2f3dbbb38fe45a1525aed1",
      depois: "3dea78072571342420fbca5abf01c8b1ac13e0d2fc15e9787656652cc1dfc5aa",
      trocas: [
        {
          de: 'const groups_1 = require("./groups");\n',
          para: `const groups_1 = require("./groups");\n${TRAVA_SOCKET}`
        },
        {
          de: "            logger.debug({ msgId }, `sending message to ${participants.length} devices`);\n",
          para:
            "            if (!isRetryResend)\n" +
            "                (0, trava_veritas_1.registrarEnvio)(authState.creds.me, msgId, [jid, destinationJid], isGroupOrStatus ? [] : devices);\n" +
            "            logger.debug({ msgId }, `sending message to ${participants.length} devices`);\n"
        }
      ]
    },
    {
      arquivo: "lib/Socket/messages-recv.js",
      antes: "93770ccebdf1862ecf227b9424532a24c8d1f721e6d3c8a00f80b7e9998b02b1",
      depois: "d90bf718a07d6248be0892ff8745470dea245623493a32119f634262b069960a",
      trocas: [
        {
          de: 'const messages_send_1 = require("./messages-send");\n',
          para: `const messages_send_1 = require("./messages-send");\n${TRAVA_SOCKET}`
        },
        {
          de:
            "ids.map(id => (sentMessagesCache === null || sentMessagesCache === void 0 ? void 0 : sentMessagesCache.get(id)) ||\n" +
            "            getMessage({ ...key, id })));\n",
          para:
            "ids.map(id => (0, trava_veritas_1.buscarParaReenvio)(key, id, authState.creds.me, sentMessagesCache, getMessage)));\n"
        },
        {
          de: "                        if (isAnyHistoryMsg) {\n",
          para:
            "                        if (isAnyHistoryMsg && (0, trava_veritas_1.veioDeNos)(msg)) {\n"
        }
      ]
    }
  ]
};
