import { listaConexoes } from "./retornoIaArquivo";

// Conexões liberadas para o painel do Esfera. Vazia (padrão) = nenhuma.
export const conexoesPainel = (): number[] =>
  listaConexoes(process.env.PAINEL_CONEXOES);
