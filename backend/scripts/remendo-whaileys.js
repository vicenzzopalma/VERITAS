#!/usr/bin/env node
/*
 * Remendo de segurança da whaileys 6.5.1 (descontinuada). node_modules não vai para o git,
 * então o remendo mora aqui e é aplicado:
 *   - no `npm install` (postinstall);
 *   - no início do backend (src/bootstrap.ts), antes de a biblioteca ser carregada.
 *
 * node scripts/remendo-whaileys.js             aplica (não faz nada se já estiver aplicado)
 * node scripts/remendo-whaileys.js --conferir  só confere; sai com 1 se faltar algo
 * node scripts/remendo-whaileys.js --desfazer  volta aos arquivos originais do pacote
 * node scripts/remendo-whaileys.js --calcular  mostra os sha256 depois das trocas
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { versao, arquivos } = require("./remendo-whaileys/trocas");

const TRAVA = "lib/Utils/trava-veritas.js";
// cópia do arquivo original, ao lado do remendado, para o --desfazer
const COPIA = ".original-veritas";
const sha = texto => crypto.createHash("sha256").update(texto).digest("hex");
// o git pode gravar CRLF no Windows; o que vai para o pacote é sempre LF
const ler = arquivo => fs.readFileSync(arquivo, "utf8").replace(/\r\n/g, "\n");
const travaOrigem = () => ler(path.join(__dirname, "remendo-whaileys", "trava-veritas.js"));

const pastaPadrao = () =>
  path.dirname(require.resolve("whaileys/package.json", { paths: [path.join(__dirname, "..")] }));

const trocar = (texto, trocas, arquivo) =>
  trocas.reduce((atual, { de, para }) => {
    if (atual.split(de).length !== 2) throw new Error(`trecho não encontrado em ${arquivo}`);
    return atual.replace(de, () => para);
  }, texto);

/** [{ arquivo, estado: "original" | "remendado" | "desconhecido" }] */
const conferir = (pasta = pastaPadrao()) => {
  const instalada = JSON.parse(ler(path.join(pasta, "package.json"))).version;
  if (instalada !== versao) {
    throw new Error(`whaileys ${instalada} instalada; o remendo é só para a ${versao}`);
  }
  const estados = arquivos.map(({ arquivo, antes, depois }) => {
    const atual = sha(fs.readFileSync(path.join(pasta, arquivo)));
    const estado =
      atual === depois ? "remendado" : atual === antes ? "original" : "desconhecido";
    return { arquivo, estado };
  });
  const trava = path.join(pasta, TRAVA);
  const travaOk = fs.existsSync(trava) && sha(fs.readFileSync(trava)) === sha(travaOrigem());
  return [{ arquivo: TRAVA, estado: travaOk ? "remendado" : "original" }, ...estados];
};

const aplicado = pasta => conferir(pasta).every(e => e.estado === "remendado");

const gravar = (destino, texto) => {
  // grava ao lado e renomeia: quem ler no meio vê o arquivo velho ou o novo, nunca metade
  const temporario = `${destino}.${process.pid}.tmp`;
  fs.writeFileSync(temporario, texto);
  fs.renameSync(temporario, destino);
};

const recusarDesconhecido = estados => {
  const estranhos = estados.filter(e => e.estado === "desconhecido").map(e => e.arquivo);
  if (estranhos.length) {
    throw new Error(`arquivo da whaileys diferente do esperado: ${estranhos.join(", ")}`);
  }
};

/** Aplica o que faltar. Devolve true se mudou algo; lança se não der para garantir. */
const aplicar = (pasta = pastaPadrao()) => {
  const estados = conferir(pasta);
  recusarDesconhecido(estados);
  const originais = new Set(estados.filter(e => e.estado === "original").map(e => e.arquivo));
  if (!originais.size) return false;
  // calcula tudo antes de gravar: troca errada não deixa o pacote pela metade
  const novos = arquivos
    .filter(({ arquivo }) => originais.has(arquivo))
    .map(({ arquivo, trocas, depois }) => {
      const texto = trocar(ler(path.join(pasta, arquivo)), trocas, arquivo);
      if (sha(texto) !== depois) throw new Error(`resultado inesperado em ${arquivo}`);
      return { arquivo, texto };
    });
  // a trava primeiro: os outros arquivos dependem dela
  if (originais.has(TRAVA)) gravar(path.join(pasta, TRAVA), travaOrigem());
  novos.forEach(({ arquivo, texto }) => {
    const destino = path.join(pasta, arquivo);
    fs.copyFileSync(destino, destino + COPIA);
    gravar(destino, texto);
  });
  if (!aplicado(pasta)) throw new Error("remendo gravado, mas a conferência falhou");
  return true;
};

const desfazer = (pasta = pastaPadrao()) => {
  const estados = conferir(pasta);
  recusarDesconhecido(estados);
  const remendados = new Set(estados.filter(e => e.estado === "remendado").map(e => e.arquivo));
  const voltar = arquivos
    .filter(({ arquivo }) => remendados.has(arquivo))
    .map(({ arquivo, antes }) => {
      const destino = path.join(pasta, arquivo);
      const texto = fs.readFileSync(destino + COPIA);
      if (sha(texto) !== antes) throw new Error(`cópia original alterada: ${arquivo}`);
      return { destino, texto };
    });
  voltar.forEach(({ destino, texto }) => {
    gravar(destino, texto);
    fs.unlinkSync(destino + COPIA);
  });
  // por último: até aqui algum arquivo ainda podia depender dela
  fs.rmSync(path.join(pasta, TRAVA), { force: true });
};

const calcular = (pasta = pastaPadrao()) =>
  arquivos.map(({ arquivo, trocas, antes }) => {
    const copia = path.join(pasta, arquivo + COPIA);
    const texto = ler(fs.existsSync(copia) ? copia : path.join(pasta, arquivo));
    if (sha(texto) !== antes) throw new Error(`original não encontrado: ${arquivo}`);
    return { arquivo, depois: sha(trocar(texto, trocas, arquivo)) };
  });

module.exports = { aplicar, aplicado, conferir, desfazer, pastaPadrao };

if (require.main === module) {
  const [opcao] = process.argv.slice(2);
  try {
    if (opcao === "--calcular") {
      calcular().forEach(({ arquivo, depois }) => console.log(depois, arquivo));
    } else if (opcao === "--conferir") {
      conferir().forEach(({ arquivo, estado }) => console.log(estado.padEnd(12), arquivo));
      if (!aplicado()) process.exitCode = 1;
    } else if (opcao === "--desfazer") {
      desfazer();
      console.log("remendo da whaileys desfeito");
    } else if (opcao) {
      throw new Error(`opção desconhecida: ${opcao}`);
    } else {
      console.log(aplicar() ? "remendo da whaileys aplicado" : "remendo da whaileys já estava aplicado");
    }
  } catch (erro) {
    console.error(`remendo da whaileys: ${erro.message}`);
    process.exitCode = 1;
  }
}
