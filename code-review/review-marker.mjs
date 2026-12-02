/**
 * Hidden marker that post-review.mjs puts in every review body it posts.
 * check-reviewed.mjs looks for it to tell the code review apart from other
 * reviews the same identity posts (e.g. formatter-suggestions).
 */
export const REVIEW_MARKER = '<!-- vaadin-code-review -->';
