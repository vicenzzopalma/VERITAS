import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  makeStyles,
  InputBase,
  IconButton,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  Button,
  Tooltip,
} from "@material-ui/core";
import SendIcon from "@material-ui/icons/Send";
import CloseIcon from "@material-ui/icons/Close";
import ArchiveIcon from "@material-ui/icons/Archive";
import WarningIcon from "@material-ui/icons/ReportProblemOutlined";
import { toast } from "react-toastify";
import api from "../../services/api";

// Barra de digitação da Auditoria: envia pela conexão (whatsappId) da conversa aberta
// usando POST /audit/messages/send (mesmo serviço de envio do atendimento no backend).

const ERRORS = {
  ERR_AUDIT_SEND_FORBIDDEN: "Seu perfil não tem permissão para enviar pela Auditoria.",
  ERR_AUDIT_EMPTY_BODY: "Digite uma mensagem.",
  ERR_AUDIT_BODY_TOO_LONG: "Mensagem longa demais (máximo 4096 caracteres).",
  ERR_AUDIT_WHATSAPP_DISCONNECTED: "A conexão desta conversa está desconectada.",
  ERR_AUDIT_RATE_LIMIT: "Aguarde alguns segundos antes de enviar outra mensagem para este contato.",
  ERR_AUDIT_GROUP_NOT_ALLOWED: "Envio pela Auditoria não é permitido em grupos.",
  ERR_SENDING_WAPP_MSG: "O WhatsApp recusou o envio. Tente novamente.",
  ERR_WAPP_NOT_INITIALIZED: "A sessão desta conexão não está ativa.",
  ERR_NO_PERMISSION: "Sem permissão para esta conexão.",
};

export const errorText = (err) => {
  const code = err?.response?.data?.error || err?.response?.data?.message;
  return ERRORS[code] || (code ? String(code) : "Falha ao enviar a mensagem.");
};

// Estado de envio da conversa aberta (permissão, conexão, arquivada).
export const useAuditSendStatus = (ticketId, deviceStatus) => {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const seqRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    if (!ticketId) {
      setStatus(null);
      return;
    }
    setLoading(true);
    try {
      const { data } = await api.get("/audit/send-status", { params: { ticketId } });
      // Descarta respostas atrasadas de outra conversa (troca rápida de conversa/aparelho).
      if (seq === seqRef.current) setStatus(data);
    } catch (_err) {
      if (seq === seqRef.current) setStatus(null);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => {
    setStatus(null);
    refresh();
  }, [ticketId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (deviceStatus !== undefined) refresh();
  }, [deviceStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nunca devolve o status de uma conversa diferente da aberta.
  const current = status && String(status.ticketId) === String(ticketId) ? status : null;
  return { status: current, loading, refresh };
};

const useStyles = makeStyles((theme) => {
  const c = theme.custom || {};
  return {
    root: {
      flex: "none",
      borderTop: `1px solid ${c.border || theme.palette.divider}`,
      background: c.surface || theme.palette.background.paper,
      padding: "8px 12px",
      paddingBottom: "calc(8px + env(safe-area-inset-bottom, 0px))",
      display: "flex",
      flexDirection: "column",
      gap: 6,
      [theme.breakpoints.down("sm")]: { padding: "6px 8px", paddingBottom: "calc(6px + env(safe-area-inset-bottom, 0px))" },
    },
    row: { display: "flex", alignItems: "flex-end", gap: 6 },
    inputWrap: {
      flex: 1,
      minWidth: 0,
      borderRadius: 20,
      border: `1px solid ${c.border || theme.palette.divider}`,
      background: c.surfaceAlt || theme.palette.background.default,
      padding: "6px 14px",
      display: "flex",
      alignItems: "center",
    },
    input: {
      width: "100%",
      fontSize: 16, // 16px evita zoom automático do iOS ao focar
      lineHeight: 1.4,
      [theme.breakpoints.up("md")]: { fontSize: 14 },
    },
    send: {
      background: theme.palette.primary.main,
      color: "#fff",
      width: 42,
      height: 42,
      flex: "none",
      "&:hover": { background: theme.palette.primary.dark },
      "&.Mui-disabled": { background: c.border || theme.palette.action.disabledBackground, color: "#fff" },
    },
    hint: {
      fontSize: 11,
      color: theme.palette.text.secondary,
      display: "flex",
      alignItems: "center",
      gap: 6,
      flexWrap: "wrap",
    },
    archived: {
      fontSize: 12,
      fontWeight: 600,
      color: theme.palette.warning.main,
      display: "flex",
      alignItems: "center",
      gap: 6,
    },
    blocked: {
      flex: "none",
      borderTop: `1px solid ${c.border || theme.palette.divider}`,
      padding: "8px 12px",
      paddingBottom: "calc(8px + env(safe-area-inset-bottom, 0px))",
      fontSize: 12,
      color: theme.palette.error.main,
      display: "flex",
      alignItems: "center",
      gap: 6,
      background: c.surface || theme.palette.background.paper,
    },
  };
});

// Aviso no rodapé quando o envio está indisponível (ex.: conexão desconectada).
export const AuditComposerBlocked = ({ reason }) => {
  const classes = useStyles();
  if (!reason) return null;
  return (
    <div className={classes.blocked} role="status">
      <WarningIcon style={{ fontSize: 16 }} />
      <span>Envio indisponível: {reason}</span>
    </div>
  );
};

const AuditComposer = ({ chat, status, onClose, onSent, onStatusStale }) => {
  const classes = useStyles();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const inputRef = useRef(null);
  const isArchived = status?.archivedState === "arquivada";
  // Sem confirmação de que a conversa está livre, o envio pede confirmação (regra do dono).
  const needsConfirm = status?.archivedState !== "livre";

  useEffect(() => {
    setText("");
    setConfirmOpen(false);
    const t = setTimeout(() => inputRef.current && inputRef.current.focus(), 50);
    return () => clearTimeout(t);
  }, [chat?.ticketId]);

  const doSend = async (confirmArchived) => {
    const body = text;
    if (!body.trim() || sending || !chat?.ticketId) return;
    setSending(true);
    try {
      await api.post("/audit/messages/send", {
        ticketId: chat.ticketId,
        body,
        confirmArchived: confirmArchived === true,
      });
      setText("");
      setConfirmOpen(false);
      if (onSent) onSent();
    } catch (err) {
      const code = err?.response?.data?.error || err?.response?.data?.message;
      if (code === "ERR_AUDIT_ARCHIVED_CONFIRM") {
        // O backend sabe que a conversa está arquivada: pede confirmação explícita.
        if (onStatusStale) onStatusStale();
        setConfirmOpen(true);
      } else {
        if (code === "ERR_AUDIT_WHATSAPP_DISCONNECTED" && onStatusStale) onStatusStale();
        toast.error(errorText(err), { toastId: `audit-send-${code || "x"}` });
      }
    } finally {
      setSending(false);
      setTimeout(() => inputRef.current && inputRef.current.focus(), 30);
    }
  };

  const submit = () => {
    if (!text.trim()) return;
    if (needsConfirm) {
      setConfirmOpen(true);
      return;
    }
    doSend(false);
  };

  const onKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className={classes.root}>
      {isArchived && (
        <div className={classes.archived}>
          <ArchiveIcon style={{ fontSize: 16 }} />
          Conversa ARQUIVADA no WhatsApp desta conexão. O envio pede confirmação.
        </div>
      )}
      {!isArchived && needsConfirm && (
        <div className={classes.hint}>
          <ArchiveIcon style={{ fontSize: 14 }} />
          Não foi possível confirmar se a conversa está arquivada no celular. O envio pede confirmação.
        </div>
      )}
      <div className={classes.row}>
        <Tooltip title="Fechar barra de digitação">
          <IconButton size="small" onClick={onClose} aria-label="Fechar barra de digitação" style={{ marginBottom: 6 }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <div className={classes.inputWrap}>
          <InputBase
            inputRef={inputRef}
            className={classes.input}
            placeholder="Digite uma mensagem"
            multiline
            maxRows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={sending}
            inputProps={{ maxLength: 4096, "aria-label": "Mensagem", enterKeyHint: "send" }}
          />
        </div>
        <IconButton
          className={classes.send}
          onClick={submit}
          disabled={sending || !text.trim()}
          aria-label="Enviar mensagem"
        >
          {sending ? <CircularProgress size={20} style={{ color: "#fff" }} /> : <SendIcon fontSize="small" />}
        </IconButton>
      </div>
      <div className={classes.hint}>
        <span>
          Sai pela conexão <b>{status?.whatsappName || chat?.whatsappName || ""}</b> como mensagem sua.
        </span>
        <span>Enter envia · Shift+Enter nova linha</span>
      </div>

      <Dialog open={confirmOpen} onClose={() => !sending && setConfirmOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{isArchived ? "Conversa arquivada" : "Confirmar envio"}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {isArchived
              ? `Esta conversa está ARQUIVADA no WhatsApp da conexão ${status?.whatsappName || ""}. Enviar uma mensagem pode tirá-la do arquivo no celular. Deseja enviar mesmo assim?`
              : `Não foi possível confirmar se esta conversa está arquivada no WhatsApp da conexão ${status?.whatsappName || ""}. Se estiver, enviar pode tirá-la do arquivo no celular. Deseja enviar?`}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmOpen(false)} disabled={sending}>
            Cancelar
          </Button>
          <Button color="primary" variant="contained" onClick={() => doSend(true)} disabled={sending}>
            {isArchived ? "Enviar mesmo assim" : "Enviar"}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
};

export default AuditComposer;
