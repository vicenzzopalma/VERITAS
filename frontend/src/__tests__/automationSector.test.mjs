// node --test frontend/src/__tests__/automationSector.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTOMATION_SECTOR,
  parseAutomationIds,
  isAutomationDevice,
  deviceInSector,
  fetchAutomationIds,
} from "../helpers/automationSector.js";

test("lista válida vira Set de ids inteiros positivos", () => {
  const ids = parseAutomationIds({ conexoes: [1, "16", 28, 0, -3, "x", 2.5, 28] });
  assert.deepEqual([...ids].sort((a, b) => a - b), [1, 16, 28]);
});

test("conteúdo que não é a lista devolve null (tela mantém a última boa)", () => {
  assert.equal(parseAutomationIds(null), null);
  assert.equal(parseAutomationIds({}), null);
  assert.equal(parseAutomationIds({ conexoes: "1,2" }), null);
  assert.equal(parseAutomationIds("<html>"), null);
});

test("lista vazia é lista válida: ninguém na automação", () => {
  const ids = parseAutomationIds({ conexoes: [] });
  assert.equal(ids.size, 0);
  assert.equal(isAutomationDevice({ id: 1 }, ids), false);
});

test("aparelho continua no setor do cadastro e também aparece em AUTOMAÇÃO", () => {
  const ids = new Set([16]);
  const junior = { id: 16, sector: "Junior" };
  assert.equal(deviceInSector(junior, "Junior", ids), true);
  assert.equal(deviceInSector(junior, AUTOMATION_SECTOR, ids), true);
  assert.equal(deviceInSector(junior, "Senior", ids), false);
  assert.equal(deviceInSector(junior, "TODOS", ids), true);
  assert.equal(junior.sector, "Junior");
});

test("fora da lista não entra em AUTOMAÇÃO; sem setor conta como Junior", () => {
  const ids = new Set([16]);
  assert.equal(deviceInSector({ id: 7, sector: "Junior" }, AUTOMATION_SECTOR, ids), false);
  assert.equal(deviceInSector({ id: 7 }, "Junior", ids), true);
  assert.equal(deviceInSector({ id: 16 }, AUTOMATION_SECTOR, null), false);
  assert.equal(deviceInSector(null, "TODOS", ids), false);
});

test("id em texto casa com id numérico", () => {
  assert.equal(isAutomationDevice({ id: "16" }, new Set([16])), true);
});

test("busca: ok devolve a lista, sem Authorization e sem cache", async () => {
  let visto;
  const ids = await fetchAutomationIds(async (url, opts) => {
    visto = { url, opts };
    return { ok: true, json: async () => ({ conexoes: [2, 11] }) };
  });
  assert.deepEqual([...ids], [2, 11]);
  assert.match(visto.url, /^\/automacao-ia\.json\?t=\d+$/);
  assert.equal(visto.opts.cache, "no-store");
  assert.equal(visto.opts.headers, undefined);
});

test("busca: 404, HTML no lugar do JSON ou rede fora devolvem null", async () => {
  assert.equal(await fetchAutomationIds(async () => ({ ok: false })), null);
  assert.equal(await fetchAutomationIds(async () => ({ ok: true, json: async () => { throw new Error("html"); } })), null);
  assert.equal(await fetchAutomationIds(async () => { throw new Error("rede"); }), null);
});
