'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, FileText, ShoppingBag, BarChart3, Settings, PanelLeftClose, PanelLeftOpen, ExternalLink } from 'lucide-react';
import styles from './AdminLayout.module.css';
import LogoutButton from './LogoutButton';

const SECTION_ICONS = { contenu: FileText, boutique: ShoppingBag, gestion: BarChart3, systeme: Settings };

const saveCookie = (name, value) => {
    document.cookie = `${name}=${value}; path=/admin; max-age=31536000; SameSite=Lax`;
};

const isActive = (pathname, href) => pathname === href || pathname.startsWith(`${href}/`);

export default function AdminShell({ sections, initialHidden, initialClosed, children }) {
    const pathname = usePathname();
    const activeId = sections.find((s) => s.links.some((l) => isActive(pathname, l.href)))?.id;

    const [hidden, setHidden] = useState(initialHidden);
    const [closed, setClosed] = useState(() => initialClosed.filter((id) => id !== activeId));
    const [lastPath, setLastPath] = useState(pathname);

    // En changeant de page, la section de la page affichée se déroule
    if (pathname !== lastPath) {
        setLastPath(pathname);
        if (closed.includes(activeId)) setClosed(closed.filter((id) => id !== activeId));
    }

    const toggleSidebar = () => {
        setHidden(!hidden);
        saveCookie('admin_sidebar', hidden ? 'shown' : 'hidden');
    };

    const toggleSection = (id) => {
        const next = closed.includes(id) ? closed.filter((c) => c !== id) : [...closed, id];
        setClosed(next);
        saveCookie('admin_sections', next.join('.'));
    };

    const ToggleIcon = hidden ? PanelLeftOpen : PanelLeftClose;
    const toggleLabel = hidden ? 'Afficher le menu' : 'Masquer le menu';

    return (
        <div className={hidden ? `${styles.container} ${styles.collapsed}` : styles.container}>
            <button
                type="button"
                className={styles.toggle}
                onClick={toggleSidebar}
                title={toggleLabel}
                aria-label={toggleLabel}
                aria-expanded={!hidden}
                aria-controls="admin-sidebar"
            >
                <ToggleIcon size={20} />
            </button>

            <aside id="admin-sidebar" className={styles.sidebar}>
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
                    {sections.map((section) => {
                        const Icon = SECTION_ICONS[section.id];
                        const open = !closed.includes(section.id);
                        return (
                            <div
                                key={section.id}
                                className={`${styles.section} ${open ? styles.sectionOpen : ''} ${section.id === activeId ? styles.sectionCurrent : ''}`}
                            >
                                <button
                                    type="button"
                                    className={styles.sectionHeader}
                                    onClick={() => toggleSection(section.id)}
                                    aria-expanded={open}
                                >
                                    <Icon size={18} />
                                    <span>{section.label}</span>
                                    <ChevronDown size={16} className={styles.chevron} />
                                </button>
                                <div className={styles.sectionBody}>
                                    <div className={styles.sectionInner}>
                                        {section.links.map((link) => (
                                            <Link
                                                key={link.href}
                                                href={link.href}
                                                className={isActive(pathname, link.href) ? `${styles.link} ${styles.linkActive}` : styles.link}
                                                aria-current={isActive(pathname, link.href) ? 'page' : undefined}
                                            >
                                                {link.label}
                                            </Link>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                    <div className={styles.navFooter}>
                        <Link href="/" className={styles.link}>
                            <ExternalLink size={18} />
                            Voir le site
                        </Link>
                        <LogoutButton />
                    </div>
                </nav>
            </aside>
            <main className={styles.main}>
                {children}
            </main>
        </div>
    );
}
