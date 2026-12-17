/* Heuristic spam scoring for auto moderation.
   The point is not to be clever. It is to publish normal technical comments
   immediately and hold the small set that looks like generic spam. Any hit is
   reversible from the admin Spam tab. */

export const HOLD_SCORE = 5;
export const SPAM_SCORE = 10;

const PHRASES = [
  /crypto signals?/i,
  /buy followers/i,
  /cheap followers/i,
  /seo services?/i,
  /visit my (site|blog|page)/i,
  /casino/i,
  /viagra|cialis/i,
  /loan offer/i,
  /make money online/i,
  /work from home/i,
  /click here to (buy|order|win)/i,
];

const SHORTENER = /(bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|t\.me|wa\.me)\b/i;
const BAD_TLD = /\.(xyz|top|click|loan|casino|buzz|work)\b/i;
const DISPOSABLE = /@(?:[a-z0-9-]+\.)*(mailinator|guerrillamail|10minutemail|tempmail|yopmail|sharklasers)\./i;
const URL = /https?:\/\/[^\s<>"']+/gi;
const NAME_AS_URL = /(https?:\/\/|www\.|\.(com|net|org|xyz|top|click)\b)/i;
const REPEATS = /(.)\1{5,}/;

export interface SpamInput {
  name: string;
  email?: string;
  body: string;
  links: number;
}

export interface SpamVerdict {
  score: number;
  reasons: string[];
  hold: boolean;
  spam: boolean;
}

export function spamVerdict({ name, email = '', body, links }: SpamInput): SpamVerdict {
  let score = 0;
  const reasons: string[] = [];
  const add = (points: number, reason: string) => { score += points; reasons.push(reason); };

  if (links >= 3) add(2, 'three links');
  else if (links === 2) add(1, 'two links');

  if (links > 0 && body.trim().length < 30) add(2, 'short body with link');

  if (links > 0) {
    const urlChars = (body.match(URL) ?? []).join('').length;
    if (urlChars / Math.max(body.length, 1) > 0.5) add(2, 'mostly a url');
  }

  let phraseHits = 0;
  for (const phrase of PHRASES) {
    if (phrase.test(body) || phrase.test(name)) phraseHits += 1;
  }
  if (phraseHits) add(Math.min(4, phraseHits * 2), 'spam phrases');

  if (links > 0 && SHORTENER.test(body)) add(2, 'link shortener');
  if (links > 0 && BAD_TLD.test(body)) add(2, 'low-reputation tld');
  if (email && DISPOSABLE.test(email)) add(2, 'disposable email');
  if (NAME_AS_URL.test(name)) add(2, 'url in name');
  if (REPEATS.test(body)) add(2, 'repeated characters');
  if (/[!?]{3,}/.test(body)) add(1, 'excited punctuation');

  const letters = body.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 15 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7) {
    add(1, 'all caps');
  }

  score = Math.min(score, 12);
  return { score, reasons, hold: score >= HOLD_SCORE, spam: score >= SPAM_SCORE };
}
