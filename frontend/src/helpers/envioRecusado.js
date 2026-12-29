// O backend grava a recusa do WhatsApp em message.ack como código negativo (ex.: -463).
const MOTIVOS = {
  400: "o WhatsApp não aceitou o destino. Confira se o número tem WhatsApp",
  463: "limite de conversas novas desta conta ou conta restrita. Não reenvie agora",
  479: "o WhatsApp não aceitou o formato da mensagem",
};

export const envioRecusado = (ack) => {
  if (typeof ack !== "number" || ack >= 0) return null;
  const codigo = Math.abs(ack);
  const motivo = MOTIVOS[codigo] || "o WhatsApp recusou a mensagem";
  return codigo === 1
    ? `Não enviada: ${motivo}.`
    : `Não enviada: ${motivo} (código ${codigo}).`;
};
