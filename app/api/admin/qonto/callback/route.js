import { NextResponse } from 'next/server';
import { completeAuthorization } from '@/lib/services/qontoService';

export const dynamic = 'force-dynamic';

// Page de retour après autorisation. La personne qui autorise chez Qonto n'est pas
// forcément connectée à l'admin : la protection repose sur le repère à usage unique.
function page(title, text, status = 200) {
    const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>`
        + `<body style="font-family:system-ui,sans-serif;text-align:center;padding:4rem 1rem;color:#1F4B40"><h1>${title}</h1><p>${text}</p></body></html>`;
    return new NextResponse(html, {
        status,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
}

export async function GET(request) {
    const params = new URL(request.url).searchParams;
    if (params.get('error') || !params.get('code')) {
        return page('Connexion annulée', 'Qonto n’a pas été connecté. Vous pouvez fermer cette page.', 400);
    }
    try {
        await completeAuthorization(params.get('code'), params.get('state'));
        return page('Qonto est connecté', 'Vous pouvez fermer cette page.');
    } catch (error) {
        console.error('Qonto callback error:', error.message);
        return page('Connexion impossible', 'Le lien a peut-être expiré. Demandez un nouveau lien.', 400);
    }
}
