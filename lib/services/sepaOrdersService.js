// Liste des prélèvements à préparer : commandes SEPA PrestaShop rapprochées avec Qonto.
import { kv } from '@vercel/kv';
import { listSubscriptions, listMandates, listClients } from '@/lib/services/qontoService';
import { matchOrders, toCents, addDays, EXCLUDED_STATES, ERROR_STATE } from '@/lib/utils/sepaMatching';
import { shopToday } from '@/lib/utils/orderSlots';
import { smartTitleCase } from '@/lib/utils/stringUtils';

// Profondeur d'historique servant à reconnaître le mandat habituel de chaque client.
const HISTORY_DAYS = 150;

export const debitKey = (orderId) => `qonto:sdd:order:${orderId}`;
// Choix faits à la main, un seul hash chacun (une requête KV). Lus avec kv direct : jamais de miroir dans data/.
export const LINKS_KEY = 'qonto:sdd:links'; // idClient -> { mandateId, by, at }
export const DONE_KEY = 'qonto:sdd:done'; // idCommande -> { by, at }

export async function orderCustomerId(orderId) {
    const body = await presta(`orders?display=[id_customer]&filter[id]=[${orderId}]`);
    return Number(body.orders?.[0]?.id_customer) || null;
}

async function presta(path) {
    const url = process.env.PRESTASHOP_API_URL;
    const key = process.env.PRESTASHOP_API_KEY;
    const res = await fetch(`${url}/${path}&output_format=JSON&ws_key=${key}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`PrestaShop ${res.status}`);
    return res.json();
}

async function shopOrders(from, to) {
    const body = await presta(
        `orders?display=[id,module,current_state,invoice_date,date_add,total_paid_tax_incl,id_customer,reference]`
        + `&filter[date_add]=[${from} 00:00:00,${to} 23:59:59]&date=1`
    );
    return body.orders || [];
}

function sepaOrders(all) {
    const noInvoice = (o) => String(o.invoice_date).startsWith('0000');
    const failed = (o) => String(o.current_state) === ERROR_STATE;
    return all
        .filter((o) => o.module === 'prelevementsepa'
            && !EXCLUDED_STATES.includes(String(o.current_state))
            // Une commande en erreur de paiement n'a souvent pas de facture.
            && (!noInvoice(o) || failed(o))
            && toCents(o.total_paid_tax_incl) > 0)
        .map((o) => ({
            id: Number(o.id),
            customerId: Number(o.id_customer),
            cents: toCents(o.total_paid_tax_incl),
            invoiceDate: (noInvoice(o) ? o.date_add : o.invoice_date).slice(0, 10),
            paymentError: failed(o),
            noInvoice: noInvoice(o),
            orderReference: o.reference,
        }));
}

// Virements et chèques : listés pour suivre leur paiement, jamais rapprochés ni prélevés.
const OTHER_PAYMENTS = { ps_wirepayment: 'Virement', ps_checkpayment: 'Chèque' };
const CLOSED_STATES = ['6', '7']; // annulé, remboursé

function otherOrders(all, since) {
    return all
        .filter((o) => OTHER_PAYMENTS[o.module]
            && !CLOSED_STATES.includes(String(o.current_state))
            && o.date_add.slice(0, 10) >= since
            && toCents(o.total_paid_tax_incl) > 0)
        .map((o) => ({
            orderId: Number(o.id),
            customerId: Number(o.id_customer),
            cents: toCents(o.total_paid_tax_incl),
            invoiceDate: o.date_add.slice(0, 10), // date de la commande
            orderReference: o.reference,
            payment: OTHER_PAYMENTS[o.module],
            stateId: String(o.current_state),
        }));
}

// Libellés des états PrestaShop. En cas d'échec, la liste s'affiche avec le numéro d'état.
async function stateNames() {
    try {
        const body = await presta('order_states?display=[id,name]');
        return new Map((body.order_states || []).map((s) => [String(s.id), Array.isArray(s.name) ? s.name[0]?.value : s.name]));
    } catch {
        return new Map();
    }
}

async function customersById(ids) {
    const chunks = [];
    for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
    const fetchChunk = (chunk, fields) => presta(`customers?display=[${fields}]&filter[id]=[${chunk.join('|')}]`);
    const base = 'id,email,company,firstname,lastname';
    // Si la boutique refusait le champ siret, la liste reste disponible (reconnaissance par nom de société).
    const bodies = await Promise.all(chunks.map((chunk) => (
        fetchChunk(chunk, `${base},siret`).catch(() => fetchChunk(chunk, base))
    )));
    return new Map(bodies.flatMap((body) => body.customers || []).map((c) => [Number(c.id), c]));
}

/** @param days ancienneté maximale des factures affichées */
export async function buildDebitList(days) {
    const today = shopToday();
    const since = addDays(today, -HISTORY_DAYS);
    const shownSince = addDays(today, -days);

    const [allOrders, states, subscriptions, mandates, clients, savedLinks, savedDone] = await Promise.all([
        shopOrders(since, today),
        stateNames(),
        listSubscriptions(),
        listMandates(),
        listClients(),
        kv.hgetall(LINKS_KEY),
        kv.hgetall(DONE_KEY),
    ]);
    const links = new Map(Object.entries(savedLinks || {}).map(([id, link]) => [Number(id), link.mandateId]));
    const ignored = new Set(Object.keys(savedDone || {}).map(Number));
    const orders = sepaOrders(allOrders);
    const others = otherOrders(allOrders, shownSince);
    const customers = await customersById([...new Set([...orders, ...others].map((o) => o.customerId))]);
    const emails = new Map([...customers].map(([id, c]) => [id, c.email]));

    // Ce que l'outil a déjà créé (ou tenté sans réponse claire) ne se repropose pas.
    const records = orders.length ? await kv.mget(...orders.map((o) => debitKey(o.id))) : [];
    const sent = new Map(orders.map((o, i) => [o.id, records[i]]).filter(([, record]) => record));
    const created = new Map([...sent].filter(([, r]) => r.subscriptionId).map(([id, r]) => [id, r.subscriptionId]));

    const rows = matchOrders({
        orders, subscriptions, mandates, emails, clients, created, links, ignored, companies: customers, today,
    })
        .filter((row) => row.invoiceDate >= shownSince);

    for (const row of rows) {
        const record = sent.get(row.orderId);
        if (!record || row.status === 'fait') continue;
        row.status = record.subscriptionId ? 'fait' : 'bloque';
        row.note = record.subscriptionId ? null : 'Envoi précédent sans réponse : vérifiez dans Qonto';
    }

    const displayName = (id) => {
        const customer = customers.get(id);
        return customer
            ? smartTitleCase(customer.company || `${customer.firstname} ${customer.lastname}`.trim())
            : `Client ${id}`;
    };
    for (const row of others) {
        row.customer = displayName(row.customerId);
        row.state = states.get(row.stateId) || `État ${row.stateId}`;
    }

    const orderById = new Map(orders.map((o) => [o.id, o]));
    for (const row of rows) {
        row.customer = displayName(row.customerId);
        // Affichage seulement : le rapprochement a déjà été fait.
        if (row.qontoName) row.qontoName = smartTitleCase(row.qontoName);
        row.orderReference = orderById.get(row.orderId).orderReference;
    }
    rows.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.orderId - b.orderId);

    // Compte bancaire et notification : repris du dernier prélèvement saisi.
    const latest = subscriptions.reduce((a, b) => (!a || b.created_at > a.created_at ? b : a), null);
    // Mandats proposés au choix manuel.
    const names = new Map((clients || []).map((c) => [c.id, c.name || [c.first_name, c.last_name].filter(Boolean).join(' ')]));
    const mandateOptions = mandates
        .filter((m) => m.status === 'approved')
        .map((m) => ({ id: m.id, reference: m.unique_mandate_reference || '', name: smartTitleCase(names.get(m.client_id)) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

    return {
        rows,
        others,
        mandateOptions,
        today,
        namesAvailable: clients !== null,
        bankAccountId: latest?.bank_account_id || null,
        notifyClient: latest?.notify_client ?? false,
    };
}
