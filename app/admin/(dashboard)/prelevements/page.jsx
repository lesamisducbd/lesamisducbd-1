'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Ban, CheckCircle2, Eye, Link2, Loader2, RefreshCw, Search, Send, X } from 'lucide-react';
import { addDays } from '@/lib/utils/sepaMatching';
import { search as fuzzy } from '@/lib/utils/fuzzySearch';
import styles from './Prelevements.module.css';

const PERIODS = [7, 15, 30, 60];
// On charge d'un coup la plus longue période : en changer ensuite est instantané.
const LOADED_DAYS = Math.max(...PERIODS);
const BATCH = 20;
const STATUS = {
    pret: { label: 'Prêt', filter: 'Prêts', Icon: CheckCircle2 },
    verifier: { label: 'À vérifier', filter: 'À vérifier', Icon: AlertTriangle },
    bloque: { label: 'Bloqué', filter: 'Bloqués', Icon: Ban },
};
const byName = (a, b) => a.customer.localeCompare(b.customer, 'fr', { sensitivity: 'base' });
const byDate = (a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.orderId - b.orderId;
const SORTS = {
    ancien: { label: 'Date : plus anciennes', compare: byDate },
    recent: { label: 'Date : plus récentes', compare: (a, b) => byDate(b, a) },
    az: { label: 'Nom : A à Z', compare: byName },
    za: { label: 'Nom : Z à A', compare: (a, b) => byName(b, a) },
    cher: { label: 'Montant : plus élevés', compare: (a, b) => b.cents - a.cents || byDate(a, b) },
    petit: { label: 'Montant : plus petits', compare: (a, b) => a.cents - b.cents || byDate(a, b) },
};
const describeRow = (r) => ({ names: [r.customer, r.qontoName], refs: [r.orderReference, r.mandateReference], cents: r.cents });
const describeOther = (r) => ({ names: [r.customer], refs: [r.orderReference], cents: r.cents });
const VIEWS = { debits: 'Prélèvements', autres: 'Virements et chèques' };
const describeMandate =(m) => ({ names: [m.name], refs: [m.reference] });
const euros =(cents) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const frDate = (iso) => iso.split('-').reverse().join('/');
const sum = (list) => list.reduce((total, r) => total + r.cents, 0);
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

async function request(url, options) {
    const res = await fetch(url, { cache: 'no-store', ...options });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error('Session expirée : reconnectez-vous.');
    if (!res.ok) throw new Error(data.error || 'Erreur serveur');
    return data;
}

const post = (body) => request('/api/admin/qonto', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

// Dernière liste lue, gardée 5 minutes pour revenir sur la page sans tout redemander à Qonto.
// En mémoire de l'onglet seulement (données confidentielles) : un rechargement ou une déconnexion l'efface.
const KEEP_MS = 5 * 60 * 1000;
let kept = null;
const recentList = () => (kept && Date.now() - kept.at < KEEP_MS ? kept.data : null);

const MAX_OPTIONS = 30;

export default function PrelevementsPage() {
    const [view, setView] = useState('debits');
    const [days, setDays] = useState(30);
    const [data, setData] = useState(recentList);
    const [filter, setFilter] = useState(null);
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState('ancien');
    // Ce que la personne a coché ou décoché elle-même ; le reste suit la règle par défaut.
    const [selected, setSelected] = useState({});
    const [dates, setDates] = useState({});
    const [results, setResults] = useState({});
    const [error, setError] = useState('');
    const [link, setLink] = useState('');
    const [isLoading, setIsLoading] = useState(() => !recentList());
    const [isSending, setIsSending] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [picking, setPicking] = useState(null);
    const [search, setSearch] = useState('');
    const [mandateId, setMandateId] = useState('');
    const [doneUntil, setDoneUntil] = useState('');
    const dialog = useRef(null);
    const picker = useRef(null);

    // keep : après un choix manuel, on garde les cases et les dates déjà réglées.
    const load = useCallback(async (keep = false) => {
        setIsLoading(true);
        setError('');
        try {
            const next = await request(`/api/admin/qonto?days=${LOADED_DAYS}`);
            kept = next.connected ? { data: next, at: Date.now() } : null;
            setData(next);
            if (!keep) {
                setSelected({});
                setDates({});
            }
        } catch (e) {
            setError(e.message);
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => { if (!recentList()) load(); }, [load]);

    // Choix du mandat ou « déjà fait » : enregistré sur le serveur, puis la liste est relue.
    const save = async (body, changed) => {
        setIsSaving(true);
        setError('');
        try {
            await post(body);
            kept = null;
            // Les lignes des clients concernés peuvent changer : leurs cases repassent à la règle par défaut.
            const customers = new Set(changed.map((r) => r.customerId));
            const same = new Set(data.rows.filter((r) => customers.has(r.customerId)).map((r) => r.orderId));
            setSelected((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !same.has(Number(id)))));
            await load(true);
        } catch (e) {
            setError(e.message);
        } finally {
            setIsSaving(false);
        }
    };

    const saveChoice = (row, body) => save({ orderId: row.orderId, ...body }, [row]);

    // Porte sur toute la liste chargée (60 jours), quels que soient la période et le filtre affichés.
    const markDoneUntil = (list) => {
        if (window.confirm(`Marquer ${plural(list.length, 'commande')} « déjà fait » ?\nFactures jusqu’au ${frDate(doneUntil)} sur les ${LOADED_DAYS} derniers jours : ${euros(sum(list))}.\nPrêtes, à vérifier et bloquées comprises. Rien n’est envoyé à Qonto.`)) {
            save({ action: 'done', done: true, orderIds: list.map((r) => r.orderId) }, list);
        }
    };

    const markDone = (row) => {
        if (window.confirm(`Commande ${row.orderReference} (${row.customer}, ${euros(row.cents)}) déjà prélevée ?\nElle ne sera plus proposée.`)) {
            saveChoice(row, { action: 'done', done: true });
        }
    };

    const openPicker = (row) => {
        setPicking(row);
        setSearch('');
        setMandateId('');
        picker.current.showModal();
    };

    const chooseMandate = (row, id) => {
        picker.current?.close();
        saveChoice(row, { action: 'link', mandateId: id });
    };

    const connect = async () => {
        setError('');
        try {
            setLink((await post({ action: 'connect' })).url);
        } catch (e) {
            setError(e.message);
        }
    };

    const since = data?.today ? addDays(data.today, -days) : '';
    const inPeriod = (data?.rows || []).filter((r) => r.invoiceDate >= since);
    const rows = inPeriod.filter((r) => r.status !== 'fait');
    const manual = inPeriod.filter((r) => r.manual);
    const doneCount = inPeriod.length - rows.length;
    const filtered = filter ? rows.filter((r) => r.status === filter) : rows;
    // Le tri choisi, puis la recherche qui remonte les correspondances les plus proches.
    const shown = fuzzy([...filtered].sort(SORTS[sort].compare), query, describeRow);
    const isDebits = view === 'debits';
    const others = (data?.others || []).filter((r) => r.invoiceDate >= since);
    const shownOthers = fuzzy([...others].sort(SORTS[sort].compare), query, describeOther);
    const narrowed = Boolean(filter || query.trim());
    const showAll = () => { setFilter(null); setQuery(''); };
    const dueDate = (row) => dates[row.orderId] ?? row.dueDate;
    const isLate = (row) => dueDate(row) <= data.today;
    // Cochées d'office : seulement les lignes sûres dont l'échéance est à venir.
    const isChosen = (row) => row.status !== 'bloque'
        && (selected[row.orderId] ?? (row.status === 'pret' && row.dueDate > data.today));
    const canChoose = Boolean(data?.canCreate);
    const pending = (data?.rows || []).filter((r) => r.status !== 'fait');
    const older = doneUntil ? pending.filter((r) => r.invoiceDate <= doneUntil) : [];
    const busy = isLoading || isSaving || isSending;
    const found = fuzzy(data?.mandateOptions || [], search, describeMandate);
    const chosen = rows.filter(isChosen);
    const hidden = chosen.filter((r) => !shown.includes(r)).length;
    const total = sum(chosen);
    const lateCount = data?.connected ? chosen.filter(isLate).length : 0;

    // La raison pour laquelle on ne peut pas envoyer, toujours écrite à côté du bouton.
    const blocker = !data?.connected ? ''
        : !data.creationEnabled ? 'Lecture seule : la création n’est pas encore activée.'
            : !data.canCreate ? 'Votre rôle permet de consulter, pas de créer.'
                : !chosen.length ? 'Cochez au moins une ligne.'
                    : lateCount ? `${plural(lateCount, 'date')} de débit dépassée${lateCount > 1 ? 's' : ''} : à changer.`
                        : '';

    const create = async () => {
        dialog.current.close();
        setIsSending(true);
        setError('');
        setResults({});
        kept = null; // la liste va changer : elle ne doit plus resservir
        const collected = {};
        try {
            for (let i = 0; i < chosen.length; i += BATCH) {
                const items = chosen.slice(i, i + BATCH).map((r) => ({ orderId: r.orderId, date: dueDate(r) }));
                const { results: batch } = await post({ items });
                for (const r of batch) collected[r.orderId] = r;
                setResults({ ...collected });
            }
            await load();
        } catch (e) {
            setError(`${e.message} Vérifiez dans Qonto avant de recommencer.`);
        } finally {
            setIsSending(false);
        }
    };

    const sent = Object.values(results);
    const failed = sent.filter((r) => !r.ok);

    return (
        <div className={styles.container}>
            <header className={styles.header}>
                <div>
                    <h1 className={styles.title}>Prélèvements SEPA</h1>
                    <p className={styles.subtitle}>Vérifiez la liste, puis envoyez-la dans Qonto.</p>
                </div>
                {data?.connected && (
                    <div className={styles.tools}>
                        {!data.creationEnabled && (
                            <span className={styles.badge}><Eye size={16} aria-hidden="true" /> Lecture seule</span>
                        )}
                        <fieldset className={styles.periods} disabled={isSending}>
                            <legend className={styles.srOnly}>Période, en jours</legend>
                            {PERIODS.map((p) => (
                                <label key={p} className={styles.period}>
                                    <input type="radio" name="periode" checked={days === p} onChange={() => setDays(p)} />
                                    <span>{p} j</span>
                                </label>
                            ))}
                        </fieldset>
                        <button type="button" className={styles.iconButton} onClick={() => load()} disabled={busy} aria-label="Actualiser la liste">
                            <RefreshCw size={18} className={isLoading ? styles.spinner : undefined} aria-hidden="true" />
                        </button>
                    </div>
                )}
            </header>

            {error && <div className={`${styles.message} ${styles.error}`} role="alert">{error}</div>}
            {sent.length > 0 && (
                <div className={`${styles.message} ${failed.length ? styles.error : styles.success}`} role="status">
                    <strong>{plural(sent.length - failed.length, 'prélèvement')} créé{sent.length - failed.length > 1 ? 's' : ''} dans Qonto.</strong>
                    {failed.map((r) => <div key={r.orderId}>Commande {r.orderId} : {r.error}</div>)}
                </div>
            )}

            {isLoading && !data && (
                <div className={styles.empty} role="status">
                    <Loader2 className={styles.spinner} size={28} aria-hidden="true" /> Chargement des commandes…
                </div>
            )}

            {data && !data.connected && !isLoading && (
                <div className={styles.empty}>
                    <Link2 size={32} aria-hidden="true" />
                    <p>Qonto n’est pas connecté.</p>
                    <button type="button" className={styles.button} onClick={connect}>Préparer le lien de connexion</button>
                    {link && (
                        <p className={styles.link}>
                            Ouvrez ce lien avec le compte Qonto (valable 1 heure) :<br />
                            <a href={link}>{link}</a>
                        </p>
                    )}
                </div>
            )}

            {data?.connected && (
                <>
                    {!data.namesAvailable && (
                        <div className={`${styles.message} ${styles.warning}`}>
                            La liste des clients Qonto n’est pas autorisée : les mandats sont reconnus d’après les prélèvements passés.{' '}
                            <button type="button" className={styles.textButton} onClick={connect}>Préparer un nouveau lien</button>
                            {link && <span className={styles.link}><a href={link}>{link}</a></span>}
                        </div>
                    )}

                    <div className={styles.views} role="group" aria-label="Choisir la liste">
                        {Object.entries(VIEWS).map(([key, label]) => (
                            <button key={key} type="button" className={styles.view} aria-pressed={view === key} onClick={() => setView(key)}>
                                {label}
                            </button>
                        ))}
                    </div>

                    {isDebits && <div className={styles.summary} role="group" aria-label="Filtrer par état">
                        {Object.entries(STATUS).map(([key, { filter: label, Icon }]) => {
                            const group = rows.filter((r) => r.status === key);
                            return (
                                <button
                                    key={key}
                                    type="button"
                                    className={`${styles.tile} ${styles[key]}`}
                                    aria-pressed={filter === key}
                                    onClick={() => setFilter(filter === key ? null : key)}
                                >
                                    <span className={styles.tileLabel}><Icon size={18} aria-hidden="true" /> {label}</span>
                                    <span className={styles.tileCount}>{group.length}</span>
                                    <span className={styles.tileAmount}>{euros(sum(group))}</span>
                                </button>
                            );
                        })}
                    </div>}

                    <div className={styles.finder}>
                        <label className={styles.finderSearch}>
                            <Search size={18} aria-hidden="true" />
                            <span className={styles.srOnly}>Chercher une commande</span>
                            <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nom, montant ou référence" autoComplete="off" />
                            {query && (
                                <button type="button" className={styles.clear} onClick={() => setQuery('')} aria-label="Effacer la recherche">
                                    <X size={16} aria-hidden="true" />
                                </button>
                            )}
                        </label>
                        <label className={styles.sort}>
                            <span>Trier</span>
                            <select value={sort} onChange={(e) => setSort(e.target.value)}>
                                {Object.entries(SORTS).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
                            </select>
                        </label>
                    </div>

                    {!isDebits && (
                        <>
                            <p className={styles.count} aria-live="polite">
                                {query.trim() ? `${shownOthers.length} affichée${shownOthers.length > 1 ? 's' : ''} sur ${others.length}` : plural(others.length, 'commande')} · {euros(sum(shownOthers))} · pour suivi, rien à prélever ici
                            </p>
                            <ul className={styles.list} aria-busy={isLoading}>
                                {shownOthers.map((row) => (
                                    <li key={row.orderId} className={styles.otherRow}>
                                        <div className={styles.who}>
                                            <strong className={styles.otherName}>{row.customer}</strong>
                                            <span className={styles.meta}>Commande {row.orderReference} · {row.payment}</span>
                                        </div>
                                        <span className={styles.date}>
                                            <span className={styles.meta}>Commande du</span>
                                            <span>{frDate(row.invoiceDate)}</span>
                                        </span>
                                        <strong className={styles.amount}>{euros(row.cents)}</strong>
                                        <span className={styles.state}><span className={styles.srOnly}>État : </span>{row.state}</span>
                                    </li>
                                ))}
                            </ul>
                            {!shownOthers.length && (
                                <div className={styles.empty}>
                                    <p>{query.trim() ? 'Aucune ligne ne correspond sur cette période.' : 'Aucune commande par virement ou chèque sur cette période.'}</p>
                                </div>
                            )}
                        </>
                    )}

                    {isDebits && <>
                    <p className={styles.count} aria-live="polite">
                        {narrowed ? `${shown.length} affichée${shown.length > 1 ? 's' : ''} sur ${rows.length}` :`${rows.length} à traiter`} · {doneCount} déjà dans Qonto
                        {narrowed && <button type="button" className={styles.textButton} onClick={showAll}>Tout afficher</button>}
                    </p>

                    {canChoose && pending.length > 0 && (
                        <div className={styles.until}>
                            <label className={styles.untilDate}>
                                Déjà prélevées pour les factures jusqu’au
                                <input type="date" value={doneUntil} max={data.today} onChange={(e) => setDoneUntil(e.target.value)} />
                                {doneUntil && (
                                    <button type="button" className={styles.clear} onClick={() => setDoneUntil('')} aria-label="Enlever la date">
                                        <X size={16} aria-hidden="true" />
                                    </button>
                                )}
                            </label>
                            <button type="button" className={styles.action} disabled={busy || !older.length} onClick={() => markDoneUntil(older)}>
                                {older.length ? `Marquer ${plural(older.length, 'commande')} « déjà fait »`
                                    : doneUntil ? 'Aucune commande à marquer' : 'Choisissez une date'}
                            </button>
                        </div>
                    )}

                    <ul className={styles.list} aria-busy={isLoading}>
                        {shown.map((row) => {
                            const { label, Icon } = STATUS[row.status];
                            const blocked = row.status === 'bloque';
                            const late = !blocked && isLate(row);
                            const id = `ligne-${row.orderId}`;
                            return (
                                <li key={row.orderId} className={`${styles.row} ${styles[row.status]} ${isChosen(row) ? styles.chosen : ''}`}>
                                    <input
                                        id={id}
                                        type="checkbox"
                                        className={styles.checkbox}
                                        disabled={blocked || isSending}
                                        checked={isChosen(row)}
                                        onChange={(e) => setSelected({ ...selected, [row.orderId]: e.target.checked })}
                                    />
                                    <div className={styles.who}>
                                        <label htmlFor={id} className={styles.customer}>{row.customer}</label>
                                        <span className={styles.meta}>Commande {row.orderReference}</span>
                                        {(row.qontoName || row.mandateReference) && (
                                            <span className={styles.mandate}>
                                                <Link2 size={16} aria-hidden="true" />
                                                <span className={styles.mandateText}>
                                                    {row.qontoName && <strong><span className={styles.srOnly}>Client Qonto : </span>{row.qontoName}</strong>}
                                                    {row.mandateReference && <code><span className={styles.srOnly}>Mandat </span>{row.mandateReference}</code>}
                                                </span>
                                            </span>
                                        )}
                                    </div>
                                    <div className={styles.dates}>
                                        <span className={styles.date}>
                                            <span className={styles.meta}>{row.noInvoice ? 'Commande' : 'Facture'}</span>
                                            <span className={styles.dateValue}>{frDate(row.invoiceDate)}</span>
                                        </span>
                                        <ArrowRight size={16} aria-hidden="true" />
                                        <label className={styles.date}>
                                            <span className={styles.meta}>Débit le</span>
                                            <input
                                                type="date"
                                                className={late ? styles.late : undefined}
                                                aria-label={`Date du débit pour ${row.customer}`}
                                                value={dueDate(row)}
                                                disabled={blocked || isSending}
                                                onChange={(e) => setDates({ ...dates, [row.orderId]: e.target.value })}
                                            />
                                        </label>
                                    </div>
                                    <strong className={styles.amount}>{euros(row.cents)}</strong>
                                    <span className={styles.status}><Icon size={16} aria-hidden="true" /> {label}</span>
                                    {(row.note || late || row.linked || canChoose) && (
                                        <div className={styles.note}>
                                            {row.note && <span>{row.note}</span>}
                                            {late && <span>Date dépassée : choisissez-en une autre.</span>}
                                            {row.linked && <span className={styles.meta}>Mandat choisi à la main</span>}
                                            {canChoose && (
                                                <span className={styles.actions}>
                                                    {row.suggested && (
                                                        <button type="button" className={styles.action} disabled={busy} onClick={() => chooseMandate(row, row.mandateId)}>
                                                            Confirmer ce mandat
                                                        </button>
                                                    )}
                                                    <button type="button" className={styles.action} disabled={busy} onClick={() => openPicker(row)}>
                                                        {row.mandateId ? 'Changer de mandat' : 'Choisir le mandat'}
                                                    </button>
                                                    <button type="button" className={styles.action} disabled={busy} onClick={() => markDone(row)}>
                                                        Déjà fait
                                                    </button>
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>

                    {!shown.length && (
                        <div className={styles.empty}>
                            <CheckCircle2 size={32} aria-hidden="true" />
                            <p>{query.trim() ? 'Aucune ligne ne correspond sur cette période.' : filter ? 'Aucune ligne dans cet état.' : 'Tout est à jour : rien à prélever sur cette période.'}</p>
                        </div>
                    )}

                    {manual.length > 0 && (
                        <details className={styles.manual}>
                            <summary>{plural(manual.length, 'commande')} marquée{manual.length > 1 ? 's' : ''} « déjà fait » à la main</summary>
                            <ul>
                                {manual.map((r) => (
                                    <li key={r.orderId}>
                                        <span>{r.customer} · commande {r.orderReference} · {euros(r.cents)}</span>
                                        {canChoose && (
                                            <button type="button" className={styles.action} disabled={busy} onClick={() => saveChoice(r, { action: 'done', done: false })}>
                                                Remettre dans la liste
                                            </button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}

                    <div className={styles.bar}>
                        <div className={styles.barInfo} aria-live="polite">
                            <strong className={styles.total}>{euros(total)}</strong>
                            <span>
                                {plural(chosen.length, 'prélèvement')} coché{chosen.length > 1 ? 's' : ''}
                                {hidden > 0 && ` dont ${hidden} non affiché${hidden > 1 ? 's' : ''}`}
                            </span>
                            {blocker && <span className={styles.blocker}>{blocker}</span>}
                        </div>
                        <button
                            type="button"
                            className={styles.send}
                            onClick={() => dialog.current.showModal()}
                            disabled={Boolean(blocker) || busy}
                        >
                            {isSending
                                ? <><Loader2 className={styles.spinner} size={18} aria-hidden="true" /> Envoi…</>
                                : <><Send size={18} aria-hidden="true" /> Envoyer dans Qonto</>}
                        </button>
                    </div>
                    </>}

                    <dialog ref={picker} className={styles.dialog} aria-labelledby="choix">
                        <h2 id="choix">Mandat de {picking?.customer}</h2>
                        <input
                            type="search"
                            className={styles.search}
                            placeholder="Nom ou référence du mandat"
                            aria-label="Chercher un mandat"
                            value={search}
                            onChange={(e) => { setSearch(e.target.value); setMandateId(''); }}
                        />
                        <ul>
                            {found.slice(0, MAX_OPTIONS).map((m) => (
                                <li key={m.id}>
                                    <label className={styles.option}>
                                        <input type="radio" name="mandat" checked={mandateId === m.id} onChange={() => setMandateId(m.id)} />
                                        <span className={styles.mandateText}>
                                            <strong>{m.name || 'Sans nom'}</strong>
                                            <code>{m.reference}</code>
                                        </span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                        <p className={styles.meta}>
                            {!found.length ? 'Aucun mandat validé ne correspond.'
                                : found.length > MAX_OPTIONS ? `${MAX_OPTIONS} affichés sur ${found.length} : précisez la recherche.`
                                    : 'Les prochaines commandes de ce client utiliseront ce mandat.'}
                        </p>
                        <div className={styles.dialogActions}>
                            {picking?.linked && (
                                <button type="button" className={styles.textButton} onClick={() => chooseMandate(picking, '')}>
                                    Reconnaissance automatique
                                </button>
                            )}
                            <button type="button" className={styles.secondary} onClick={() => picker.current.close()}>Annuler</button>
                            <button type="button" className={styles.button} disabled={!mandateId} onClick={() => chooseMandate(picking, mandateId)}>
                                Utiliser ce mandat
                            </button>
                        </div>
                    </dialog>

                    <dialog ref={dialog} className={styles.dialog} aria-labelledby="confirmation">
                        <h2 id="confirmation">Créer {plural(chosen.length, 'prélèvement')} ?</h2>
                        <p className={styles.dialogTotal}>{euros(total)}</p>
                        <ul>
                            {chosen.map((r) => (
                                <li key={r.orderId}>
                                    <span>{r.customer} <small>le {frDate(dueDate(r))}</small></span>
                                    <strong>{euros(r.cents)}</strong>
                                </li>
                            ))}
                        </ul>
                        <div className={styles.dialogActions}>
                            <button type="button" className={styles.secondary} onClick={() => dialog.current.close()}>Annuler</button>
                            <button type="button" className={styles.button} onClick={create}>Confirmer</button>
                        </div>
                    </dialog>
                </>
            )}
        </div>
    );
}
