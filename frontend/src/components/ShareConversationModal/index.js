import React, { useCallback, useContext, useEffect, useState } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  IconButton,
  TextField,
  InputAdornment,
  Typography,
  CircularProgress,
  Tooltip,
  makeStyles,
} from "@material-ui/core";
import { alpha } from "@material-ui/core/styles";
import LinkIcon from "@material-ui/icons/Link";
import FileCopyOutlinedIcon from "@material-ui/icons/FileCopyOutlined";
import BlockIcon from "@material-ui/icons/Block";
import { toast } from "react-toastify";

import api from "../../services/api";
import toastError from "../../errors/toastError";
import { AuthContext } from "../../context/Auth/AuthContext";

// Quem pode gerar link externo (o backend confere de novo e devolve 403).
export const SHARE_LINK_PROFILES = ["admin_master", "admin_operational", "admin"];
export const canShareConversation = user =>
  Boolean(user && SHARE_LINK_PROFILES.includes(String(user.profile || "")));

const VALIDITY_OPTIONS = [
  { value: "24h", label: "24 horas" },
  { value: "7d", label: "7 dias" },
  { value: "30d", label: "30 dias" },
  { value: "never", label: "Sem validade" },
];

const fmt = value => {
  if (!value) return "";
  try {
    return new Date(value).toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
};

const useStyles = makeStyles(theme => ({
  section: { marginBottom: theme.spacing(2.5) },
  label: {
    fontSize: 12,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: 0.4,
    color: theme.palette.text.secondary,
    marginBottom: theme.spacing(1),
  },
  chips: { display: "flex", flexWrap: "wrap", gap: theme.spacing(1) },
  chip: {
    padding: theme.spacing(0.75, 1.5),
    borderRadius: 999,
    border: `1px solid ${theme.palette.divider}`,
    background: "transparent",
    color: theme.palette.text.primary,
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 500,
    font: "inherit",
  },
  chipActive: {
    borderColor: theme.palette.primary.main,
    background: alpha(theme.palette.primary.main, 0.12),
    color: theme.palette.primary.main,
    fontWeight: 600,
  },
  hint: { fontSize: 12, color: theme.palette.text.secondary, marginTop: theme.spacing(1) },
  linkBox: {
    padding: theme.spacing(1.5),
    borderRadius: 8,
    background: alpha(theme.palette.success.main, 0.08),
    border: `1px solid ${alpha(theme.palette.success.main, 0.35)}`,
  },
  list: { display: "flex", flexDirection: "column", gap: theme.spacing(1) },
  row: {
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(1.5),
    padding: theme.spacing(1, 1.5),
    borderRadius: 8,
    border: `1px solid ${theme.palette.divider}`,
  },
  rowMain: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.45 },
  rowTitle: { fontWeight: 600 },
  rowMeta: { color: theme.palette.text.secondary, fontSize: 12 },
  empty: { fontSize: 13, color: theme.palette.text.secondary },
}));

const ShareConversationModal = ({ open, onClose, ticketId, contactName }) => {
  const classes = useStyles();
  const { user } = useContext(AuthContext);
  const [validity, setValidity] = useState("7d");
  const [creating, setCreating] = useState(false);
  const [createdUrl, setCreatedUrl] = useState("");
  const [links, setLinks] = useState([]);
  const [loadingList, setLoadingList] = useState(false);
  const [revokingId, setRevokingId] = useState(null);

  const loadLinks = useCallback(async () => {
    if (!ticketId) return;
    setLoadingList(true);
    try {
      const { data } = await api.get("/shared-links", { params: { ticketId } });
      setLinks(Array.isArray(data?.links) ? data.links : []);
    } catch (err) {
      toastError(err);
    } finally {
      setLoadingList(false);
    }
  }, [ticketId]);

  useEffect(() => {
    if (open) {
      setCreatedUrl("");
      loadLinks();
    }
  }, [open, loadLinks]);

  if (!canShareConversation(user)) return null;

  const copy = async text => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Link copiado");
    } catch {
      const el = document.getElementById("share-link-url");
      if (el) {
        el.select();
        document.execCommand("copy");
        toast.success("Link copiado");
      }
    }
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      const { data } = await api.post("/shared-links", { ticketId, validity });
      const url = data?.url?.startsWith("http")
        ? data.url
        : `${window.location.origin}${data?.path || data?.url || ""}`;
      setCreatedUrl(url);
      copy(url);
      loadLinks();
    } catch (err) {
      toastError(err);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async id => {
    setRevokingId(id);
    try {
      await api.delete(`/shared-links/${id}`);
      toast.success("Link revogado");
      loadLinks();
    } catch (err) {
      toastError(err);
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        Gerar link externo
        {contactName ? (
          <Typography variant="body2" color="textSecondary">
            Conversa com {contactName}
          </Typography>
        ) : null}
      </DialogTitle>
      <DialogContent dividers>
        <div className={classes.section}>
          <div className={classes.label}>Validade</div>
          <div className={classes.chips} role="radiogroup" aria-label="Validade do link">
            {VALIDITY_OPTIONS.map(opt => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={validity === opt.value}
                className={`${classes.chip} ${validity === opt.value ? classes.chipActive : ""}`}
                onClick={() => setValidity(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className={classes.hint}>
            Quem tiver o link vê a conversa inteira (somente leitura), com fotos, áudios e
            documentos, sem login. Revogue quando não precisar mais.
          </div>
        </div>

        {createdUrl && (
          <div className={`${classes.section} ${classes.linkBox}`}>
            <div className={classes.label}>Link gerado (aparece só agora)</div>
            <TextField
              id="share-link-url"
              value={createdUrl}
              fullWidth
              size="small"
              variant="outlined"
              InputProps={{
                readOnly: true,
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton size="small" onClick={() => copy(createdUrl)} aria-label="Copiar link">
                      <FileCopyOutlinedIcon fontSize="small" />
                    </IconButton>
                  </InputAdornment>
                ),
              }}
              onFocus={e => e.target.select()}
            />
          </div>
        )}

        <div className={classes.section}>
          <div className={classes.label}>Links ativos desta conversa</div>
          {loadingList ? (
            <CircularProgress size={20} />
          ) : links.length === 0 ? (
            <div className={classes.empty}>Nenhum link ativo.</div>
          ) : (
            <div className={classes.list}>
              {links.map(link => (
                <div key={link.id} className={classes.row}>
                  <LinkIcon fontSize="small" color="action" />
                  <div className={classes.rowMain}>
                    <div className={classes.rowTitle}>
                      Criado por {link.createdByName || `usuário ${link.createdBy || "?"}`}
                    </div>
                    <div className={classes.rowMeta}>
                      Em {fmt(link.createdAt)} · {link.expiresAt ? `expira ${fmt(link.expiresAt)}` : "sem validade"}
                    </div>
                    <div className={classes.rowMeta}>
                      {Number(link.accessCount || 0)} acesso{Number(link.accessCount || 0) === 1 ? "" : "s"}
                      {link.lastAccessAt ? ` · último ${fmt(link.lastAccessAt)}` : ""}
                    </div>
                  </div>
                  <Tooltip title="Revogar: o link para de funcionar na hora">
                    <span>
                      <Button
                        size="small"
                        variant="outlined"
                        color="secondary"
                        startIcon={revokingId === link.id ? <CircularProgress size={14} /> : <BlockIcon fontSize="small" />}
                        disabled={revokingId === link.id}
                        onClick={() => handleRevoke(link.id)}
                      >
                        Revogar
                      </Button>
                    </span>
                  </Tooltip>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Fechar</Button>
        <Button
          color="primary"
          variant="contained"
          onClick={handleCreate}
          disabled={creating || !ticketId}
          startIcon={creating ? <CircularProgress size={16} color="inherit" /> : <LinkIcon />}
        >
          Gerar link
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ShareConversationModal;
