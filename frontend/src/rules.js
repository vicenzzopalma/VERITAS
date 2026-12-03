const rules = {
	whatsapp_control: {
		static: [],
	},

	whatsapp_control_high: {
		static: [
			"audit:view",
		],
	},

	operator: {
		static: [],
	},

	// Apenas visualização: só a tela do CRM, nenhuma permissão aqui.
	viewer: {
		static: [],
	},

	user: {
		static: [],
	},

	admin: {
		static: [
			"drawer-admin-items:view",
			"audit:view",
			"tickets-manager:showall",
			"user-modal:editProfile",
			"user-modal:editQueues",
			"ticket-options:deleteTicket",
			"ticket-options:transferWhatsapp",
			"contacts-page:deleteContact",
		],
	},

	admin_master: {
		static: [
			"drawer-admin-items:view",
			"audit:view",
			"tickets-manager:showall",
			"user-modal:editProfile",
			"user-modal:editQueues",
			"ticket-options:deleteTicket",
			"ticket-options:transferWhatsapp",
			"contacts-page:deleteContact",
		],
	},

	admin_operational: {
		static: [
			"audit:view",
			"tickets-manager:showall",
			"ticket-options:deleteTicket",
			"ticket-options:transferWhatsapp",
			"contacts-page:deleteContact",
		],
	},
};

export default rules;
