// Vercel Serverless Function: POST /api/game  { op, ...params }
import { handle } from '../src/networking/rooms.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Gunakan POST' });
    return;
  }
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body || '{}');
    } catch {
      body = {};
    }
  }
  const out = await handle(body || {});
  res.status(out.ok === false ? out.status || 400 : 200).json(out);
}
