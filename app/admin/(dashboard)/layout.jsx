import { cookies } from 'next/headers';
import AdminShell from './AdminShell';
import { getSession } from '@/lib/auth';
import { can } from '@/lib/permissions';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }) {
    const session = await getSession();
    // État du menu lu côté serveur pour éviter un saut d'affichage au chargement
    const cookieStore = await cookies();
    const initialHidden = cookieStore.get('admin_sidebar')?.value === 'hidden';
    const initialClosed = (cookieStore.get('admin_sections')?.value || '').split('.').filter(Boolean);

    const allowed = (permission) => !permission || can(session?.role, permission);

    const sections = [
        {
            id: 'contenu',
            label: 'Contenu',
            links: [
                { href: '/admin/content', label: 'Contenu Site' },
                { href: '/admin/builder', label: 'Page Builder' },
            ],
        },
        {
            id: 'boutique',
            label: 'Boutique',
            links: [
                { href: '/admin/products', label: 'Produits' },
                { href: '/admin/partners', label: 'Professionnels' },
                { href: '/admin/loyalty', label: 'Fidélité & VIP', permission: 'loyalty' },
            ],
        },
        {
            id: 'gestion',
            label: 'Gestion',
            links: [
                { href: '/admin/analytics', label: 'Statistiques', permission: 'analytics' },
                { href: '/admin/prelevements', label: 'Prélèvements', permission: 'debits' },
            ],
        },
        {
            id: 'systeme',
            label: 'Système',
            links: [
                { href: '/admin/users', label: 'Accès & Sécurité', permission: 'users' },
                { href: '/admin/maintenance', label: 'Maintenance', permission: 'maintenance' },
            ],
        },
    ]
        .map((section) => ({ ...section, links: section.links.filter((link) => allowed(link.permission)) }))
        .filter((section) => section.links.length > 0);

    return (
        <AdminShell sections={sections} initialHidden={initialHidden} initialClosed={initialClosed}>
            {children}
        </AdminShell>
    );
}
