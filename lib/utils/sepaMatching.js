// Rapprochement entre les commandes SEPA de la boutique et les prélèvements Qonto.
// Fonctions pures (aucun réseau) : une erreur ici peut débiter le mauvais client,
// d'où la règle : au moindre doute, la ligne n'est pas cochée d'office.
// Les dates sont des chaînes "AAAA-MM-JJ".

// États PrestaShop à ne jamais prélever : annulé, remboursé.
export const EXCLUDED_STATES = ['6', '7'];
// « Erreur de paiement » : à prélever quand même (demande de Borris), mais jamais coché d'office.
export const ERROR_STATE = '8';

export const toCents = (value) => Math.round(Number(value) * 100);

export function frDate(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
}

export const debitReference = (invoiceDate) => `facture cbd ${frDate(invoiceDate)}`;

// Date écrite dans une référence saisie à la main ("facture cbd : 3/10/26"…).
export function referenceDate(reference) {
    const found = [...String(reference || '').matchAll(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})/g)].pop();
    if (!found) return null;
    const [, d, m, y] = found;
    if (+d < 1 || +d > 31 || +m < 1 || +m > 12) return null;
    return `${y.length === 2 ? '20' + y : y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

// Échéance : 30 jours pile après la facture (confirmé par Nelson le 01/12/2026).
const DUE_DAYS = 30;

export function addDays(iso, days) {
    return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

const euros = (cents) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

const digits = (value) => String(value || '').replace(/\D/g, '');

// SIREN (9 premiers chiffres du SIRET). Les valeurs de remplissage (000000000…) ne comptent pas.
const siren = (value) => {
    const n = digits(value).slice(0, 9);
    return n.length === 9 && !/^(\d)\1+$/.test(n) ? n : null;
};

const clientSiren = (c) => siren(c.tax_identification_number)
    || siren(String(c.vat_number || '').replace(/\s/g, '').match(/^FR\w{2}(\d{9})$/i)?.[1]);

// Nom de société comparable : sans accents, ponctuation ni forme juridique.
export function companyName(value) {
    const name = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/\b(sarl|sas|sasu|eurl|snc|sa|ei)\b/g, ' ')
        .replace(/[^a-z0-9]/g, '');
    return name.length >= 4 ? name : null;
}

const dayGap = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);

const groupBy = (list, key) => list.reduce((map, item) => {
    const k = key(item);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
    return map;
}, new Map());

/**
 * @param {object} data
 * @param data.orders        [{ id, customerId, cents, invoiceDate, paymentError, noInvoice }] commandes SEPA
 *                           (sans facture, invoiceDate porte la date de la commande)
 * @param data.subscriptions prélèvements Qonto bruts
 * @param data.mandates      mandats Qonto bruts
 * @param data.emails        Map idClientBoutique -> e-mail
 * @param data.clients       clients Qonto bruts, ou null si le droit client.read manque
 * @param data.created       Map idCommande -> id du prélèvement créé par l'outil
 * @param data.companies     Map idClientBoutique -> { company, siret }
 * @param data.links         Map idClientBoutique -> id du mandat choisi à la main
 * @param data.ignored       Set des commandes marquées « déjà fait » à la main
 * @param data.today         date du jour, pour signaler les prélèvements à venir
 */
export function matchOrders({
    orders, subscriptions, mandates, emails, clients,
    created = new Map(), companies = new Map(), links = new Map(), ignored = new Set(), today = null,
}) {
    const live = subscriptions
        .filter((s) => s.status !== 'canceled')
        .map((s) => ({
            id: s.id,
            mandateId: s.direct_debit_mandate_id,
            cents: toCents(s.amount.value),
            refDate: referenceDate(s.reference),
            collectionDate: s.initial_collection_date,
            used: false,
        }));

    const key = (cents, date) => `${cents}|${date}`;
    const subsByKey = groupBy(live.filter((s) => s.refDate), (s) => key(s.cents, s.refDate));
    const ordersByKey = groupBy(orders, (o) => key(o.cents, o.invoiceDate));

    // 1. Mandat habituel de chaque client, d'après les rapprochements sans ambiguïté.
    const history = new Map();
    for (const [k, all] of ordersByKey) {
        // Une commande en erreur refaite le même jour ne doit pas brouiller l'historique.
        const valid = all.filter((o) => !o.paymentError);
        const group = valid.length ? valid : all;
        const subs = subsByKey.get(k) || [];
        if (group.length !== 1 || subs.length !== 1) continue;
        const id = group[0].customerId;
        if (!history.has(id)) history.set(id, []);
        history.get(id).push(subs[0].mandateId);
    }

    const approved = new Map(mandates.filter((m) => m.status === 'approved').map((m) => [m.id, m]));
    const norm = (email) => String(email || '').trim().toLowerCase();
    const clientsByEmail = groupBy((clients || []).filter((c) => norm(c.email)), (c) => norm(c.email));
    const clientName = (id) => {
        const c = (clients || []).find((x) => x.id === id);
        return c ? c.name || [c.first_name, c.last_name].filter(Boolean).join(' ') : null;
    };
    const mandatesByClient = groupBy([...approved.values()], (m) => m.client_id);

    // Dernier recours : même SIREN, sinon même nom de société. Toujours à confirmer.
    function findByCompany(customerId) {
        const shop = companies.get(customerId);
        const number = siren(shop?.siret);
        const name = companyName(shop?.company);
        let label = 'SIRET';
        let found = number ? (clients || []).filter((c) => clientSiren(c) === number) : [];
        if (!found.length && name) {
            label = 'nom de société';
            found = (clients || []).filter((c) => companyName(c.name) === name);
        }
        const options = found.flatMap((c) => mandatesByClient.get(c.id) || []);
        if (options.length > 1) return { problem: 'Plusieurs mandats pour ce client' };
        if (!options.length) return { problem: 'Aucun mandat reconnu' };
        return { mandate: options[0], doubt: `Mandat proposé d’après le ${label} : à confirmer`, suggested: true };
    }

    const mandateById = new Map(mandates.map((m) => [m.id, m]));

    // Tous les mandats (donc tous les RIB) qui peuvent appartenir à ce client, anciens compris.
    function relatedMandates(customerId, retained) {
        const shop = companies.get(customerId);
        const number = siren(shop?.siret);
        const known = [links.get(customerId), retained?.id, ...(history.get(customerId) || [])].filter(Boolean);
        const clientIds = new Set([
            ...known.map((id) => mandateById.get(id)?.client_id),
            ...(clientsByEmail.get(norm(emails.get(customerId))) || []).map((c) => c.id),
            ...(number ? (clients || []).filter((c) => clientSiren(c) === number) : []).map((c) => c.id),
        ].filter(Boolean));
        // Le nom de société seul ne sert que faute d'autre indice : deux commerces peuvent le partager.
        const name = companyName(shop?.company);
        if (!clientIds.size && name) {
            (clients || []).filter((c) => companyName(c.name) === name).forEach((c) => clientIds.add(c.id));
        }
        return new Set([...known, ...mandates.filter((m) => clientIds.has(m.client_id)).map((m) => m.id)]);
    }

    function findMandate(customerId) {
        // Le choix fait à la main passe avant tout, tant que ce mandat reste valide.
        const chosen = approved.get(links.get(customerId));
        if (chosen) return { mandate: chosen, linked: true };

        const seen = history.get(customerId) || [];
        const distinct = [...new Set(seen)].filter((id) => approved.has(id));
        const byEmail = (clientsByEmail.get(norm(emails.get(customerId))) || [])
            .flatMap((c) => mandatesByClient.get(c.id) || []);

        if (byEmail.length) {
            const agreed = byEmail.filter((m) => distinct.includes(m.id));
            if (agreed.length === 1) return { mandate: agreed[0] };
            if (distinct.length) return { problem: 'L’e-mail et l’historique ne désignent pas le même mandat' };
            if (byEmail.length === 1) return { mandate: byEmail[0] };
            return { problem: 'Plusieurs mandats pour ce client' };
        }
        if (distinct.length > 1) return { problem: 'Plusieurs mandats pour ce client' };
        if (!distinct.length) return findByCompany(customerId);
        const times = seen.filter((id) => id === distinct[0]).length;
        return {
            mandate: approved.get(distinct[0]),
            doubt: times < 2 ? 'Mandat reconnu sur un seul prélèvement passé' : null,
        };
    }

    const rows = orders.map((order) => {
        const found = findMandate(order.customerId);
        const related = relatedMandates(order.customerId, found.mandate);
        // Plusieurs RIB valides : le mandat reconnu automatiquement peut être l'ancien.
        if (found.mandate && !found.linked && [...related].filter((id) => approved.has(id)).length > 1) {
            found.doubt = 'Ce client a plusieurs mandats valides : vérifiez que c’est le bon RIB';
            found.suggested = true;
        }
        return { order, ...found, related, done: false };
    });

    // Un même mandat pour deux comptes boutique, sans e-mail pour trancher : à vérifier.
    const owners = new Map();
    for (const row of rows) {
        if (!row.mandate) continue;
        if (!owners.has(row.mandate.id)) owners.set(row.mandate.id, new Set());
        owners.get(row.mandate.id).add(row.order.customerId);
    }
    for (const row of rows) {
        const confirmed = row.mandate && (clientsByEmail.get(norm(emails.get(row.order.customerId))) || [])
            .some((c) => c.id === row.mandate.client_id);
        if (row.mandate && !row.linked && !confirmed && owners.get(row.mandate.id).size > 1) {
            row.doubt = row.doubt || 'Ce mandat sert aussi à un autre compte boutique';
        }
    }

    // Les commandes en erreur de paiement passent après les autres pour l'attribution des prélèvements.
    const byPriority = [...rows].sort((a, b) => Boolean(a.order.paymentError) - Boolean(b.order.paymentError));

    // 2. Commandes déjà prélevées : même montant et même date, le bon mandat servi en premier.
    const consume = (row, sub) => { sub.used = true; row.done = true; };
    // Ceux créés par l'outil sont attribués à leur commande avant tout rapprochement.
    for (const row of rows) {
        const sub = created.has(row.order.id) && live.find((s) => s.id === created.get(row.order.id));
        if (sub) consume(row, sub);
    }
    for (const sameMandate of [true, false]) {
        for (const row of byPriority) {
            if (row.done) continue;
            const candidates = subsByKey.get(key(row.order.cents, row.order.invoiceDate)) || [];
            const sub = candidates.find((s) => !s.used && (!sameMandate || s.mandateId === row.mandate?.id));
            if (sub) consume(row, sub);
        }
    }

    // 3. Saisies approximatives (date fautive ou absente) : on signale, on ne coche pas.
    // La recherche couvre tous les mandats du client, y compris pour une ligne sans mandat retenu.
    const findNear = (row, sameMandate) => live.find((s) => !s.used
        && (sameMandate ? s.mandateId === row.mandate?.id : row.related.has(s.mandateId))
        && s.cents === row.order.cents
        && dayGap(s.refDate || s.collectionDate, s.refDate ? row.order.invoiceDate : addDays(row.order.invoiceDate, DUE_DAYS)) <= 5);

    // Les « déjà fait » à la main d'abord : leur prélèvement ne doit plus alerter une autre commande.
    // Dans chaque cas, le mandat retenu est servi avant les autres mandats du client.
    for (const manual of [true, false]) {
        for (const sameMandate of [true, false]) {
            for (const row of byPriority) {
                if (row.done || row.existing || ignored.has(row.order.id) !== manual) continue;
                const near = findNear(row, sameMandate);
                if (!near) continue;
                near.used = true;
                const where = row.mandate && near.mandateId !== row.mandate.id ? ' sur un autre mandat' : '';
                row.existing = `Un prélèvement du même montant existe déjà${where} (échéance ${frDate(near.collectionDate)})`;
            }
        }
        if (!manual) continue;
        for (const row of rows) {
            if (row.done || !ignored.has(row.order.id)) continue;
            row.done = true;
            row.manual = true;
        }
    }

    // 4. Prélèvement programmé qu’aucune commande n’explique (autre montant, commandes groupées, date
    // éloignée) : signalé sur chaque commande du client, sans lui être attribué.
    const upcoming = live
        .filter((s) => today && !s.used && s.collectionDate >= today)
        .sort((a, b) => a.collectionDate.localeCompare(b.collectionDate));
    for (const row of rows) {
        if (row.done || row.existing) continue;
        const found = upcoming.filter((s) => row.related.has(s.mandateId));
        if (!found.length) continue;
        const list = found.slice(0, 3).map((s) => `${euros(s.cents)} le ${frDate(s.collectionDate)}`).join(', ');
        const more = found.length > 3 ? ` et ${found.length - 3} de plus` : '';
        row.upcoming = `Ce client a ${found.length > 1 ? 'des prélèvements' : 'un prélèvement'} à venir : ${list}${more}`;
    }

    return rows.map(({ order, mandate, problem, doubt, existing, upcoming: planned, done, linked, suggested, manual }) => ({
        orderId: order.id,
        customerId: order.customerId,
        cents: order.cents,
        invoiceDate: order.invoiceDate,
        reference: debitReference(order.invoiceDate),
        dueDate: addDays(order.invoiceDate, DUE_DAYS),
        status: done ? 'fait' : !mandate ? 'bloque' : order.paymentError || doubt || existing || planned ? 'verifier' : 'pret',
        note: done ? null : [order.paymentError && 'Commande en erreur de paiement', existing || planned, problem || doubt]
            .filter(Boolean).join('. ') || null,
        noInvoice: Boolean(order.noInvoice),
        linked: Boolean(linked),
        suggested: Boolean(suggested),
        manual: Boolean(manual),
        mandateId: mandate?.id || null,
        mandateReference: mandate?.unique_mandate_reference || null,
        clientId: mandate?.client_id || null,
        qontoName: mandate ? clientName(mandate.client_id) : null,
    }));
}
