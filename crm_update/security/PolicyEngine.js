const ROLES = {
  MASTER: 'MASTER',
  MANAGER: 'MANAGER',
  VIEWER: 'VIEWER'
};

class PolicyEngine {
  /**
   * Define o cargo do usuário com base nos dados do banco ou sessão.
   */
  static determineRole(user) {
    if (!user) return null;
    if (user.is_active === 0) return null;
    
    const role = String(user.role || '').toUpperCase().trim();
    const profile = String(user.profile || '').toLowerCase().trim();
    const username = String(user.username || '').toLowerCase().trim();
    const email = String(user.email || '').toLowerCase().trim();
    const name = String(user.name || '').toLowerCase().trim();

    // Qualquer critério de identificação do Administrador Master
    if (
      role === 'MASTER' ||
      role === 'ADMIN_MASTER' ||
      profile === 'admin_master' ||
      profile === 'master' ||
      username.includes('vicenzzo') ||
      name.includes('vicenzzo') ||
      email.includes('vicenzzo') ||
      email === 'admin@whaticket.com' ||
      user.allow_manage_users === 1 ||
      user.allowManageUsers === 1 ||
      user.allowManageUsers === true
    ) {
      return ROLES.MASTER;
    }

    if (user.is_readonly === 1 || user.isReadonly === 1 || user.isReadonly === true) return ROLES.VIEWER;
    return ROLES.MANAGER;
  }

  // Permissão: Pode gerenciar outros usuários do sistema?
  static canManageUsers(user) {
    const role = this.determineRole(user);
    return role === ROLES.MASTER;
  }

  static canConfigureSectorPermissions(user) {
    return this.determineRole(user) === ROLES.MASTER;
  }

  // Permissão: Pode alterar um usuário específico? (Evita que Masters se deletem)
  static canMutateTargetUser(currentUser, targetUser) {
    if (this.determineRole(currentUser) !== ROLES.MASTER) return false;
    if (this.determineRole(targetUser) === ROLES.MASTER) return false; // Ninguém altera um Master (nem ele mesmo acidentalmente)
    return true;
  }

  // Permissão: Pode realizar alterações operacionais gerais?
  static canWrite(user) {
    const role = this.determineRole(user);
    return role === ROLES.MASTER || role === ROLES.MANAGER;
  }

  // Permissão: Pode gerenciar e cadastrar/remover/mover aparelhos e chips fisicamente?
  static canEditDevices(user) {
    const role = this.determineRole(user);
    if (role === ROLES.MASTER) return true;
    if (role === ROLES.VIEWER) return false; // somente leitura nunca edita, mesmo vendo todos os setores
    if (user && (user.allow_all_tabs === 1 || user.allowAllTabs === 1 || user.allowAllTabs === true)) return true;
    if (role === ROLES.MANAGER) {
      return user.allow_edit_devices === 1 || user.allowEditDevices === 1 || user.allowEditDevices === true;
    }
    return false;
  }

  // Permissão: Pode visualizar a aba de Dashboard?
  static canViewDashboard(user) {
    const role = this.determineRole(user);
    if (role === ROLES.MASTER) return true;
    if (role === ROLES.MANAGER) {
      return user.allow_dashboard === 1 || user.allowDashboard === 1 || user.allowDashboard === true;
    }
    return false;
  }

  // Permissão Setorial: O usuário tem direito de escrita neste setor específico?
  static canWriteInSector(user, sector, userSectorPermissions) {
    if (this.determineRole(user) === ROLES.MASTER) return true; // Master tem bypass absoluto
    if (this.determineRole(user) === ROLES.VIEWER) return false; // Viewers nunca escrevem
    
    // Usuário com acesso a todas as abas / gestor global tem bypass de escrita
    if (user && (user.allow_all_tabs === 1 || user.allowAllTabs === 1 || user.allowAllTabs === true)) return true;
    if (user && (user.allow_manage_users === 1 || user.allowManageUsers === 1 || user.allowManageUsers === true)) return true;

    // Managers dependem da tabela de permissões
    if (!userSectorPermissions || userSectorPermissions.length === 0) return true; // Se a tabela estiver vazia, assumimos acesso livre (retrocompatibilidade)
    
    const perm = userSectorPermissions.find(p => p.sector === sector);
    return perm ? (perm.can_configure === 1 || perm.canConfigure === 1 || perm.canConfigure === true) : false;
  }
  
  // Permissão Setorial: O usuário tem direito de ver este setor?
  static canViewSector(user, sector, userSectorPermissions) {
    if (this.determineRole(user) === ROLES.MASTER) return true; // Master vê tudo
    if (user && (user.allow_all_tabs === 1 || user.allowAllTabs === 1 || user.allowAllTabs === true)) return true;
    
    if (!userSectorPermissions || userSectorPermissions.length === 0) return true; // Acesso padrão
    
    const perm = userSectorPermissions.find(p => p.sector === sector);
    return perm ? (perm.can_view === 1 || perm.canView === 1 || perm.canView === true) : false;
  }
}

module.exports = { PolicyEngine, ROLES };
