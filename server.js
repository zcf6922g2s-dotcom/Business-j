import express from 'express';
import cors from 'cors';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import Anthropic from '@anthropic-ai/sdk';
import { v4 as uuidv4 } from 'uuid';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const HISTORY_FILE = join(__dirname, 'history.json');
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(cors());
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  clients.forEach(c => { try { c.write(msg); } catch {} });
}
function log(msg, type = 'info') {
  console.log(`[${type}] ${msg}`);
  broadcast('log', { msg, type });
}

let agentOn = false, scanning = false, interval = null;
let scanCount = 0, bestROI = 0, promptIdx = 0;
const countries = new Set();

const PROMPTS = [
  "Maroc, Sénégal, Côte d'Ivoire : quelle opportunité rapporte 20%+ ROI avec 100000€ ? Halal, délégable.",
  "Géorgie, Roumanie, Turquie : meilleure opportunité à 20%+ ROI avec 100000€.",
  "Flotte véhicules ou distributeurs automatiques en Afrique : 20%+ ROI sur 100000€ ?",
  "Johannesburg, Istanbul, Tbilissi : meilleur rendement locatif pour 100000€ ?",
  "Import-export Europe-Afrique avec 100000€ : quels produits, quel ROI ?",
  "Laverie automatique ou centre formation en pays émergent : 100000€, ROI 20%+ ?",
  "Agriculture haute valeur au Maroc ou Turquie : 100000€, 20%+ annuel ?",
  "Opportunité insolite avec 100000€ et ROI 20%+ : quoi et où ?"
];
const ZONES = ['Afrique','Europe Est','Transport','Immobilier','Import-Export','Commerce','Agriculture','Niche'];

function loadHistory() {
  try { if (existsSync(HISTORY_FILE)) return JSON.parse(readFileSync(HISTORY_FILE, 'utf8')); } catch {}
  return [];
}
function saveHistory(h) {
  try { writeFileSync(HISTORY_FILE, JSON.stringify(h.slice(0, 100), null, 2)); } catch {}
}
function parseJSON(text) {
  const clean = text.replace(/```json/gi, '').replace(/```/g, '').trim();
  try { const r = JSON.parse(clean); if (r?.opp) return r; } catch {}
  const i1 = clean.indexOf('{'), i2 = clean.lastIndexOf('}');
  if (i1 >= 0 && i2 > i1) { try { const r = JSON.parse(clean.slice(i1, i2+1)); if (r?.opp) return r; } catch {} }
  return null;
}

async function runScan() {
  if (scanning || !agentOn) return;
  scanning = true;
  const idx = promptIdx;
  log(`→ Cycle #${scanCount+1} — ${ZONES[idx%8]}`, 'start');
  log('→ Appel IA...', 'info');
  broadcast('scanning', { scanning: true });
  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: 'You are an investment analyst. Reply ONLY with raw JSON, no markdown, no explanation.',
      messages: [{ role: 'user', content: `${PROMPTS[idx % PROMPTS.length]}

Reply with this exact JSON:
{"zone":"${ZONES[idx%8]}","opp":{"title":"Name","country":"Country","city":"City","flag":"🇲🇦","sector":"Commerce","desc":"2-3 sentences.","invest":"85000€","roi_pct":22,"monthly_net":"1833€","payback":"4 years","delegation":"how to delegate","risk":"main risk","mitigation":"solution","confidence":70,"tags":["halal"],"secret":"exclusive insight"},"others":[{"title":"Other","country":"Country","flag":"🇹🇷","sector":"Immobilier","roi_pct":18,"monthly_net":"1500€","desc":"One sentence."}],"countries":["Country1"],"reason":"Why this opportunity."}` }]
    });
    const raw = response.content?.map(b => b.text||'').join('') || '';
    const result = parseJSON(raw);
    if (result?.opp) {
      const o = result.opp;
      scanCount++; promptIdx++;
      (result.countries||[]).forEach(c => countries.add(c));
      if (o.roi_pct > bestROI) bestROI = o.roi_pct;
      const scanData = { ...result, id: uuidv4(), n: scanCount, ts: new Date().toISOString() };
      const history = loadHistory();
      history.unshift(scanData);
      saveHistory(history);
      log(`✓ ${o.flag} ${o.title} — ${o.country}`, 'success');
      log(`✓ ROI ${o.roi_pct}% · ${o.monthly_net}/mois`, 'success');
      log(`⚡ Confiance ${o.confidence}/100`, 'highlight');
      broadcast('scan', scanData);
      broadcast('stats', { scanCount, countries: countries.size, bestROI, agentOn });
    } else {
      log('❌ Format invalide', 'error');
      log(`→ ${raw.slice(0,100)}`, 'error');
    }
  } catch(err) { log(`❌ ${err.message?.slice(0,80)}`, 'error'); }
  scanning = false; promptIdx++;
  broadcast('scanning', { scanning: false });
  if (agentOn) log('→ Prochain scan dans 60s...', 'info');
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  clients.add(res);
  res.write(`event: stats\ndata: ${JSON.stringify({ scanCount, countries: countries.size, bestROI, agentOn })}\n\n`);
  const h = loadHistory();
  if (h.length > 0) res.write(`event: scan\ndata: ${JSON.stringify(h[0])}\n\n`);
  req.on('close', () => clients.delete(res));
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(ping); } }, 30000);
});

app.post('/api/agent/start', (req, res) => {
  if (agentOn) return res.json({ ok: true });
  agentOn = true;
  log('⚡ YIELD AGENT activé — 100 000€ · Cible 20% ROI', 'start');
  broadcast('status', { agentOn: true });
  runScan();
  interval = setInterval(runScan, 60000);
  res.json({ ok: true });
});

app.post('/api/agent/stop', (req, res) => {
  agentOn = false;
  if (interval) { clearInterval(interval); interval = null; }
  log('→ Agent pausé.', 'info');
  broadcast('status', { agentOn: false });
  res.json({ ok: true });
});

app.get('/api/history', (req, res) => res.json(loadHistory()));
app.get('/api/stats', (req, res) => res.json({ scanCount, countries: countries.size, bestROI, agentOn, total: loadHistory().length }));
app.get('*', (req, res) => res.sendFile(join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`🚀 YIELD AGENT → http://localhost:${PORT}`);
  if (!process.env.ANTHROPIC_API_KEY) console.warn('⚠️ ANTHROPIC_API_KEY manquante !');
});
