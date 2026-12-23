import PainelConexao from "../../models/PainelConexao";
import PainelEvento from "../../models/PainelEvento";
import Whatsapp from "../../models/Whatsapp";
import { conexoesPainel } from "../../helpers/painelConexoes";
import { numeroConectado } from "../../helpers/painelNumero";
import { sessaoAberta } from "../../helpers/painelSessao";

const iso = (v?: Date | string | null): string | null =>
  v ? new Date(v).toISOString() : null;

const ultimaHora = async (
  whatsappId: number,
  fromMe: boolean
): Promise<string | null> =>
  iso(
    (await PainelEvento.max("hora", {
      where: { whatsappId, nova: true, fromMe }
    })) as any
  );

export const backendDesde = (): string =>
  new Date(Date.now() - process.uptime() * 1000).toISOString();

const EstadoPainelService = async (): Promise<any[]> => {
  const ids = conexoesPainel();
  const [cadastros, quedas] = await Promise.all([
    Whatsapp.findAll({
      where: { id: ids },
      attributes: ["id", "name", "status"]
    }),
    PainelConexao.findAll({ where: { whatsappId: ids } })
  ]);
  return Promise.all(
    ids.map(async id => {
      const cadastro = cadastros.find(w => w.id === id);
      const queda = quedas.find(q => q.whatsappId === id);
      return {
        whatsappId: id,
        nome: cadastro?.name || null,
        situacao: cadastro?.status || null,
        conectada: sessaoAberta(id),
        numero_conectado: numeroConectado(id),
        caiu_em: iso(queda?.caiuEm),
        codigo_queda: queda?.codigoQueda ?? null,
        voltou_em: iso(queda?.voltouEm),
        ultima_entrada: await ultimaHora(id, false),
        ultima_saida: await ultimaHora(id, true)
      };
    })
  );
};

export default EstadoPainelService;
