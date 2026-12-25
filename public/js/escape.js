/**
 * Question text is data, not markup. "mcp-server-<name>.log" put straight into innerHTML
 * becomes an unknown tag, and the reader sees "mcp-server-.log" with nothing marking the gap.
 */
window.escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
