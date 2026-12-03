import React, { createContext, useContext } from "react";

import useWhatsApps from "../../hooks/useWhatsApps";
import { AuthContext } from "../Auth/AuthContext";

const WhatsAppsContext = createContext();

const WhatsAppsProvider = ({ children }) => {
	const { user } = useContext(AuthContext);
	// "Apenas visualização" não lista conexões (o backend responde 403).
	const { loading, whatsApps, fetchWhatsApps } = useWhatsApps({ enabled: user?.profile !== "viewer" });

	return (
		<WhatsAppsContext.Provider value={{ whatsApps, loading, fetchWhatsApps }}>
			{children}
		</WhatsAppsContext.Provider>
	);
};

export { WhatsAppsContext, WhatsAppsProvider };
