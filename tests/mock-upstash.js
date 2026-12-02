// Minimal fake of the Upstash Redis REST API (POST JSON array → {result}) for testing store.js.
// Usage: node tests/mock-upstash.js 8079   then run tests with
//   KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=test node --test tests/api.test.js
import http from 'node:http';

const port = Number(process.argv[2]) || 8079;
const db = new Map(); // key -> { v, exp }
let commands = 0;
const live = (k) => {
  const e = db.get(k);
  if (e && e.exp && e.exp < Date.now()) db.delete(k);
  return db.get(k);
};

function run([cmd, ...a]) {
  commands++;
  switch (cmd.toUpperCase()) {
    case 'GET':
      return live(a[0])?.v ?? null;
    case 'DEL':
      return db.delete(a[0]) ? 1 : 0;
    case 'SET': {
      const [k, v, ...opts] = a;
      let nx = false, exp = 0;
      for (let i = 0; i < opts.length; i++) {
        const o = opts[i].toUpperCase();
        if (o === 'NX') nx = true;
        if (o === 'EX') exp = Date.now() + Number(opts[++i]) * 1000;
        if (o === 'PX') exp = Date.now() + Number(opts[++i]);
      }
      if (nx && live(k)) return null;
      db.set(k, { v, exp });
      return 'OK';
    }
    case 'EVAL': {
      const [, , key, arg] = a; // only the compare-and-delete script is used
      if (live(key)?.v === arg) return db.delete(key) ? 1 : 0;
      return 0;
    }
    default:
      throw new Error('unsupported ' + cmd);
  }
}

http
  .createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer test') return res.end(JSON.stringify({ error: 'Unauthorized' }));
    if (req.url === '/stats') return res.end(JSON.stringify({ result: commands }));
    try {
      res.end(JSON.stringify({ result: run(JSON.parse(raw)) }));
    } catch (e) {
      res.end(JSON.stringify({ error: e.message }));
    }
  })
  .listen(port, () => console.log('mock upstash on', port));
