import { useState, useEffect, useReducer, useCallback } from "react";
import openSocket from "../../services/socket-io";
import toastError from "../../errors/toastError";

import api from "../../services/api";

const reducer = (state, action) => {
	if (action.type === "LOAD_WHATSAPPS") {
		const whatsApps = action.payload;

		return [...whatsApps];
	}

	if (action.type === "UPDATE_WHATSAPPS") {
		const whatsApp = action.payload;
		const whatsAppIndex = state.findIndex(s => s.id === whatsApp.id);

		if (whatsAppIndex !== -1) {
			const newState = [...state];
			newState[whatsAppIndex] = { ...state[whatsAppIndex], ...whatsApp };
			return newState;
		} else {
			return [whatsApp, ...state];
		}
	}

	if (action.type === "UPDATE_SESSION") {
		const whatsApp = action.payload;
		const whatsAppIndex = state.findIndex(s => s.id === whatsApp.id);

		if (whatsAppIndex !== -1) {
			const newState = [...state];
			newState[whatsAppIndex] = {
				...state[whatsAppIndex],
				...whatsApp,
				status: whatsApp.status,
				updatedAt: whatsApp.updatedAt,
				qrcode: whatsApp.qrcode,
				retries: whatsApp.retries
			};
			return newState;
		} else {
			return [...state];
		}
	}

	if (action.type === "DELETE_WHATSAPPS") {
		const whatsAppId = action.payload;
		return state.filter(s => Number(s.id) !== Number(whatsAppId));
	}

	if (action.type === "RESET") {
		return [];
	}
};

const useWhatsApps = ({ enabled = true } = {}) => {
	const [whatsApps, dispatch] = useReducer(reducer, []);
	const [loading, setLoading] = useState(true);

	const fetchWhatsApps = useCallback(async () => {
		if (!enabled) {
			dispatch({ type: "RESET" });
			setLoading(false);
			return;
		}
		try {
			const { data } = await api.get("/whatsapp/");
			dispatch({ type: "LOAD_WHATSAPPS", payload: data });
			setLoading(false);
		} catch (err) {
			setLoading(false);
			toastError(err);
		}
	}, [enabled]);

	useEffect(() => {
		setLoading(true);
		fetchWhatsApps();
	}, [fetchWhatsApps]);

	useEffect(() => {
		if (!enabled) return undefined;
		const socket = openSocket();

		socket.on("whatsapp", data => {
			if (data.action === "update") {
				dispatch({ type: "UPDATE_WHATSAPPS", payload: data.whatsapp });
			}
		});

		socket.on("whatsapp", data => {
			if (data.action === "delete") {
				dispatch({ type: "DELETE_WHATSAPPS", payload: data.whatsappId });
			}
		});

		socket.on("whatsappSession", data => {
			if (data.action === "update") {
				dispatch({ type: "UPDATE_SESSION", payload: data.session });
			}
		});

		return () => {
			socket.disconnect();
		};
	}, [enabled]);

	// Auto-sincronização ativa enquanto houver conexões conectando ou exibindo QR Code
	useEffect(() => {
		if (!enabled) return undefined;
		const hasPendingConnection = whatsApps.some(w => w.status === "OPENING" || w.status === "qrcode");
		if (!hasPendingConnection) return;

		const interval = setInterval(async () => {
			try {
				const { data } = await api.get("/whatsapp/");
				dispatch({ type: "LOAD_WHATSAPPS", payload: data });
			} catch (err) {
				// silencia erros transitórios
			}
		}, 3000);

		return () => clearInterval(interval);
	}, [whatsApps, enabled]);

	return { whatsApps, loading, fetchWhatsApps };
};

export default useWhatsApps;
