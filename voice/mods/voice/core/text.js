// Text cleanup for a Segment: the Chinese script rule, CJK/Latin spacing, and the Segment `join`
// rule. GPUI-free and I/O-free; the script conversion itself is the host's macOS ICU transform.

const HAN = /\p{Script=Han}/u;

// Chinese regions that write Traditional when a language tag carries no script subtag.
const HANT_REGIONS = new Set(["TW", "HK", "MO"]);

/**
 * The ICU transform that turns Chinese into the script of the first Chinese entry in macOS
 * `AppleLanguages` ("zh-Hans-CN" -> Simplified, "zh-Hant-HK" -> Traditional), or null when no
 * Chinese language is listed (the text stays as it is).
 */
export function scriptTransform(languages) {
  for (const tag of Array.isArray(languages) ? languages : []) {
    const parts = String(tag).replace(/_/g, "-").split("-");
    const language = parts[0].toLowerCase();
    if (language !== "zh" && language !== "yue") continue;
    const rest = parts.slice(1);
    const script = rest.find((p) => p.length === 4)?.toLowerCase();
    if (script === "hant") return "Hans-Hant";
    if (script === "hans") return "Hant-Hans";
    const region = rest.find((p) => p.length === 2)?.toUpperCase();
    if (language === "yue") return "Hans-Hant";
    return region && HANT_REGIONS.has(region) ? "Hans-Hant" : "Hant-Hans";
  }
  return null;
}

/** Whether the text has any Chinese character (only then is the transform worth running). */
export function hasHan(text) {
  return HAN.test(String(text ?? ""));
}

// CJK characters (not CJK punctuation) and the Latin letters or digits that get a space next to them.
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Bopomofo}";
const LATIN = "\\p{Script=Latin}0-9";
const CJK_THEN_LATIN = new RegExp(`([${CJK}])([${LATIN}])`, "gu");
const LATIN_THEN_CJK = new RegExp(`([${LATIN}])([${CJK}])`, "gu");

/** A space between CJK and Latin letters or digits ("跑一下 npm test"), then runs of spaces collapsed. */
export function spaceCjk(text) {
  return String(text ?? "")
    .replace(CJK_THEN_LATIN, "$1 $2")
    .replace(LATIN_THEN_CJK, "$1 $2")
    .replace(/ {2,}/g, " ")
    .trim();
}

const CJK_CHAR = new RegExp(`[${CJK}]`, "u");
// CJK punctuation and full-width forms (，。！？：；（）「」、…).
const CJK_PUNCTUATION = /[　-〿＀-￯…]/u;

/**
 * What goes between the end of the previous Segment and the next one (the voice spec's `join`):
 * nothing after CJK punctuation or between two CJK characters, one space otherwise, and nothing
 * when there is no previous Segment.
 */
export function joinSeparator(before, text) {
  const last = [...String(before ?? "")].at(-1);
  const first = [...String(text ?? "")][0];
  if (!last || !first || /\s/u.test(last)) return "";
  if (CJK_PUNCTUATION.test(last)) return "";
  if (CJK_CHAR.test(last) && (CJK_CHAR.test(first) || CJK_PUNCTUATION.test(first))) return "";
  if (CJK_PUNCTUATION.test(first) && !/[A-Za-z0-9]/.test(first)) return "";
  return " ";
}

/** The previous Segment and the next one joined by `joinSeparator`. */
export function join(before, text) {
  return `${before ?? ""}${joinSeparator(before, text)}${text ?? ""}`;
}
