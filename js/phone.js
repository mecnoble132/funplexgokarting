// Returns the number as exactly 10 digits, or '' if it is not a valid one.
// Accepts spaces, dashes and a leading +91 or 0.
export function normalizePhone(input) {
  const text = String(input).trim();
  if (!/^\+?[\d\s()-]+$/.test(text)) return '';

  let digits = text.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);

  return digits.length === 10 ? digits : '';
}
