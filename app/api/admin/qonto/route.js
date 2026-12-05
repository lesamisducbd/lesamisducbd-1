import { NextResponse } from 'next/server';
import { kv } from '@vercel/kv';
import { getSession } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { recordAdminAction, getClientIp } from '@/lib/auditLog';
import { authorizationUrl, createDebit, isConnected } from '@/lib/services/qontoService';
import { buildDebitList, debitKey, orderCustomerId, LINKS_KEY, DONE_KEY } from '@/lib/services/sepaOrdersService';
import { addDays } from '@/lib/utils/sepaMatching';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BATCH = 20;
const MAX_DONE = 500;
const PERIODS = [7, 15, 30, 60];
// Garde-fou : tant que cette variable n'est pas activée, la page ne fait que lire.
const creationEnabled = () => process.env.QONTO_CREATION_ENABLED === '1';

async function requireAccess() {
    const session = await getSession();
    return can(session?.role, 'debits') ? session : null;
}

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

function failure(error) {
    console.error('Qonto API error:', error.message);
    return NextResponse.json({ error: error.message }, { status: error.status === 409 ? 409 : 502 });
}

export async function GET(request) {
    const session = await requireAccess();
    if (!session) return unauthorized();

    try {
        if (!(await isConnected())) return NextResponse.json({ connected: false });
        const asked = Number(new URL(request.url).searchParams.get('days'));
        const list = await buildDebitList(PERIODS.includes(asked) ? asked : 30);
        return NextResponse.json({
            connected: true,
            creationEnabled: creationEnabled(),
            canCreate: can(session.role, 'debitsCreate'),
            rows: list.rows,
            others: list.others,
            mandateOptions: can(session.role, 'debitsCreate') ? list.mandateOptions : [],
            today: list.today,
            namesAvailable: list.namesAvailable,
        });
    } catch (error) {
        return failure(error);
    }
}

// « link » : mandat à utiliser pour le client d'une commande (mandateId vide : reconnaissance automatique).
// « done » : commande déjà prélevée (done false : la remettre dans la liste).
// Avec « orderIds », plusieurs commandes sont marquées en une fois.
async function saveChoice(request, session, body) {
    const several = body.action === 'done' && body.done && Array.isArray(body.orderIds);
    const ids = (several ? body.orderIds : [body.orderId]).map(Number);
    const [orderId] = ids;
    const stamp = { by: session.username, at: new Date().toISOString() };
    const invalid = () => NextResponse.json({ error: 'Demande invalide' }, { status: 400 });
    if (!ids.length || ids.length > MAX_DONE || !ids.every((id) => Number.isInteger(id) && id > 0)) return invalid();

    let action;
    if (body.action === 'done') {
        if (body.done) await kv.hset(DONE_KEY, Object.fromEntries(ids.map((id) => [id, stamp])));
        else await kv.hdel(DONE_KEY, String(orderId));
        action = !body.done ? 'Prélèvement remis dans la liste'
            : several ? `Prélèvements marqués déjà faits : ${ids.length}`
                : 'Prélèvement marqué déjà fait';
    } else {
        const mandateId = body.mandateId || '';
        if (typeof mandateId !== 'string' || !/^[\w-]{0,64}$/.test(mandateId)) return invalid();
        const customerId = await orderCustomerId(orderId);
        if (!customerId) return invalid();
        // Un identifiant inconnu est sans effet : seuls les mandats validés chez Qonto sont retenus.
        if (mandateId) await kv.hset(LINKS_KEY, { [customerId]: { mandateId, ...stamp } });
        else await kv.hdel(LINKS_KEY, String(customerId));
        action = mandateId ? 'Mandat choisi pour un client' : 'Choix de mandat retiré';
    }

    await recordAdminAction({ username: session.username, action, target: ids.join(', '), ip: getClientIp(request) });
    return NextResponse.json({ ok: true });
}

export async function POST(request) {
    const session = await requireAccess();
    if (!session) return unauthorized();

    try {
        const body = await request.json();

        if (body.action === 'connect') {
            return NextResponse.json({ url: await authorizationUrl(session.username) });
        }

        if (!can(session.role, 'debitsCreate')) {
            return NextResponse.json({ error: 'Votre rôle ne permet pas de créer des prélèvements.' }, { status: 403 });
        }
        // Choix manuels : rien n'est envoyé à Qonto, ils restent possibles en lecture seule.
        if (body.action === 'link' || body.action === 'done') return saveChoice(request, session, body);

        if (!creationEnabled()) {
            return NextResponse.json({ error: 'La création est désactivée (mode lecture seule).' }, { status: 403 });
        }
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length || items.length > MAX_BATCH) {
            return NextResponse.json({ error: `Sélectionnez de 1 à ${MAX_BATCH} lignes.` }, { status: 400 });
        }

        // La liste est recalculée ici : montant, mandat et référence ne viennent jamais du navigateur.
        const list = await buildDebitList(60);
        if (!list.bankAccountId) throw new Error('Compte bancaire Qonto introuvable');
        const byOrder = new Map(list.rows.map((row) => [row.orderId, row]));
        const results = [];

        for (const item of items) {
            const row = byOrder.get(Number(item.orderId));
            const result = { orderId: Number(item.orderId), ok: false };
            results.push(result);

            if (!row || !['pret', 'verifier'].includes(row.status)) {
                result.error = 'Ligne devenue indisponible, actualisez la liste';
                continue;
            }
            const date = String(item.date || '');
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= list.today || date > addDays(list.today, 90)) {
                result.error = 'Échéance invalide';
                continue;
            }
            // Réservation avant l'envoi : deux clics ou deux personnes ne débitent pas deux fois.
            const record = { date, cents: row.cents, by: session.username, at: new Date().toISOString() };
            if (!(await kv.set(debitKey(row.orderId), record, { nx: true }))) {
                result.error = 'Déjà envoyé';
                continue;
            }

            try {
                const created = await createDebit({
                    clientId: row.clientId,
                    bankAccountId: list.bankAccountId,
                    mandateId: row.mandateId,
                    cents: row.cents,
                    date,
                    reference: row.reference,
                    notifyClient: list.notifyClient,
                });
                result.ok = true;
                await kv.set(debitKey(row.orderId), { ...record, subscriptionId: created.id });
            } catch (error) {
                result.error = error.message;
                // Refus net de Qonto : on libère la ligne. Sinon on la garde bloquée, le doute interdit de renvoyer.
                if (error.status >= 400 && error.status < 500) await kv.del(debitKey(row.orderId));
                else result.error = 'Réponse incertaine : vérifiez dans Qonto avant tout nouvel envoi';
            }
        }

        const created = results.filter((r) => r.ok).length;
        await recordAdminAction({
            username: session.username,
            action: `Prélèvements Qonto créés : ${created}/${results.length}`,
            target: results.map((r) => r.orderId).join(', '),
            ip: getClientIp(request),
        });
        return NextResponse.json({ results });
    } catch (error) {
        return failure(error);
    }
}
