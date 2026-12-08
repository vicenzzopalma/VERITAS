/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Link externo de conversa: token, validade, revogação, isolamento de
// conversa, mídia de outra conversa negada e HiddenMessages respeitado.
// Roda as rotas públicas reais num SQLite em memória.

import fs from "fs";
import os from "os";
import path from "path";

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), "shared-link-"));

jest.mock("../../../config/database", () => ({
  define: { charset: "utf8mb4", collate: "utf8mb4_bin" },
  dialect: "sqlite",
  storage: ":memory:",
  logging: false
}));
jest.mock("../../../config/upload", () => ({
  __esModule: true,
  default: { directory: mockDir }
}));
// express-rate-limit 7 usa "node:buffer", que o jest 26 não resolve
jest.mock("../../../middleware/rateLimiter", () => ({
  sharedLinkLimiter: (_req: any, _res: any, next: any) => next(),
  getClientIp: () => "127.0.0.1"
}));
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));

const request = require("supertest");
const express = require("express");
require("express-async-errors");

let sequelize: any;
let Link: any;
let HiddenMessage: any;
let svc: any;
let core: any;
let app: any;

beforeAll(async () => {
  sequelize = require("../../../database").default;
  Link = require("../../../models/SharedConversationLink").default;
  HiddenMessage = require("../../../models/HiddenMessage").default;
  svc = require("../../../services/SharedLinkServices/SharedConversationService");
  core = require("../../../services/SharedLinkServices/SharedLinkCore");
  await sequelize.sync();

  const Whatsapp = require("../../../models/Whatsapp").default;
  const Contact = require("../../../models/Contact").default;
  const Ticket = require("../../../models/Ticket").default;
  const Message = require("../../../models/Message").default;

  await Whatsapp.create({ id: 1, name: "CONEXAO A", status: "CONNECTED" });
  await Contact.bulkCreate([
    { id: 1, name: "Cliente Alvo", number: "556599749790" },
    { id: 2, name: "Outro Cliente", number: "5547900002222" }
  ]);
  await Ticket.bulkCreate([
    { id: 10, status: "closed", contactId: 1, whatsappId: 1 },
    { id: 11, status: "open", contactId: 1, whatsappId: 1 },
    { id: 20, status: "open", contactId: 2, whatsappId: 1 }
  ]);
  fs.writeFileSync(path.join(mockDir, "audio-alvo.ogg"), "OggS-fake");
  fs.writeFileSync(path.join(mockDir, "foto-alvo.jpg"), "jpg-fake");
  fs.writeFileSync(path.join(mockDir, "foto-outro.jpg"), "jpg-outro");
  fs.writeFileSync(path.join(mockDir, "audio-oculto.ogg"), "OggS-oculto");
  const at = (h: number) => new Date(Date.UTC(2026, 11, 8, h, 0, 0));
  await Message.bulkCreate([
    { id: "A1", ticketId: 10, contactId: 1, body: "texto antigo alvo", fromMe: false, createdAt: at(10) },
    { id: "A2", ticketId: 11, contactId: 1, body: "audio-alvo.ogg", mediaUrl: "audio-alvo.ogg", mediaType: "audio", fromMe: false, createdAt: at(11) },
    { id: "A3", ticketId: 11, contactId: 1, body: "foto-alvo.jpg", mediaUrl: "foto-alvo.jpg", mediaType: "image", fromMe: true, createdAt: at(12) },
    { id: "A4", ticketId: 11, contactId: 1, body: "apagada alvo", fromMe: false, isDeleted: true, createdAt: at(13) },
    { id: "A5", ticketId: 11, contactId: 1, body: "segredo escondido", mediaUrl: "audio-oculto.ogg", mediaType: "audio", fromMe: false, createdAt: at(14) },
    { id: "A6", ticketId: 11, contactId: 1, body: "sem arquivo", mediaUrl: "../../etc/passwd", mediaType: "document", fromMe: false, createdAt: at(15) },
    { id: "B1", ticketId: 20, contactId: 2, body: "texto de outra conversa", mediaUrl: "foto-outro.jpg", mediaType: "image", fromMe: false, createdAt: at(10) }
  ]);
  await HiddenMessage.create({ id: "A5", ticketId: 11, reason: "teste" });

  app = express();
  app.use(require("../../../routes/sharedConversationRoutes").default);
  app.use((err: any, _req: any, res: any, _next: any) =>
    res.status(err.statusCode || 500).json({ error: err.message })
  );
});

afterAll(async () => {
  if (sequelize) await sequelize.close();
  fs.rmSync(mockDir, { recursive: true, force: true });
});

describe("token", () => {
  it("32 bytes base64url, guardado só como sha256", async () => {
    const { link, token } = await svc.createSharedLink({ ticketId: 11, validity: "30d", user: { id: 1 } });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await Link.findByPk(link.id, { raw: true });
    expect(row.tokenHash).toBe(core.hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.contactId).toBe(1);
    expect(row.whatsappId).toBe(1);
    const dias = (new Date(row.expiresAt).getTime() - Date.now()) / 86400000;
    expect(dias).toBeGreaterThan(29.9);
    expect(dias).toBeLessThanOrEqual(30);
  });

  it("validade: 24h, 7d, 30d e sem validade", () => {
    const now = new Date("2026-12-08T00:00:00Z");
    expect(core.expiresAtFor("24h", now).toISOString()).toBe("2026-12-09T00:00:00.000Z");
    expect(core.expiresAtFor("7d", now).toISOString()).toBe("2026-12-15T00:00:00.000Z");
    expect(core.expiresAtFor("never", now)).toBeNull();
    expect(core.isValidity("1ano")).toBe(false);
  });

  it("token desconhecido ou malformado: 404", async () => {
    await request(app).get(`/compartilhado/${"x".repeat(43)}`).expect(404);
    await request(app).get("/compartilhado/curto").expect(404);
    await request(app).get(`/compartilhado/${"x".repeat(43)}/midia/A2`).expect(404);
  });
});

describe("página pública", () => {
  let token: string;
  beforeAll(async () => {
    ({ token } = await svc.createSharedLink({ ticketId: 10, validity: "7d" }));
  });

  it("mostra só a conversa do link (todos os tickets do contato na conexão)", async () => {
    const res = await request(app).get(`/compartilhado/${token}`).expect(200);
    expect(res.headers["x-robots-tag"]).toContain("noindex");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.text).toContain('name="robots" content="noindex');
    expect(res.text).toContain("texto antigo alvo");
    expect(res.text).toContain(`/compartilhado/${token}/midia/A2`);
    expect(res.text).toContain("<audio");
    expect(res.text).toContain("MENSAGEM APAGADA NO WHATSAPP");
    expect(res.text).toContain("Cliente Alvo");
    expect(res.text).toContain("+55 (65) 99749-790".slice(0, 9));
    expect(res.text).not.toContain("texto de outra conversa");
    expect(res.text).not.toContain("foto-outro");
  });

  it("HiddenMessages: escondida não aparece e a mídia dela é negada", async () => {
    const res = await request(app).get(`/compartilhado/${token}`).expect(200);
    expect(res.text).not.toContain("segredo escondido");
    expect(res.text).not.toContain("/midia/A5");
    await request(app).get(`/compartilhado/${token}/midia/A5`).expect(404);
  });

  it("mídia da conversa é entregue; de outra conversa é negada", async () => {
    const a = await request(app)
      .get(`/compartilhado/${token}/midia/A2`)
      .buffer(true)
      .parse((res: any, cb: any) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(a.body.toString()).toBe("OggS-fake");
    await request(app).get(`/compartilhado/${token}/midia/A3?download=1`).expect(200)
      .expect("content-disposition", /attachment/);
    await request(app).get(`/compartilhado/${token}/midia/B1`).expect(404);
  });

  it("path traversal e id inexistente: 404", async () => {
    await request(app).get(`/compartilhado/${token}/midia/A6`).expect(404);
    await request(app).get(`/compartilhado/${token}/midia/..%2F..%2Fetc%2Fpasswd`).expect(404);
    await request(app).get(`/compartilhado/${token}/midia/NAOEXISTE`).expect(404);
  });

  it("registra acesso", async () => {
    const row = await Link.findOne({ where: { tokenHash: core.hashToken(token) }, raw: true });
    expect(row.accessCount).toBeGreaterThanOrEqual(2);
    expect(row.lastAccessAt).toBeTruthy();
  });
});

describe("expiração e revogação", () => {
  it("expirado: 410 na página e na mídia", async () => {
    const { link, token } = await svc.createSharedLink({ ticketId: 11, validity: "24h" });
    await Link.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: link.id } });
    const res = await request(app).get(`/compartilhado/${token}`).expect(410);
    expect(res.text).not.toContain("Cliente Alvo");
    await request(app).get(`/compartilhado/${token}/midia/A2`).expect(410);
  });

  it("revogado: 410 na página e na mídia", async () => {
    const { link, token } = await svc.createSharedLink({ ticketId: 11, validity: "never" });
    await request(app).get(`/compartilhado/${token}`).expect(200);
    await Link.update({ revokedAt: new Date() }, { where: { id: link.id } });
    await request(app).get(`/compartilhado/${token}`).expect(410);
    await request(app).get(`/compartilhado/${token}/midia/A2`).expect(410);
  });

  it("ticket inexistente não gera link", async () => {
    await expect(svc.createSharedLink({ ticketId: 999, validity: "7d" })).rejects.toMatchObject({ statusCode: 404 });
  });
});
