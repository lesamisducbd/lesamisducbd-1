'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import styles from './Prelevements.module.css';

const PERIODS = [7, 15, 30, 60];
const BATCH = 20;
const euros = (cents) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const frDate = (iso) => iso.split('-').reverse().join('/');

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

export default function PrelevementsPage() {
    const [days, setDays] = useState(30);
    const [data, setData] = useState(null);
    const [selected, setSelected] = useState({});
    const [dates, setDates] = useState({});
    const [results, setResults] = useState({});
    const [error, setError] = useState('');
    const [link, setLink] = useState('');
    const [isLoading, setIsLoading] = useState(true);
    const [isSending, setIsSending] = useState(false);

    const load = useCallback(async () => {
        setIsLoading(true);
        setError('');
        try {
            const next = await request(`/api/admin/qonto?days=${days}`);
            setData(next);
            // Seules les lignes sûres, dont l'échéance est à venir, sont cochées d'office.
            setSelected(Object.fromEntries((next.rows || [])
                .filter((r) => r.status === 'pret' && r.dueDate > next.today)
                .map((r) => [r.orderId, true])));
            setDates({});
        } catch (e) {
            setError(e.message);
        } finally {
            setIsLoading(false);
        }
    }, [days]);

    useEffect(() => { load(); }, [load]);

    const connect = async () => {
        setError('');
        try {
            setLink((await post({ action: 'connect' })).url);
        } catch (e) {
            setError(e.message);
        }
    };

    const rows = (data?.rows || []).filter((r) => r.status !== 'fait');
    const doneCount = (data?.rows || []).length - rows.length;
    const dueDate = (row) => dates[row.orderId] ?? row.dueDate;
    const chosen = rows.filter((r) => selected[r.orderId] && r.status !== 'bloque');
    const total = chosen.reduce((sum, r) => sum + r.cents, 0);
    const lateChosen = chosen.some((r) => dueDate(r) <= data.today);

    const create = async () => {
        if (!window.confirm(`Créer ${chosen.length} prélèvement(s) dans Qonto pour un total de ${euros(total)} ?`)) return;
        setIsSending(true);
        setError('');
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
            <h1 className={styles.title}>Prélèvements SEPA</h1>
            <p className={styles.subtitle}>Commandes payées par prélèvement, à créer dans Qonto.</p>

            {error && <div className={styles.error} role="alert">{error}</div>}
            {isLoading && <Loader2 className={styles.spinner} size={28} />}

            {data && !data.connected && !isLoading && (
                <div className={styles.card}>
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
                    {data.creationEnabled && !data.canCreate && (
                        <div className={styles.info}>Votre rôle permet de consulter, pas de créer des prélèvements.</div>
                    )}
                    {!data.creationEnabled && (
                        <div className={styles.info}>Mode lecture seule : aucun prélèvement ne peut être créé pour l’instant.</div>
                    )}
                    {!data.namesAvailable && (
                        <div className={styles.info}>
                            La liste des clients Qonto n’est pas autorisée : les mandats sont reconnus d’après les prélèvements passés.
                            <button type="button" className={styles.textButton} onClick={connect}>Préparer un nouveau lien</button>
                            {link && <span className={styles.link}><a href={link}>{link}</a></span>}
                        </div>
                    )}
                    {sent.length > 0 && (
                        <div className={failed.length ? styles.error : styles.success} role="status">
                            {sent.length - failed.length} prélèvement(s) créé(s) dans Qonto.
                            {failed.map((r) => <div key={r.orderId}>Commande {r.orderId} : {r.error}</div>)}
                        </div>
                    )}

                    <div className={styles.toolbar}>
                        <label>
                            Factures des{' '}
                            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                                {PERIODS.map((p) => <option key={p} value={p}>{p} derniers jours</option>)}
                            </select>
                        </label>
                        <button type="button" className={styles.textButton} onClick={load} disabled={isLoading || isSending}>
                            <RefreshCw size={16} /> Actualiser
                        </button>
                        <span className={styles.meta}>{rows.length} à traiter · {doneCount} déjà dans Qonto</span>
                    </div>

                    <div className={styles.tableWrap}>
                        <table className={styles.table}>
                            <thead>
                                <tr>
                                    <th aria-label="Sélection" />
                                    <th>Client</th>
                                    <th>Facture</th>
                                    <th>Montant</th>
                                    <th>Échéance</th>
                                    <th>État</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row) => (
                                    <tr key={row.orderId} className={row.status === 'bloque' ? styles.blocked : undefined}>
                                        <td>
                                            <input
                                                type="checkbox"
                                                aria-label={`Prélever ${row.customer}`}
                                                disabled={row.status === 'bloque'}
                                                checked={Boolean(selected[row.orderId]) && row.status !== 'bloque'}
                                                onChange={(e) => setSelected({ ...selected, [row.orderId]: e.target.checked })}
                                            />
                                        </td>
                                        <td>
                                            {row.customer}
                                            {row.qontoName && <div className={styles.meta}>Qonto : {row.qontoName}</div>}
                                            {row.mandateReference && <div className={styles.meta}>Mandat {row.mandateReference}</div>}
                                        </td>
                                        <td>{frDate(row.invoiceDate)}<div className={styles.meta}>{row.orderReference}</div></td>
                                        <td className={styles.amount}>{euros(row.cents)}</td>
                                        <td>
                                            <input
                                                type="date"
                                                aria-label={`Échéance pour ${row.customer}`}
                                                value={dueDate(row)}
                                                disabled={row.status === 'bloque'}
                                                onChange={(e) => setDates({ ...dates, [row.orderId]: e.target.value })}
                                            />
                                        </td>
                                        <td>
                                            <span className={styles[row.status]}>
                                                {row.status === 'pret' ? 'Prêt' : row.status === 'verifier' ? 'À vérifier' : 'Bloqué'}
                                            </span>
                                            {row.note && <div className={styles.meta}>{row.note}</div>}
                                            {dueDate(row) <= data.today && <div className={styles.meta}>Échéance dépassée : choisissez une date</div>}
                                        </td>
                                    </tr>
                                ))}
                                {!rows.length && <tr><td colSpan={6}>Rien à prélever sur cette période.</td></tr>}
                            </tbody>
                        </table>
                    </div>

                    <div className={styles.footer}>
                        <button
                            type="button"
                            className={styles.button}
                            onClick={create}
                            disabled={!data.creationEnabled || !data.canCreate || !chosen.length || lateChosen || isSending || isLoading}
                        >
                            {isSending && <Loader2 className={styles.spinner} size={18} />}
                            Créer {chosen.length} prélèvement(s) dans Qonto · {euros(total)}
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}
