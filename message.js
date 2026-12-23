// The categories, in the order they appear in the app and in the Slack message.
// `heading` is the exact text used in the message.
export const CATEGORIES = [
  { id: 'inverter', name: 'Inverters', heading: 'Inv' },
  { id: 'battery', name: 'Batteries', heading: 'Batt' },
  { id: 'panel', name: 'Panels', heading: 'Panels' },
  { id: 'optimiser', name: 'Optimisers', heading: 'Optimisers' },
  { id: 'bms', name: 'BMS', heading: 'BMS' },
  { id: 'backup', name: 'Backup box', heading: 'Backup box' },
  { id: 'ev', name: 'EV chargers', heading: 'EV charger' },
  { id: 'other', name: 'Other', heading: 'Other' },
];

export function buildMessage(job) {
  return CATEGORIES
    .filter(c => job.items[c.id]?.length)
    .map(c => `${c.heading}:\n` + job.items[c.id].map((code, i) => `${i + 1}. ${code}`).join('\n'))
    .join('\n\n');
}

// Barcodes can hold line breaks and invisible separators; Slack needs one clean line.
export const cleanCode = raw => raw.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();

export const isWebLink = code => /^(https?:\/\/|www\.)/i.test(code);

// Serials of the same product share a length and a prefix.
export const sameShape = (a, b) => a.length === b.length && a.slice(0, 2) === b.slice(0, 2);
