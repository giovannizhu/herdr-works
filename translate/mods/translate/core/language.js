// Same-language detection for the skip rule: a paragraph predominantly written in the Reading
// Language is never sent. Plain cells carry no language, so this goes by script: what share of
// the letters belong to the scripts the language is written in. GPUI-free.

const SCRIPTS = {
  han: /\p{Script=Han}/u,
  kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  hangul: /\p{Script=Hangul}/u,
  latin: /\p{Script=Latin}/u,
  cyrillic: /\p{Script=Cyrillic}/u,
  greek: /\p{Script=Greek}/u,
  arabic: /\p{Script=Arabic}/u,
  hebrew: /\p{Script=Hebrew}/u,
  thai: /\p{Script=Thai}/u,
  devanagari: /\p{Script=Devanagari}/u,
};

// Scripts each language is written in, by primary subtag; anything unlisted is Latin.
const LANGUAGE_SCRIPTS = {
  zh: ["han"],
  ja: ["han", "kana"],
  ko: ["hangul", "han"],
  ru: ["cyrillic"], uk: ["cyrillic"], be: ["cyrillic"], bg: ["cyrillic"], sr: ["cyrillic"], mk: ["cyrillic"], kk: ["cyrillic"],
  el: ["greek"],
  ar: ["arabic"], fa: ["arabic"], ur: ["arabic"],
  he: ["hebrew"], iw: ["hebrew"],
  th: ["thai"],
  hi: ["devanagari"], mr: ["devanagari"], ne: ["devanagari"],
};

const PREDOMINANT = 0.5;
const LETTER = /\p{L}/u;

function scriptsOf(lang) {
  const primary = String(lang ?? "").toLowerCase().split(/[-_]/)[0];
  return LANGUAGE_SCRIPTS[primary] ?? ["latin"];
}

/** Letters in `text`, as an array of single characters. */
function letters(text) {
  return [...String(text ?? "")].filter((ch) => LETTER.test(ch));
}

/** Whether `text` has any letters to translate at all. */
export function hasWords(text) {
  return letters(text).length > 0;
}

/**
 * Whether `text` is predominantly written in `lang`. Japanese also needs kana, so Chinese text
 * does not count as Japanese. Latin-script languages cannot be told apart by script: only an
 * English reader skips Latin text (plain ASCII letters); other Latin readers get it translated.
 */
export function isInLanguage(text, lang) {
  const all = letters(text);
  if (!all.length) return false;
  if (scriptsOf(lang)[0] === "latin") {
    if (String(lang).toLowerCase().split(/[-_]/)[0] !== "en") return false;
    return all.filter((ch) => /[A-Za-z]/.test(ch)).length / all.length > 0.9;
  }
  const scripts = scriptsOf(lang).map((name) => SCRIPTS[name]);
  const inScript = all.filter((ch) => scripts.some((re) => re.test(ch))).length;
  if (inScript / all.length <= PREDOMINANT) return false;
  if (scriptsOf(lang).includes("kana")) return all.some((ch) => SCRIPTS.kana.test(ch));
  return true;
}
