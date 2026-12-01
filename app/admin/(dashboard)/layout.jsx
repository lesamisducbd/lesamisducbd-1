
import Link from 'next/link';
import styles from './AdminLayout.module.css';
import LogoutButton from './LogoutButton';
import { getSession } from '@/lib/auth';
import { can } from '@/lib/permissions';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }) {
    const session = await getSession();
    
    return (
        <div className={styles.container}>
            <aside className={styles.sidebar}>
                <div className={styles.logo}>
                    <Link href="/admin" className={styles.logoLink} title="Tableau de bord">
                        <img 
                            src="/images/logo-admin.webp" 
                            alt="Les Amis du CBD" 
                            className={styles.logoImage} 
                        />
                    </Link>
                </div>
                <nav className={styles.nav}>
                    <Link href="/admin/content" className={styles.link}>Contenu Site</Link>
                    <Link href="/admin/builder" className={styles.link}>Page Builder</Link>
                    <Link href="/admin/products" className={styles.link}>Produits</Link>
                    <Link href="/admin/partners" className={styles.link}>Professionnels</Link>
                    {can(session?.role, 'loyalty') && (
                        <Link href="/admin/loyalty" className={styles.link}>Fidélité & VIP</Link>
                    )}
                    {can(session?.role, 'analytics') && (
                        <Link href="/admin/analytics" className={styles.link}>Statistiques</Link>
                    )}
                    {can(session?.role, 'debits') && (
                        <Link href="/admin/prelevements" className={styles.link}>Prélèvements</Link>
                    )}
                    {can(session?.role, 'users') && (
                        <Link href="/admin/users" className={styles.link}>Accès & Sécurité</Link>
                    )}
                    {can(session?.role, 'maintenance') && (
                        <Link href="/admin/maintenance" className={styles.link}>Maintenance</Link>
                    )}
                    <Link href="/" className={styles.link}>Voir le site</Link>
                    <LogoutButton />
                </nav>
            </aside>
            <main className={styles.main}>
                {children}
            </main>
        </div>
    );
}
