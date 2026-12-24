// Servicio del dólar para la app de precios. Solo lee una cotización pública.
//   /dolar  muestra el valor en JSON (para probar a mano)
//   /mcp    conector para Claude, con una única herramienta: dolar_blue_interior
// Todo lo demás lo atiende el catálogo (archivos del sitio).
const FUENTE = 'https://finanzasargy.com/cotizaciones-mercado-blue';

const aNumero = s => Number(s.replace(/\./g, '').replace(',', '.'));

// Busca "Blue Interior" seguido de sus dos precios. La venta es siempre el mayor.
// Si algo no cierra tira error: es preferible no traer nada a traer un valor equivocado.
export function extraer(html) {
  const texto = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&#36;|&#x24;/gi, '$')
    .replace(/\s+/g, ' ');
  const pares = [];
  for (const tramo of texto.split(/blue interior/i).slice(1)) {
    // Corta antes del título de otra cotización
    const propio = tramo.split(/\b(?:blue|euro|real|d[oó]lar) (?:gba|portales|blue|oficial|mep|ccl)\b/i)[0].slice(0, 160);
    const m = propio.match(/\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*\/?\s*\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)/);
    if (m) pares.push([aNumero(m[1]), aNumero(m[2])]);
  }
  if (!pares.length) throw new Error('No encontré el blue interior en la página.');
  const [a, b] = pares[0], venta = Math.max(a, b), compra = Math.min(a, b);
  if (pares.some(p => Math.max(...p) !== venta)) throw new Error('La página muestra valores distintos para el blue interior.');
  if (!(compra > 300 && venta < 20000 && venta / compra < 1.15)) throw new Error('El valor leído no parece correcto.');
  return { venta, compra };
}

async function leerDolar() {
  const r = await fetch(FUENTE, {
    headers: { 'user-agent': 'BenditoCelular/1.0 (+https://benditocelular.com.ar)', accept: 'text/html', 'accept-language': 'es-AR' },
    cf: { cacheTtlByStatus: { '200-299': 60, '300-599': 0 }, cacheEverything: true },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`Finanzas Argy respondió con error ${r.status}.`);
  return { ...extraer(await r.text()), leido: new Date().toISOString(), fuente: FUENTE };
}

const json = (d, status = 200, extra = {}) =>
  new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

const HERRAMIENTA = {
  name: 'dolar_blue_interior',
  title: 'Dólar blue interior',
  description: 'Devuelve la cotización actual del dólar blue interior (venta y compra, en pesos) publicada en finanzasargy.com.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};
const VERSIONES = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

async function responder(m) {
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') return m && 'id' in m && ('result' in m || 'error' in m) ? null : { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Pedido inválido' } };
  if (m.id === undefined) return null; // notificación
  const ok = result => ({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize': {
      const v = m.params?.protocolVersion;
      return ok({ protocolVersion: VERSIONES.includes(v) ? v : VERSIONES[1], capabilities: { tools: {} }, serverInfo: { name: 'Dolar Bendito', version: '1.0.0' } });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: [HERRAMIENTA] });
    case 'tools/call':
      if (m.params?.name !== HERRAMIENTA.name) return { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Herramienta desconocida' } };
      try {
        return ok({ content: [{ type: 'text', text: JSON.stringify(await leerDolar()) }] });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: e.message }], isError: true });
      }
    default: return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Método no disponible' } };
  }
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === '/dolar') {
      try { return json(await leerDolar()); } catch (e) { return json({ error: e.message }, 502); }
    }
    if (pathname === '/mcp') {
      if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
      let m;
      try { m = await req.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } }, 400); }
      if (Array.isArray(m)) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'No se aceptan lotes' } }, 400);
      const r = await responder(m);
      return r ? json(r) : new Response(null, { status: 202 });
    }
    return env.ASSETS.fetch(req);
  },
};
