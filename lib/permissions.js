// Rôles du back-office et ce que chacun peut faire. Seul endroit à modifier pour changer un droit.
// Module sans dépendance : utilisé par le middleware, les API et les écrans.

export const ROLES = {
    superadmin: 'Super Admin',
    admin: 'Admin',
    editor: 'Éditeur',
    dev: 'Développeur',
};

const EVERYONE = ['superadmin', 'admin', 'editor', 'dev'];

const PERMISSIONS = {
    content: EVERYONE,
    builder: EVERYONE,
    products: EVERYONE,
    partners: EVERYONE,
    loyalty: ['superadmin', 'admin', 'dev'],
    analytics: ['superadmin', 'admin', 'dev'],
    debits: ['superadmin', 'admin', 'dev'],
    // Débiter de vrais clients : pas le développeur.
    debitsCreate: ['superadmin', 'admin'],
    users: ['superadmin', 'dev'],
    maintenance: ['superadmin', 'dev'],
};

export const can = (role, permission) => Boolean(PERMISSIONS[permission]?.includes(role));

export const roleLabel = (role) => ROLES[role] || role;

const PAGES = {
    loyalty: 'loyalty',
    analytics: 'analytics',
    prelevements: 'debits',
    users: 'users',
    maintenance: 'maintenance',
};

const APIS = {
    'loyalty-settings': 'loyalty',
    revenue: 'analytics',
    'orders-by-hour': 'analytics',
    qonto: 'debits',
    users: 'users',
    audit: 'users',
    backup: 'users',
    maintenance: 'maintenance',
};

// Lectures utilisées par la boutique publique : jamais filtrées par rôle.
const PUBLIC_READS = ['loyalty-settings', 'partners'];

/** Droit exigé par une adresse du back-office, ou null si tout compte connecté convient. */
export function requiredPermission(pathname, method = 'GET') {
    const [, first, second, third] = pathname.split('/');
    if (first === 'admin') return PAGES[second] || null;
    if (first !== 'api' || second !== 'admin') return null;
    if (method === 'GET' && PUBLIC_READS.includes(third)) return null;
    // Retour d'autorisation Qonto : protégé par son repère à usage unique, pas par la session.
    if (pathname === '/api/admin/qonto/callback') return null;
    return APIS[third] || null;
}
