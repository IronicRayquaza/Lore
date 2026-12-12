// Free first pass before any paid LLM call (M2, Member A). It only has to be
// sure there is NO decision: when in doubt it lets text through, because a
// missed decision costs more than one cheap Haiku call.

const CUES: RegExp[] = [
  // "we're moving", "we've picked", "we'll", "we save", "we only keep", "we still release"
  /\bwe(?:['’](?:re|ve|ll)\b|\s+(?:\w+\s+)?(?:will|are going to|agreed|decided|chose|picked|use|keep|store|save|support|stay|stick|move|switch|standardi[sz]e|adopt|drop|stop|retire|replace|go|release|ship|require|follow|write|call|test|now|only|no longer)\b)/i,
  /\b(?:decision|decided|agreed|approved|chosen|going with|settled on|from now on|instead of|rather than|no longer|replac(?:e|es|ed|ing)|supersed(?:e|es|ed|ing)|switch(?:ed|ing)? to|mov(?:e|ed|es|ing)(?: \w+){0,3} to|migrat(?:e|ed|es|ing) to|go(?:es)? (?:to|live)|reverts?|back to|is still|still (?:use|holds?|stands?)|stays?|sticking with|keep(?:s|ing)? (?:using|the)|policy|standard|rule|limit|must|always|never)\b/i,
  // quotas and retention: "100 requests per minute", "for 7 years"
  /\b\d+\s*(?:requests?|calls?|%|percent|days?|weeks?|months?|years?|minutes?|seconds?|hours?)\b/i,
  /\b(?:ADR|RFC)[- ]?\d+/i,
  /\bstatus:?\s*(?:accepted|approved|superseded|deprecated)\b/i,
];

/** Minimum text worth sending; shorter text can't hold a decision with its reason. */
const MIN_CHARS = 30;

export function mightContainDecision(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_CHARS) return false;
  return CUES.some((cue) => cue.test(trimmed));
}
