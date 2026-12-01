// Accès à Qonto (OAuth 2.0) pour les prélèvements SEPA.
// Les jetons sont chiffrés et lus avec kv direct, pas safeKvGet : le jeton de renouvellement
// ne sert qu'une fois, et il ne doit jamais atterrir dans un miroir de data/.
import { kv } from '@vercel/kv';
import crypto from 'crypto';

const OAUTH = 'https://oauth.qonto.com/oauth2';
const API = 'https://thirdparty.qonto.com';
export const REDIRECT_URI = 'https://www.lesamisducbd.fr/api/admin/qonto/callback';
const SCOPES = 'offline_access sepa_direct_debit.read sepa_direct_debit.write client.read';
const TOKEN_KEY = 'qonto:oauth';
const LOCK_KEY = 'qonto:oauth:lock';
const STATE_PREFIX = 'qonto:state:';

export class QontoError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function credentials() {
    const id = process.env.QONTO_CLIENT_ID;
    const secret = process.env.QONTO_CLIENT_SECRET;
    if (!id || !secret) throw new QontoError('Identifiants Qonto absents de la configuration', 503);
    return { id, secret };
}

const cipherKey = () => crypto.createHash('sha256').update(`qonto-token:${credentials().secret}`).digest();

function seal(data) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}

function open(sealed) {
    const [iv, tag, body] = sealed.split('.').map((p) => Buffer.from(p, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
}

async function requestToken(params) {
    const { id, secret } = credentials();
    const res = await fetch(`${OAUTH}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...params, client_id: id, client_secret: secret }),
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token || !body.refresh_token) {
        throw new QontoError(`Accès Qonto refusé (${body.error || res.status}) : reconnectez Qonto`, 401);
    }
    const tokens = {
        access: body.access_token,
        refresh: body.refresh_token,
        expiresAt: Date.now() + (body.expires_in || 3600) * 1000,
        scope: body.scope || '',
    };
    await kv.set(TOKEN_KEY, seal(tokens));
    return tokens;
}

export async function authorizationUrl(username) {
    const state = crypto.randomBytes(24).toString('hex');
    await kv.set(STATE_PREFIX + state, username, { ex: 3600 });
    return `${OAUTH}/auth?` + new URLSearchParams({
        client_id: credentials().id,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: SCOPES,
        state,
    });
}

// Retour de Qonto : le repère à usage unique prouve que la demande vient de notre admin.
export async function completeAuthorization(code, state) {
    const username = /^[0-9a-f]{48}$/.test(state || '') ? await kv.getdel(STATE_PREFIX + state) : null;
    if (!username) throw new QontoError('Lien expiré ou déjà utilisé', 400);
    await requestToken({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI });
    return username;
}

export async function isConnected() {
    return Boolean(await kv.get(TOKEN_KEY));
}

async function accessToken() {
    for (let attempt = 0; attempt < 20; attempt++) {
        const sealed = await kv.get(TOKEN_KEY);
        if (!sealed) throw new QontoError('Qonto n’est pas connecté', 409);
        const tokens = open(sealed);
        if (tokens.expiresAt - Date.now() > 60000) return tokens.access;

        // Un seul renouvellement à la fois.
        if (await kv.set(LOCK_KEY, 1, { nx: true, ex: 30 })) {
            try {
                const latest = open(await kv.get(TOKEN_KEY));
                if (latest.expiresAt - Date.now() > 60000) return latest.access;
                return (await requestToken({ grant_type: 'refresh_token', refresh_token: latest.refresh })).access;
            } finally {
                await kv.del(LOCK_KEY);
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new QontoError('Qonto est occupé, réessayez', 503);
}

async function api(path, options = {}, token) {
    const res = await fetch(`${API}${path}`, {
        ...options,
        headers: { Authorization: `Bearer ${token || await accessToken()}`, 'Content-Type': 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(20000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        const detail = (body.errors || []).map((e) => e.detail || e.code).join(', ') || body.message || '';
        throw new QontoError(`Qonto ${res.status} ${detail}`.trim(), res.status);
    }
    return body;
}

const PARALLEL = 5;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Lecture seule : on peut réessayer sans risque si Qonto demande de ralentir.
async function getPage(path, page, token) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await api(`${path}?page=${page}&per_page=100`, {}, token);
        } catch (error) {
            if (error.status !== 429 || attempt > 3) throw error;
            await sleep(attempt * 1000);
        }
    }
}

// Après la première page, les suivantes sont demandées par lots : une par une, c'était trop long.
// Une page en échec fait échouer toute la lecture : une liste incomplète risquerait un double débit.
async function paginate(path, field) {
    const token = await accessToken();
    const bodies = [await getPage(path, 1, token)];
    const total = bodies[0].meta?.total_pages;
    if (total) {
        for (let page = 2; page <= total; page += PARALLEL) {
            const size = Math.min(PARALLEL, total - page + 1);
            bodies.push(...await Promise.all(Array.from({ length: size }, (_, i) => getPage(path, page + i, token))));
        }
    } else {
        for (let page = bodies[0].meta?.next_page; page; page = bodies.at(-1).meta?.next_page) {
            bodies.push(await getPage(path, page, token));
        }
    }
    return bodies.flatMap((body) => body[field] || []);
}

// Qonto ne les renvoie pas par date : on lit tout.
export const listSubscriptions = () => paginate('/v2/sepa/direct_debit_subscriptions', 'direct_debit_subscriptions');

export const listMandates = () => paginate('/v2/sepa/direct_debit_mandates', 'direct_debit_mandates');

// Sans le droit client.read, on se contente de l'historique des prélèvements.
export async function listClients() {
    try {
        return await paginate('/v2/clients', 'clients');
    } catch (error) {
        if (error.status === 403) return null;
        throw error;
    }
}

export async function createDebit({ clientId, bankAccountId, mandateId, cents, date, reference, notifyClient }) {
    const body = await api('/v2/sepa/direct_debit_subscriptions', {
        method: 'POST',
        body: JSON.stringify({
            direct_debit_subscription: {
                client_id: clientId,
                bank_account_id: bankAccountId,
                direct_debit_mandate_id: mandateId,
                initial_collection_date: date,
                amount: { value: (cents / 100).toFixed(2), currency: 'EUR' },
                reference,
                schedule_type: 'one_off',
                notify_client: notifyClient,
                send_mandate_signature_email: false,
            },
        }),
    });
    return body.direct_debit_subscription;
}
