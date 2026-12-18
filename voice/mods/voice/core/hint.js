// The Hint: words the Engine is primed with so project names come out spelled the way the project
// spells them. GPUI-free and I/O-free; the host reads the git facts and the Vocabulary.

/**
 * Engine input, not UI text: a Chinese-and-English sentence about code primes whisper for mixed
 * speech (the voice spec's "bilingual lead-in"). The script conversion fixes whichever Chinese
 * script it nudges the Engine toward.
 */
export const HINT_LEAD_IN = "我们在写代码，中英文混着说。We talk about code in Chinese and English.";

// whisper.cpp keeps at most 224 prompt tokens (half its text context) and drops the start of a
// longer one, which is where the lead-in is. The estimate below is rough, so stay well under.
export const HINT_TOKEN_LIMIT = 200;

// Recently changed file names given to the Engine, most recent first.
export const HINT_MAX_FILES = 40;

/**
 * A deliberately high guess at whisper's token count: every CJK or other non-ASCII character as
 * two, every ASCII punctuation mark as one, and a letter run as one per four letters (a digit run
 * one per two), because file and branch names split into many small tokens.
 */
export function estimateTokens(text) {
  let tokens = 0;
  for (const piece of String(text ?? "").match(/[A-Za-z]+|[0-9]+|\S/gu) ?? []) {
    if (/^[A-Za-z]+$/.test(piece)) tokens += Math.ceil(piece.length / 4);
    else if (/^[0-9]+$/.test(piece)) tokens += Math.ceil(piece.length / 2);
    else tokens += piece.charCodeAt(0) < 128 ? 1 : 2 * [...piece].length;
  }
  return tokens;
}

// Unique non-empty entries of a list, or of text with one entry per line (the Vocabulary).
function words(list) {
  const seen = new Set();
  const out = [];
  const items = typeof list === "string" ? list.split(/\r?\n/) : Array.isArray(list) ? list : [];
  for (const item of items) {
    const word = String(item ?? "").trim();
    if (word && !seen.has(word)) {
      seen.add(word);
      out.push(word);
    }
  }
  return out;
}

function compose(branch, files, vocabulary) {
  const parts = [HINT_LEAD_IN];
  if (branch) parts.push(`Branch: ${branch}.`);
  if (files.length) parts.push(`Files: ${files.join(", ")}.`);
  if (vocabulary.length) parts.push(`Words: ${vocabulary.join(", ")}.`);
  return parts.join(" ");
}

/**
 * The Hint, in this order: lead-in, branch, recently changed file names (most recent first), the
 * Vocabulary. Over `limit` tokens it drops file names (oldest first), then the branch, and cuts
 * the Vocabulary (from its end) last.
 */
export function buildHint({ branch = null, files = [], vocabulary = [] } = {}, limit = HINT_TOKEN_LIMIT) {
  let keptBranch = typeof branch === "string" && branch.trim() ? branch.trim() : null;
  const keptFiles = words(files).slice(0, HINT_MAX_FILES);
  const keptWords = words(vocabulary);
  const fits = () => estimateTokens(compose(keptBranch, keptFiles, keptWords)) <= limit;
  while (!fits() && keptFiles.length) keptFiles.pop();
  if (!fits()) keptBranch = null;
  while (!fits() && keptWords.length) keptWords.pop();
  return compose(keptBranch, keptFiles, keptWords);
}

function basename(path) {
  const clean = String(path ?? "").trim().replace(/^"(.*)"$/, "$1").replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

/**
 * The branch and recently changed file names from GIT_FACTS output: working-tree changes first,
 * then files of the latest commits, newest first, as unique basenames (at most HINT_MAX_FILES).
 */
export function parseGitFacts(stdout) {
  let branch = null;
  const files = [];
  for (const line of String(stdout ?? "").split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const kind = line.slice(0, tab);
    const value = line.slice(tab + 1);
    if (kind === "branch") branch = value.trim() || null;
    // Porcelain: two status letters, a space, then the path, or "old -> new" for a rename.
    else if (kind === "status") files.push(basename(value.slice(3).split(" -> ").at(-1)));
    else if (kind === "log" && value.trim()) files.push(basename(value));
  }
  return { branch, files: words(files).slice(0, HINT_MAX_FILES) };
}
