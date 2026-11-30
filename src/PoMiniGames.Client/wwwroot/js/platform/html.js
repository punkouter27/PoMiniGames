// html.js — HTML-escape text before it is interpolated into an innerHTML template.

const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape & < > " ' so player- or server-supplied text is inert inside markup and attribute values. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
