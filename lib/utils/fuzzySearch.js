// Recherche tolérante par nom, montant ou référence (« filipe » trouve « Philippe »).
// Un score de 0 est le meilleur ; null : ne correspond pas.

const plain = (text) => String(text || '').toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae')
    .normalize('NFD').replace(/[̀-ͯ]/g, '');

const words = (text) => plain(text).match(/[a-z0-9]+/g) || [];

// Écriture « à l'oreille » : les orthographes qui se prononcent pareil deviennent identiques.
const sound = (word) => (/\d/.test(word) ? word : word
    .replace(/ph/g, 'f')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/ch/g, 'x')
    .replace(/ck|qu|c|q/g, 'k')
    .replace(/eau|au/g, 'o')
    .replace(/y/g, 'i')
    .replace(/z/g, 's')
    .replace(/h/g, '')
    .replace(/(.)\1+/g, '$1'));

// Nombre de fautes (lettre en trop, manquante, fausse ou inversée) entre la saisie et le début d'un mot.
function typos(typed, word) {
    let before = [];
    let previous = Array.from({ length: word.length + 1 }, (_, j) => j);
    for (let i = 1; i <= typed.length; i++) {
        const current = [i];
        for (let j = 1; j <= word.length; j++) {
            current[j] = Math.min(
                previous[j] + 1,
                current[j - 1] + 1,
                previous[j - 1] + (typed[i - 1] === word[j - 1] ? 0 : 1),
            );
            if (i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1]) {
                current[j] = Math.min(current[j], before[j - 2] + 1);
            }
        }
        before = previous;
        previous = current;
    }
    return Math.min(...previous);
}

function wordScore(typed, names, refs) {
    if (names.some((w) => w.startsWith(typed))) return 0;
    if (names.join('').includes(typed) || refs.includes(typed)) return 1;

    const heard = sound(typed);
    if (heard.length < 3) return null;
    // Les noms écrits en un ou plusieurs mots (« Le Marais », « Lemarais ») sont comparés aussi collés.
    const targets = [...names, names.join('')].map(sound);
    if (targets.some((w) => w.startsWith(heard))) return 2;
    if (heard.length < 4 || /\d/.test(heard)) return null;
    const allowed = heard.length >= 7 ? 2 : 1;
    const best = Math.min(...targets.map((w) => typos(heard, w)));
    return best <= allowed ? 2 + best : null;
}

function amountScore(typed, cents) {
    const wanted = typed.replace(',', '.');
    const amount = (cents / 100).toFixed(2);
    if (!wanted.includes('.') && Math.floor(cents / 100) === Number(wanted)) return 0;
    if (!amount.startsWith(wanted)) return null;
    return wanted.includes('.') ? 0 : 1;
}

/**
 * Chaque mot saisi doit correspondre ; les scores s'additionnent.
 * @param query saisie : nom, montant (« 85,50 », « 1 200 € ») ou référence
 * @param item  { names: [textes], refs: [références], cents }
 */
export function matchScore(query, { names = [], refs = [], cents = null }) {
    const chunks = String(query || '')
        .replace(/(\d)\s+(?=\d{3}(?!\d))/g, '$1')
        .replace(/€/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
    const nameWords = names.flatMap(words);
    const refText = refs.flatMap(words).join(' ');
    let total = 0;

    for (const chunk of chunks) {
        if (cents !== null && /^\d+([.,]\d{0,2})?$/.test(chunk)) {
            const score = amountScore(chunk, cents)
                ?? (chunk.length >= 3 && refText.includes(chunk) ? 2 : null)
                ?? (nameWords.includes(chunk) ? 2 : null);
            if (score === null) return null;
            total += score;
            continue;
        }
        for (const typed of words(chunk)) {
            const score = wordScore(typed, nameWords, refText);
            if (score === null) return null;
            total += score;
        }
    }
    return total;
}

/** Garde les éléments qui correspondent, les meilleurs en tête ; à score égal, l'ordre reçu est conservé. */
export function search(list, query, describe) {
    return list
        .map((item) => ({ item, score: matchScore(query, describe(item)) }))
        .filter((found) => found.score !== null)
        .sort((a, b) => a.score - b.score)
        .map((found) => found.item);
}
