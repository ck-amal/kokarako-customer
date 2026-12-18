const malayalamMonths = [
  'ജനുവരി', 'ഫെബ്രുവരി', 'മാർച്ച്',
  'ഏപ്രിൽ', 'മേയ്', 'ജൂൺ',
  'ജൂലൈ', 'ഓഗസ്റ്റ്', 'സെപ്തംബർ',
  'ഒക്ടോബർ', 'നവംബർ', 'ഡിസംബർ',
];

const englishMonths = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// A plain "YYYY-MM-DD" string (no time component) is parsed by `new Date()`
// as UTC midnight, so the calendar date it renders then depends on the
// viewer's local timezone offset — a viewer behind UTC sees the previous
// day. Anchoring it to local noon avoids crossing a day boundary either way.
function toLocalDate(date) {
  if (date instanceof Date) return date;
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return new Date(date + 'T12:00:00');
  }
  return new Date(date);
}

export const formatDate = (date, language = 'en') => {
  if (!date) return '';
  const d = toLocalDate(date);
  if (isNaN(d.getTime())) return '';
  const day = d.getDate().toString().padStart(2, '0');
  const month = language === 'ml'
    ? malayalamMonths[d.getMonth()]
    : englishMonths[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
};

export const formatDateShort = (date, language = 'en') => {
  if (!date) return '';
  const d = toLocalDate(date);
  if (isNaN(d.getTime())) return '';
  const day = d.getDate().toString().padStart(2, '0');
  const month = language === 'ml'
    ? malayalamMonths[d.getMonth()]
    : englishMonths[d.getMonth()];
  return `${day} ${month}`;
};
