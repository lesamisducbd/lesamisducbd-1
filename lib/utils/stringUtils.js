
export function toSlug(str) {
    if (!str) return '';
    return str
        .toLowerCase()
        .normalize("NFD") // Decompose accents
        .replace(/[\u0300-\u036f]/g, "") // Remove accents
        .replace(/[^a-z0-9]+/g, '-') // Replace non-alphanumeric with hyphens
        .replace(/^-+|-+$/g, ''); // Remove leading/trailing hyphens
}

export function stripHtml(html) {
    if (!html) return '';
    return html.replace(/<[^>]*>?/gm, '').trim();
}

export function truncateText(str, length = 160) {
    if (!str) return '';
    if (str.length <= length) return str;
    return str.substring(0, length).trim() + '...';
}

const SMALL_WORDS = new Set(['à', 'au', 'aux', 'chez', 'd', 'de', 'des', 'du', 'en', 'et', 'l', 'la', 'le', 'les', 'sous', 'sur']);
const ACRONYMS = new Set(['cbd', 'ei', 'eirl', 'eurl', 'gaec', 'gie', 'sa', 'sarl', 'sarlu', 'sas', 'sasu', 'scea', 'sci', 'selarl', 'snc']);
// Abréviations sans voyelle qui ne sont pas des sigles : « ST MARTIN » -> « St Martin ».
const ABBREVIATIONS = new Set(['bd', 'dr', 'ft', 'mlle', 'mme', 'mr', 'st', 'ste']);

/**
 * Casse propre pour l'affichage des noms : « TABAC DE LA GARE » -> « Tabac de la Gare ».
 * Les mots déjà en casse mixte (McDonald) ou contenant un chiffre sont laissés tels quels,
 * les sigles (SARL, CBD, mots sans voyelle) restent en majuscules.
 */
export function smartTitleCase(str) {
    if (!str) return '';
    let first = true;
    return str.replace(/[\p{L}\p{N}]+/gu, (word, index) => {
        // Après « - » isolé, « ( », « / »… commence un nouveau nom : « Tabac - La Civette ».
        const isFirst = first || /(\s[-–—]\s|[(/|:«"]\s*)$/.test(str.slice(0, index));
        first = false;
        const lower = word.toLocaleLowerCase('fr');
        const upper = word.toLocaleUpperCase('fr');
        if (/\p{N}/u.test(word) || (word !== lower && word !== upper && !/^\p{Lu}\p{Ll}+$/u.test(word))) return word;
        if (!isFirst && SMALL_WORDS.has(lower)) return lower;
        if (ACRONYMS.has(lower) || (lower.length > 1 && !ABBREVIATIONS.has(lower) && !/[aeiouyàâéèêëîïôöûùüœæ]/.test(lower))) return upper;
        return upper.charAt(0) + lower.slice(1);
    });
}

/**
 * Normalise un slug de page builder. Les "/" sont conservés pour permettre
 * des dossiers (ex: guides/sommeil/cbd-et-sommeil). Avec `final: true`,
 * les "/" et "-" en début/fin de segment sont supprimés (à l'enregistrement).
 */
export function normalizePageSlug(value = '', { final = false } = {}) {
    let s = String(value).toLowerCase().replace(/[^a-z0-9/-]/g, '-').replace(/-+/g, '-').replace(/\/+/g, '/');
    if (final) {
        s = s.split('/').map(seg => seg.replace(/^-+|-+$/g, '')).filter(Boolean).join('/');
    }
    return s.replace(/^\//, '');
}
