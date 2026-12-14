/*
 * Trava anti split-brain do Xeon.
 * Carregado com NODE_OPTIONS=--require <este arquivo> quando o reserva sobe SEM WhatsApp
 * (teste, pré-aquecimento ou promoção sem a VPS comprovadamente fora).
 * Bloqueia a criação de qualquer socket do WhatsApp (whaileys/baileys e whatsapp-web.js):
 * o backend sobe, faz login e lê tickets, mas não consegue abrir a sessão de nenhum número.
 */
"use strict";
const Module = require("module");
const origLoad = Module._load;
const MSG = "[XEON] WhatsApp desligado neste ambiente (trava anti split-brain)";
const blocked = function () {
  throw new Error(MSG);
};
const cache = new Map();

Module._load = function (request, parent, isMain) {
  const real = origLoad.apply(this, arguments);
  if (request === "whaileys" || request === "@whiskeysockets/baileys" || request === "baileys") {
    if (!cache.has(request)) {
      const copy = Object.assign({}, real);
      Object.defineProperty(copy, "__esModule", { value: true });
      copy.default = blocked;
      copy.makeWASocket = blocked;
      cache.set(request, copy);
    }
    return cache.get(request);
  }
  if (request === "whatsapp-web.js") {
    if (!cache.has(request)) {
      const copy = Object.assign({}, real);
      copy.Client = class extends real.Client {
        initialize() {
          return Promise.reject(new Error(MSG));
        }
      };
      cache.set(request, copy);
    }
    return cache.get(request);
  }
  return real;
};
// Segunda camada: nenhuma conexão de rede para os servidores do WhatsApp, mesmo que alguma biblioteca
// escape do bloqueio acima (por exemplo, um require por caminho interno).
const WA_HOST = /(^|\.)(whatsapp\.(net|com)|wa\.me)$/i;
const hostOf = (args) => {
  const a = args[0];
  if (a && typeof a === "object") return a.host || a.hostname || a.servername || "";
  if (typeof a === "string" && isNaN(Number(a))) return a;
  if (typeof args[1] === "string") return args[1];
  return "";
};
for (const modName of ["net", "tls"]) {
  const m = require(modName);
  const orig = m.connect;
  const guarded = function () {
    const h = String(hostOf(arguments) || "");
    if (WA_HOST.test(h)) throw new Error(MSG + ": conexão para " + h + " bloqueada");
    return orig.apply(this, arguments);
  };
  m.connect = guarded;
  if (modName === "net") m.createConnection = guarded;
}
process.env.VERITAS_WHATSAPP_BLOCKED = "1";
console.log(MSG);
