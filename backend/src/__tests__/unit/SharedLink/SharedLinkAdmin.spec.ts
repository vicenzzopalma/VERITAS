/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Gestão do link externo (criar, listar por conversa, revogar), permissão por
// perfil, registro de acesso e "Baixar tudo (.zip)". SQLite em memória.

import fs from "fs";
import os from "os";
import path from "path";

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), "shared-admin-"));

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
jest.mock("../../../middleware/rateLimiter", () => ({
  sharedLinkLimiter: (_req: any, _res: any, next: any) => next(),
  getClientIp: () => "203.0.113.9"
}));
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));
// isAuth real exige JWT; aqui o perfil vem do cabeçalho de teste. O bloqueio do
// viewer (403 em toda a API) é replicado como no isAuth real.
jest.mock("../../../middleware/isAuth", () => ({
  __esModule: true,
  default: (req: any, _res: any, next: any) => {
    const profile = String(req.headers["x-test-profile"] || "");
    if (!profile) {
      const err: any = { message: "ERR_SESSION_EXPIRED", statusCode: 401 };
      throw err;
    }
    if (profile === "viewer") {
      const err: any = { message: "ERR_NO_PERMISSION", statusCode: 403 };
      throw err;
    }
    req.user = { id: Number(req.headers["x-test-user"] || 1), profile };
    next();
  }
}));

const request = require("supertest");
const express = require("express");
require("express-async-errors");

let sequelize: any;
let Link: any;
let Access: any;
let app: any;

const as = (profile: string) => ({ "x-test-profile": profile, "x-test-user": "7" });

// Lê um ZIP STORE pelo diretório central.
const readZip = (buf: Buffer): Record<string, Buffer> => {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Record<string, Buffer> = {};
  for (let i = 0; i < count; i += 1) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const size = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString("utf8");
    const lnlen = buf.readUInt16LE(off + 26);
    const data = buf.slice(off + 30 + lnlen, off + 30 + lnlen + size);
    const { crc32 } = require("../../../helpers/zipStore");
    expect(crc32(data)).toBe(buf.readUInt32LE(p + 16));
    out[name] = data;
    p += 46 + nlen;
  }
  return out;
};

const binary = (req: any) =>
  req.buffer(true).parse((res: any, cb: any) => {
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => cb(null, Buffer.concat(chunks)));
  });

beforeAll(async () => {
  sequelize = require("../../../database").default;
  Link = require("../../../models/SharedConversationLink").default;
  Access = require("../../../models/SharedConversationAccess").default;
  const HiddenMessage = require("../../../models/HiddenMessage").default;
  await sequelize.sync();

  const Whatsapp = require("../../../models/Whatsapp").default;
  const Contact = require("../../../models/Contact").default;
  const Ticket = require("../../../models/Ticket").default;
  const Message = require("../../../models/Message").default;
  const User = require("../../../models/User").default;

  await User.create({ id: 7, name: "Admin Teste", email: "a@t.local", passwordHash: "x", profile: "admin_master" }).catch(() => null);
  await Whatsapp.create({ id: 1, name: "CONEXAO A", status: "CONNECTED", session: JSON.stringify({ me: { id: "5547999998914:22@s.whatsapp.net", name: "x" } }) });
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
  fs.writeFileSync(path.join(mockDir, "doc-alvo.pdf"), "%PDF-fake");
  fs.writeFileSync(path.join(mockDir, "foto-outro.jpg"), "jpg-outro");
  fs.writeFileSync(path.join(mockDir, "audio-oculto.ogg"), "OggS-oculto");
  const at = (h: number) => new Date(Date.UTC(2026, 11, 8, h, 0, 0));
  await Message.bulkCreate([
    { id: "A1", ticketId: 10, contactId: 1, body: "texto antigo alvo", fromMe: false, createdAt: at(10) },
    { id: "A2", ticketId: 11, contactId: 1, body: "audio-alvo.ogg", mediaUrl: "audio-alvo.ogg", mediaType: "audio", fromMe: false, createdAt: at(11) },
    { id: "A3", ticketId: 11, contactId: 1, body: "foto-alvo.jpg", mediaUrl: "foto-alvo.jpg", mediaType: "image", fromMe: true, createdAt: at(12) },
    { id: "A4", ticketId: 11, contactId: 1, body: "doc-alvo.pdf", mediaUrl: "doc-alvo.pdf", mediaType: "application", fromMe: false, createdAt: at(13) },
    { id: "A5", ticketId: 11, contactId: 1, body: "segredo escondido", mediaUrl: "audio-oculto.ogg", mediaType: "audio", fromMe: false, createdAt: at(14) },
    { id: "B1", ticketId: 20, contactId: 2, body: "texto de outra conversa", mediaUrl: "foto-outro.jpg", mediaType: "image", fromMe: false, createdAt: at(10) }
  ]);
  await HiddenMessage.create({ id: "A5", ticketId: 11, reason: "teste" });

  app = express();
  app.use(express.json());
  app.use(require("../../../routes/sharedConversationRoutes").default);
  app.use(require("../../../routes/sharedLinkAdminRoutes").default);
  app.use((err: any, _req: any, res: any, _next: any) =>
    res.status(err.statusCode || 500).json({ error: err.message })
  );
});

afterAll(async () => {
  if (sequelize) await sequelize.close();
  fs.rmSync(mockDir, { recursive: true, force: true });
});

describe("permissão por perfil", () => {
  it.each(["whatsapp_control", "whatsapp_control_high", "user", "viewer"])(
    "%s: 403 em criar, listar e revogar",
    async profile => {
      await request(app).post("/shared-links").set(as(profile)).send({ ticketId: 11, validity: "7d" }).expect(403);
      await request(app).get("/shared-links?ticketId=11").set(as(profile)).expect(403);
      await request(app).delete("/shared-links/1").set(as(profile)).expect(403);
    }
  );

  it("sem login: 401", async () => {
    await request(app).post("/shared-links").send({ ticketId: 11, validity: "7d" }).expect(401);
  });

  it.each(["admin_master", "admin_operational", "admin"])("%s cria link", async profile => {
    const res = await request(app).post("/shared-links").set(as(profile)).send({ ticketId: 11, validity: "24h" }).expect(201);
    expect(res.body.path).toMatch(/^\/compartilhado\/[A-Za-z0-9_-]{43}$/);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.body.link.contactId).toBe(1);
    expect(res.body.link).not.toHaveProperty("tokenHash");
  });

  it("validade inválida: 400; ticket inexistente: 404", async () => {
    await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId: 11, validity: "1ano" }).expect(400);
    await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId: 999, validity: "7d" }).expect(404);
  });
});

describe("lista por conversa e revogação", () => {
  it("lista só os ativos da conversa (isolamento, sem expirados/revogados)", async () => {
    await Link.destroy({ where: {} });
    const mk = async (ticketId: number, validity = "7d") =>
      (await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId, validity }).expect(201)).body.link;
    const a = await mk(11);
    const b = await mk(10, "never");
    const outro = await mk(20);
    const expirado = await mk(11, "24h");
    await Link.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: expirado.id } });
    const revogado = await mk(11);
    await request(app).delete(`/shared-links/${revogado.id}`).set(as("admin_operational")).expect(200);

    const res = await request(app).get("/shared-links?ticketId=11").set(as("admin_master")).expect(200);
    const ids = res.body.links.map((l: any) => l.id).sort();
    expect(ids).toEqual([a.id, b.id].sort());
    expect(ids).not.toContain(outro.id);
    expect(res.body.links[0].createdByName).toBe("Admin Teste");
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|compartilhado\//);
  });

  it("revogar: página, mídia e zip passam a 410; revogar de novo é idempotente", async () => {
    const res = await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId: 11, validity: "never" }).expect(201);
    const { path: p, link } = res.body;
    await request(app).get(p).expect(200);
    await request(app).delete(`/shared-links/${link.id}`).set(as("admin_master")).expect(200);
    await request(app).get(p).expect(410);
    await request(app).get(`${p}/midia/A2`).expect(410);
    await request(app).get(`${p}/conversa.zip`).expect(410);
    await request(app).delete(`/shared-links/${link.id}`).set(as("admin_master")).expect(200);
    await request(app).delete("/shared-links/99999").set(as("admin_master")).expect(404);
    const row = await Link.findByPk(link.id, { raw: true });
    expect(row.revokedBy).toBe(7);
  });

  it("expirado: zip 410", async () => {
    const res = await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId: 11, validity: "24h" }).expect(201);
    await Link.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: res.body.link.id } });
    await request(app).get(`${res.body.path}/conversa.zip`).expect(410);
  });
});

describe("página e zip", () => {
  let p: string;
  let linkId: number;
  beforeAll(async () => {
    const res = await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId: 11, validity: "7d" }).expect(201);
    p = res.body.path;
    linkId = res.body.link.id;
  });

  it("página tem o botão Baixar tudo (.zip) e registra o acesso com IP", async () => {
    const res = await request(app).get(p).set("User-Agent", "teste-ua").expect(200);
    expect(res.text).toContain(`${p}/conversa.zip`);
    expect(res.text).toContain("Baixar tudo (.zip)");
    const rows = await Access.findAll({ where: { linkId }, raw: true });
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ kind: "page", ip: "203.0.113.9", userAgent: "teste-ua" });
  });

  it("zip: conversa.html offline + mídias (áudio incluído), sem escondida nem outra conversa", async () => {
    const res = await binary(request(app).get(`${p}/conversa.zip`)).expect(200);
    expect(res.headers["content-type"]).toContain("application/zip");
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="conversa-Cliente_Alvo-\d{8}\.zip"/);
    expect(res.headers["x-robots-tag"]).toContain("noindex");
    const files = readZip(res.body);
    const names = Object.keys(files);
    expect(names).toContain("conversa.html");
    const audio = names.find(n => n.endsWith("audio-alvo.ogg"));
    const foto = names.find(n => n.endsWith("foto-alvo.jpg"));
    const doc = names.find(n => n.endsWith("doc-alvo.pdf"));
    expect(audio && foto && doc).toBeTruthy();
    expect(files[audio as string].toString()).toBe("OggS-fake");
    expect(names.some(n => n.includes("oculto") || n.includes("outro"))).toBe(false);
    const html = files["conversa.html"].toString("utf8");
    expect(html).toContain(`src="${audio}"`);
    expect(html).toContain("texto antigo alvo");
    expect(html).not.toContain("segredo escondido");
    expect(html).not.toContain("texto de outra conversa");
    expect(html).not.toContain("/compartilhado/");
    expect(html).not.toContain("Baixar tudo");
    const rows = await Access.findAll({ where: { linkId, kind: "zip" }, raw: true });
    expect(rows.length).toBe(1);
  });
});

describe("remetente e destinatário em cada balão", () => {
  it("número da conexão vem de creds.me.id; sem sessão fica vazio", () => {
    const core = require("../../../services/SharedLinkServices/SharedLinkCore");
    expect(core.connectionNumberFromSession(JSON.stringify({ me: { id: "5547999998914:22@s.whatsapp.net" } }))).toBe("5547999998914");
    expect(core.connectionNumberFromSession(JSON.stringify({ creds: { me: { id: "5511988887777@s.whatsapp.net" } } }))).toBe("5511988887777");
    expect(core.connectionNumberFromSession(null)).toBe("");
    expect(core.connectionNumberFromSession("lixo")).toBe("");
  });

  it("enviada: de conexão (número) para contato (número); recebida: o inverso", async () => {
    const res = await request(app).post("/shared-links").set(as("admin_master")).send({ ticketId: 11, validity: "7d" }).expect(201);
    const page = await request(app).get(res.body.path).expect(200);
    const conn = 'CONEXAO A <span class="num">+55 (47) 99999-8914</span>';
    const cli = 'Cliente Alvo <span class="num">+55 (65) 9974-9790</span>';
    expect(page.text).toContain(`<span class="who-from">${conn}</span><span class="who-to">para ${cli}</span>`);
    expect(page.text).toContain(`<span class="who-from">${cli}</span><span class="who-to">para ${conn}</span>`);
  });
});
