import qrcode from 'qrcode-generator';

/**
 * QR-Code als SVG zum Einbetten (kein Skript, passt zur Content-Security-Policy).
 * Fehlerkorrektur M; die Typnummer wählt die Bibliothek nach Länge. Schwarz auf
 * Weiß mit Ruhezone, auch im dunklen Modus, damit Kameras ihn sicher lesen.
 */
export function qrSvg(text, { label = 'QR-Code', margin = 4 } = {}) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  let d = '';
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) if (qr.isDark(y, x)) d += `M${x + margin} ${y + margin}h1v1h-1z`;
  }
  const safe = String(label).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${safe}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
