import React, { useContext, useState } from "react";
import { useHistory, useParams } from "react-router-dom";

import { makeStyles } from "@material-ui/core/styles";
import { IconButton } from "@material-ui/core";
import { MoreVert, Replay, Check, Undo, Link as LinkIcon } from "@material-ui/icons";

import { i18n } from "../../translate/i18n";
import api from "../../services/api";
import TicketOptionsMenu from "../TicketOptionsMenu";
import ButtonWithSpinner from "../ButtonWithSpinner";
import toastError from "../../errors/toastError";
import { AuthContext } from "../../context/Auth/AuthContext";
import ShareConversationModal, { canShareConversation } from "../ShareConversationModal";

const useStyles = makeStyles(theme => ({
	actionButtons: {
		flex: "none",
		display: "flex",
		alignItems: "center",
		gap: theme.spacing(1),
		marginLeft: "auto",
		position: "relative",
		zIndex: 10,
		pointerEvents: "auto",
	},
	moreButton: {
		width: 34,
		height: 34,
		padding: 0,
		border: `1px solid ${theme.custom.border}`,
	},
}));

const TicketActionButtons = ({ ticket }) => {
	const classes = useStyles();
	const history = useHistory();
	const { ticketId } = useParams();
	const [anchorEl, setAnchorEl] = useState(null);
	const [loading, setLoading] = useState(false);
	const [shareOpen, setShareOpen] = useState(false);
	const ticketOptionsMenuOpen = Boolean(anchorEl);
	const { user } = useContext(AuthContext);

	const handleOpenTicketOptionsMenu = e => {
		setAnchorEl(e.currentTarget);
	};

	const handleCloseTicketOptionsMenu = e => {
		setAnchorEl(null);
	};

	const handleUpdateTicketStatus = async (e, status, userId) => {
		if (e && e.stopPropagation) e.stopPropagation();
		if (e && e.preventDefault) e.preventDefault();
		const targetId = ticket?.id || ticketId;
		if (!targetId) return;

		setLoading(true);
		try {
			await api.put(`/tickets/${targetId}`, {
				status: status,
				userId: userId || null,
			});

			setLoading(false);
			if (status === "open") {
				history.push(`/tickets/${targetId}`);
			} else {
				history.push("/tickets");
			}
		} catch (err) {
			setLoading(false);
			toastError(err);
		}
	};

	return (
		<div className={classes.actionButtons}>
			{canShareConversation(user) && (ticket?.id || ticketId) && (
				<>
					<IconButton
						id="ticket-action-share-link-button"
						className={classes.moreButton}
						title="Gerar link externo"
						aria-label="Gerar link externo"
						onClick={() => setShareOpen(true)}
					>
						<LinkIcon fontSize="small" />
					</IconButton>
					<ShareConversationModal
						open={shareOpen}
						onClose={() => setShareOpen(false)}
						ticketId={ticket?.id || ticketId}
						contactName={ticket?.contact?.name || ""}
					/>
				</>
			)}
			{ticket.status === "closed" && (
				<ButtonWithSpinner
					loading={loading}
					startIcon={<Replay />}
					size="small"
					variant="outlined"
					onClick={e => handleUpdateTicketStatus(e, "open", user?.id)}
				>
					{i18n.t("messagesList.header.buttons.reopen")}
				</ButtonWithSpinner>
			)}
			{ticket.status === "open" && (
				<>
					<ButtonWithSpinner
						id="ticket-action-return-button"
						loading={loading}
						startIcon={<Undo />}
						size="small"
						variant="outlined"
						onClick={e => handleUpdateTicketStatus(e, "pending", null)}
					>
						{i18n.t("messagesList.header.buttons.return")}
					</ButtonWithSpinner>
					<ButtonWithSpinner
						id="ticket-action-resolve-button"
						loading={loading}
						size="small"
						variant="contained"
						color="primary"
						startIcon={<Check />}
						onClick={e => handleUpdateTicketStatus(e, "closed", user?.id)}
					>
						{i18n.t("messagesList.header.buttons.resolve")}
					</ButtonWithSpinner>
					<IconButton
						className={classes.moreButton}
						onClick={handleOpenTicketOptionsMenu}
					>
						<MoreVert fontSize="small" />
					</IconButton>
					<TicketOptionsMenu
						ticket={ticket}
						anchorEl={anchorEl}
						menuOpen={ticketOptionsMenuOpen}
						handleClose={handleCloseTicketOptionsMenu}
					/>
				</>
			)}
			{ticket.status === "pending" && (
				<ButtonWithSpinner
					loading={loading}
					size="small"
					variant="contained"
					color="primary"
					onClick={e => handleUpdateTicketStatus(e, "open", user?.id)}
				>
					{i18n.t("messagesList.header.buttons.accept")}
				</ButtonWithSpinner>
			)}
		</div>
	);
};

export default TicketActionButtons;
