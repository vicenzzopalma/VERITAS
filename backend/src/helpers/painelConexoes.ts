import { listaConexoes } from "./retornoIaArquivo";

// Conexões liberadas para o painel do Esfera. Vazia (padrão) = nenhuma.
export const conexoesPainel = (): number[] =>
  listaConexoes(process.env.PAINEL_CONEXOES);

// Envio pelo painel: desligado por padrão, só liga com PAINEL_ENVIO=1.
export const envioLigado = (): boolean => process.env.PAINEL_ENVIO === "1";
